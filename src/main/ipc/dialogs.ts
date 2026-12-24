import { installedFonts } from '../installedFonts'
import { INSTALLED_FONTS } from '../../shared/ipc-channels'
import path from 'node:path'
import { getWorkspaceInfo } from '../workspaceManager'
import { workspaceFileRuntime } from '../workspaceFileRuntime'
import { t, englishT } from '../../shared/i18n'
import { screenList } from '../../shared/screenNames'
import { ipcMain, dialog, shell } from 'electron'
import fs from 'fs'
import log from '../logger'
import { wrapHandler } from './handlerError'
import { validatePath, validateRevealPath, grantFileAccess } from './pathValidation'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { forwardFileGrant } from '../runtime/runtimeManager'
import { recordPersistentGrant } from '../grantedPathStore'
import { importCanvasBackgroundImage } from '../canvasBackgroundStore'
import { joinedWallpaperRoute, readJoinedWallpaper, sendJoinedWallpaper } from '../serve/joinedWallpapers'
import { listWindows, windowFromEvent } from '../windowRegistry'
import {
  SHELL_SHOW_IN_FOLDER,
  SHELL_OPEN_PATH,
  DIALOG_OPEN_FOLDER,
  DIALOG_CHOOSE_SOURCE_FILE,
  DIALOG_OPEN_IMAGE,
  DIALOG_SAVE_FILE,
  DIALOG_CONFIRM_UNSAVED,
  DIALOG_CONFIRM_CLOSE_TERMINAL,
  DIALOG_CONFIRM_CLOSE_CANVAS,
  DIALOG_CONFIRM_IMPORT,
  DIALOG_CONFIRM_RELOAD_WORKSPACE,
  DIALOG_CONFIRM_DISCARD_JOB,
  DIALOG_CONFIRM_SWITCH_AGENT_WORKTREE,
  DIALOG_TERMINAL_LINK_OPEN,
  CANVAS_READ_BACKGROUND_IMAGE,
} from '../../shared/ipc-channels'
import {
  CANVAS_WALLPAPER_MAX_BYTES,
  CANVAS_WALLPAPER_PICKER_EXTENSIONS,
  canvasWallpaperMime,
} from '../../shared/canvasWallpaper'

type E2EShellAction = { action: 'reveal' | 'open'; path: string; workspaceId?: string }

function recordE2EShellAction(action: E2EShellAction): boolean {
  if (process.env.CATE_E2E_SHELL_OBSERVE !== '1') return false
  const scope = globalThis as typeof globalThis & { __cateE2EShellActions?: E2EShellAction[] }
  ;(scope.__cateE2EShellActions ??= []).push(action)
  return true
}

/** True when `workspaceId` is joined to a server app (its wallpapers are the server's). */
/** By its connection record, so it holds while the server can't be reached too. */
function joinedWorkspace(workspaceId: string | undefined): boolean {
  const connection = workspaceId ? getWorkspaceInfo(workspaceId)?.connection : undefined
  return connection?.kind === 'server' && !!connection.serverId
}

/** The names of the screens with the edits, as the renderer sent them. */
function screenNames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string' && name.length > 0) : []
}

/** Another screen has unsaved edits in what is closing here: Close Anyway or Cancel. */
async function confirmUnsavedElsewhere(
  win: ReturnType<typeof windowFromEvent>,
  payload: { fileName?: string; fileCount?: number; elsewhere?: { screens?: unknown } },
): Promise<'discard' | 'cancel'> {
  const names = screenNames(payload.elsewhere?.screens)
  const many = new Set(names).size > 1
  const screens = names.length > 0 ? screenList(names) : t('main:dialogs.unsaved.elsewhere.anotherScreen')
  const count = payload.fileCount ?? 1
  const message = payload.fileName != null
    ? t(many ? 'main:dialogs.unsaved.elsewhere.messageMany' : 'main:dialogs.unsaved.elsewhere.message', { screens, fileName: payload.fileName })
    : t(many ? 'main:dialogs.unsaved.elsewhere.messageManyFileCount' : 'main:dialogs.unsaved.elsewhere.messageFileCount', { screens, count })
  const result = await dialog.showMessageBox(win!, {
    type: 'warning',
    message,
    detail: t('main:dialogs.unsaved.elsewhere.detail', { count }),
    buttons: [t('main:dialogs.unsaved.elsewhere.buttons.closeAnyway'), t('main:dialogs.unsaved.elsewhere.buttons.cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  return result.response === 0 ? 'discard' : 'cancel'
}

export function registerDialogHandlers(): void {
  ipcMain.handle(INSTALLED_FONTS, () => installedFonts())
  // Shell: Reveal in Finder
  ipcMain.handle(SHELL_SHOW_IN_FOLDER, wrapHandler('[SHELL_SHOW_IN_FOLDER]', async (event, filePath: string, workspaceId?: string, ancestorOf?: string) => {
    // A remote (cate-runtime://) path has no representation on this machine —
    // there is nothing local to reveal. Return a structured result instead of
    // throwing so the renderer can quietly ignore/disable the action.
    if (!isLocalLocator(filePath)) {
      return { ok: false, reason: 'remote' }
    }
    const win = windowFromEvent(event)
    const safePath = validateRevealPath(filePath, win?.id, workspaceId, ancestorOf)
    if (!recordE2EShellAction({ action: 'reveal', path: safePath, workspaceId })) shell.showItemInFolder(safePath)
    return { ok: true }
  }))

  ipcMain.handle(SHELL_OPEN_PATH, wrapHandler('[SHELL_OPEN_PATH]', async (event, filePath: string, workspaceId?: string, reportFailure?: boolean) => {
    if (!isLocalLocator(filePath)) throw new Error(englishT('dialogs:openApplication.remoteFile'))
    const win = windowFromEvent(event)
    const safePath = validatePath(filePath, win?.id, workspaceId)
    if (recordE2EShellAction({ action: 'open', path: safePath, workspaceId })) return
    // Electron returns a non-empty string when the OS has no registered
    // handler. Existing callers leave that behavior to the OS; callers offering
    // an explicit external-open action can request a visible error.
    const failure = await shell.openPath(safePath)
    if (failure && reportFailure) throw new Error(failure)
  }))

  // Dialog handlers
  // `startIn` only picks the folder the picker opens in; it grants nothing.
  ipcMain.handle(DIALOG_OPEN_FOLDER, async (_event, startIn?: unknown) => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: t('main:dialogs.openFolder.title'),
      ...(typeof startIn === 'string' && path.isAbsolute(startIn) ? { defaultPath: startIn } : {}),
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(DIALOG_CHOOSE_SOURCE_FILE, async (event, mode: unknown, formats: unknown) => {
    const win = windowFromEvent(event)
    if (!win || (mode !== 'open' && mode !== 'create' && mode !== 'folder')) return null
    const extensions = Array.isArray(formats)
      ? formats.filter((f): f is string => typeof f === 'string' && /^[a-z0-9]{1,12}$/.test(f))
      : []
    const filters = extensions.length ? [{ name: extensions.join(', ').toUpperCase(), extensions }] : []
    let chosen: string
    if (mode === 'create') {
      for (;;) {
        const result = await dialog.showSaveDialog(win, { filters })
        if (result.canceled || !result.filePath) return null
        // lstat also detects a dangling symlink. The engine checks again at creation.
        if (!fs.lstatSync(result.filePath, { throwIfNoEntry: false })) {
          chosen = result.filePath
          break
        }
        await dialog.showMessageBox(win, { message: t('main:dialogs.sourceNameTaken'), type: 'info' })
      }
    } else {
      const result = await dialog.showOpenDialog(win, { properties: [mode === 'folder' ? 'openDirectory' : 'openFile'], filters })
      if (result.canceled || !result.filePaths.length) return null
      chosen = await fs.promises.realpath(result.filePaths[0])
    }
    const approved = await grantFileAccess(win.id, chosen)
    await recordPersistentGrant(approved)
    forwardFileGrant(approved, win.id)
    return approved
  })

  // Pick an image to use as the canvas wallpaper. The picked file is COPIED into
  // managed app data (see ./canvasBackgroundStore) and the managed path is
  // returned for storage in settings — so the wallpaper survives the source
  // file moving/being deleted and stays self-contained. The renderer reads the
  // bytes via CANVAS_READ_BACKGROUND_IMAGE; no path grant is needed because that
  // reader runs in main (full fs access) rather than through the sandboxed fs IPC.
  ipcMain.handle(DIALOG_OPEN_IMAGE, async (event, workspaceId?: string) => {
    // A workspace joined to a server app: its wallpapers are the server's (Remote Works Like
    // Local REQ-037). An image picked here is sent there and kept in its wallpaper folder; the
    // setting names it there. A server that can't take one (older, not reached): none is
    // picked from here, never a copy kept on this computer alone (Always-On Server GAP-032).
    const joined = joinedWorkspace(workspaceId)
    if (joined && joinedWallpaperRoute(workspaceId!).kind !== 'joined') return null
    const win = windowFromEvent(event)
    const result = await dialog.showOpenDialog(win!, {
      title: t('main:dialogs.openImage.title'),
      properties: ['openFile'],
      filters: [
        { name: t('main:dialogs.openImage.filterImages'), extensions: [...CANVAS_WALLPAPER_PICKER_EXTENSIONS] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    if (joined) {
      const picked = result.filePaths[0]
      try {
        const stat = await fs.promises.stat(picked)
        if (!stat.isFile() || stat.size > CANVAS_WALLPAPER_MAX_BYTES || !canvasWallpaperMime(picked)) return null
        return await sendJoinedWallpaper(workspaceId!, picked, await fs.promises.readFile(picked))
      } catch (error) {
        log.warn('[DIALOG_OPEN_IMAGE] the server did not keep the image: %O', error)
        return null
      }
    }
    const root = workspaceId ? getWorkspaceInfo(workspaceId)?.rootPath : undefined
    if (root && isLocalLocator(root)) {
      const relative = path.relative(root, result.filePaths[0])
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative
    }
    return importCanvasBackgroundImage(result.filePaths[0])
  })

  // Read a canvas-wallpaper image as a data URL. Used both right after the user
  // picks one and on every launch to restore the saved path. Guarded by
  // extension + size so a hand-edited settings.json can't turn this into an
  // arbitrary file-to-data-URL exfiltration primitive.
  ipcMain.handle(CANVAS_READ_BACKGROUND_IMAGE, async (_event, filePath: unknown, workspaceId?: string) => {
    if (typeof filePath !== 'string' || filePath === '') return null
    const mime = canvasWallpaperMime(filePath)
    if (!mime) return null
    try {
      const root = workspaceId ? getWorkspaceInfo(workspaceId)?.rootPath : undefined
      if (root && !isLocalLocator(root) && !path.isAbsolute(filePath)) {
        const { runtime, path: base } = workspaceFileRuntime(root)
        const buf = await runtime.file.readBinary(path.posix.resolve(base, filePath))
        if (buf.length > CANVAS_WALLPAPER_MAX_BYTES) return null
        return `data:${mime};base64,${buf.toString('base64')}`
      }
      // A full path for a joined workspace names a file in the server's own
      // canvas-backgrounds/: read from there (REQ-037 AC1), never from this
      // computer's disk in its place (GAP-032).
      if (joinedWorkspace(workspaceId)) {
        const buf = await readJoinedWallpaper(workspaceId!, filePath)
        if (buf === 'not-joined' || !buf || buf.length > CANVAS_WALLPAPER_MAX_BYTES) return null
        return `data:${mime};base64,${buf.toString('base64')}`
      }
      // A relative path means nothing without a workspace: never read it from the process's folder.
      if (!root && !path.isAbsolute(filePath)) return null
      const imagePath = root && !path.isAbsolute(filePath) ? path.resolve(root, filePath) : filePath
      const stat = await fs.promises.stat(imagePath)
      if (!stat.isFile() || stat.size > CANVAS_WALLPAPER_MAX_BYTES) return null
      const buf = await fs.promises.readFile(imagePath)
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch (err) {
      log.warn('[CANVAS_READ_BACKGROUND_IMAGE] Failed to read %s: %O', filePath, err)
      return null
    }
  })

  // Native Save-As dialog for untitled editor buffers.
  ipcMain.handle(DIALOG_SAVE_FILE, async (event, payload: { defaultName?: string; defaultPath?: string }) => {
    const win = windowFromEvent(event)
    const result = await dialog.showSaveDialog(win!, {
      title: t('main:dialogs.saveFile.title'),
      defaultPath: payload?.defaultPath || payload?.defaultName || t('main:dialogs.saveFile.defaultName'),
    })
    if (result.canceled || !result.filePath) return null
    // The picked location is almost always outside the workspace allowed
    // roots (Desktop, Documents, …). Grant the calling window persistent
    // read+write access to the exact file so the initial fsWriteFile AND
    // every subsequent reload / Cmd+S on this editor succeed for the
    // lifetime of the window. The grant is dropped on window close.
    // Return the canonical safe path (realpath-of-parent + basename) so the
    // renderer stores the same string the grant set keys on — otherwise a
    // symlinked parent would yield a stored alias that later fails the
    // lexical validatePath check before realpath has a chance to run.
    if (win) {
      try {
        const safePath = await grantFileAccess(win.id, result.filePath)
        // Mirror the grant into the owning runtime (the LOCAL daemon owns this
        // host-absolute path) so the initial write + later reloads validate there.
        forwardFileGrant(safePath, win.id)
        // Persist the approval so future windows (and future app launches)
        // can read+write this file via createWindow's grantsReady pass.
        // Critically there is NO renderer-facing IPC to add paths here —
        // only paths the user just confirmed in a native dialog land in
        // the store.
        try {
          await recordPersistentGrant(safePath)
        } catch (err) {
          log.warn('[DIALOG_SAVE_FILE] Failed to persist grant:', err)
        }
        // Grant the path to every currently-open window too. Without this,
        // a panel transferred to a window that existed BEFORE the Save-As
        // would lose access (createWindow's grantsReady only runs at the
        // owning window's creation — older sibling windows never see the
        // newly approved path otherwise).
        for (const other of listWindows()) {
          if (other.id === win.id) continue
          try {
            await grantFileAccess(other.id, safePath)
            forwardFileGrant(safePath, other.id)
          } catch (err) {
            log.warn('[DIALOG_SAVE_FILE] Failed to grant to window %d: %s', other.id, err)
          }
        }
        return safePath
      } catch (err) {
        log.warn('[DIALOG_SAVE_FILE] Failed to grant file access:', err)
      }
    }
    return result.filePath
  })

  // Native unsaved-changes confirmation. Returns 'save' | 'discard' | 'cancel'.
  // `elsewhere`: the edits are another screen's (Always-On Server Fixes REQ-017,
  // GAP-039): Close Anyway ('discard') or Cancel, and Cancel is the default.
  ipcMain.handle(
    DIALOG_CONFIRM_UNSAVED,
    async (event, payload: { fileName?: string; fileCount?: number; multiple?: boolean; filePath?: string; elsewhere?: { screens?: unknown } }) => {
      const win = windowFromEvent(event)
      if (payload?.elsewhere) return confirmUnsavedElsewhere(win, payload)
      const fileName = payload?.fileName
      const message = fileName != null
        ? t('main:dialogs.unsaved.message', { fileName })
        : payload?.fileCount != null
          ? t('main:dialogs.unsaved.messageFileCount', { count: payload.fileCount })
        : payload?.multiple
          ? t('main:dialogs.unsaved.messageTheseFiles')
          : t('main:dialogs.unsaved.messageThisFile')
      // For a single dirty file, show the on-disk location so the user knows
      // exactly which file the "Save" button is going to overwrite. Untitled
      // buffers (no filePath) fall back to a hint that a Save-As picker will
      // appear after confirming.
      const detail = payload?.multiple
        ? t('main:dialogs.unsaved.detail')
        : payload?.filePath
          ? t('main:dialogs.unsaved.detailPath', { filePath: payload.filePath })
          : t('main:dialogs.unsaved.detailUntitled')
      const result = await dialog.showMessageBox(win!, {
        type: 'warning',
        message,
        detail,
        buttons: [t('main:dialogs.unsaved.buttons.save'), t('main:dialogs.unsaved.buttons.dontSave'), t('main:dialogs.unsaved.buttons.cancel')],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      return result.response === 0 ? 'save' : result.response === 1 ? 'discard' : 'cancel'
    },
  )

  // Confirm closing a terminal that's running a foreground process (dev server,
  // editor, agent, …). Returns 'close' | 'cancel'.
  ipcMain.handle(
    DIALOG_CONFIRM_CLOSE_TERMINAL,
    async (event, payload: { count?: number; processName?: string | null }) => {
      const win = windowFromEvent(event)
      const count = payload?.count ?? 1
      const name = payload?.processName?.trim()
      // Anything that is not "more than one" reads as a single terminal.
      const plural = count > 1 ? count : 1
      const message =
        plural === 1 && name
          ? t('main:dialogs.closeTerminal.messageNamed', { name })
          : t('main:dialogs.closeTerminal.message', { count: plural })
      const detail = t('main:dialogs.closeTerminal.detail', { count: plural })
      const result = await dialog.showMessageBox(win!, {
        type: 'warning',
        message,
        detail,
        buttons: [t('main:dialogs.closeTerminal.buttons.close'), t('main:dialogs.closeTerminal.buttons.cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      return result.response === 0 ? 'close' : 'cancel'
    },
  )

  // Confirm close of a canvas panel. When the workspace has other canvases and
  // the closing canvas contains panels, the user is offered three choices:
  // move the panels to another canvas, delete them, or cancel. When it's the
  // last canvas (or empty) a simple close/cancel prompt is shown.
  ipcMain.handle(DIALOG_CONFIRM_CLOSE_CANVAS, async (event, payload: { panelCount: number; isLast: boolean }) => {
    const win = windowFromEvent(event)
    const { panelCount, isLast } = payload ?? { panelCount: 0, isLast: true }

    // Simple close prompt: last canvas, or an empty canvas on a multi-canvas workspace.
    if (isLast || panelCount === 0) {
      const result = await dialog.showMessageBox(win!, {
        type: 'warning',
        message: t('main:dialogs.closeCanvas.message'),
        detail: panelCount > 0
          ? t('main:dialogs.closeCanvas.detailPanels', { count: panelCount })
          : isLast
            ? t('main:dialogs.closeCanvas.detailLast')
            : t('main:dialogs.closeCanvas.detailEmpty'),
        buttons: [t('main:dialogs.closeCanvas.buttons.close'), t('main:dialogs.closeCanvas.buttons.cancel')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      return result.response === 0 ? 'close' : 'cancel'
    }

    // Multi-canvas workspace with contained panels: offer move / delete / cancel.
    const result = await dialog.showMessageBox(win!, {
      type: 'warning',
      message: t('main:dialogs.closeCanvas.message'),
      detail: t('main:dialogs.closeCanvas.detailMove', { count: panelCount }),
      buttons: [t('main:dialogs.closeCanvas.buttons.move'), t('main:dialogs.closeCanvas.buttons.deleteAll'), t('main:dialogs.closeCanvas.buttons.cancel')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    return result.response === 0 ? 'move' : result.response === 1 ? 'delete' : 'cancel'
  })

  // Ask whether to copy or move external files/folders dropped onto the file
  // explorer into a workspace directory.
  ipcMain.handle(DIALOG_CONFIRM_IMPORT, async (event, payload: { count: number; destName: string }) => {
    const win = windowFromEvent(event)
    const count = payload?.count ?? 0
    const destName = payload?.destName
    const result = await dialog.showMessageBox(win!, {
      type: 'question',
      message: destName != null
        ? t('main:dialogs.import.message', { count, destName })
        : t('main:dialogs.import.messageThisFolder', { count }),
      detail: t('main:dialogs.import.detail'),
      buttons: [t('main:dialogs.import.buttons.copy'), t('main:dialogs.import.buttons.move'), t('main:dialogs.import.buttons.cancel')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    return result.response === 0 ? 'copy' : result.response === 1 ? 'move' : 'cancel'
  })

  // Confirm reloading the canvas after the workspace.json file changed on disk
  // (edited externally while Cate was running).
  ipcMain.handle(DIALOG_CONFIRM_RELOAD_WORKSPACE, async (event, payload: { name?: string }) => {
    const win = windowFromEvent(event)
    const name = payload?.name?.trim()
    const result = await dialog.showMessageBox(win!, {
      type: 'question',
      message: t('main:dialogs.reloadWorkspace.message'),
      detail: name ? t('main:dialogs.reloadWorkspace.detailNamed', { name }) : t('main:dialogs.reloadWorkspace.detail'),
      buttons: [t('main:dialogs.reloadWorkspace.buttons.reload'), t('main:dialogs.reloadWorkspace.buttons.keepCurrent')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 ? 'reload' : 'cancel'
  })

  // Confirm discarding an agent job. Discarding tears down the job's worktree
  // and closes any terminals it opened, so the detail spells out the
  // consequences based on what the job actually has. Returns 'discard' | 'cancel'.
  ipcMain.handle(DIALOG_CONFIRM_DISCARD_JOB, async (event, payload: { hasWorktree?: boolean; terminalCount?: number }) => {
    const win = windowFromEvent(event)
    const hasWorktree = payload?.hasWorktree ?? false
    const terminalCount = payload?.terminalCount ?? 0
    const detail = hasWorktree || terminalCount > 0
      ? terminalCount > 0
        ? t('main:dialogs.discardJob.detailWorktreeTerminals')
        : t('main:dialogs.discardJob.detailWorktree')
      : t('main:dialogs.discardJob.detailRemove')
    const result = await dialog.showMessageBox(win!, {
      type: 'warning',
      message: t('main:dialogs.discardJob.message'),
      detail,
      buttons: [t('main:dialogs.discardJob.buttons.discard'), t('main:dialogs.discardJob.buttons.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 ? 'discard' : 'cancel'
  })

  // Confirm switching an agent panel to another worktree. The panel's cwd is
  // fixed at spawn, so switching disposes every open chat and reopens a single
  // fresh one in the new checkout. Returns 'switch' | 'cancel'.
  ipcMain.handle(DIALOG_CONFIRM_SWITCH_AGENT_WORKTREE, async (event, payload: { chatCount?: number; hasMessages?: boolean; worktreeName?: string }) => {
    const win = windowFromEvent(event)
    const chatCount = payload?.chatCount ?? 1
    const name = payload?.worktreeName?.trim()
    // Anything that is not "more than one" reads as a single chat.
    const detail = t('main:dialogs.switchAgentWorktree.detail', { count: chatCount > 1 ? chatCount : 1 })
    const result = await dialog.showMessageBox(win!, {
      type: 'warning',
      message: name ? t('main:dialogs.switchAgentWorktree.messageNamed', { name }) : t('main:dialogs.switchAgentWorktree.message'),
      detail,
      buttons: [t('main:dialogs.switchAgentWorktree.buttons.switch'), t('main:dialogs.switchAgentWorktree.buttons.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 ? 'switch' : 'cancel'
  })

  // Ask where to open a Cmd/Ctrl+clicked terminal link the first time (while the
  // terminalLinkOpenTarget setting is 'ask'). The chosen target is remembered by
  // the renderer and can be changed later in Settings → Browser.
  ipcMain.handle(DIALOG_TERMINAL_LINK_OPEN, async (event, payload: { url: string }) => {
    const win = windowFromEvent(event)
    const url = payload?.url ?? ''
    const result = await dialog.showMessageBox(win!, {
      type: 'question',
      message: t('main:dialogs.terminalLink.message'),
      detail: t('main:dialogs.terminalLink.detail', { url }),
      buttons: [t('main:dialogs.terminalLink.buttons.onCanvas'), t('main:dialogs.terminalLink.buttons.systemBrowser'), t('main:dialogs.terminalLink.buttons.cancel')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    return result.response === 0 ? 'canvas' : result.response === 1 ? 'external' : 'cancel'
  })
}

/** A path macOS handed this app (dock drop, Open With, `open -a`) is a folder on
 *  this computer. Here with the folder picker's reads: a path the user chose
 *  through the system is this computer's by nature, not workspace data. */
export async function isFolderTheSystemGave(filePath: string): Promise<boolean> {
  return (await fs.promises.stat(filePath)).isDirectory()
}

