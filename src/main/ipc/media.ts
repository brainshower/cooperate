// Video Support IPC: transcript search (REQ-016), the transcript picker
// (REQ-015) and saving captured frames (REQ-023).
import nodePath from 'node:path'
import { dialog, ipcMain } from 'electron'
import { DIALOG_OPEN_TRANSCRIPT, MEDIA_SAVE_FRAME, MEDIA_SHOW_AT, MEDIA_TRANSCRIPT_CHOICE_CHANGED, MEDIA_TRANSCRIPT_CHOICE_SET, MEDIA_TRANSCRIPT_CHOICES_GET, MEDIA_TRANSCRIPT_SEARCH } from '../../shared/ipc-channels'
import { formatLocator, parseLocator } from '../../shared/runtimeLocator'
import { resolveLocator } from '../runtime/runtimeManager'
import { getWorkspaceInfo } from '../workspaceManager'
import { t } from '../../shared/i18n'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { TRANSCRIPT_EXTENSIONS } from '../../shared/media/transcript'
import { broadcastToAll, windowFromEvent } from '../windowRegistry'
import type { Cue } from '../../shared/media/transcript'
import { TranscriptSearchCache, type TranscriptHit } from '../media/transcriptSearch'

const transcriptSearch = new TranscriptSearchCache()

/** Coerce the renderer's request; anything malformed searches nothing. */
export function searchTranscript(raw: unknown): TranscriptHit[] {
  const r = (raw ?? {}) as Record<string, unknown>
  if (typeof r.path !== 'string' || !r.path || typeof r.query !== 'string' || !Array.isArray(r.cues)) return []
  const cues = (r.cues as unknown[]).filter((c): c is Cue => !!c && typeof c === 'object'
    && typeof (c as Cue).start === 'number' && typeof (c as Cue).text === 'string' && typeof (c as Cue).index === 'number')
  return transcriptSearch.search({
    path: r.path,
    mtimeMs: typeof r.mtimeMs === 'number' ? r.mtimeMs : 0,
    size: typeof r.size === 'number' ? r.size : cues.length,
    cues,
    query: r.query,
    ...(typeof r.speaker === 'string' ? { speaker: r.speaker } : {}),
    ...(typeof r.limit === 'number' ? { limit: r.limit } : {}),
    ...(typeof r.duration === 'number' ? { duration: r.duration } : {}),
  })
}

/** The picker's options: transcript extensions only, opening in `startIn`
 *  when it is a local folder (REQ-015 AC4, Build Spec C-10). */
export function transcriptDialogOptions(startIn: unknown): Electron.OpenDialogOptions {
  return {
    title: t('main:dialogs.openTranscript.title'),
    properties: ['openFile'],
    ...(typeof startIn === 'string' && startIn && isLocalLocator(startIn) ? { defaultPath: startIn } : {}),
    filters: [{ name: t('main:dialogs.openTranscript.filterTranscripts'), extensions: TRANSCRIPT_EXTENSIONS.map(ext => ext.slice(1)) }],
  }
}

/** The file operations a frame save needs, on the workspace's runtime. */
export interface FrameFiles {
  exists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  writeBinary(path: string, data: Buffer): Promise<string>
}

export type SaveFrameResult = { path: string } | { error: 'outside-workspace' | 'bad-name' | 'write-failed' }

const MAX_NUMBERED = 999

/** Whether `child` is `root` or inside it (both plain paths on one runtime). */
function insideRoot(root: string, child: string): boolean {
  const relative = nodePath.relative(root, child)
  return relative === '' || (!relative.startsWith('..') && !nodePath.isAbsolute(relative))
}

/**
 * Save one PNG as `<dir>/<baseName>`, creating `dir` if needed. An existing
 * file is never replaced: ` 2`, ` 3`, … go before `.png` (INV-03). `dir` must
 * be inside the workspace root.
 */
/** One save at a time per folder, so two saves of the same name at once can't
 *  both pick the same free name (INV-03). */
const folderQueues = new Map<string, Promise<unknown>>()

export function saveFrameFile(files: FrameFiles, root: string, dir: string, baseName: string, data: Buffer): Promise<SaveFrameResult> {
  const key = nodePath.resolve(dir)
  const previous = folderQueues.get(key) ?? Promise.resolve()
  const next = previous.then(() => saveFrameFileNow(files, root, dir, baseName, data))
  const settled = next.catch(() => undefined)
  folderQueues.set(key, settled)
  void settled.then(() => { if (folderQueues.get(key) === settled) folderQueues.delete(key) })
  return next
}

async function saveFrameFileNow(files: FrameFiles, root: string, dir: string, baseName: string, data: Buffer): Promise<SaveFrameResult> {
  if (!insideRoot(root, dir)) return { error: 'outside-workspace' }
  if (!baseName || /[\\/]/.test(baseName) || !/\.png$/i.test(baseName) || baseName.startsWith('.')) return { error: 'bad-name' }
  const stem = baseName.slice(0, -4)
  try {
    await files.mkdir(dir)
    let candidate = nodePath.join(dir, baseName)
    for (let n = 2; await files.exists(candidate); n++) {
      if (n > MAX_NUMBERED) return { error: 'write-failed' }
      candidate = nodePath.join(dir, `${stem} ${n}.png`)
    }
    return { path: await files.writeBinary(candidate, data) }
  } catch {
    return { error: 'write-failed' }
  }
}

/** Transcript choices per workspace (REQ-015 AC1–2): one map every window shares.
 *  Windows tell main each change; main tells every window, so the main window
 *  (which saves workspace.json) always has all of them. */
const transcriptChoices = new Map<string, Record<string, string>>()

export function setTranscriptChoice(workspaceId: string, mediaPath: string, transcriptPath: string | null): boolean {
  const current = transcriptChoices.get(workspaceId) ?? {}
  if ((current[mediaPath] ?? null) === transcriptPath) return false
  const next = { ...current }
  if (transcriptPath) next[mediaPath] = transcriptPath
  else delete next[mediaPath]
  transcriptChoices.set(workspaceId, next)
  return true
}

export function transcriptChoicesOf(workspaceId: string): Record<string, string> {
  return { ...(transcriptChoices.get(workspaceId) ?? {}) }
}

export function registerMediaHandlers(): void {
  ipcMain.handle(MEDIA_TRANSCRIPT_CHOICE_SET, (_event, workspaceId: unknown, mediaPath: unknown, transcriptPath: unknown) => {
    if (typeof workspaceId !== 'string' || typeof mediaPath !== 'string' || (transcriptPath !== null && typeof transcriptPath !== 'string')) return
    if (setTranscriptChoice(workspaceId, mediaPath, transcriptPath)) broadcastToAll(MEDIA_TRANSCRIPT_CHOICE_CHANGED, { workspaceId, mediaPath, transcriptPath })
  })
  ipcMain.handle(MEDIA_TRANSCRIPT_CHOICES_GET, (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? transcriptChoicesOf(workspaceId) : {})
  ipcMain.handle(MEDIA_SAVE_FRAME, async (event, workspaceId: unknown, dirPath: unknown, baseName: unknown, png: unknown) => {
    if (typeof workspaceId !== 'string' || typeof dirPath !== 'string' || typeof baseName !== 'string' || !(png instanceof Uint8Array)) return { error: 'bad-name' }
    const root = getWorkspaceInfo(workspaceId)?.rootPath
    if (!root) return { error: 'outside-workspace' }
    const rootLocator = parseLocator(root)
    const dirLocator = parseLocator(dirPath)
    if (rootLocator.runtimeId !== dirLocator.runtimeId) return { error: 'outside-workspace' }
    const win = windowFromEvent(event)
    const { runtime, runtimeId } = resolveLocator(dirPath)
    const access = { ownerWindowId: win?.id, scopeId: workspaceId }
    const files: FrameFiles = {
      exists: path => runtime.file.stat(path, access).then(() => true, () => false),
      mkdir: path => runtime.file.mkdir(path, access),
      writeBinary: (path, data) => runtime.file.writeBinary(path, data, access),
    }
    const result = await saveFrameFile(files, rootLocator.path, dirLocator.path, baseName, Buffer.from(png))
    return 'path' in result ? { path: formatLocator({ runtimeId, path: result.path }) } : result
  })

  ipcMain.handle(MEDIA_TRANSCRIPT_SEARCH, (_event, request: unknown) => searchTranscript(request))
  // The user's own click (a frames row's subject): the shared show action, so a
  // player open in another window is used there (REQ-025 AC1, REQ-030).
  ipcMain.handle(MEDIA_SHOW_AT, async (_event, workspaceId: unknown, filePath: unknown, at: unknown) => {
    if (typeof workspaceId !== 'string' || typeof filePath !== 'string' || typeof at !== 'number') return { ok: false, code: 'bad-args' }
    if (!getWorkspaceInfo(workspaceId)) return { ok: false, code: 'outside-workspace' }
    const { dispatchCateInvoke } = await import('../extensions/extensionHostHandlers')
    const { GRANTED_SCOPES } = await import('../extensions/workspaceHostApi')
    return dispatchCateInvoke({
      extensionId: 'terminal', workspaceId, panelId: undefined, caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
      forward: async () => ({ error: 'no-host-window' }),
    }, 'cate.show', { kind: 'file', id: filePath, at })
  })
  // Returns the picked absolute path; the renderer checks it is inside the
  // workspace and parses before it becomes the choice.
  ipcMain.handle(DIALOG_OPEN_TRANSCRIPT, async (event, _workspaceId: unknown, startIn: unknown) => {
    const win = windowFromEvent(event)
    const options = transcriptDialogOptions(startIn)
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })
}
