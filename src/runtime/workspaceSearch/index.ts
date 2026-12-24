import { englishT } from '../../shared/i18n'
import { ensureCateGitignore } from '../../main/projectStateGitignore'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import { createReadStream, readFileSync } from 'node:fs'
import { classifyDocument } from '../extract/classify'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import XXH from 'xxhashjs'
import { extractDocument } from '../extract'
import type { DocumentSection } from '../extract/handles'
import { runRipgrepSearch } from '../search/engine'
import type { SearchFileResult } from '../../shared/types'
import type { WorkspaceSearchOptions, WorkspaceSearchResult, WorkspaceReadResult, WorkspaceSearchStatus, WorkspaceOutlineResult, WorkspaceSearchHit, WorkspaceSearchItem, WorkspaceSearchExtensionItem, WorkspaceSearchExtensionCount, WorkspaceSearchKindCounts, WorkspaceSearchItemFolder, WorkspaceSearchKind, SearchItemPart, WorkspaceSearchChatSource, WorkspaceSearchChat, SearchChatPart, WorkspaceSearchArtifactSource, WorkspaceSearchArtifact } from '../../shared/workspaceSearch'
import { ARTIFACT_ID_PATTERN } from '../../shared/artifacts'
import { SEARCH_EXTENSION_ID, WORKSPACE_SEARCH_KINDS } from '../../shared/workspaceSearch'
import { listItemFolder, readItemFolder, type ItemFolderKind, type ItemFolderListing, type ItemMeta } from './boardMapItems'
import { listExtensionItemFolder, readExtensionItemFolder, type ExtensionRecordMeta } from './extensionItems'
import { chatParts, HEAD_BYTES, openableTranscript, prefixHash, readTranscriptFrom, type PendingWebCalls } from './chatTranscripts'
import { PROJECT_DIR } from '../../shared/brandFolders'

const exec = promisify(execFile)
const queues = new Map<string, Promise<unknown>>()
type SectionRow = DocumentSection & { path: string }
interface Manifest { path: string; hash: string; state: string; reason: string | null; format: string | null; size: number | null; mtime: number | null }
export interface WorkspaceSearchConfig {
  rgPath: string
  exclusions: string[]
  validate: (file: string) => Promise<string>
  /** How long a search waits for indexing before it answers from the index
   *  as it stands and reports progress. Absent: wait until indexing is done. */
  indexWaitMs?: number
  /** Which of these files are in the cloud only (not on this computer).
   *  Default: macOS's "dataless" flag; elsewhere none. */
  onlineOnly?: (files: { path: string; size: number; blocks: number }[]) => Promise<Set<string>>
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}
async function sourcePath(root: string, file: string, config: WorkspaceSearchConfig): Promise<string> {
  const absolute = path.resolve(root, file)
  if (!inside(root, absolute) || path.relative(root, absolute).split(path.sep).slice(0, -1).some(part => part.startsWith('.'))) throw new Error(englishT('sources:runtimeSearch.pathOutsideContent'))
  const safe = await config.validate(absolute)
  if (!inside(root, safe) || safe !== absolute || (await fs.lstat(absolute)).isSymbolicLink()) throw new Error(englishT('sources:runtimeSearch.symlinkPath'))
  return safe
}
async function enumerate(root: string, config: WorkspaceSearchConfig, options: Partial<WorkspaceSearchOptions> = {}): Promise<string[]> {
  const args = ['--files', '--null', '--no-require-git']
  if (options.respectIgnore === false) args.push('--no-ignore', '--hidden')
  for (const glob of options.includes ?? []) args.push('--glob', glob)
  for (const glob of options.excludes ?? []) args.push('--glob', `!${glob}`)
  for (const name of config.exclusions) args.push('--glob', `!${name}`)
  // Positive include globs can implicitly opt into hidden entries in ripgrep.
  args.push('--glob', '!**/.*/**', root)
  try {
    const { stdout } = await exec(config.rgPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return stdout.split('\0').filter(Boolean).sort()
  } catch (error) {
    if ((error as { code?: number }).code === 1) return []
    throw error
  }
}
async function database(root: string, config: WorkspaceSearchConfig): Promise<DatabaseSync> {
  const management = path.join(root, PROJECT_DIR)
  try { if ((await fs.lstat(management)).isSymbolicLink()) throw new Error(englishT('sources:runtimeSearch.symlinkManagementFolder')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  await fs.mkdir(management, { recursive: true })
  if (await config.validate(management) !== management) throw new Error(englishT('sources:runtimeSearch.unsafeManagementFolder'))
  await ensureCateGitignore(management)
  const file = path.join(management, 'workspace-search.sqlite')
  try { if ((await fs.lstat(file)).isSymbolicLink()) throw new Error(englishT('sources:runtimeSearch.symlinkSearchDatabase')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const db = new DatabaseSync(file)
  try {
    const hadRowMap = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='section_rows'").get())
    db.exec(`PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS manifest(path TEXT PRIMARY KEY, hash TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, format TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS sections USING fts5(path UNINDEXED, section UNINDEXED, label UNINDEXED, kind UNINDEXED, startLine UNINDEXED, endLine UNINDEXED, text, tokenize='porter unicode61');
      CREATE TABLE IF NOT EXISTS items(path TEXT PRIMARY KEY, folder TEXT NOT NULL, meta TEXT);
      CREATE TABLE IF NOT EXISTS item_folders(folder TEXT PRIMARY KEY, kind TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS section_rows(rowid INTEGER PRIMARY KEY, path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chats(key TEXT PRIMARY KEY, id TEXT NOT NULL, transcript TEXT, size INTEGER, offset INTEGER, headLen INTEGER, head TEXT, parts INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifacts(key TEXT PRIMARY KEY, id TEXT NOT NULL, label TEXT NOT NULL, folder TEXT);
      CREATE INDEX IF NOT EXISTS section_rows_path ON section_rows(path);`)
    // The full-text table cannot look rows up by path (each lookup reads every
    // row), so section_rows maps a path to its rows. Filled once for an older index.
    if (!hadRowMap) db.exec('INSERT INTO section_rows(rowid, path) SELECT rowid, path FROM sections')
    // GAP-029/030, GAP-038, GAP-040/041/042 and GAP-044 changed extracted text without changing source bytes. Retire
    // pre-fidelity caches once so unchanged documents receive the corrected text. Board and map items need no
    // retirement: reconcile drops the plain rows of files an item folder claims and indexes them as items.
    const revision = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (revision.user_version < 4) {
      db.exec('BEGIN; DELETE FROM sections; DELETE FROM section_rows; DELETE FROM manifest; DELETE FROM items; DELETE FROM item_folders; PRAGMA user_version=4; COMMIT;')
    }
    // Extension items changed what they index with no change to their files (an entry for the item's
    // own name; no number fields): forget their folders' hashes so the next search reads them again.
    if (revision.user_version < 5) db.exec("BEGIN; UPDATE item_folders SET hash='' WHERE kind='extension'; PRAGMA user_version=5; COMMIT;")
    // Size and modified time let a search skip unchanged files without opening them.
    const columns = new Set((db.prepare('PRAGMA table_info(manifest)').all() as unknown as { name: string }[]).map(column => column.name))
    if (!columns.has('size')) db.exec('ALTER TABLE manifest ADD COLUMN size INTEGER')
    if (!columns.has('mtime')) db.exec('ALTER TABLE manifest ADD COLUMN mtime REAL')
    return db
  } catch (error) { db.close(); throw error }
}
function rows(db: DatabaseSync, file: string): SectionRow[] {
  return db.prepare('SELECT s.path,s.section,s.label,s.kind,s.startLine,s.endLine,s.text FROM section_rows r JOIN sections s ON s.rowid=r.rowid WHERE r.path=? ORDER BY CAST(s.startLine AS INTEGER)').all(file) as unknown as SectionRow[]
}
/** Remove and add a file's sections through section_rows. */
function sectionStore(db: DatabaseSync): { remove: { run: (file: string) => void }; insert: { run: (file: string, section: string, label: string, kind: string, startLine: number, endLine: number, text: string) => void } } {
  const ids = db.prepare('SELECT rowid FROM section_rows WHERE path=?')
  const removeRow = db.prepare('DELETE FROM sections WHERE rowid=?')
  const removeIds = db.prepare('DELETE FROM section_rows WHERE path=?')
  const add = db.prepare('INSERT INTO sections(path,section,label,kind,startLine,endLine,text) VALUES (?,?,?,?,?,?,?)')
  const addId = db.prepare('INSERT INTO section_rows(rowid, path) VALUES (?,?)')
  return {
    remove: { run: (file) => { for (const { rowid } of ids.all(file) as unknown as { rowid: number }[]) removeRow.run(rowid); removeIds.run(file) } },
    insert: { run: (file, section, label, kind, startLine, endLine, text) => { addId.run(add.run(file, section, label, kind, startLine, endLine, text).lastInsertRowid, file) } },
  }
}
function stats(db: DatabaseSync, hiddenFolders: string[] = []): WorkspaceSearchStatus {
  // A caller never learns of files in board or map folders it cannot read.
  const hidden = hiddenFolders.length ? ` AND path NOT IN (SELECT path FROM items WHERE folder IN (${hiddenFolders.map(() => '?').join(',')}))` : ''
  const counts = db.prepare(`SELECT count(*) total, coalesce(sum(state='indexed'),0) AS [indexed], coalesce(sum(state='failed'),0) failed FROM manifest WHERE state NOT IN ('skipped','online-only')${hidden}`).get(...hiddenFolders) as unknown as { total: number; indexed: number; failed: number }
  const failures = db.prepare(`SELECT path,reason FROM manifest WHERE state='failed'${hidden} ORDER BY path`).all(...hiddenFolders) as unknown as WorkspaceSearchStatus['failures']
  const { onlineOnly } = db.prepare("SELECT count(*) onlineOnly FROM manifest WHERE state='online-only'").get() as unknown as { onlineOnly: number }
  return { ...counts, failures, ...(onlineOnly ? { onlineOnly } : {}) }
}
// Bound parser/text allocations independently of Node's Buffer ceiling.
const maxSourceBytes = 64 * 1024 * 1024
async function sniff(file: string): Promise<{ binary: boolean; oversized: boolean }> {
  const handle = await fs.open(file, 'r')
  try {
    const sample = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(sample, 0, sample.length, 0)
    return { binary: classifyDocument(file, sample.subarray(0, bytesRead)) === 'binary', oversized: (await handle.stat()).size > maxSourceBytes }
  } finally { await handle.close() }
}
async function contentHash(file: string): Promise<string> {
  const hash = XXH.h64(0)
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest().toString(16)
}
/** A board or map folder, or an extension item's folder, checked and made absolute. */
interface ItemFolder { abs: string; rel: string; kind: ItemFolderKind | 'extension'; hidden: boolean }
type BoardMapMeta = ItemMeta & { comments: Array<[string, string]> }
/** An item file's row in the items table; `meta` is null for a file in an item
 *  folder that did not parse and is searched as plain text. */
interface OwnedFile { folder: string; meta: BoardMapMeta | ExtensionRecordMeta | null }
/** An extension item's entry: one of its records, or the item itself (found by its name). */
const isRecordMeta = (meta: OwnedFile['meta']): meta is ExtensionRecordMeta => meta !== null && 'extension' in meta

/** Validate the folders the main process passed. A folder outside the root,
 *  missing, not a directory, or reached through a symlink is dropped. Without
 *  a list (a status call), the folders known from the last search are kept. */
async function itemFolders(db: DatabaseSync, root: string, config: WorkspaceSearchConfig, requested?: WorkspaceSearchItemFolder[]): Promise<ItemFolder[]> {
  const input: WorkspaceSearchItemFolder[] = requested
    ?? (db.prepare('SELECT folder, kind FROM item_folders').all() as unknown as { folder: string; kind: ItemFolder['kind'] }[]).map(row => ({ path: path.relative(root, row.folder), kind: row.kind }))
  const out: ItemFolder[] = []
  const seen = new Set<string>()
  for (const folder of input) {
    if (!folder || typeof folder.path !== 'string' || (folder.kind !== 'board' && folder.kind !== 'map' && folder.kind !== 'extension')) continue
    const abs = path.resolve(root, folder.path)
    if (!inside(root, abs) || seen.has(abs)) continue
    try {
      if (!(await fs.lstat(abs)).isDirectory()) continue
      if (await config.validate(abs) !== abs) continue
    } catch { continue }
    seen.add(abs)
    out.push({ abs, rel: path.relative(root, abs), kind: folder.kind, hidden: folder.hidden === true })
  }
  return out
}
function ownedFiles(db: DatabaseSync): Map<string, OwnedFile> {
  const rows = db.prepare('SELECT path, folder, meta FROM items').all() as unknown as { path: string; folder: string; meta: string | null }[]
  return new Map(rows.map(row => [row.path, { folder: row.folder, meta: row.meta ? JSON.parse(row.meta) : null }]))
}
/** Types search can never read: decided by name, so they are never opened
 *  (opening a cloud file downloads it). */
const UNSEARCHABLE = new Set([
  'mp4', 'm4v', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv', 'mpg', 'mpeg', '3gp',
  'mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'wma',
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'webp', 'heic', 'heif', 'ico', 'icns', 'psd', 'raw', 'cr2', 'nef', 'dng',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar', 'dmg', 'iso', 'pkg',
  'exe', 'dll', 'so', 'dylib', 'bin', 'class', 'jar', 'o', 'a', 'wasm',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'sqlite', 'db',
])
export function unsearchableByName(file: string): boolean {
  return UNSEARCHABLE.has(path.extname(file).slice(1).toLowerCase())
}
/** macOS marks a cloud file that is not on this computer as "dataless"
 *  (SF_DATALESS). Disk blocks do not tell: a dataless file can report some. So
 *  inside a cloud storage folder every file is asked about; elsewhere only a
 *  file with no blocks on disk. */
const SF_DATALESS = 0x40000000
const CLOUD_FOLDER = /\/Library\/(CloudStorage|Mobile Documents)\//
export async function macOnlineOnly(files: { path: string; size: number; blocks: number }[]): Promise<Set<string>> {
  const online = new Set<string>()
  if (process.platform !== 'darwin') return online
  const candidates = files.filter(file => file.size > 0 && (file.blocks === 0 || CLOUD_FOLDER.test(file.path))).map(file => file.path)
  for (let start = 0; start < candidates.length; start += 200) {
    const batch = candidates.slice(start, start + 200)
    try {
      const { stdout } = await exec('/usr/bin/stat', ['-f', '%Xf', ...batch], { encoding: 'utf8' })
      stdout.split('\n').slice(0, batch.length).forEach((flags, index) => { if (Number.parseInt(flags, 16) & SF_DATALESS) online.add(batch[index]) })
    } catch { /* unknown: treated as on this computer */ }
  }
  return online
}

interface Survey {
  changed: Map<string, number>
  /** Searchable files (item folder files excluded). */
  files: string[]
  /** Files to read: new, changed, or not readable last time. */
  pending: Map<string, Manifest | undefined>
  /** Files in the cloud only right now. */
  onlineOnly: Set<string>
}
/** Whole milliseconds: finer digits do not survive every copy or sync. */
const msOf = (stat: { mtimeMs: number }): number => Math.trunc(stat.mtimeMs)
const sameFile = (row: Manifest, stat: { size: number; mtimeMs: number }): boolean => row.size === stat.size && row.mtime === msOf(stat)

/** Bring the index up to date without opening any unchanged file: removed
 *  files are dropped, board and map folders are read (they are small and local),
 *  files that can never be searched are recorded by name, and cloud-only files
 *  are left alone. What still needs reading is returned as `pending`. */
async function survey(db: DatabaseSync, root: string, config: WorkspaceSearchConfig, respectIgnore = true, requestedFolders?: WorkspaceSearchItemFolder[], requestedChats?: WorkspaceSearchChatSource[], requestedArtifacts?: WorkspaceSearchArtifactSource[]): Promise<Survey> {
  // An artifact is found by its label only: nothing in its folder is a file result or is indexed.
  const artifactFolders = artifactFolderPaths(db, root, requestedArtifacts)
  const folders = await itemFolders(db, root, config, requestedFolders)
  // An extension item's records are found as items: nothing in its folder (item.yaml, README.md, files/) is a file result.
  const closedFolders = [...artifactFolders, ...folders.filter(folder => folder.kind === 'extension').map(folder => folder.abs)]
  const enumerated = (await enumerate(root, config, { respectIgnore })).filter(file => !closedFolders.some(folder => inside(folder, file)))
  const listings = new Map<string, ItemFolderListing>()
  const claimed = new Set<string>()
  for (const folder of folders) {
    try {
      const listing = folder.kind === 'extension' ? await listExtensionItemFolder(folder.abs) : await listItemFolder(folder.abs, folder.kind)
      listings.set(folder.abs, listing)
      for (const file of listing.files) claimed.add(file)
    } catch { /* gone since it was registered: dropped below */ }
  }
  // Files a board or map folder owns are searched as items, never as files.
  const files = enumerated.filter(file => !claimed.has(file))
  const current = new Set(files)
  const stats = new Map<string, { size: number; mtimeMs: number; blocks: number }>()
  // In parallel batches: one at a time, each would wait behind background indexing.
  for (let start = 0; start < files.length; start += 256) {
    await Promise.all(files.slice(start, start + 256).map(async (file) => {
      try {
        const stat = await fs.lstat(file)
        if (stat.isFile()) stats.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, blocks: stat.blocks ?? 1 })
      } catch { /* read (and reported) when indexed */ }
    }))
  }
  const onlineOnly = await (config.onlineOnly ?? macOnlineOnly)([...stats].map(([file, stat]) => ({ path: file, size: stat.size, blocks: stat.blocks })))
  const manifests = db.prepare('SELECT * FROM manifest').all() as unknown as Manifest[]
  const previous = new Map(manifests.map(row => [row.path, row]))
  const { remove, insert } = sectionStore(db)
  const manifestRemove = db.prepare('DELETE FROM manifest WHERE path=?')
  const record = db.prepare('INSERT OR REPLACE INTO manifest(path,hash,state,reason,format,size,mtime) VALUES (?,?,?,?,?,?,?)')
  const stamp = db.prepare('UPDATE manifest SET size=?, mtime=? WHERE path=?')
  const folderPaths = db.prepare('SELECT path FROM items WHERE folder=?')
  const dropFolder = (folder: string): void => {
    for (const { path: file } of folderPaths.all(folder) as unknown as { path: string }[]) { remove.run(file); manifestRemove.run(file) }
    db.prepare('DELETE FROM items WHERE folder=?').run(folder)
    db.prepare('DELETE FROM item_folders WHERE folder=?').run(folder)
  }
  const pending = new Map<string, Manifest | undefined>()
  db.exec('BEGIN')
  try {
    // Folders no longer passed (deleted, relocated) go first, so a file they
    // owned can be indexed as an ordinary file again below.
    const known = db.prepare('SELECT folder, kind, hash FROM item_folders').all() as unknown as { folder: string; kind: string; hash: string }[]
    for (const row of known) if (!listings.has(row.folder)) dropFolder(row.folder)
    for (const old of manifests) if (!current.has(old.path) && !old.format?.startsWith('item')) { remove.run(old.path); manifestRemove.run(old.path) }
    for (const file of files) {
      const stat = stats.get(file)
      const row = previous.get(file)
      if (!stat) { pending.set(file, row); continue }
      const cloud = onlineOnly.has(file)
      if (row?.state === 'online-only') {
        if (cloud) { if (!sameFile(row, stat)) stamp.run(stat.size, msOf(stat), file); continue }
      } else if (row && sameFile(row, stat) && !row.format?.startsWith('item') && row.reason !== 'unreadable') continue
      if (unsearchableByName(file)) {
        remove.run(file); record.run(file, '', 'skipped', null, null, stat.size, msOf(stat))
      } else if (cloud) {
        // Indexed before size and time were kept, then moved to the cloud: keep it.
        if (row?.state === 'indexed' && row.size === null) stamp.run(stat.size, msOf(stat), file)
        else { remove.run(file); record.run(file, '', 'online-only', null, null, stat.size, msOf(stat)) }
      } else pending.set(file, row)
    }
    const knownHash = new Map(known.map(row => [row.folder, row]))
    const owned = db.prepare('INSERT OR REPLACE INTO items(path, folder, meta) VALUES (?,?,?)')
    for (const folder of folders) {
      const listing = listings.get(folder.abs)
      if (!listing) continue
      const before = knownHash.get(folder.abs)
      if (before && before.hash === listing.hash && before.kind === folder.kind) continue
      // Each entry: its file, what the index keeps about it, and its parts as [section, label, kind, text].
      const entries: Array<{ path: string; meta: NonNullable<OwnedFile['meta']>; parts: Array<[string, string, string, string]> }> = []
      let plainFiles: Awaited<ReturnType<typeof readItemFolder>>['plain'] = []
      if (folder.kind === 'extension') {
        for (const entry of await readExtensionItemFolder(folder.abs, folder.rel, listing.files)) entries.push({ path: entry.path, meta: entry.meta, parts: entry.parts.map(part => [part.section, part.label, part.kind, part.text]) })
      } else {
        const read = await readItemFolder(folder.abs, folder.rel, folder.kind, listing.files)
        for (const item of read.items) entries.push({ path: item.path, meta: { ...item.meta, comments: item.comments }, parts: item.parts.map(part => [part.section, part.part, part.part, part.text]) })
        plainFiles = read.plain
      }
      dropFolder(folder.abs)
      for (const item of entries) {
        remove.run(item.path); manifestRemove.run(item.path)
        let line = 1
        for (const [section, label, kind, text] of item.parts) {
          const end = line + text.split('\n').length - 1
          insert.run(item.path, section, label, kind, line, end, text)
          line = end + 1
        }
        record.run(item.path, '', 'indexed', null, 'item', null, null)
        owned.run(item.path, folder.abs, JSON.stringify(item.meta))
      }
      for (const plain of plainFiles) {
        remove.run(plain.path); manifestRemove.run(plain.path)
        const text = plain.text.replace(/\r\n?/g, '\n')
        insert.run(plain.path, 'document', path.basename(plain.path), 'document', 1, text.split('\n').length, text)
        record.run(plain.path, '', 'indexed', null, 'item-text', null, null)
        owned.run(plain.path, folder.abs, null)
      }
      db.prepare('INSERT OR REPLACE INTO item_folders(folder, kind, hash) VALUES (?,?,?)').run(folder.abs, folder.kind, listing.hash)
    }
    await reconcileChats(db, root, config, requestedChats)
    reconcileArtifacts(db, root, requestedArtifacts)
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  const changed = new Map<string, number>()
  for (const [file, stat] of stats) if (/\.(md|mdx|txt|docx?|pdf|rtf|odt)$/i.test(file)) changed.set(file, msOf(stat))
  for (const [folder, listing] of listings) if (listing.changed) changed.set(folder, listing.changed)
  return { files, pending, onlineOnly, changed }
}

/** What reading one pending file decided, written to the index afterwards. */
type FileOutcome =
  | { kind: 'forget' }
  | { kind: 'stamp'; size: number; mtime: number }
  | { kind: 'record'; hash: string; state: string; reason: string | null; format: string | null; size: number | null; mtime: number | null; sections?: DocumentSection[] }

/** Read and extract one pending file. No database work: a slow read (a cloud
 *  file, a large PDF) never holds up a search. */
async function readPending(root: string, config: WorkspaceSearchConfig, file: string, before: Manifest | undefined): Promise<FileOutcome> {
  let data: Buffer
  let hash: string
  let size: number | null = null
  let mtime: number | null = null
  try {
    const safe = await sourcePath(root, file, config)
    const stat = await fs.stat(safe)
    size = stat.size; mtime = msOf(stat)
    const { binary, oversized } = await sniff(safe)
    if (binary || oversized) return { kind: 'record', hash: '', state: binary ? 'skipped' : 'failed', reason: binary ? null : 'file-too-large', format: null, size, mtime }
    hash = await contentHash(safe)
    if (before?.hash === hash && before.state !== 'online-only' && !before.format?.startsWith('item') && before.reason !== 'unreadable') return { kind: 'stamp', size, mtime }
    data = await fs.readFile(safe)
  } catch (error) {
    // Removed since the survey: forget it rather than report it unreadable.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'forget' }
    return { kind: 'record', hash: '', state: 'failed', reason: 'unreadable', format: null, size, mtime }
  }
  const result = await extractDocument(file, data)
  return result.state === 'indexed'
    ? { kind: 'record', hash, state: 'indexed', reason: null, format: result.format, size, mtime, sections: result.sections }
    : { kind: 'record', hash, state: result.state, reason: result.state === 'failed' ? result.reason : null, format: null, size, mtime }
}
function writeOutcome(db: DatabaseSync, file: string, outcome: FileOutcome): void {
  if (outcome.kind === 'stamp') { db.prepare('UPDATE manifest SET size=?, mtime=? WHERE path=?').run(outcome.size, outcome.mtime, file); return }
  const { remove, insert } = sectionStore(db)
  remove.run(file)
  if (outcome.kind === 'forget') { db.prepare('DELETE FROM manifest WHERE path=?').run(file); return }
  for (const section of outcome.sections ?? []) insert.run(file, section.section, section.label, section.kind, section.startLine, section.endLine, section.text)
  db.prepare('INSERT OR REPLACE INTO manifest(path,hash,state,reason,format,size,mtime) VALUES (?,?,?,?,?,?,?)').run(file, outcome.hash, outcome.state, outcome.reason, outcome.format, outcome.size, outcome.mtime)
}

/** Background indexing per workspace: pending files are read outside the
 *  database lock and written in short batches, so searches run in between. */
interface IndexJob { queue: Map<string, Manifest | undefined>; done: number; reading: Set<string>; finished: Promise<void> }
const jobs = new Map<string, IndexJob>()
const BATCH_MS = 250

function startIndexing(root: string, config: WorkspaceSearchConfig, pending: Map<string, Manifest | undefined>): IndexJob | undefined {
  const running = jobs.get(root)
  if (running) { for (const [file, row] of pending) if (!running.queue.has(file) && !running.reading.has(file)) running.queue.set(file, row); return running }
  if (!pending.size) return undefined
  const job: IndexJob = { queue: new Map(pending), done: 0, reading: new Set(), finished: Promise.resolve() }
  const write = (batch: [string, FileOutcome][]): Promise<void> => withSafeDatabase(root, config, async db => {
    db.exec('BEGIN')
    try { for (const [file, outcome] of batch) writeOutcome(db, file, outcome); db.exec('COMMIT') } catch (error) { db.exec('ROLLBACK'); throw error }
  })
  job.finished = (async () => {
    try {
      let batch: [string, FileOutcome][] = []
      let since = Date.now()
      while (job.queue.size) {
        const [file, before] = job.queue.entries().next().value as [string, Manifest | undefined]
        // Read but not yet written: a survey meanwhile must not queue it again.
        job.queue.delete(file)
        job.reading.add(file)
        batch.push([file, await readPending(root, config, file, before)])
        if (!job.queue.size || Date.now() - since >= BATCH_MS) {
          await write(batch)
          // Counted done once written, so progress never runs ahead of the index.
          job.done += batch.length
          job.reading.clear()
          batch = []; since = Date.now()
        }
      }
    } catch (error) {
      console.error('[workspace-search] indexing stopped:', error)
    } finally { jobs.delete(root) }
  })()
  jobs.set(root, job)
  return job
}
function indexingStatus(root: string): Pick<WorkspaceSearchStatus, 'indexing'> {
  const job = jobs.get(root)
  return job ? { indexing: { done: job.done, total: job.done + job.reading.size + job.queue.size } } : {}
}
/** Wait for indexing up to the configured time (absent: until it is done). */
async function waitForIndexing(job: IndexJob | undefined, config: WorkspaceSearchConfig): Promise<void> {
  if (!job) return
  if (config.indexWaitMs === undefined) { await job.finished; return }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([job.finished, new Promise<void>(resolve => { timer = setTimeout(resolve, config.indexWaitMs) })])
  clearTimeout(timer)
}
async function locked<T>(root: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(root) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(action)
  queues.set(root, next)
  try { return await next } finally { if (queues.get(root) === next) queues.delete(root) }
}
function withSafeDatabase<T>(safeRoot: string, config: WorkspaceSearchConfig, action: (db: DatabaseSync) => Promise<T>): Promise<T> {
  return locked(safeRoot, async () => {
    const db = await database(safeRoot, config)
    try { return await action(db) } finally { db.close() }
  })
}
async function withDatabase<T>(root: string, config: WorkspaceSearchConfig, action: (db: DatabaseSync, safeRoot: string) => Promise<T>): Promise<T> {
  const safeRoot = await config.validate(root)
  return withSafeDatabase(safeRoot, config, db => action(db, safeRoot))
}
/** Survey the workspace, start reading what changed in the background, and
 *  wait for that as long as the config allows. */
async function refresh(safeRoot: string, config: WorkspaceSearchConfig, respectIgnore = true, itemFolders?: WorkspaceSearchItemFolder[], chats?: WorkspaceSearchChatSource[], artifacts?: WorkspaceSearchArtifactSource[]): Promise<Survey> {
  const surveyed = await withSafeDatabase(safeRoot, config, db => survey(db, safeRoot, config, respectIgnore, itemFolders, chats, artifacts))
  await waitForIndexing(startIndexing(safeRoot, config, surveyed.pending), config)
  return surveyed
}
export async function workspaceStatus(root: string, config: WorkspaceSearchConfig): Promise<WorkspaceSearchStatus> {
  const safeRoot = await config.validate(root)
  await refresh(safeRoot, config)
  return withSafeDatabase(safeRoot, config, async db => ({ ...stats(db), ...indexingStatus(safeRoot) }))
}
export async function workspaceRead(root: string, file: string, section: string | undefined, config: WorkspaceSearchConfig): Promise<WorkspaceReadResult> {
  return withDatabase(root, config, async (db, safeRoot) => {
    // Workspace roots retain the user's selected alias. Map only that root
    // prefix; sourcePath still rejects symlinks within the workspace content.
    const selectedRoot = path.resolve(root)
    const requested = path.resolve(selectedRoot, file)
    const canonical = inside(selectedRoot, requested)
      ? path.resolve(safeRoot, path.relative(selectedRoot, requested))
      : requested
    const chatId = chatIdAt(safeRoot, canonical)
    if (chatId) return chatRead(db, safeRoot, chatId, section)
    const safeFile = await sourcePath(safeRoot, canonical, config)
    const { binary, oversized } = await sniff(safeFile)
    if (binary) throw new Error(englishT('sources:runtimeSearch.binaryFile'))
    if (oversized) throw new Error('file-too-large')
    const hash = await contentHash(safeFile)
    const manifest = db.prepare('SELECT * FROM manifest WHERE path=?').get(safeFile) as unknown as Manifest | undefined
    let result: { format: string; text: string; sections: DocumentSection[] }
    if (manifest?.hash === hash && manifest.state === 'indexed') {
      const sections = rows(db, safeFile).map(({ path: _path, ...row }) => ({ ...row, startLine: Number(row.startLine), endLine: Number(row.endLine) }))
      result = { format: manifest.format!, text: sections.map(row => row.text).join('\n'), sections }
    } else {
      const extracted = await extractDocument(safeFile, await fs.readFile(safeFile))
      if (extracted.state !== 'indexed') throw new Error(extracted.state === 'failed' ? extracted.reason : englishT('sources:runtimeSearch.binaryFile'))
      result = extracted
    }
    const selected = section === undefined ? result.sections : result.sections.filter(row => row.section === section)
    if (section !== undefined && selected.length === 0) throw new Error(englishT('sources:runtimeSearch.sectionUnknown', { section: String(section) }))
    return { sourcePath: safeFile, format: result.format, text: section === undefined ? result.text : selected[0].text, sections: selected }
  })
}
export async function workspaceOutline(root: string, file: string, config: WorkspaceSearchConfig): Promise<WorkspaceOutlineResult> {
  if (chatIdAt(path.resolve(root), path.resolve(root, file))) throw new Error(englishT('sources:runtimeSearch.chatWithoutOutline'))
  const result = await workspaceRead(root, file, undefined, config)
  return { sections: result.sections.map(({ section, label, kind }) => ({ section, label, kind })), metadata: { sourcePath: result.sourcePath, format: result.format } }
}
// -----------------------------------------------------------------------------
// Chats
// -----------------------------------------------------------------------------

/** What the index keeps about one chat. */
interface ChatMeta {
  archived?: boolean
  id: string
  title: string
  parentId?: string
  parentTitle?: string
  workerName?: string
  private?: boolean
  lastAt?: string
  firstMessage?: string
  /** Web search calls not answered yet (their results may come in a later read). */
  pending: PendingWebCalls
}
interface ChatRow { key: string; id: string; transcript: string | null; size: number | null; offset: number | null; headLen: number | null; head: string | null; parts: number; meta: string }
const CHAT_ID = /^[\w.-]{1,128}$/
/** A chat's name in the index and in hits. Never opened, never the transcript. */
const chatKey = (root: string, id: string): string => path.join(root, PROJECT_DIR, 'chats', id)
const partSection = (ordinal: number): string => `p${String(ordinal).padStart(6, '0')}`

/** Who wrote a part, for hits and reads. */
export function chatPartAuthor(part: SearchChatPart, workerName?: string): string {
  if (part === 'pageRead') return englishT('workspace:search.chat.pageRead')
  return part === 'user' ? 'You' : part === 'webResult' ? 'Web result' : workerName || 'Pi'
}

/** Bring the index's chats up to date with the chat list the main process
 *  passed. A growing transcript is read from where the index stopped; one that
 *  shrank or was rewritten is read again. Without a list (a status call), the
 *  chats known from the last search are kept as they are. */
async function reconcileChats(db: DatabaseSync, root: string, config: WorkspaceSearchConfig, requested?: WorkspaceSearchChatSource[]): Promise<void> {
  if (!requested) return
  const { remove, insert } = sectionStore(db)
  const known = new Map((db.prepare('SELECT * FROM chats').all() as unknown as ChatRow[]).map(row => [row.id, row]))
  const sources = new Map<string, WorkspaceSearchChatSource>()
  for (const source of requested) {
    if (source && typeof source.id === 'string' && CHAT_ID.test(source.id) && typeof source.title === 'string' && !sources.has(source.id)) sources.set(source.id, source)
  }
  const drop = (key: string, which: 'title' | 'parts'): void => {
    const rowids = db.prepare(`SELECT r.rowid FROM section_rows r JOIN sections s ON s.rowid=r.rowid WHERE r.path=? AND s.section${which === 'title' ? '=' : '<>'}'title'`).all(key) as unknown as { rowid: number }[]
    for (const { rowid } of rowids) {
      db.prepare('DELETE FROM sections WHERE rowid=?').run(rowid)
      db.prepare('DELETE FROM section_rows WHERE rowid=?').run(rowid)
    }
  }
  const dropParts = (key: string): void => drop(key, 'parts')
  for (const [id, row] of known) if (!sources.has(id)) { remove.run(row.key); db.prepare('DELETE FROM chats WHERE key=?').run(row.key) }
  const save = db.prepare('INSERT OR REPLACE INTO chats(key,id,transcript,size,offset,headLen,head,parts,meta) VALUES (?,?,?,?,?,?,?,?,?)')
  for (const source of sources.values()) {
    const key = chatKey(root, source.id)
    const row = known.get(source.id)
    const before: ChatMeta | undefined = row ? JSON.parse(row.meta) : undefined
    const parent = source.parentId ? sources.get(source.parentId) : undefined
    const meta: ChatMeta = {
      id: source.id, title: source.title,
      ...(source.archived ? { archived: true } : {}),
      ...(parent ? { parentId: parent.id, parentTitle: parent.title } : {}),
      ...(source.workerName ? { workerName: source.workerName } : {}),
      ...(source.private ? { private: true } : {}),
      ...(before?.lastAt ? { lastAt: before.lastAt } : {}),
      ...(before?.firstMessage ? { firstMessage: before.firstMessage } : {}),
      pending: before?.pending ?? [],
    }
    if (!row || before?.title !== source.title) {
      drop(key, 'title')
      insert.run(key, 'title', '{}', 'title', 0, 0, source.title)
    }
    const file = typeof source.transcript === 'string' ? await openableTranscript(root, source.transcript, config.validate) : undefined
    let { size, offset, headLen, head, parts } = { size: row?.size ?? 0, offset: row?.offset ?? 0, headLen: row?.headLen ?? 0, head: row?.head ?? null, parts: row?.parts ?? 0 }
    try {
      if (!file) throw new Error(englishT('sources:runtimeSearch.transcriptMissing'))
      const stat = await fs.stat(file)
      const same = row?.transcript === file
      if (!same || stat.size !== size) {
        const appended = same && stat.size > offset && headLen > 0 && head === await prefixHash(file, headLen)
        if (!appended) { dropParts(key); offset = 0; parts = 0; meta.pending = []; delete meta.lastAt; delete meta.firstMessage }
        const read = await readTranscriptFrom(file, offset, stat.size)
        for (const part of chatParts(read.text, meta.pending)) {
          parts += 1
          insert.run(key, partSection(parts), JSON.stringify({ ...(part.entryId ? { entryId: part.entryId } : {}), ...(part.at ? { at: part.at } : {}), ...(part.toolCallId ? { toolCallId: part.toolCallId } : {}) }), part.part, parts, parts, part.text)
          if (part.at && (!meta.lastAt || part.at > meta.lastAt)) meta.lastAt = part.at
          if (part.part === 'user' && !meta.firstMessage) meta.firstMessage = part.text.slice(0, 240)
        }
        offset = read.end
        size = stat.size
        headLen = Math.min(HEAD_BYTES, offset)
        head = headLen ? await prefixHash(file, headLen) : null
      }
      save.run(key, source.id, file, size, offset, headLen, head, parts, JSON.stringify(meta))
    } catch {
      // No transcript, or it cannot be read: the chat keeps its title only.
      if (row?.transcript) dropParts(key)
      save.run(key, source.id, null, 0, 0, 0, null, 0, JSON.stringify({ ...meta, pending: [] }))
    }
  }
}
import { chatLink } from '../../shared/cooperateLinks'

function chatHit(meta: ChatMeta, part: SearchChatPart, label: string): WorkspaceSearchChat {
  let detail: { entryId?: string; at?: string; toolCallId?: string } = {}
  try { detail = JSON.parse(label) } catch { /* title */ }
  return {
    id: meta.id, title: meta.title, part, link: chatLink(meta.id, detail.entryId),
    ...(meta.parentId ? { parent: { id: meta.parentId, title: meta.parentTitle ?? '' } } : {}),
    ...(meta.archived ? { archived: true } : {}),
    ...(meta.private ? { private: true } : {}),
    ...(detail.entryId ? { entryId: detail.entryId } : {}),
    ...(detail.toolCallId ? { toolCallId: detail.toolCallId } : {}),
    ...(detail.at ? { at: detail.at } : meta.lastAt && part === 'title' ? { at: meta.lastAt } : {}),
    ...(meta.lastAt ? { lastAt: meta.lastAt } : {}),
    ...(part === 'title' && meta.firstMessage ? { firstMessage: meta.firstMessage } : {}),
    author: chatPartAuthor(part, meta.workerName),
  }
}
/** A plain label agents can read: `Title`, `You · 2026-11-02`, `Pi · 2026-11-02`. */
function chatLabel(chat: WorkspaceSearchChat): string {
  return chat.part === 'title' ? 'Title' : `${chat.author}${chat.at ? ` · ${chat.at.slice(0, 10)}` : ''}`
}
function chatsByKey(db: DatabaseSync): Map<string, ChatMeta> {
  const rows = db.prepare('SELECT key, meta FROM chats').all() as unknown as { key: string; meta: string }[]
  return new Map(rows.map(row => [row.key, JSON.parse(row.meta) as ChatMeta]))
}
/** The chat at a hit's path (`<root>/.cooperate/chats/<id>`), or undefined. */
function chatIdAt(root: string, file: string): string | undefined {
  const relative = path.relative(root, file).split(path.sep)
  return relative.length === 3 && relative[0] === PROJECT_DIR && relative[1] === 'chats' && CHAT_ID.test(relative[2]) ? relative[2] : undefined
}

/** The messages around a chat hit, from the index (the transcript is not
 *  opened): the part and three on each side, or the latest seven. The main
 *  process decides first whether the caller may read the chat. */
async function chatRead(db: DatabaseSync, root: string, id: string, section: string | undefined): Promise<WorkspaceReadResult> {
  const key = chatKey(root, id)
  const row = db.prepare('SELECT meta FROM chats WHERE key=?').get(key) as unknown as { meta: string } | undefined
  if (!row) throw new Error(englishT('sources:runtimeSearch.chatUnavailable'))
  const meta = JSON.parse(row.meta) as ChatMeta
  const all = rows(db, key).filter(part => part.section !== 'title')
  let window = all.slice(-7)
  if (section !== undefined) {
    const at = all.findIndex(part => part.section === section)
    if (at < 0) throw new Error(englishT('sources:runtimeSearch.sectionUnknown', { section: String(section) }))
    window = all.slice(Math.max(0, at - 3), at + 4)
  }
  const sections = window.map(({ path: _path, ...part }) => {
    const detail = (() => { try { return JSON.parse(part.label) as { at?: string } } catch { return {} } })()
    const author = chatPartAuthor(part.kind as SearchChatPart, meta.workerName)
    return { ...part, label: `${author}${detail.at ? ` · ${detail.at.slice(0, 16).replace('T', ' ')}` : ''}`, startLine: Number(part.startLine), endLine: Number(part.endLine) }
  })
  return { sourcePath: key, format: 'chat', text: sections.map(part => `${part.label}\n${part.text}`).join('\n\n'), sections }
}
// -----------------------------------------------------------------------------
// Artifacts
// -----------------------------------------------------------------------------

/** An artifact's name in the index. Never opened: only its label is kept. */
const artifactKey = (root: string, id: string): string => path.join(root, PROJECT_DIR, 'artifacts', id)
const validArtifacts = (requested: WorkspaceSearchArtifactSource[]): WorkspaceSearchArtifactSource[] => {
  const seen = new Set<string>()
  return requested.filter(source => source && typeof source.id === 'string' && ARTIFACT_ID_PATTERN.test(source.id) && typeof source.label === 'string'
    && !seen.has(source.id) && !!seen.add(source.id))
}
/** The folder of every artifact the workspace's own registry names, read
 *  straight from `.cooperate/artifacts/registry.json`. Nothing if it cannot be read. */
function registryFolders(root: string): string[] {
  try {
    // One small file, read at once rather than queued behind the files being indexed.
    const registry = JSON.parse(readFileSync(path.join(root, PROJECT_DIR, 'artifacts', 'registry.json'), 'utf8')) as unknown
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) return []
    return Object.values(registry as Record<string, unknown>).map(entry => (entry && typeof entry === 'object' ? (entry as { path?: unknown }).path : undefined))
      .filter((folder): folder is string => typeof folder === 'string')
  } catch { return [] }
}
/** The artifact folders inside the workspace, absolute. Without a list (a
 *  status call), the folders known from the last search and those the registry
 *  names now, so a folder kept since the last search is not read either (INV-05). */
function artifactFolderPaths(db: DatabaseSync, root: string, requested?: WorkspaceSearchArtifactSource[]): string[] {
  const folders = requested
    ? validArtifacts(requested).map(source => source.folder)
    : [...(db.prepare('SELECT folder FROM artifacts').all() as unknown as { folder: string | null }[]).map(row => row.folder), ...registryFolders(root)]
  return folders.filter((folder): folder is string => typeof folder === 'string' && folder !== '').map(folder => path.resolve(root, folder)).filter(folder => inside(root, folder))
}
/** Bring the index's artifact labels up to date with the list the main process
 *  passed. Without a list, the artifacts known from the last search are kept. */
function reconcileArtifacts(db: DatabaseSync, root: string, requested?: WorkspaceSearchArtifactSource[]): void {
  if (!requested) return
  const { remove, insert } = sectionStore(db)
  const known = new Map((db.prepare('SELECT key, label, folder FROM artifacts').all() as unknown as { key: string; label: string; folder: string | null }[]).map(row => [row.key, row]))
  const sources = new Map(validArtifacts(requested).map(source => [artifactKey(root, source.id), source]))
  for (const key of known.keys()) if (!sources.has(key)) { remove.run(key); db.prepare('DELETE FROM artifacts WHERE key=?').run(key) }
  const save = db.prepare('INSERT OR REPLACE INTO artifacts(key,id,label,folder) VALUES (?,?,?,?)')
  for (const [key, source] of sources) {
    const before = known.get(key)
    const folder = typeof source.folder === 'string' ? source.folder : null
    if (before?.label === source.label && before.folder === folder) continue
    if (before?.label !== source.label) { remove.run(key); insert.run(key, 'label', '', 'label', 0, 0, source.label) }
    save.run(key, source.id, source.label, folder)
  }
}
function artifactsByKey(db: DatabaseSync): Map<string, WorkspaceSearchArtifact> {
  const rows = db.prepare('SELECT key, id, label FROM artifacts').all() as unknown as { key: string; id: string; label: string }[]
  return new Map(rows.map(row => [row.key, { id: row.id, label: row.label }]))
}
/** An artifact hit carries the artifact and nothing else: no section, no
 *  snippet. `path` is the index's own key; the main process blanks it. */
const artifactHit = (key: string, artifact: WorkspaceSearchArtifact, score?: number): WorkspaceSearchHit =>
  ({ path: key, section: '', sectionLabel: '', ...(score === undefined ? {} : { score }), snippet: '', artifact })
/** A label ranks like a chat or card title. */
const ARTIFACT_WEIGHT = 2

function pagination(options: WorkspaceSearchOptions): { limit: number; offset: number } {
  const limit = options.limit ?? 20
  const offset = options.cursor === undefined ? 0 : Number(options.cursor)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error(englishT('sources:runtimeSearch.limitRange'))
  if (!Number.isSafeInteger(offset) || offset < 0 || (options.cursor !== undefined && !/^\d+$/.test(options.cursor))) throw new Error(englishT('sources:runtimeSearch.invalidCursor'))
  return { limit, offset }
}
/** Weighted rank = bm25 × weight; FTS5 ranks are negative, so a bigger
 *  weight ranks higher. A title beats a description beats a comment. */
const PART_WEIGHT: Record<SearchItemPart, number> = { name: 2, title: 2, description: 1, linkNote: 0.8, comment: 0.6 }
/** A chat's title ranks like a card title; what was said like a description;
 *  a web result like a comment. */
const CHAT_WEIGHT: Record<SearchChatPart, number> = { title: 2, user: 1, reply: 1, webResult: 0.6, pageRead: 0.6 }

/** What a hit in an item file carries: the board or map part, or the extension's record. */
function itemFields(meta: NonNullable<OwnedFile['meta']>, kind: string, section: string, label: string): Pick<WorkspaceSearchHit, 'item' | 'record'> {
  if (!isRecordMeta(meta)) return { item: itemHit(meta, kind as SearchItemPart, section) }
  const { record, ...rest } = meta
  const item: WorkspaceSearchExtensionItem = { ...rest, part: label }
  return record === undefined ? { item } : { item, record }
}
function itemHit(meta: BoardMapMeta, part: SearchItemPart, section: string): WorkspaceSearchItem {
  const { comments, ...rest } = meta
  const index = /^comment-(\d+)$/.exec(section)
  const comment = index ? comments[Number(index[1])] : undefined
  return { ...rest, part, ...(comment ? { comment: { index: Number(index![1]), authorId: comment[0], at: comment[1] } } : {}) }
}
function wantedKinds(options: WorkspaceSearchOptions): Set<WorkspaceSearchKind> {
  const kinds = Array.isArray(options.kinds) ? options.kinds.filter(kind => WORKSPACE_SEARCH_KINDS.includes(kind)) : []
  return new Set(kinds.length ? kinds : WORKSPACE_SEARCH_KINDS)
}
function textMatcher(options: WorkspaceSearchOptions): RegExp {
  let source = options.mode === 'regex' ? options.query : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (options.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
  try { return new RegExp(source, options.matchCase ? 'u' : 'iu') } catch (error) { throw new Error(englishT('sources:runtimeSearch.invalidRegex', { detail: String((error as Error).message) })) }
}

export function workspaceSearch(root: string, options: WorkspaceSearchOptions, config: WorkspaceSearchConfig): Promise<WorkspaceSearchResult> {
  if (options.startingPoints) return withDatabase(root, config, async (db, safeRoot) => {
    const folders = options.itemFolders ?? []
    const visible = new Set(folders.filter(f => !f.hidden).map(f => path.resolve(safeRoot, f.path)))
    const surveyed = await survey(db, safeRoot, config, true, folders, undefined, options.artifacts)
    const items: import('../../shared/startingPoints').StartingItem[] = []
    for (const { folder, meta } of ownedFiles(db).values()) {
      if (!visible.has(folder) || !meta) continue
      if (isRecordMeta(meta)) {
        if (!meta.record) items.push({ kind: 'extension', id: meta.id, name: meta.name, archived: meta.archived })
      } else if (meta.kind === 'card' && meta.id) {
        items.push({ kind: 'card', id: meta.id, name: meta.title, board: meta.container.id, archived: meta.archived,
          progress: /^(in[- ]flight|in progress|doing)$/i.test(meta.location ?? ''),
          done: /^(done|complete|finished)$/i.test(meta.location ?? '') })
      } else if (meta.kind === 'map' || meta.kind === 'board') {
        items.push({ kind: meta.kind, id: meta.container.id, name: meta.title, archived: meta.archived, changed: surveyed.changed.get(folder) })
      }
    }
    for (const file of surveyed.files) {
      const changed = surveyed.changed.get(file)
      if (changed !== undefined) items.push({ kind: 'document', id: file, name: path.basename(file), changed })
    }
    return { hits: [], startingPoints: items, stats: stats(db, folders.filter(f => f.hidden).map(f => path.resolve(safeRoot, f.path))) }
  })
  if (typeof options.query !== 'string' || !options.query.trim()) return Promise.reject(new Error(englishT('sources:runtimeSearch.queryRequired')))
  const { limit, offset } = pagination(options)
  const mode = options.mode ?? 'rank'
  if (!['rank', 'regex', 'literal', 'filename'].includes(mode)) return Promise.reject(new Error(englishT('sources:runtimeSearch.invalidMode')))
  return (async () => {
    const safeRoot = await config.validate(root)
    const surveyed = await refresh(safeRoot, config, options.respectIgnore !== false, options.itemFolders, options.chats, options.artifacts)
    return withSafeDatabase(safeRoot, config, db => query(db, safeRoot, surveyed))
  })()
  async function query(db: DatabaseSync, safeRoot: string, surveyed: Survey): Promise<WorkspaceSearchResult> {
    const corpus = new Set(surveyed.files)
    // Positive ripgrep globs override ignore rules; filters may only narrow
    // the reconciled corpus, including its skipped binary filename entries.
    const candidates = new Set((await enumerate(safeRoot, config, options)).filter(file => corpus.has(file)))
    // Board and map folders this caller may read. Without a list from the
    // main process nothing from them is returned. Include patterns name
    // files, so they leave boards and maps out.
    const requested = options.itemFolders ?? []
    const folderKey = (folder: WorkspaceSearchItemFolder) => path.resolve(safeRoot, folder.path)
    const visibleFolders = new Set(requested.filter(folder => folder.hidden !== true).map(folderKey))
    const hiddenFolders = requested.filter(folder => folder.hidden === true).map(folderKey)
    const owned = ownedFiles(db)
    const includesSet = (options.includes ?? []).length > 0
    // Extension results may be narrowed to some extensions.
    const onlyExtensions = Array.isArray(options.extensions) ? new Set(options.extensions.filter(id => typeof id === 'string' && SEARCH_EXTENSION_ID.test(id))) : undefined
    const readable = (file: OwnedFile): boolean => visibleFolders.has(file.folder) && !includesSet
      && (file.meta === null || options.includeArchived === true || !file.meta.archived)
    // Chats this caller may see. Without a list from the main process none is returned.
    const chats = chatsByKey(db)
    const visibleChats = new Set((options.chats ?? []).filter(chat => chat && chat.hidden !== true && (!chat.archived || options.includeArchived)).map(chat => chatKey(safeRoot, chat.id)))
    const chatReadable = (key: string): boolean => visibleChats.has(key) && !includesSet
    // Artifacts, by label. Without a list from the main process none is returned.
    const artifacts = artifactsByKey(db)
    const visibleArtifacts = new Set(validArtifacts(options.artifacts ?? []).map(source => artifactKey(safeRoot, source.id)))
    const artifactReadable = (key: string): boolean => visibleArtifacts.has(key) && !includesSet
    const kindOf = (file: string): WorkspaceSearchKind => {
      if (chats.has(file)) return 'chat'
      if (artifacts.has(file)) return 'artifact'
      const meta = owned.get(file)?.meta
      return !meta ? 'file' : isRecordMeta(meta) ? 'extension' : meta.container.kind
    }
    const kinds = wantedKinds(options)
    const wanted = (file: string): boolean => {
      if (!kinds.has(kindOf(file))) return false
      const meta = owned.get(file)?.meta
      return !onlyExtensions?.size || !meta || !isRecordMeta(meta) || onlyExtensions.has(meta.extension)
    }
    /** The extensions with results, most first: the extension count split by extension. */
    const extensionCounts = (paths: Iterable<string>): { extensions?: WorkspaceSearchExtensionCount[] } => {
      const counts = new Map<string, number>()
      for (const file of new Set(paths)) {
        const meta = owned.get(file)?.meta
        if (meta && isRecordMeta(meta)) counts.set(meta.extension, (counts.get(meta.extension) ?? 0) + 1)
      }
      const extensions = [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
      return extensions.length ? { extensions } : {}
    }
    const status = { ...stats(db, hiddenFolders), ...indexingStatus(safeRoot) }
    /** `extension` is there only when an extension's record matched. */
    const kindCounts = (paths: Iterable<string>): WorkspaceSearchKindCounts => {
      const counts: WorkspaceSearchKindCounts = { file: 0, board: 0, map: 0, chat: 0, artifact: 0 }
      for (const file of new Set(paths)) { const kind = kindOf(file); counts[kind] = (counts[kind] ?? 0) + 1 }
      return counts
    }
    let hits: WorkspaceSearchHit[] = []
    let truncated = false
    if (mode === 'rank') {
      const tokens = options.query.match(/[\p{L}\p{N}_]+/gu) ?? []
      if (tokens.length) {
        const query = tokens.map(token => `"${token.replace(/"/g, '""')}"`).join(' OR ')
        const ranked = db.prepare("SELECT path,section,label,kind,startLine,bm25(sections) rank,snippet(sections,6,'','',' … ',32) snippet FROM sections WHERE sections MATCH ? ORDER BY rank,path,CAST(startLine AS INTEGER)").all(query) as unknown as { path: string; section: string; label: string; kind: string; startLine: number; rank: number; snippet: string }[]
        const weighted: (typeof ranked[number] & { weighted: number })[] = []
        for (const row of ranked) {
          if (chats.has(row.path)) {
            if (chatReadable(row.path)) weighted.push({ ...row, weighted: row.rank * (CHAT_WEIGHT[row.kind as SearchChatPart] ?? 1) })
            continue
          }
          if (artifacts.has(row.path)) {
            if (artifactReadable(row.path)) weighted.push({ ...row, weighted: row.rank * ARTIFACT_WEIGHT })
            continue
          }
          const file = owned.get(row.path)
          if (file ? !readable(file) : !candidates.has(row.path)) continue
          // An extension item's own name ranks like a board's name; its records' text like a description.
          const weight = !file?.meta ? 1 : isRecordMeta(file.meta) ? (row.kind === 'name' ? PART_WEIGHT.name : 1) : PART_WEIGHT[row.kind as SearchItemPart] ?? 1
          weighted.push({ ...row, weighted: row.rank * weight })
        }
        weighted.sort((a, b) => a.weighted - b.weighted || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || Number(a.startLine) - Number(b.startLine))
        // Normalize over every eligible match before document grouping/paging.
        // FTS5's best BM25 rank is the most negative value.
        const bestRank = weighted[0]?.weighted ?? 0
        const documents = new Map<string, WorkspaceSearchHit[]>()
        for (const row of weighted) {
          const meta = owned.get(row.path)?.meta
          const score = bestRank < 0 ? row.weighted / bestRank : 1
          const chatMeta = chats.get(row.path)
          const chat = chatMeta ? chatHit(chatMeta, row.kind as SearchChatPart, row.label) : undefined
          const artifact = artifacts.get(row.path)
          const hit: WorkspaceSearchHit = artifact ? artifactHit(row.path, artifact, score) : chat
            ? { path: row.path, section: row.section, sectionLabel: chatLabel(chat), score, snippet: row.snippet.slice(0, 240), chat }
            : meta
            ? { path: row.path, section: row.section, sectionLabel: row.label, score, snippet: row.snippet.slice(0, 240), ...itemFields(meta, row.kind, row.section, row.label) }
            : { path: row.path, section: row.section, sectionLabel: row.label, score, snippet: row.snippet.slice(0, 240), line: Number(row.startLine) }
          if (!documents.has(row.path)) documents.set(row.path, [])
          documents.get(row.path)!.push(hit)
        }
        const counts = kindCounts(documents.keys())
        const groups = [...documents].filter(([file]) => wanted(file)).map(([, group]) => group)
        hits = groups.slice(offset, offset + limit).flat()
        return { hits, stats: status, kindCounts: counts, ...extensionCounts(documents.keys()), ...(groups.length > offset + limit ? { cursor: String(offset + limit) } : {}) }
      }
    } else if (mode === 'filename') {
      const query = options.matchCase ? options.query : options.query.toLowerCase()
      hits = [...candidates].filter(file => (options.matchCase ? path.basename(file) : path.basename(file).toLowerCase()).includes(query)).sort().map(file => ({ path: file, section: '', sectionLabel: '', snippet: '' }))
    } else {
      const manifest = db.prepare("SELECT path,format FROM manifest WHERE state='indexed' ORDER BY path").all() as unknown as { path: string; format: string }[]
      const eligible = manifest.filter(file => candidates.has(file.path))
      const sectionMap = new Map(eligible.map(file => [file.path, rows(db, file.path)]))
      // A cloud-only file is searched from its indexed text: ripgrep would download it.
      const fromIndex = (file: { path: string; format: string }): boolean => file.format !== 'text' || surveyed.onlineOnly.has(file.path)
      const plain = eligible.filter(file => !fromIndex(file)).map(file => file.path)
      const passes: ({ paths: string[] } | { text: string; path: string })[] = []
      if (plain.length) {
        // Bound argv size while avoiding one subprocess per plain-text file.
        let batch: string[] = [], length = 0
        for (const file of plain) {
          if (length + file.length > 24_000 && batch.length) { passes.push({ paths: batch }); batch = []; length = 0 }
          batch.push(file); length += file.length + 1
        }
        if (batch.length) passes.push({ paths: batch })
      }
      for (const file of eligible.filter(fromIndex)) passes.push({ text: sectionMap.get(file.path)!.map(row => row.text).join('\n'), path: file.path })
      for (const input of passes) {
        const files = await new Promise<SearchFileResult[]>((resolve, reject) => {
          const matches: SearchFileResult[] = []
          runRipgrepSearch(config.rgPath, { query: options.query, isRegex: mode === 'regex', matchCase: options.matchCase ?? false, wholeWord: options.wholeWord ?? false, respectIgnore: options.respectIgnore !== false, maxResults: Math.max(1, 2000 - hits.length) }, safeRoot, [], {
            onBatch: batch => matches.push(...batch),
            onDone: (result, error) => { truncated ||= result.truncated; if (error) reject(new Error(error)); else resolve(matches) },
          }, input, true)
        })
        for (const result of files) for (const line of result.lines) {
          if (!line.ranges.length) continue
          const section = sectionMap.get(result.path)?.find(row => line.line >= Number(row.startLine) && line.line <= Number(row.endLine))
          if (!section) continue
          // The first match's start (a character offset, ripgrepParser converts
          // bytes); the snippet is windowed 60 characters before it, so the
          // 1-based column travels separately (GAP-008).
          const matchStart = line.ranges[0]?.start ?? 0
          const windowStart = Math.max(0, matchStart - 60)
          hits.push({ path: result.path, section: section.section, sectionLabel: section.label, snippet: line.text.slice(windowStart, windowStart + 240), line: line.line, column: matchStart + 1 })
        }
        if (hits.length >= 2000) { truncated = true; break }
      }
      hits.sort((a, b) => a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0))
      // Board and map parts: each matching part is one hit, matched here
      // rather than by ripgrep so frontmatter never takes part. Ordered after
      // files, by board or map, then item, then part.
      const ownedPaths = [...owned].filter(([, file]) => readable(file))
      if (ownedPaths.length && hits.length < 2000) {
        const matcher = textMatcher(options)
        const order = ([file, { meta }]: [string, OwnedFile]) => !meta ? ['', path.basename(file), file]
          : isRecordMeta(meta) ? [meta.name, meta.summary ?? '', file]
          : [meta.container.name, meta.kind === 'board' || meta.kind === 'map' ? '' : meta.title, file]
        ownedPaths.sort((a, b) => { const x = order(a), y = order(b); return x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]) || x[2].localeCompare(y[2]) })
        for (const [file, owner] of ownedPaths) {
          for (const section of rows(db, file)) {
            const lines = section.text.split('\n')
            for (const [index, textLine] of lines.entries()) {
              const match = matcher.exec(textLine)
              if (!match) continue
              const windowStart = Math.max(0, match.index - 60)
              hits.push({
                path: file, section: section.section, sectionLabel: section.label,
                snippet: textLine.slice(windowStart, windowStart + 240), column: match.index + 1,
                ...(owner.meta ? itemFields(owner.meta, section.kind, section.section, section.label) : { line: Number(section.startLine) + index }),
              })
              break
            }
            if (hits.length >= 2000) { truncated = true; break }
          }
          if (truncated) break
        }
      }
      // Chats: each matching part is one hit, after files, boards and maps,
      // ordered by chat title, then part.
      const chatKeys = [...chats].filter(([key]) => chatReadable(key)).sort((a, b) => a[1].title.localeCompare(b[1].title) || a[0].localeCompare(b[0]))
      if (chatKeys.length && !truncated && hits.length < 2000) {
        const matcher = textMatcher(options)
        for (const [key, meta] of chatKeys) {
          for (const section of rows(db, key)) {
            for (const textLine of section.text.split('\n')) {
              const match = matcher.exec(textLine)
              if (!match) continue
              const windowStart = Math.max(0, match.index - 60)
              const chat = chatHit(meta, section.kind as SearchChatPart, section.label)
              hits.push({ path: key, section: section.section, sectionLabel: chatLabel(chat), snippet: textLine.slice(windowStart, windowStart + 240), column: match.index + 1, chat })
              break
            }
            if (hits.length >= 2000) { truncated = true; break }
          }
          if (truncated) break
        }
      }
      // Artifacts last, by label: one hit each, matched on the label alone. They
      // are matched whatever the file results did: at most one hit per artifact,
      // so a search that fills the file limit still shows them, counts them, and
      // returns them to a caller that asked for artifacts only (REQ-027.1, .5, .6).
      const artifactKeys = [...artifacts].filter(([key]) => artifactReadable(key)).sort((a, b) => a[1].label.localeCompare(b[1].label) || a[0].localeCompare(b[0]))
      if (artifactKeys.length) {
        const matcher = textMatcher(options)
        for (const [key, artifact] of artifactKeys) {
          matcher.lastIndex = 0
          if (matcher.test(artifact.label)) hits.push(artifactHit(key, artifact))
        }
      }
    }
    const counts = kindCounts(hits.map(hit => hit.path))
    const extensions = extensionCounts(hits.map(hit => hit.path))
    hits = hits.filter(hit => wanted(hit.path))
    return { hits: hits.slice(offset, offset + limit), stats: status, kindCounts: counts, ...extensions, ...(hits.length > offset + limit ? { cursor: String(offset + limit) } : {}), ...(truncated ? { truncated } : {}) }
  }
}
