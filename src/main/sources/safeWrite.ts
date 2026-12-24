import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { chmodSync, closeSync, fstatSync, linkSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { canWrite, fingerprintOf, readOnce, SourceError, sourceText, target as existingTarget } from './fileSafety'
import { applyMetadata, flushFile, flushFolder, newFileMode, preserveMetadataAndFlush, syncPath, type FileMetadata } from './fileMetadata'
export { canWrite, readOnce, SourceError }

export function target(path: string) {
  try { return existingTarget(path) } catch (error) {
    if (error instanceof SourceError && error.code === 'no-file') return path
    throw error
  }
}

// Every path is generated here. The quit hook can discard only this process's unfinished copies;
// after a crash, `removeLeftoverCopies` finds them on disk by their name.
const pendingCopies = new Set<string>()
// Sources (resolved paths) a write worker is writing now: its copies are its own, so the
// leftover sweep passes them by. Once a worker stops, its copies are swept as leftovers.
const writtenElsewhere = new Map<string, number>()
export function writingElsewhere(source: string, writing: boolean) {
  const count = (writtenElsewhere.get(source) ?? 0) + (writing ? 1 : -1)
  if (count > 0) writtenElsewhere.set(source, count)
  else writtenElsewhere.delete(source)
}
export function discardSourceCopy(path: string): void {
  rmSync(path, { force: true })
  pendingCopies.delete(path)
}
export function discardUnfinishedSourceCopies(): void {
  for (const file of pendingCopies) discardSourceCopy(file)
}

/** The endings a copy may have: a plain copy, or one a reader needs to recognise by its extension. */
const COPY_ENDINGS = ['.tmp', '.tmp.xlsx', '.csv', '.tsv']
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const COPY_NAME = new RegExp(`^\\.(.+)\\.${UUID}(?:${COPY_ENDINGS.map(e => e.replace(/\./g, '\\.')).join('|')})$`)

function copyPath(path: string, ext: string): string {
  if (!COPY_ENDINGS.includes(ext)) throw new Error(sourceText({ key: 'sources:safeWrite.badEnding', params: { ending: ext } }))
  const file = target(path)
  return join(dirname(file), `.${basename(file)}.${randomUUID()}${ext}`)
}

/** Removes the copies an earlier run left beside a source when it stopped part way: for a file,
 *  the copies named from it; for a folder, the copies of any file in it. Only regular files with
 *  exactly this process's copy name are removed, never one this process is still using. */
export function removeLeftoverCopies(source: string): string[] {
  let folder: string, only: string | undefined
  try {
    const file = target(source)
    if (lstatSync(file).isDirectory()) folder = file
    else { folder = dirname(file); only = basename(file) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    folder = dirname(source); only = basename(source)
  }
  if (writtenElsewhere.has(only === undefined ? folder : join(folder, only))) return []
  let names: string[]
  try { names = readdirSync(folder) } catch { return [] }
  const removed: string[] = []
  for (const name of names) {
    const match = COPY_NAME.exec(name)
    const path = join(folder, name)
    if (!match || (only !== undefined && match[1] !== only) || pendingCopies.has(path)) continue
    try { if (!lstatSync(path).isFile()) continue } catch { continue }
    rmSync(path, { force: true })
    removed.push(path)
  }
  if (removed.length) syncPath(folder)
  return removed
}

export function tempBeside(path: string, ext = '.tmp'): string {
  const copy = copyPath(path, ext)
  pendingCopies.add(copy)
  return copy
}

/** Register a checked copy for cleanup only after this process owns its file descriptor. */
export function writeSourceCopy(path: string, bytes: Buffer): string {
  const copy = copyPath(path, '.tmp')
  const fd = openSync(copy, 'wx', 0o600)
  pendingCopies.add(copy)
  try {
    try { writeFileSync(fd, bytes) } finally { closeSync(fd) }
  } catch (error) {
    discardSourceCopy(copy)
    throw error
  }
  return copy
}

/** Links a private copy into place as a new file. It gets the mode a file created normally in
 *  its folder gets, or, when a removed file is put back, the metadata captured at its removal. */
export function placeNew(tmp: string, path: string, metadata?: FileMetadata) {
  if (metadata) applyMetadata(tmp, metadata, path)
  else chmodSync(tmp, newFileMode())
  flushFile(tmp)
  // Holding the descriptor prevents the filesystem from reusing this inode if
  // another writer unlinks the new file before the durability check.
  const fd = openSync(tmp, 'r')
  try {
    const { dev, ino } = fstatSync(fd, { bigint: true })
    const expected = fingerprintOf(readFileSync(fd))
    linkSync(tmp, path)
    // The copy's own name goes at once, so the new file never keeps a second link. A crash
    // between these two steps leaves the copy's name, which the next start removes.
    discardSourceCopy(tmp)
    try { flushFolder(dirname(path)) } catch {
      // A simultaneous replacement or edit now belongs to the other writer.
      const current = readOnce(path)
      if (current.fp === expected && current.fileId.inode === String(ino) && current.fileId.device === String(dev)) {
        rmSync(path)
        flushFolder(dirname(path))
      }
      throw new SourceError('write-failed', { key: 'sources:safeWrite.newNotDurable', params: { file: basename(path) } })
    }
  } finally {
    closeSync(fd)
  }
}

export type BeforeSourceSwap = (path: string, before: { bytes: Buffer; fp: string }, after: string) => void

/** A directory connector reports each imminent atomic child change to the host journal. */
export type BeforeChildChange = (path: string, before: { bytes: Buffer; fp: string } | null, after: string | null, trashReceipt?: string) => void

/** The directory or source changed again before the interrupted swap could be put back. */
export class SourceRestoreError extends SourceError {}

/** The write worker stopped (or was stopped) before it said how a write ended: the change's
 *  journal shows what to put back. */
export class SourceWriteStopped extends SourceError {}

export function swapper(path: string, tmp: string, startedFrom: string, verified: Buffer) {
  const expectedCopy = fingerprintOf(verified)
  const file = existingTarget(path)
  function checkedRename(copy: string, expected: string) {
    try {
      canWrite(file)
      preserveMetadataAndFlush(file, copy)
      const previous = readOnce(file)
      if (previous.fp !== expected) throw new SourceError('changed-since', { key: 'sources:safeWrite.changedSinceRead', params: { file: basename(file) } })
      renameSync(copy, file)
      return previous
    } finally {
      discardSourceCopy(copy)
    }
  }
  function replace(copy: string, expected: string, after: string) {
    const previous = checkedRename(copy, expected)
    try { flushFolder(dirname(file)) } catch {
      // The rename succeeded but cannot be reported as durable. Restore its preimage
      // only while the destination still contains our own bytes.
      const back = tempBeside(file)
      try {
        writeFileSync(back, previous.bytes, { flag: 'wx', mode: 0o600 })
        checkedRename(back, after)
        flushFolder(dirname(file))
      } catch (error) {
        throw new SourceRestoreError('write-failed', { key: 'sources:safeWrite.notDurableNorRestored', params: { file: basename(file) } }, { cause: String(error) })
      } finally { discardSourceCopy(back) }
      throw new SourceError('write-failed', { key: 'sources:safeWrite.notDurableRestored', params: { file: basename(file) } })
    }
  }
  return {
    discard() { discardSourceCopy(tmp) },
    commit(beforeSwap?: BeforeSourceSwap) {
      const before = readOnce(file)
      if (readOnce(tmp).fp !== expectedCopy) {
        discardSourceCopy(tmp)
        throw new SourceError('check-failed', { key: 'sources:safeWrite.copyChanged' })
      }
      if (before.fp !== startedFrom) {
        discardSourceCopy(tmp)
        throw new SourceError('changed-since', { key: 'sources:safeWrite.changedSinceRead', params: { file: basename(file) } })
      }
      try {
        beforeSwap?.(file, before, expectedCopy)
      } catch (error) {
        discardSourceCopy(tmp)
        throw error
      }
      replace(tmp, startedFrom, expectedCopy)
      return {
        fp: expectedCopy,
        restore() {
          const back = tempBeside(file)
          try {
            writeFileSync(back, before.bytes, { flag: 'wx', mode: 0o600 })
            replace(back, expectedCopy, before.fp)
          } finally {
            discardSourceCopy(back)
          }
        },
      }
    },
  }
}
