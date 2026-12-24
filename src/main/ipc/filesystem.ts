// =============================================================================
// Filesystem IPC handlers — file read/write and directory watching
// =============================================================================

import { homedir } from 'node:os'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import log from '../logger'
import { consumeScopedWriteAllowance } from './pathValidation'
import { wrapHandler } from './handlerError'
import { tagErrors } from '../../shared/i18n/messageError'
import { parseLocator, formatLocator, isLocatorUnderRoot, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { runtimes, resolveLocator } from '../runtime/runtimeManager'
import { isAccessDenied } from '../runtime/runtimeErrors'
import type { FileReadResult } from '../../shared/fileReadResult'
import { createKeyedDispatcher } from './batchedDispatcher'
import { uploadEntriesToRuntime } from '../runtime/uploadEntries'
import {
  FS_READ_FILE,
  FS_WRITE_FILE,
  FS_READ_DIR,
  FS_ITEM_MODIFIED_TIMES,
  FS_WATCH_START,
  FS_WATCH_STOP,
  FS_WATCH_EVENT,
  FS_STAT,
  FS_PROBE,
  FS_HOME_DIRECTORY,
  FS_ALLOW_CLICKED_FILE,
  FS_DELETE,
  FS_RENAME,
  FS_MKDIR,
  FS_COPY,
  FS_IMPORT_ENTRIES,
  FS_SEARCH,
  FS_READ_BINARY,
} from '../../shared/ipc-channels'
import { FileTreeNode, FileSearchOptions, ItemModifiedTimeTarget } from '../../shared/types'
import { sendToWindow, windowFromEvent } from '../windowRegistry'
import { allowClickedFile } from './clickedFiles'
import { optimizationCaptureActive, recordJournalEvent } from '../journal/captureRuntime'
import { workspaceWatchFailure } from '../journal/runtimeEvents'
/** Trailing-edge debounce window for coalescing watcher bursts. */
const DISPATCH_DEBOUNCE_MS = 16

/** An active renderer watch: the runtime unsubscribe + debounce canceller, so
 *  watchStop and window-close tear the subscription down precisely. */
interface RendererWatch {
  windowId: number
  unsubscribe: () => void
  cancelFlush: () => void
  runtimeId: string
  /** Watch again on a reconnected runtime (the same path, access and dispatch). */
  subscribe: (runtime: ReturnType<typeof runtimes.resolve>) => () => void
  /** The connection the watch ran on closed (INV-09): it delivers nothing more
   *  until `subscribe` runs on the reconnected runtime. */
  ended: boolean
}

/** Active renderer watches keyed by `${windowId}:${dirLocator}`. Local and remote
 *  paths share this map and lifecycle; runtime.file.watch is the sole watcher. */
const rendererWatches = new Map<string, RendererWatch>()

function watcherKey(windowId: number, dirPath: string): string {
  return `${windowId}:${dirPath}`
}

// -----------------------------------------------------------------------------
// Leaf filesystem operations live in the electron-free capability module
// (src/runtime/capabilities/file.ts) so the local process and the standalone
// runtime daemon share one implementation. IPC operations route through the
// runtime file capability, including its per-root exclusions.
// -----------------------------------------------------------------------------

export {
  readFile,
  readBinary,
  writeFile,
  writeBinary,
  statEntry,
  removeEntry,
  renameEntry,
  mkdirEntry,
  copyInto,
} from '../../runtime/capabilities/file'

// ---------------------------------------------------------------------------
// Locator re-encoding — any host path RETURNED to the renderer must be wrapped
// back into a locator so the renderer's next op on that path routes to the same
// runtime. `formatLocator` is a no-op for the local runtime, so these are
// safe (and identity-preserving) for local workspaces.
// ---------------------------------------------------------------------------

function encodeResultPath(runtimeId: string, p: string): string {
  return formatLocator({ runtimeId, path: p })
}

/** Re-encode every absolute `path` in a file tree (recursively, for safety). */
function encodeTreeNodes(runtimeId: string, nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    path: encodeResultPath(runtimeId, node.path),
    children: node.children?.length ? encodeTreeNodes(runtimeId, node.children) : node.children,
  }))
}

function watchStart(dirLocator: string, ownerWindowId: number, scopeId?: string): void {
  watchStop(dirLocator, ownerWindowId)
  const { runtimeId, path: runtimePath } = parseLocator(dirLocator)
  // A remote folder asked for before its server has connected (a joined workspace
  // restored at startup, GAP-047) is kept as an ended watch, so the first connect
  // starts it (rewatchEnded); before, the start failed and nothing asked again.
  const waiting = runtimeId !== LOCAL_RUNTIME_ID && !runtimes.has(runtimeId)
  const runtime = waiting ? null : resolveLocator(dirLocator).runtime
  const dispatcher = createKeyedDispatcher<{ type: string; path: string }>(
    DISPATCH_DEBOUNCE_MS,
    (events) => {
      try {
        for (const event of events) sendToWindow(ownerWindowId, FS_WATCH_EVENT, event)
      } catch (err) {
        log.warn('[fs-watch] flush failed:', err)
      }
    },
  )
  const watch: RendererWatch = {
    windowId: ownerWindowId,
    unsubscribe: () => {},
    cancelFlush: () => dispatcher.cancel({ resetPending: true }),
    runtimeId,
    subscribe: (on) => on.file.watch(runtimePath, (changedPath, type) => {
      const locator = formatLocator({ runtimeId, path: changedPath })
      dispatcher.push([locator, { type, path: locator }])
    }, { ownerWindowId, scopeId }, () => { watch.ended = true }, error => { recordJournalEvent(workspaceWatchFailure(scopeId, error)) }),
    ended: waiting,
  }
  if (runtime) watch.unsubscribe = watch.subscribe(runtime)
  rendererWatches.set(watcherKey(ownerWindowId, dirLocator), watch)
}

/** A remote workspace reconnected (phase 23 INV-09): watch again every folder
 *  whose watch ended with the old connection, so the file tree, git status and
 *  editors keep updating. After this tick, so the workspace's folder access
 *  (workspaceManager's onConnected) reaches the server first. A local runtime's
 *  watches are left as they are (INV-02). */
function rewatchEnded(id: string, runtime: ReturnType<typeof runtimes.resolve>): void {
  if (id === LOCAL_RUNTIME_ID) return
  setImmediate(() => {
    // Dropped again meanwhile: the next connect watches again.
    if (!runtimes.has(id) || runtimes.resolve(id) !== runtime) return
    for (const watch of rendererWatches.values()) {
      if (watch.runtimeId !== id || !watch.ended) continue
      watch.ended = false
      watch.unsubscribe = watch.subscribe(runtime)
    }
  })
}

function watchStop(dirLocator: string, ownerWindowId: number): void {
  const key = watcherKey(ownerWindowId, dirLocator)
  const watch = rendererWatches.get(key)
  if (!watch) return
  watch.cancelFlush()
  watch.unsubscribe()
  rendererWatches.delete(key)
}

/**
 * Stop all watchers owned by a specific window (called on window close).
 */
export function stopWatchersForWindow(windowId: number): void {
  for (const [key, watch] of [...rendererWatches.entries()]) {
    if (watch.windowId !== windowId) continue
    watch.cancelFlush()
    watch.unsubscribe()
    rendererWatches.delete(key)
  }
}

/** Resolve the file capability for a locator argument, returning the runtime
 *  plus the decoded path and the runtime id (needed to re-encode any path
 *  returned to the renderer). Mirrors git.ts's `vcsFor`. */
function fileRuntimeFor(locator: string): {
  runtime: ReturnType<typeof runtimes.resolve>
  path: string
  runtimeId: string
} {
  return resolveLocator(locator)
}

// Every file-system handler is wrapped with `tagErrors`, outside `wrapHandler`:
// the main log gets the English, then a first-party failure (a refused path, no
// runtime) leaves with its message ref attached. The renderer shows these
// through `shownText` / `errorMessage` and logs them through `untaggedError`.
export function registerHandlers(): void {
  runtimes.onConnected(rewatchEnded)

  ipcMain.handle(FS_READ_FILE, tagErrors(wrapHandler(`[${FS_READ_FILE}]`, async (event, filePath: string, workspaceId?: string, editorRead?: boolean) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    try {
      const content = await runtime.file.readFile(p, { ownerWindowId: win?.id, scopeId: workspaceId, editorRead })
      return { status: 'ok', content } satisfies FileReadResult
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'CATE_BINARY_FILE') return { status: 'binary' } satisfies FileReadResult
      if (code === 'CATE_FILE_TOO_LARGE') return { status: 'too-large' } satisfies FileReadResult
      if (code !== 'ENOENT') throw error
      log.info(`[${FS_READ_FILE}] File not found:`, filePath)
      return { status: 'missing' } satisfies FileReadResult
    }
  })))

  ipcMain.handle(FS_READ_BINARY, tagErrors(wrapHandler(`[${FS_READ_BINARY}]`, async (event, filePath: string, workspaceId?: string, maxBytes?: number) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    const access = { ownerWindowId: win?.id, scopeId: workspaceId }
    if (typeof maxBytes === 'number' && (await runtime.file.readRange(p, 0, 0, access)).size > maxBytes) return null
    return await runtime.file.readBinary(p, access)
  })))

  ipcMain.handle(FS_WRITE_FILE, tagErrors(wrapHandler(`[${FS_WRITE_FILE}]`, async (event, filePath: string, content: string, workspaceId?: string, editedPanelId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    const humanEdit = optimizationCaptureActive() && win && workspaceId && editedPanelId && event.senderFrame === event.sender.mainFrame
      ? await import('../extensions/extensionHostReverse').then(({ editorSaveJournalEvent }) => editorSaveJournalEvent(workspaceId, editedPanelId, win.id, p)).catch(() => undefined)
      : undefined
    const safePath = await runtime.file.writeFile(p, content, { ownerWindowId: win?.id, scopeId: workspaceId })
    if (humanEdit) recordJournalEvent(humanEdit)
    if (win) consumeScopedWriteAllowance(win.id, safePath)
    // Artifacts REQ-005.4: the user's own save of an artifact file shows at once.
    if (typeof safePath === 'string' && /[\\/]artifact\.(jsx|html)$/.test(safePath)) {
      void import('../artifacts/artifactService').then(({ noteUserSavedFile }) => noteUserSavedFile(safePath)).catch(() => undefined)
    }
  })))

  ipcMain.handle(FS_READ_DIR, tagErrors(wrapHandler(`[${FS_READ_DIR}]`, async (event, dirPath: string, workspaceId?: string, includeFolderTools?: boolean) => {
    const win = windowFromEvent(event)
    const { runtime, path: p, runtimeId } = fileRuntimeFor(dirPath)
    const nodes = await runtime.file.readDir(p, { ownerWindowId: win?.id, scopeId: workspaceId }, includeFolderTools === true)
    return encodeTreeNodes(runtimeId, nodes)
  })))

  ipcMain.handle(FS_ITEM_MODIFIED_TIMES, tagErrors(wrapHandler(
    `[${FS_ITEM_MODIFIED_TIMES}]`,
    async (event, root: string, targets: ItemModifiedTimeTarget[], workspaceId: string) => {
      const win = windowFromEvent(event)
      const { runtime } = fileRuntimeFor(root)
      const eligible = targets.flatMap((target, index) => target && typeof target.path === 'string' && isLocatorUnderRoot(target.path, root)
        ? [{ index, target: { ...target, path: parseLocator(target.path).path } }]
        : [])
      const result: Array<number | null> = targets.map(() => null)
      if (!runtime.file.itemModifiedTimes || eligible.length === 0) return result
      const times = await runtime.file.itemModifiedTimes(eligible.map(entry => entry.target), { ownerWindowId: win?.id, scopeId: workspaceId })
      eligible.forEach(({ index }, i) => { result[index] = times[i] ?? null })
      return result
    },
  )))

  ipcMain.handle(FS_WATCH_START, tagErrors(wrapHandler(`[${FS_WATCH_START}]`, async (event, dirPath: string, workspaceId?: string) => {
    const win = windowFromEvent(event)
    if (!win) return
    watchStart(dirPath, win.id, workspaceId)
  })))

  ipcMain.handle(FS_WATCH_STOP, tagErrors(wrapHandler(`[${FS_WATCH_STOP}]`, async (event, dirPath: string) => {
    const win = windowFromEvent(event)
    if (!win) return
    watchStop(dirPath, win.id)
  })))

  ipcMain.handle(FS_HOME_DIRECTORY, tagErrors(wrapHandler(`[${FS_HOME_DIRECTORY}]`, async (_event, rootPath: string) => {
    if (parseLocator(rootPath).runtimeId === LOCAL_RUNTIME_ID) return homedir()
    const { runtime } = fileRuntimeFor(rootPath)
    return runtime.file.homeDirectory?.().catch(() => undefined)
  })))

  // A link the user clicked to a file outside the workspace (see clickedFiles.ts).
  ipcMain.handle(FS_ALLOW_CLICKED_FILE, tagErrors(wrapHandler(`[${FS_ALLOW_CLICKED_FILE}]`, async (event, locator: unknown, workspaceId: string, clicked: unknown) => {
    const win = windowFromEvent(event)
    if (!win) return 'none'
    return allowClickedFile({ windowId: win.id, workspaceId, locator, clicked: clicked === true })
  })))

  ipcMain.handle(FS_STAT, tagErrors(wrapHandler(`[${FS_STAT}]`, async (event, filePath: string, workspaceId?: string) => {
    // validatePathStrict resolves and authorizes the path; we stat the
    // resolved path on the owning runtime.
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    return await runtime.file.stat(p, { ownerWindowId: win?.id, scopeId: workspaceId })
  })))

  ipcMain.handle(FS_PROBE, tagErrors(wrapHandler(`[${FS_PROBE}]`, async (event, filePath: string, workspaceId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    try {
      const { isDirectory, isFile } = await runtime.file.stat(p, { ownerWindowId: win?.id, scopeId: workspaceId })
      return { status: 'ok' as const, isDirectory, isFile }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/ENOENT|not found|no such file/i.test(message)) return { status: 'missing' as const }
      if (isAccessDenied(error)) return { status: 'denied' as const }
      throw error
    }
  })))

  ipcMain.handle(FS_DELETE, tagErrors(wrapHandler(`[${FS_DELETE}]`, async (event, filePath: string, workspaceId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(filePath)
    await runtime.file.remove(p, { ownerWindowId: win?.id, scopeId: workspaceId })
  })))

  ipcMain.handle(FS_RENAME, tagErrors(wrapHandler(`[${FS_RENAME}]`, async (event, oldPath: string, newPath: string, workspaceId?: string) => {
    // Phase 1: rename is within a single runtime (both bare/local).
    const win = windowFromEvent(event)
    const { runtime, path: oldP } = fileRuntimeFor(oldPath)
    const { path: newP } = parseLocator(newPath)
    const safeNewPath = await runtime.file.rename(oldP, newP, { ownerWindowId: win?.id, scopeId: workspaceId })
    if (win) consumeScopedWriteAllowance(win.id, safeNewPath)
  })))

  ipcMain.handle(FS_COPY, tagErrors(wrapHandler(`[${FS_COPY}]`, async (event, srcPath: string, destDir: string, workspaceId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: srcP, runtimeId } = fileRuntimeFor(srcPath)
    const { path: destP } = parseLocator(destDir)
    const finalPath = await runtime.file.copy(srcP, destP, { ownerWindowId: win?.id, scopeId: workspaceId })
    return encodeResultPath(runtimeId, finalPath)
  })))

  // Import external files/folders (dragged in from the OS file manager) into a
  // workspace directory. The security boundary is the DESTINATION: `destDir`
  // must resolve inside an allowed workspace root. The SOURCE paths originate
  // from a user-initiated OS drag (webUtils.getPathForFile) and are LOCAL OS
  // paths. For a local workspace they are copied/moved in place on the daemon.
  // For a REMOTE workspace the daemon can't see them, so we read each entry here
  // and stream its bytes to the host via uploadEntriesToRuntime (an upload).
  // Source contents are never returned to the renderer either way.
  ipcMain.handle(
    FS_IMPORT_ENTRIES,
    tagErrors(async (event: IpcMainInvokeEvent, sources: string[], destDir: string, mode: 'copy' | 'move', workspaceId?: string) => {
      const win = windowFromEvent(event)
      const { runtime, path: destP, runtimeId } = fileRuntimeFor(destDir)
      const access = { ownerWindowId: win?.id, scopeId: workspaceId }
      const result =
        runtimeId === LOCAL_RUNTIME_ID
          ? await runtime.file.importEntries(sources, destP, mode, access)
          : await uploadEntriesToRuntime(runtime, sources, destP, mode, access)
      return {
        ...result,
        created: result.created.map((p) => encodeResultPath(runtimeId, p)),
      }
    }),
  )

  ipcMain.handle(FS_MKDIR, tagErrors(wrapHandler(`[${FS_MKDIR}]`, async (event, dirPath: string, workspaceId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: p } = fileRuntimeFor(dirPath)
    await runtime.file.mkdir(p, { ownerWindowId: win?.id, scopeId: workspaceId })
  })))

  ipcMain.handle(FS_SEARCH, tagErrors(wrapHandler(`[${FS_SEARCH}]`, async (event, rootPath: string, query: string, options?: FileSearchOptions, workspaceId?: string) => {
    const win = windowFromEvent(event)
    const { runtime, path: p, runtimeId } = fileRuntimeFor(rootPath)
    const trimmed = (query ?? '').trim()
    if (!trimmed) return []
    const results = await runtime.file.search(p, trimmed, options ?? {}, { ownerWindowId: win?.id, scopeId: workspaceId })
    return results.map((r) => ({ ...r, path: encodeResultPath(runtimeId, r.path) }))
  })))
}
