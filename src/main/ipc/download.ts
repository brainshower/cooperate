// =============================================================================
// Download… (Remote Works Like Local REQ-041; Spec §7.7; Build Spec C-52): saves a
// file of a workspace on another computer (a server's) to this computer.
//
// The person picks where in this computer's save dialog, opened in its Downloads
// folder with the file's name. The file is read from its computer in ranges of up
// to 4 MiB (`file.readRange`, never one frame: no size limit) into a temporary file
// beside the destination, which is renamed into place once whole. Cancel, a
// failure, or the server not answering a range in time deletes the temporary file:
// no partial file is left (AC4, AC6).
//
// The asking window is told only what it shows (AC3): `progress` once the download
// has taken ~2 s (the "Downloading {file}…" notice with Cancel), then `done` (only
// after a `progress`), `failed` (always), or nothing more after a Cancel.
//
// The save dialog and the destination are this computer's by nature: the file is
// read through its own computer's runtime, never from this computer's disk.
// =============================================================================

import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { FILE_DOWNLOAD, FILE_DOWNLOAD_CANCEL, FILE_DOWNLOAD_STATE } from '../../shared/ipc-channels'
import type { FileDownloadResult, FileDownloadState } from '../../shared/types'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import { isRemoteRuntimeConnection, runtimeServerName } from '../../shared/runtimeConnection'
import { t } from '../../shared/i18n'
import { resolveLocator } from '../runtime/runtimeManager'
import { getWorkspaceInfo } from '../workspaceManager'
import { windowFromEvent } from '../windowRegistry'
import log from '../logger'

/** The largest range read at once (Spec §7.7: up to 4 MiB). */
export const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024
/** How long a download runs before the window shows it (AC3, Matt 2026-12-14). */
export const DOWNLOAD_NOTICE_AFTER_MS = 2_000
/** How long one range may take before the file's computer counts as not answering (AC6). */
export const DOWNLOAD_RANGE_MS = 20_000

export type ReadRange = (offset: number, length: number) => Promise<{ data: Buffer; size: number }>

export interface DownloadRun {
  read: ReadRange
  destination: string
  signal: AbortSignal
  /** Told `progress` once the run has taken `noticeAfterMs`; then `done` (only after a `progress`) or `failed`. */
  notify(state: 'progress' | 'done' | 'failed', cause?: 'source' | 'here'): void
  chunkBytes?: number
  noticeAfterMs?: number
  rangeMs?: number
}

class DownloadCancelled extends Error {
  constructor() { super('cancelled') }
}

function withinRangeTime<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('not-answering')), ms)
    onAbort = () => reject(new DownloadCancelled())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([work, stop]).finally(() => {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

/**
 * Reads the whole file range by range into a temporary file beside `destination`, then renames it
 * there. Resolves 'done' or 'cancelled'; throws on a failure. Either way but 'done', no file is left.
 */
export async function runDownload(run: DownloadRun): Promise<'done' | 'cancelled'> {
  const { read, destination, signal, notify } = run
  const chunk = run.chunkBytes ?? DOWNLOAD_CHUNK_BYTES
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID().slice(0, 8)}.download`)
  let handle: FileHandle
  try {
    handle = await fs.open(temporary, 'wx')
  } catch (error) {
    notify('failed', 'here')
    throw error
  }
  let shown = false
  const showTimer = setTimeout(() => { shown = true; notify('progress') }, run.noticeAfterMs ?? DOWNLOAD_NOTICE_AFTER_MS)
  let closed = false
  /** The failure was the file's computer's (no answer, a refused read), not this computer's disk. */
  let sourceFailed = false
  try {
    let offset = 0
    let size = Infinity
    while (offset < size) {
      if (signal.aborted) throw new DownloadCancelled()
      let part: { data: Buffer; size: number }
      try {
        part = await withinRangeTime(read(offset, chunk), run.rangeMs ?? DOWNLOAD_RANGE_MS, signal)
      } catch (error) {
        if (!(error instanceof DownloadCancelled)) sourceFailed = true
        throw error
      }
      size = part.size
      if (part.data.length === 0 && offset < size) throw new Error('short-read')
      await handle.write(part.data, 0, part.data.length, offset)
      offset += part.data.length
    }
    if (signal.aborted) throw new DownloadCancelled()
    await handle.close()
    closed = true
    await fs.rename(temporary, destination)
    clearTimeout(showTimer)
    if (shown) notify('done')
    return 'done'
  } catch (error) {
    clearTimeout(showTimer)
    if (!closed) await handle.close().catch(() => {})
    await fs.rm(temporary, { force: true }).catch(() => {})
    if (error instanceof DownloadCancelled) return 'cancelled'
    notify('failed', sourceFailed ? 'source' : 'here')
    throw error
  }
}

const running = new Map<string, AbortController>()

/** The file name a locator's path ends in (either separator). */
function fileNameOf(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? 'download'
}

/** The server the file is on, as the marks name it ('' when unknown). */
function serverOf(workspaceId: string | undefined): string {
  const connection = workspaceId ? getWorkspaceInfo(workspaceId)?.connection : undefined
  return connection && isRemoteRuntimeConnection(connection) ? runtimeServerName(connection) : ''
}

/** Download… of the file at `locator` (a file of a workspace on another computer). */
export async function downloadFile(locator: string, workspaceId: string | undefined, owner: BrowserWindow | null): Promise<FileDownloadResult> {
  // A file of this computer is already here (AC7): nothing to download.
  if (typeof locator !== 'string' || !locator || isLocalLocator(locator)) return { ok: false, reason: 'local' }
  const name = fileNameOf(parseLocator(locator).path)
  const options = { title: t('main:dialogs.download.title'), defaultPath: path.join(app.getPath('downloads'), name) }
  const chosen = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
  if (chosen.canceled || !chosen.filePath) return { ok: false, reason: 'canceled' }
  const id = randomUUID()
  const controller = new AbortController()
  running.set(id, controller)
  const server = serverOf(workspaceId)
  const tell = (phase: FileDownloadState['phase'], cause?: 'source' | 'here') => {
    if (owner && !owner.isDestroyed()) owner.webContents.send(FILE_DOWNLOAD_STATE, { id, phase, file: name, server, ...(cause ? { cause } : {}) } satisfies FileDownloadState)
  }
  try {
    let resolved: ReturnType<typeof resolveLocator>
    try {
      resolved = resolveLocator(locator)
    } catch (error) {
      tell('failed', 'source')
      throw error
    }
    const { runtime, path: filePath } = resolved
    const access = { scopeId: workspaceId, ...(owner ? { ownerWindowId: owner.id } : {}) }
    const outcome = await runDownload({
      read: (offset, length) => runtime.file.readRange(filePath, offset, length, access),
      destination: chosen.filePath,
      signal: controller.signal,
      notify: tell,
    })
    return outcome === 'done' ? { ok: true, path: chosen.filePath } : { ok: false, reason: 'canceled' }
  } catch (error) {
    log.warn('[download] %s did not download: %O', name, error)
    return { ok: false, reason: 'failed' }
  } finally {
    running.delete(id)
  }
}

export function registerDownloadHandlers(): void {
  ipcMain.handle(FILE_DOWNLOAD, (event, locator: unknown, workspaceId: unknown) =>
    downloadFile(String(locator ?? ''), typeof workspaceId === 'string' ? workspaceId : undefined, windowFromEvent(event) ?? null))
  ipcMain.handle(FILE_DOWNLOAD_CANCEL, (_event, id: unknown) => {
    if (typeof id === 'string') running.get(id)?.abort()
  })
}
