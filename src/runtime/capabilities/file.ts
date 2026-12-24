import { englishT } from '../../shared/i18n'
// =============================================================================
// File capability — electron-free filesystem leaf operations over validated,
// runtime-absolute paths. This is the SINGLE SOURCE for the fs logic: the
// runtime capability assembly injects each workspace root’s exclusion list.
// Both local and remote operations route through that capability. No
// electron / settings / window imports here, so it bundles into the daemon.
// =============================================================================

import fs from 'fs/promises'
import { constants } from 'node:fs'
import path from 'path'
import { parse } from 'yaml'
import { AccessDeniedError } from '../../main/runtime/runtimeErrors'
import type { FileTreeNode, FileSearchResult, FileSearchOptions, FileStat, ItemModifiedTimeTarget } from '../../shared/types'

export async function readFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf-8')
}

export const EDITOR_MAX_BYTES = 10 * 1024 * 1024

/** Read a bounded snapshot, checking binary content before decoding it. */
export async function readEditorFile(filePath: string): Promise<string> {
  const handle = await fs.open(filePath, 'r')
  try {
    const sample = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(sample, 0, sample.length, 0)
    const head = sample.subarray(0, bytesRead)
    if (head.includes(0) || [...head].filter(b => b < 32 && ![9, 10, 12, 13].includes(b)).length > head.length * 0.1) {
      throw Object.assign(new Error(englishT('main:runtimeFile.binaryFile')), { code: 'CATE_BINARY_FILE' })
    }
    if ((await handle.stat()).size > EDITOR_MAX_BYTES) {
      throw Object.assign(new Error(englishT('main:runtimeFile.editorSizeLimit')), { code: 'CATE_FILE_TOO_LARGE' })
    }
    const buffer = Buffer.alloc(EDITOR_MAX_BYTES + 1)
    let total = 0
    while (total < buffer.length) {
      const result = await handle.read(buffer, total, buffer.length - total, total)
      if (!result.bytesRead) break
      total += result.bytesRead
    }
    if (total > EDITOR_MAX_BYTES) throw Object.assign(new Error(englishT('main:runtimeFile.editorSizeLimit')), { code: 'CATE_FILE_TOO_LARGE' })
    return buffer.toString('utf8', 0, total)
  } finally {
    await handle.close()
  }
}

export async function readBinary(filePath: string): Promise<Buffer> {
  return fs.readFile(filePath)
}

/** Largest span one `readRange` call returns (4 MiB). Media streaming asks for
 *  chunks of at most this size, so one call never holds a whole recording. */
export const READ_RANGE_MAX_BYTES = 4 * 1024 * 1024

function assertByteCount(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw Object.assign(new Error(englishT('main:runtimeFile.rangeNonnegative', { field: String(name) })), { code: 'CATE_BAD_RANGE' })
  }
}

/** Read `[offset, offset + length)` of a file without reading the rest of it.
 *  `length` is capped at READ_RANGE_MAX_BYTES; `size` is the file's total
 *  length, so callers can answer HTTP Range requests from one call. */
export async function readRange(filePath: string, offset: number, length: number): Promise<{ data: Buffer; size: number }> {
  assertByteCount('offset', offset)
  assertByteCount('length', length)
  const handle = await fs.open(filePath, 'r')
  try {
    const size = (await handle.stat()).size
    const span = Math.max(0, Math.min(length, READ_RANGE_MAX_BYTES, size - offset))
    const data = Buffer.alloc(span)
    let total = 0
    while (total < span) {
      const { bytesRead } = await handle.read(data, total, span - total, offset + total)
      if (!bytesRead) break
      total += bytesRead
    }
    return { data: total === span ? data : data.subarray(0, total), size }
  } finally {
    await handle.close()
  }
}

/** Refuse to write THROUGH a symlink: path validation realpaths the parent
 *  chain but the final segment may not exist yet, so an existing symlink
 *  basename would otherwise redirect the write outside the validated location.
 *  Mirrors statEntry/removeEntry, which likewise reject symlinks. */
async function assertNotSymlink(filePath: string): Promise<void> {
  const stat = await fs.lstat(filePath).catch(() => null) // missing target — fine
  if (stat?.isSymbolicLink()) {
    throw new AccessDeniedError({ key: 'workspace:files.errors.symlink', params: { path: filePath } })
  }
}

// ---------------------------------------------------------------------------
// Atomic writes — every write through the runtime is tmp+rename, so a crash
// mid-write can never leave a truncated file, on any host. This mirrors the
// main process's writeJsonAtomic (src/main/writeJsonAtomic.ts): per-write
// unique tmp in the same directory (rename is atomic on the same fs; unique so
// concurrent writes can't consume each other's tmp), win32 rename retry for
// the transient EPERM that MoveFileEx(REPLACE_EXISTING) hits when racing an
// antivirus/indexer handle. The target's existing mode is copied onto the tmp
// BEFORE the rename (a plain write preserves the inode's mode; a rename
// replaces the inode — without this an editor save would strip a script's
// executable bit).
// ---------------------------------------------------------------------------

let tmpSeq = 0
function uniqueTmpPath(filePath: string): string {
  tmpSeq = (tmpSeq + 1) & 0x7fffffff
  return `${filePath}.${process.pid}.${tmpSeq}.tmp`
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_MAX_RETRIES = 10
const RENAME_RETRY_STEP_MS = 20

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.rename(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      const retryable =
        process.platform === 'win32' &&
        attempt < RENAME_MAX_RETRIES &&
        code !== undefined &&
        RENAME_RETRY_CODES.has(code)
      if (!retryable) throw err
      await new Promise((r) => setTimeout(r, RENAME_RETRY_STEP_MS * (attempt + 1)))
    }
  }
}

async function writeAtomic(filePath: string, data: string | Buffer): Promise<void> {
  await assertNotSymlink(filePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const existingMode = await fs
    .stat(filePath)
    .then((s) => s.mode & 0o7777)
    .catch(() => null) // no existing file — the tmp's default mode applies
  const tmp = uniqueTmpPath(filePath)
  try {
    await fs.writeFile(tmp, data, 'utf-8') // encoding ignored for Buffers
    if (existingMode !== null) {
      await fs.chmod(tmp, existingMode).catch(() => { /* no modes on this fs */ })
    }
    await renameWithRetry(tmp, filePath)
  } catch (err) {
    await fs.unlink(tmp).catch(() => { /* never written */ })
    throw err
  }
}

export async function writeFile(filePath: string, content: string): Promise<void> {
  await writeAtomic(filePath, content)
}

/** Write raw bytes (used by remote upload, where the source is read client-side
 *  and the contents are streamed in as a Buffer). Creates the parent directory. */
export async function writeBinary(filePath: string, data: Buffer): Promise<void> {
  await writeAtomic(filePath, data)
}

/** lstat + reject symlinks, returning the directory/file discriminator. */
export async function statEntry(safePath: string): Promise<FileStat> {
  const stat = await fs.lstat(safePath)
  if (stat.isSymbolicLink()) {
    throw new AccessDeniedError({ key: 'workspace:files.errors.symlink', params: { path: safePath } })
  }
  return { isDirectory: stat.isDirectory(), isFile: stat.isFile(), size: stat.size, mtimeMs: stat.mtimeMs }
}

/** Delete a file or directory; never follows a symlink (unlinks it directly). */
export async function removeEntry(safePath: string): Promise<void> {
  const stat = await fs.lstat(safePath)
  if (stat.isSymbolicLink()) {
    await fs.unlink(safePath)
  } else if (stat.isDirectory()) {
    await fs.rm(safePath, { recursive: true })
  } else {
    await fs.unlink(safePath)
  }
}

export async function renameEntry(safeOldPath: string, safeNewPath: string): Promise<void> {
  await fs.rename(safeOldPath, safeNewPath)
}

export async function mkdirEntry(safePath: string): Promise<void> {
  await fs.mkdir(safePath, { recursive: true })
}

async function folderTool(
  folder: string,
  validate?: (file: string) => Promise<string>,
): Promise<FileTreeNode['folderTool']> {
  const kinds = ['map', 'board'] as const
  const markers = await Promise.all(kinds.map(async kind => {
    const file = path.join(folder, kind + '.yaml')
    const stat = await fs.lstat(file).catch(() => null)
    return stat?.isFile() ? { kind, file } : null
  }))
  const present = markers.filter(marker => marker !== null)
  if (present.length !== 1) return undefined
  const [{ kind, file }] = present
  try {
    if (validate && await validate(file) !== file) return undefined
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) return undefined
      // Bound how much of a hand-edited descriptor a listing reads.
      const limit = 64 * 1024
      if (stat.size <= limit) {
        const buffer = Buffer.alloc(stat.size + 1)
        const { bytesRead } = await handle.read(buffer)
        if (bytesRead === stat.size) {
          const value: unknown = parse(buffer.toString('utf8', 0, bytesRead), { maxAliasCount: 0 })
          if (value && typeof value === 'object' && 'name' in value && typeof value.name === 'string' && value.name.trim()) {
            return { kind, name: value.name }
          }
        }
      }
    } finally {
      await handle.close()
    }
  } catch {
    // Opening the resource can report what is wrong with its descriptor.
  }
  return { kind }
}

/** Read one directory level, excluding the supplied basenames and symlinks. */
export async function readDir(
  dirPath: string,
  exclusions: Set<string>,
  includeFolderTools = false,
  validate?: (file: string) => Promise<string>,
): Promise<FileTreeNode[]> {
  let entries: string[]
  try {
    entries = await fs.readdir(dirPath)
  } catch {
    return []
  }

  const dirs: FileTreeNode[] = []
  const files: FileTreeNode[] = []

  for (const entry of entries) {
    if (exclusions.has(entry)) continue

    const fullPath = path.join(dirPath, entry)
    let stat
    try {
      stat = await fs.lstat(fullPath)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) continue

    const isDirectory = stat.isDirectory()
    const ext = isDirectory ? '' : path.extname(entry).replace(/^\./, '')
    const node: FileTreeNode = {
      name: entry,
      path: fullPath,
      isDirectory,
      isExpanded: false,
      children: [],
      fileExtension: ext,
    }
    if (stat.isFile()) node.mtimeMs = stat.mtimeMs
    if (isDirectory) dirs.push(node)
    else files.push(node)
  }

  const caseInsensitiveSort = (a: FileTreeNode, b: FileTreeNode): number =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  dirs.sort(caseInsensitiveSort)
  files.sort(caseInsensitiveSort)
  if (includeFolderTools) {
    // Limit concurrent file reads in directories such as dependency folders.
    const batchSize = 16
    for (let start = 0; start < dirs.length; start += batchSize) {
      await Promise.all(dirs.slice(start, start + batchSize).map(async node => {
        const tool = await folderTool(node.path, validate)
        if (tool) node.folderTool = tool
      }))
    }
  }
  return [...dirs, ...files]
}

export async function searchFiles(
  rootPath: string,
  query: string,
  exclusions: Set<string>,
  opts: FileSearchOptions = {},
): Promise<FileSearchResult[]> {
  const maxResults = opts.maxResults ?? 200
  const lowerQuery = query.toLowerCase()
  const allowDotFiles = query.startsWith('.')
  // Name-only search: the quick file finder behind Cmd+K matches file *names*,
  // never contents. (In-file content search is the separate ripgrep-backed
  // Search view — see runRipgrepSearch in ../search/engine.ts.) An empty query
  // matches everything, letting the palette list a sample of the workspace's
  // files when nothing is typed.
  const results: FileSearchResult[] = []
  const walk = async (dir: string): Promise<void> => {
    if (results.length >= maxResults) return
    let entries: string[]
    try {
      entries = await fs.readdir(dir)
    } catch {
      return
    }

    const subdirs: string[] = []
    for (const entry of entries) {
      if (results.length >= maxResults) break
      if (exclusions.has(entry)) continue
      if (!allowDotFiles && entry.startsWith('.')) continue
      const full = path.join(dir, entry)
      let stat
      try {
        stat = await fs.lstat(full)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue

      const isDirectory = stat.isDirectory()
      if (entry.toLowerCase().includes(lowerQuery)) {
        const relativePath = path.relative(rootPath, full).split(path.sep).join('/')
        results.push({ name: entry, path: full, relativePath, isDirectory, nameMatch: true })
      }
      if (isDirectory) subdirs.push(full)
    }

    for (const sub of subdirs) {
      if (results.length >= maxResults) return
      await walk(sub)
    }
  }

  await walk(rootPath)
  results.sort((a, b) => a.relativePath.length - b.relativePath.length)
  return results
}

async function nextAvailableName(destDir: string, baseName: string, intoSameDir: boolean): Promise<string> {
  const ext = path.extname(baseName)
  const stem = ext ? baseName.slice(0, -ext.length) : baseName
  let candidate = intoSameDir ? `${stem} copy${ext}` : baseName
  let n = 2
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await fs.lstat(path.join(destDir, candidate))
    } catch {
      return candidate
    }
    candidate = intoSameDir ? `${stem} copy ${n}${ext}` : `${stem} (${n})${ext}`
    n++
  }
}

export async function copyInto(safeSrc: string, safeDestDir: string): Promise<string> {
  const intoSameDir = path.dirname(safeSrc) === safeDestDir
  const candidate = await nextAvailableName(safeDestDir, path.basename(safeSrc), intoSameDir)
  const finalDest = path.join(safeDestDir, candidate)
  if (finalDest === safeSrc || finalDest.startsWith(safeSrc + path.sep)) {
    throw new Error(englishT('main:runtimeFile.copyIntoSelf'))
  }
  await fs.cp(safeSrc, finalDest, { recursive: true, errorOnExist: true, force: false })
  return finalDest
}

export async function importEntriesInto(
  sources: string[],
  safeDestDir: string,
  mode: 'copy' | 'move',
  onError: (src: string, error: unknown) => void,
): Promise<{ created: string[]; failed: number }> {
  const created: string[] = []
  let failed = 0

  for (const src of Array.isArray(sources) ? sources : []) {
    try {
      const realSrc = await fs.realpath(src)
      if (safeDestDir === realSrc || safeDestDir.startsWith(realSrc + path.sep)) {
        throw new Error(englishT('main:runtimeFile.importIntoSelf'))
      }
      const intoSameDir = path.dirname(realSrc) === safeDestDir
      const candidate = await nextAvailableName(safeDestDir, path.basename(realSrc), intoSameDir)
      const finalDest = path.join(safeDestDir, candidate)

      if (mode === 'move') {
        try {
          await fs.rename(realSrc, finalDest)
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
            await fs.cp(realSrc, finalDest, { recursive: true, errorOnExist: true, force: false })
            await fs.rm(realSrc, { recursive: true, force: true })
          } else {
            throw err
          }
        }
      } else {
        await fs.cp(realSrc, finalDest, { recursive: true, errorOnExist: true, force: false })
      }
      created.push(finalDest)
    } catch (error) {
      failed++
      onError(src, error)
    }
  }

  return { created, failed }
}

/** Treat a vanished file as absent. Other read failures leave the timestamp unknown. */
async function optionalStat(file: string) {
  try { return await fs.lstat(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function contentModifiedTime(
  folder: string, matches: (name: string) => boolean, recursive: boolean, validate: (file: string) => Promise<string>,
): Promise<number | null> {
  if (!(await optionalStat(folder))?.isDirectory()) return null
  if (await validate(folder) !== folder) return null
  let latest: number | null = null
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const child = path.join(folder, entry.name)
    let time: number | null = null
    if (entry.isDirectory() && recursive) {
      time = await contentModifiedTime(child, matches, true, validate)
    } else if (entry.isFile() && matches(entry.name) && await validate(child) === child) {
      time = await regularModifiedTime(child)
    }
    if (time !== null && (latest === null || time > latest)) latest = time
  }
  return latest
}

async function regularModifiedTime(file: string): Promise<number | null> {
  const stat = await optionalStat(file)
  return stat?.isFile() && Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null
}

const ITEM_DESCRIPTORS = { board: 'board.yaml', map: 'map.yaml', item: 'item.yaml' } as const

export async function itemModifiedTimes(
  targets: ItemModifiedTimeTarget[], validate: (file: string) => Promise<string>,
): Promise<Array<number | null>> {
  const results: Array<number | null> = []
  for (const target of targets) {
    try {
      const safe = await validate(target.path)
      // Strict validation resolves links. A named item can only contribute its own files.
      if ((await optionalStat(target.path))?.isSymbolicLink()) { results.push(null); continue }
      if (target.kind === 'artifact') {
        const entry = path.basename(safe)
        results.push(entry === 'artifact.jsx' || entry === 'artifact.html' ? await regularModifiedTime(safe) : null)
        continue
      }
      if (!Object.hasOwn(ITEM_DESCRIPTORS, target.kind)) { results.push(null); continue }

      const descriptor = path.join(safe, ITEM_DESCRIPTORS[target.kind])
      // Require a regular descriptor even when the item has content, so a removed
      // item cannot keep its timestamp while its catalog entry catches up.
      const descriptorTime = await regularModifiedTime(descriptor)
      if (descriptorTime === null || await validate(descriptor) !== descriptor) {
        results.push(null)
        continue
      }

      const times = target.kind === 'board'
        ? [
          await contentModifiedTime(safe, name => name.endsWith('.card.md'), false, validate),
          await contentModifiedTime(path.join(safe, 'archived'), name => name.endsWith('.card.md'), false, validate),
        ]
        : target.kind === 'map'
          ? [await contentModifiedTime(safe, name => name.endsWith('.node.md'), false, validate)]
          : [
            await contentModifiedTime(path.join(safe, 'records'), name => name.endsWith('.md'), false, validate),
            await contentModifiedTime(path.join(safe, 'files'), () => true, true, validate),
          ]
      const content = times.filter(time => time !== null)
      results.push(content.length ? Math.max(...content) : descriptorTime)
    } catch {
      results.push(null)
    }
  }
  return results
}
