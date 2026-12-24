import { link, mkdir, rename, rm, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Runtime } from '../runtime/types'
import { ensureChildDirectory, writeAtomically } from './journalFiles'

export type ArchiveReason = 'attached-chat-closed' | 'stale-attached-chat' | 'session-deleted'
/** Why a copy before a deletion failed (REQ-025 AC5): it took longer than 30 s, the transcript
 *  couldn't be read, the journal's disk is full, or writing the copy failed otherwise. */
export type ArchiveFailReason = 'timeout' | 'read-failed' | 'no-space' | 'copy-failed'

export interface TranscriptArchiveRequest {
  original: string
  reason: ArchiveReason
  runtime: Runtime
  hostPath: string
  directory?: boolean
  sidecarSuffix?: string
}

export function archiveResult(
  request: TranscriptArchiveRequest,
  result?: { archive: string; bytes: number; session?: string },
  failReason?: ArchiveFailReason
) {
  return {
    original: request.original, reason: request.reason,
    archive: result?.archive ?? null, bytes: result?.bytes ?? 0,
    copied: result !== undefined, ...(failReason && { failReason })
  }
}

/** A transcript (or a file of its folder) that the runtime couldn't read. */
class TranscriptReadError extends Error {
  constructor(cause: unknown) {
    super('transcript-read-failed', { cause })
  }
}

/** The failure reason a failed copy is recorded with. */
export function archiveFailReason(error: unknown): ArchiveFailReason {
  if (error instanceof TranscriptReadError) return 'read-failed'
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'no-space' : 'copy-failed'
}

const safeName = (name: string) => name !== '.' && name !== '..' && name.length > 0 && !/[/\\\0]/.test(name)
const taken = (error: unknown) => ['EEXIST', 'ENOTEMPTY'].includes(String((error as NodeJS.ErrnoException).code))

/** The n-th name for a copy whose name is already used that day: `chat-2`, `session-2.jsonl`. */
function nthName(name: string, n: number, directory: boolean): string {
  if (n === 1) return name
  const dot = directory ? -1 : name.indexOf('.')
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`
}

/** Moves the finished copy into the day folder under the first free name, never over an
 *  earlier copy (the same chat or session archived twice in a day, REQ-025 AC1). */
async function placeCopy(dayFolder: string, name: string, directory: boolean, place: (target: string) => Promise<void>): Promise<string> {
  for (let n = 1; n <= 1000; n++) {
    const chosen = nthName(name, n, directory)
    try {
      await place(path.join(dayFolder, chosen))
      return chosen
    } catch (error) {
      if (!taken(error)) throw error
    }
  }
  throw Object.assign(new Error('archive-name-taken'), { code: 'EEXIST' })
}

export async function copyTranscriptToArchive(root: string, day: string, request: TranscriptArchiveRequest, signal: AbortSignal) {
  const dayFolder = await ensureChildDirectory(path.join(root, 'archive'), day)
  const host = path.posix
  const directory = request.directory ?? request.reason !== 'session-deleted'
  const name = host.basename(request.hostPath.replaceAll('\\', '/'))
  if (!safeName(name)) throw new Error('archive-name')
  const temporary = path.join(dayFolder, '.' + randomUUID())
  await mkdir(temporary, { mode: 0o700 })
  let bytes = 0
  let session: string | undefined

  async function read(original: string): Promise<string> {
    try {
      return await request.runtime.file.readFile(original)
    } catch (error) {
      throw new TranscriptReadError(error)
    }
  }

  async function copy(original: string, dest: string): Promise<void> {
    signal.throwIfAborted()
    const text = await read(original)
    signal.throwIfAborted()
    await writeAtomically(dest, text)
    bytes += Buffer.byteLength(text)
    if (!session && original.endsWith('.jsonl')) {
      try {
        const header = JSON.parse(text.slice(0, text.indexOf('\n')))
        if (header.type === 'session' && typeof header.id === 'string') session = 'ses_' + header.id
      } catch { /* A partial transcript remains a byte-for-byte archive. */ }
    }
  }

  async function copyDirectory(original: string, dest: string): Promise<void> {
    signal.throwIfAborted()
    let entries
    try { entries = await request.runtime.file.readDir(original) }
    catch (error) { throw new TranscriptReadError(error) }
    // A folder's own files go before its subfolders, so the event names the chat's
    // session rather than a branch's, whatever order the runtime lists them in.
    const ordered = [...entries].sort((a, b) => Number(a.isDirectory) - Number(b.isDirectory))
    for (const entry of ordered) {
      if (!safeName(entry.name)) continue
      const next = original.replace(/[\\/]$/, '') + '/' + entry.name
      if (entry.isDirectory) {
        const subfolder = await ensureChildDirectory(dest, entry.name)
        await copyDirectory(next, subfolder)
      } else {
        await copy(next, path.join(dest, entry.name))
      }
    }
  }

  try {
    let placed: string
    if (directory) {
      await copyDirectory(request.hostPath, temporary)
      signal.throwIfAborted()
      // Renaming a folder onto a used, non-empty name fails, so an earlier copy is kept.
      placed = await placeCopy(dayFolder, name, true, target => rename(temporary, target))
    } else {
      await copy(request.hostPath, path.join(temporary, name))
      const suffix = request.sidecarSuffix
      let sidecar = false
      if (suffix) {
        try {
          await copy(request.hostPath + suffix, path.join(temporary, name + suffix))
          sidecar = true
        } catch (error) {
          if (!/ENOENT|no such file|not found/i.test(String(error) + String((error as Error).cause))) throw error
        }
      }
      signal.throwIfAborted()
      // A hard link fails when the name is used, so a session and its sidecar keep one name
      // together and never replace an earlier copy.
      placed = await placeCopy(dayFolder, name, false, async target => {
        await link(path.join(temporary, name), target)
        if (!sidecar) return
        try {
          await link(path.join(temporary, name + suffix), target + suffix)
        } catch (error) {
          await unlink(target).catch(() => {})
          throw error
        }
      })
    }
    return { archive: `archive/${day}/${placed}`, bytes, session }
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {})
  }
}
