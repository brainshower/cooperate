import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SourceError, sourceText } from './fileSafety'
import { displaying, forDisplay, readNoted, trustedFingerprint } from './parsedSources'

export interface FolderMember {
  name: string
  path: string
  bytes?: Buffer
  fp: string
  issue?: string
}
const members = (path: string) => readdirSync(path, { withFileTypes: true }).sort((a, b) =>
  a.name < b.name ? -1 : 1,
).filter(entry => /\.md$/i.test(entry.name) && !entry.isDirectory())
const folderFingerprint = (files: Pick<FolderMember, 'name' | 'fp'>[]) => {
  const hash = createHash('sha256')
  for (const child of files) hash.update(child.name).update('\0').update(child.fp).update('\0')
  return hash.digest('hex')
}

/** The folder's fingerprint, as readMarkdownFolder gives it, for a read that is only shown: a page
 *  whose signature is unchanged since it was last read in full isn't read again (parsedSources.ts),
 *  so only changed pages are. Undefined outside a display read, or when a page isn't a plain file. */
export function trustedFolderFingerprint(folder: string): string | undefined {
  if (!displaying()) return
  try {
    const path = realpathSync(folder)
    const files: Pick<FolderMember, 'name' | 'fp'>[] = []
    for (const entry of members(path)) {
      const child = join(path, entry.name)
      if (!entry.isFile()) return
      let fp = trustedFingerprint(child)
      if (!fp) {
        const seen = readNoted(child)
        if (seen.path !== child) return
        fp = seen.fp
      }
      files.push({ name: entry.name, fp })
    }
    return folderFingerprint(files)
  } catch { return }
}

/** observeSourcePath for the watcher: a file is always read and hashed, but a folder's pages that
 *  haven't changed since they were last read in full aren't read again. */
export function observeShownSource(path: string) {
  const info = statSync(path, { bigint: true })
  if (!info.isDirectory()) return readNoted(path)
  const fp = forDisplay(() => trustedFolderFingerprint(path))
  return fp ? { path: realpathSync(path), fp, fileId: { device: String(info.dev), inode: String(info.ino) } } : readMarkdownFolder(path)
}

export function readMarkdownFolder(folder: string) {
  const path = realpathSync(folder),
    st = statSync(path, { bigint: true })
  if (!st.isDirectory()) throw new SourceError('contract', { key: 'sources:formats.chooseFolder' })
  const files: FolderMember[] = []
  for (const entry of members(path)) {
    const child = join(path, entry.name),
      base = { name: entry.name, path: child }
    if (!entry.isFile()) {
      const info = lstatSync(child, { bigint: true })
      files.push({
        ...base,
        fp: 'link:' + info.ino + ':' + info.ctimeNs,
        issue: sourceText({ key: 'sources:folder.linkEntry' }),
      })
      continue
    }
    try {
      const seen = readNoted(child)
      if (seen.path !== child) throw new Error(sourceText({ key: 'sources:folder.becameLink' }))
      files.push({ ...base, fp: seen.fp, bytes: seen.bytes })
    } catch (error) {
      const info = lstatSync(child, { bigint: true })
      files.push({
        ...base,
        fp: 'unreadable:' + info.ino + ':' + info.ctimeNs,
        issue: sourceText({ key: 'sources:folder.unreadable', params: { reason: String(error) } }),
      })
    }
  }
  return { path, fp: folderFingerprint(files), fileId: { device: String(st.dev), inode: String(st.ino) }, files }
}

export function observeSourcePath(path: string) {
  return statSync(path).isDirectory() ? readMarkdownFolder(path) : readNoted(path)
}
