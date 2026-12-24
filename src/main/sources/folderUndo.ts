import { lstatSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { canWrite, fingerprintOf, readOnce, SourceError } from './fileSafety'
import { readMetadata, syncPath, type FileMetadata } from './fileMetadata'
import { discardSourceCopy, placeNew, swapper, tempBeside } from './safeWrite'
import { restoreTrash, returnToTrash } from './engines/markdownFolder/trash'

export const ABSENT = 'absent'

export function childState(path: string) {
  let info
  try { info = lstatSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { fp: ABSENT, bytes: null }
    throw error
  }
  if (!info.isFile()) throw new SourceError('changed-since', { key: 'sources:folderUndo.notRegular', params: { file: basename(path) } })
  return readOnce(path)
}

function requireState(path: string, expected: string) {
  if (childState(path).fp !== expected) throw new SourceError('changed-since', { key: 'sources:folderUndo.changedAfterWrite', params: { file: basename(path) } })
}

function remove(path: string, expected: string) {
  requireState(path, expected)
  canWrite(path)
  rmSync(path)
  syncPath(dirname(path))
}

/** Rebuilds a file removed outside the Trash, with the metadata captured at its removal. */
function create(path: string, bytes: Buffer, metadata?: FileMetadata) {
  requireState(path, ABSENT)
  const tmp = tempBeside(path)
  try {
    writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
    try { placeNew(tmp, path, metadata) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new SourceError('changed-since', { key: 'sources:folderUndo.createdByOther', params: { file: basename(path) } })
      throw error
    }
  } finally { discardSourceCopy(tmp) }
}

/** Prepared together with other files so a missing preimage refuses the whole undo. */
export function prepareChildUndo(path: string, current: ReturnType<typeof childState>, original: Buffer | null, receipt?: string, metadata?: FileMetadata) {
  const unchanged = () => { requireState(path, current.fp) }
  if (original === null) {
    return { discard() {}, commit() {
      unchanged()
      if (current.bytes === null) return {restore: unchanged}
      const bytes = current.bytes, kept = readMetadata(path)
      remove(path, current.fp)
      return {restore: () => create(path, bytes, kept)}
    } }
  }
  const originalHash = fingerprintOf(original)
  if (current.bytes === null) {
    return { discard() {}, commit() {
      unchanged()
      if (receipt) restoreTrash(receipt, path, originalHash)
      else create(path, original, metadata)
      return { restore: () => { if (receipt) returnToTrash(receipt, path, originalHash); else remove(path, originalHash) } }
    } }
  }
  canWrite(path)
  const tmp = tempBeside(path)
  const swap = swapper(path, tmp, current.fp, original)
  try { writeFileSync(tmp, original, {flag:'wx', mode:0o600}) } catch (error) { swap.discard(); throw error }
  return swap
}
