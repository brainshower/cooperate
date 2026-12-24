import { randomBytes } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { t } from '../../shared/i18n'
import type { By, HistoryEntry, InterruptedChangeNotice, LoggedChange } from '../../shared/extensionData'
import { appendHistory, probeHistory } from '../extensionData/history'
import { localItemFs } from '../extensionData/itemFs'
import { canWrite, fingerprintOf, readOnce, SourceError, sourceText, target } from './fileSafety'
import { withSourceHolds } from './hold'
import { writeJsonAtomicSync } from '../writeJsonAtomic'
import { flushFile, isFileMetadata, readMetadata, syncPath, type FileMetadata } from './fileMetadata'
import { ABSENT, childState, prepareChildUndo } from './folderUndo'
import { finishTrashRestore } from './engines/markdownFolder/trash'
import { swapper, writeSourceCopy, type BeforeChildChange, type BeforeSourceSwap } from './safeWrite'

/** Main-process bindings resolved from the item's grants and registry on each call. */
export interface SourceActionWorkspace {
  trackRecordWrite?: (path: string, fingerprint: string | null) => void
  /** Called as soon as a connected file has been swapped, so the watcher knows CoOperate wrote it
   *  before it can see the change. Never throws into the writer. */
  sourceWritten?: (entryId: string) => void
  withItemLock?: <T>(work:()=>Promise<T>)=>Promise<T>
  scratchTrash?:string
  mcpSources?: Record<string,{read(tool:string,args:Record<string,unknown>):Promise<unknown>;write(tool:string,args:Record<string,unknown>):Promise<unknown>
    /** Why an action of this access can't use the source now, without calling the server. */
    status?(access:'read'|'write'):{code:string;message:string}|undefined}>
  workspaceRoot: string
  itemId: string
  itemKind?: string
  itemFolder: string
  /** Display-only paths previously saved with the item; these never grant access. */
  missingNames?: Record<string,string>
  /** Display-only titles of the sources the extension declares, for a source no longer connected. */
  sourceTitles?: Record<string,string>
  by: By
  bindings: Record<string, { entryId: string; path: string; folder?:boolean; access?: 'read' | 'read-write'; tested?: boolean; lastAppFingerprint?: string; sheet?: string }>
}

interface SavedFile {
  entry: string
  sources: string[]
  sequence: number
  child?: string
  trashReceipt?: string
  /** Captured when a child is removed outside the Trash, so its undo can rebuild it as it was. */
  metadata?: FileMetadata
  before: string
  after: string
  // During a multi-step change to one file, either side of the last atomic
  // rename can be on disk if the process ends in the middle.
  preceding: string
}
interface Journal {
  item: string
  change: string
  state: 'pending' | 'complete' | 'undone'
  files: SavedFile[]
  serverChanges?: string[]
  /** Who made the change, so a change resolved after a crash is logged as theirs. */
  by?: By
  /** Set just before the first file of an undo goes back, and cleared once the undo is over: one
   *  the app stopped part way through is finished at the next start (§7.4). */
  undoing?: { by: By; keepOwnRecords?: boolean }
}

/** Items with a change of this session kept pending, because an own record couldn't be put back. */
const kept = new Set<string>()
const keptKey = (workspaceRoot: string, item: string) => JSON.stringify([workspaceRoot, item])
export const hasKeptChange = (workspaceRoot: string, item: string) => kept.has(keptKey(workspaceRoot, item))

const CHANGE = /^ch_[0-9a-f]{16}$/
const ENTRY = /^[a-zA-Z0-9_-]{1,128}$/
const HASH = /^[a-f0-9]{64}$/
const BLOB = /^(\d{12})-(ch_[a-f0-9]{16})\.snapshot$/
const MAX_SNAPSHOTS = 20
const isChild = (name: unknown): name is string => typeof name === 'string' && !!name && name !== '.' && name !== '..' && !/[\\/\0]/.test(name)
const disk = localItemFs()
const expired = () => new SourceError('expired', { key: 'sources:undo.expired' })
const root = (w: SourceActionWorkspace) => join(w.workspaceRoot, PROJECT_DIR, 'sources')
const manifest = (w: SourceActionWorkspace, change: string) => join(root(w), 'changes', change + '.json')
const snapshots = (w: SourceActionWorkspace, entry: string) => join(root(w), 'snapshots', entry)
const blob = (w: SourceActionWorkspace, f: SavedFile, change: string) =>
  join(snapshots(w, f.entry), String(f.sequence).padStart(12, '0') + '-' + change + '.snapshot')

function writeJournal(w: SourceActionWorkspace, journal: Journal) {
  const dest = manifest(w, journal.change)
  writeJsonAtomicSync(dest, journal, { mode: 0o600 })
  flushFile(dest)
  syncPath(dirname(dest))
}

function loadJournal(w: SourceActionWorkspace, change: string): Journal {
  if (!CHANGE.test(change)) throw expired()
  const path = manifest(w, change)
  if (!existsSync(path)) throw expired()
  let j: Journal
  try { j = JSON.parse(readFileSync(path, 'utf8')) } catch { throw expired() }
  if (j?.item !== w.itemId || j.change !== change || !['pending', 'complete'].includes(j.state)
    || !Array.isArray(j.files) || !j.files.length || !j.files.every(f =>
      f && ENTRY.test(f.entry) && Number.isSafeInteger(f.sequence) && f.sequence > 0
      && (f.child === undefined || isChild(f.child))
      && [f.before, f.after, f.preceding].every(value => HASH.test(value) || (f.child && value === ABSENT))
      && (f.trashReceipt === undefined || typeof f.trashReceipt === 'string' && !!f.child)
      && (f.metadata === undefined || isFileMetadata(f.metadata) && !!f.child)
      && Array.isArray(f.sources) && f.sources.length && f.sources.every(s => typeof s === 'string'))) throw expired()
  return j
}

function appendChange(w: SourceActionWorkspace, journal: Journal, undo: boolean) {
  const changes: LoggedChange[] = journal.files.flatMap(file => {
    if (file.entry !== 'records_' + w.itemId || !file.child) return []
    const action = undo ? 'restore' : file.before === ABSENT ? 'add' : file.after === ABSENT ? 'remove' : 'edit'
    return [{action, record: basename(file.child, '.md'), kind: file.sources[0]}]
  })
  if (!changes.length || journal.files.some(file => file.entry !== 'records_' + w.itemId)) {
    changes.push({action: undo ? 'restore' : 'set'})
  }
  const entry: HistoryEntry & { change: string; sources: string[]; undo?: boolean } = {
    at: new Date().toISOString(), by: w.by, change: journal.change,
    sources: [...new Set(journal.files.flatMap(file => file.sources))],
    changes,
    ...(undo && { undo: true }),
  }
  return appendHistory(disk, w.itemFolder, entry)
}

function activePath(w: SourceActionWorkspace, f: SavedFile): string {
  // A hand-edited journal cannot grant a path. Re-check the current item
  // connections, including permission changes made after the original write.
  for (const name of f.sources) {
    const binding = Object.hasOwn(w.bindings, name) && w.bindings[name]
    if (!binding || binding.entryId !== f.entry) throw new SourceError('source-missing', { key: 'sources:undo.reconnect' })
    if (binding.tested === false) throw new SourceError('connector-untested', { key: 'sources:undo.untested' })
    if (binding.access === 'read') throw new SourceError('read-only', { key: 'sources:undo.readOnly' })
  }
  const binding = w.bindings[f.sources[0]]
  const base = target(binding.path)
  if (f.child && !binding.folder) throw new SourceError('source-missing', { key: 'sources:undo.folderGone' })
  return f.child ? join(base, f.child) : base
}

export function announceSwap(workspace: SourceActionWorkspace | undefined, entryId: string | undefined) {
  if (!workspace?.sourceWritten || !entryId) return
  try { workspace.sourceWritten(entryId) } catch { /* The watcher's own record; the write itself stands. */ }
}

function trackOwnRecordWrites(workspace: SourceActionWorkspace, journal: Journal, direction: 'before' | 'after') {
  if (!workspace.trackRecordWrite) return
  const records = join(workspace.itemFolder, 'records')
  for (const file of journal.files) {
    if (!file.child || workspace.bindings[file.sources[0]]?.path !== records) continue
    const path = activePath(workspace, file)
    const fingerprint = file[direction]
    workspace.trackRecordWrite(path, fingerprint === ABSENT ? null : fingerprint)
  }
}

export class SourceChange {
  private readonly journal: Journal
  constructor(private readonly workspace: SourceActionWorkspace) {
    this.journal = { change: 'ch_' + randomBytes(8).toString('hex'), item: workspace.itemId, state: 'pending', files: [], by: workspace.by }
  }

  /** Call inside the source holds, before the first file is replaced. */
  async probe() {
    await probeHistory(disk, this.workspace.itemFolder, new Date().toISOString())
  }

  beforeSwap(source: string): BeforeSourceSwap {
    return (path, original, after) => this.record(source, path, original, after)
  }

  beforeChild(source: string): BeforeChildChange {
    return (path, original, after, receipt) => this.record(source, path, original, after, basename(path), receipt)
  }

  private record(source: string, path: string, original: {bytes:Buffer;fp:string}|null, after: string|null, child?:string, trashReceipt?:string) {
    const w = this.workspace
    const binding = Object.hasOwn(w.bindings, source) && w.bindings[source]
    if (!binding || !ENTRY.test(binding.entryId) || !!child !== !!binding.folder ||
        (child && (!isChild(child) || basename(path) !== child)) || target(binding.path) !== (child ? target(dirname(path)) : path)) {
      throw new SourceError('source-missing', { key: 'sources:undo.fileMismatch' })
    }
    if (binding.tested === false) throw new SourceError('connector-untested', { key: 'sources:undo.untested' })
    if (binding.access === 'read') throw new SourceError('read-only', { key: 'sources:undo.readOnly' })
    const entry = binding.entryId
    const before = original?.fp ?? ABSENT
    if (child && (childState(path).fp !== before || original && fingerprintOf(original.bytes) !== before)) {
      throw new SourceError('changed-since', { key: 'sources:undo.recordChangedBeforeSnapshot' })
    }
    const metadata = child && original && after === null && !trashReceipt ? readMetadata(path) : undefined
    const saved = this.journal.files.find(file => file.entry === entry && file.child === child)
    if (saved) {
      if (before !== saved.after) throw new SourceError('changed-since', { key: 'sources:undo.changedBetweenSteps' })
      if (!saved.sources.includes(source)) saved.sources.push(source)
      saved.preceding = before
      saved.after = after ?? ABSENT
      if (trashReceipt) saved.trashReceipt = trashReceipt
      if (metadata) saved.metadata = metadata
    } else {
      const dir = snapshots(w, entry)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const names = readdirSync(dir).filter(n => BLOB.test(n)).sort()
      const sequence = Number(names.at(-1)?.slice(0, 12) ?? 0) + 1
      const file = { entry, child, trashReceipt, metadata, sources: [source], sequence, before, after: after ?? ABSENT, preceding: before }
      this.journal.files.push(file)
      const savedPath = blob(w, file, this.journal.change)
      writeFileSync(savedPath, original?.bytes ?? Buffer.alloc(0), { flag: 'wx', mode: 0o600 })
      flushFile(savedPath)
      syncPath(dir)
    }
    writeJournal(w, this.journal)
  }

  async finish() {
    trackOwnRecordWrites(this.workspace, this.journal, 'after')
    this.journal.state = 'complete'
    writeJournal(this.workspace, this.journal)
    await appendChange(this.workspace, this.journal, false)
    return this.journal.change
  }

  prune() {
    for (const file of this.journal.files) {
      const dir = snapshots(this.workspace, file.entry)
      const blobs = readdirSync(dir).filter(n => BLOB.test(n)).sort()
      const recent = new Set([...new Set(blobs.map(name => BLOB.exec(name)![2]))].slice(-MAX_SNAPSHOTS))
      for (const name of blobs.filter(name => !recent.has(BLOB.exec(name)![2]))) {
        const change = BLOB.exec(name)![2]
        rmSync(manifest(this.workspace, change), { force: true })
        rmSync(join(dir, name), { force: true })
      }
    }
  }

  /** Before anything of a failed action goes back: a journal that may say `complete` says `pending`
   *  again, so a kill from here on is settled at the next start. When even that can't be written,
   *  the answer is no: the change stays as it landed, still undoable. */
  reopen(): boolean {
    if (this.journal.state === 'pending') return true
    const pending = { ...this.journal, state: 'pending' as const }
    try { writeJournal(this.workspace, pending) } catch { return false }
    this.journal.state = 'pending'
    return true
  }

  /** Whether a file of this source went into the journal. */
  recorded(source: string) {
    return this.journal.files.some(file => file.sources.includes(source))
  }

  /** After a failed action, while its holds are still held: puts back, from the saved copies, each
   *  file that still holds what this change wrote, whatever its engine said. Answers the sources
   *  with a file that couldn't be put back, whose change is then kept; with none, it is dropped.
   *  A file of a source that never landed and holds someone else's bytes isn't this change's. */
  settle(landed: ReadonlySet<string>): string[] {
    const w = this.workspace, journal = this.journal
    const left: SavedFile[] = []
    for (const file of [...journal.files].reverse()) {
      const ours = file.sources.some(source => landed.has(source))
      try {
        const path = activePath(w, file)
        if (!ours && ![file.before, file.after, file.preceding].includes(fileState(file, path).fp)) continue
        if (putBackFile(w, journal, file, path)) announceSwap(w, file.entry)
      } catch (error) {
        // A file someone took away before it was swapped isn't this change's either.
        if (ours || (error as SourceError).code !== 'no-file') left.unshift(file)
      }
    }
    if (!left.length) { this.discard(); return [] }
    if (left.some(file => file.entry === 'records_' + w.itemId)) kept.add(keptKey(w.workspaceRoot, w.itemId))
    const settled = journal.files.filter(file => !left.includes(file))
    // Should this fail, the journal names the settled files too: they are found as they were.
    try {
      writeJournal(w, { ...journal, files: left })
      for (const file of settled) rmSync(blob(w, file, journal.change), { force: true })
    } catch { /* What is left stays journalled. */ }
    return [...new Set(left.flatMap(file => file.sources))]
  }

  discard() {
    rmSync(manifest(this.workspace, this.journal.change), { force: true })
    for (const file of this.journal.files) rmSync(blob(this.workspace, file, this.journal.change), { force: true })
  }
}

/** A remote tool cannot participate in local file rollback. Persist only the acknowledged tool name. */
export function rememberServerWrite(workspace: SourceActionWorkspace, change: string | undefined, tool: string) {
  if (!change) return
  const journal = loadJournal(workspace, change)
  journal.serverChanges = [...(journal.serverChanges ?? []), tool]
  writeJournal(workspace, journal)
}

const fileState = (file: SavedFile, path: string) => file.child ? childState(path) : readOnce(path)

function prepareSavedFile(workspace: SourceActionWorkspace, journal: Journal, file: SavedFile, path: string) {
  const current = fileState(file, path)
  if ((journal.state === 'pending' || journal.undoing) && current.fp === file.before) return
  if (current.fp !== file.after && !(journal.state === 'pending' && current.fp === file.preceding)) {
    throw new SourceError('changed-since', { key: 'sources:undo.laterEdit' })
  }
  const savedPath = blob(workspace,file,journal.change)
  if (!existsSync(savedPath)) throw expired()
  const bytes = readFileSync(savedPath)
  if (file.before !== ABSENT && fingerprintOf(bytes) !== file.before) throw new SourceError('check-failed', { key: 'sources:undo.snapshotMismatch' })
  if (file.child) return prepareChildUndo(path,current,file.before === ABSENT ? null : bytes,file.trashReceipt,file.metadata)
  canWrite(path)
  return swapper(path,writeSourceCopy(path,bytes),current.fp,bytes)
}

/** Puts one saved file back, checked; whether anything had to be written for it. */
function putBackFile(w: SourceActionWorkspace, journal: Journal, file: SavedFile, path: string): boolean {
  const prepared = prepareSavedFile(w, journal, file, path)
  try { prepared?.commit() } finally { prepared?.discard() }
  if (fileState(file, path).fp !== file.before) throw new SourceError('check-failed', { key: 'sources:undo.restoredDiffers' })
  // Moved to the Trash part way: the note is where it was, and its name in the Trash goes.
  if (!prepared && file.trashReceipt) finishTrashRestore(file.trashReceipt, path, file.before)
  return !!prepared
}

/** Called while the transaction still holds all its local source paths. Own records retain their Undo. */
export async function restoreFilesAfterServerFailure(workspace: SourceActionWorkspace, change: string) {
  const journal = loadJournal(workspace,change)
  const restored = new Set<SavedFile>()
  const ownRecords = 'records_' + workspace.itemId
  // Marked first, so a crash part way is finished at the next start. Putting back goes on without it.
  try {
    if (journal.files.some(file => file.entry !== ownRecords)) writeJournal(workspace, { ...journal, undoing: { by: workspace.by, keepOwnRecords: true } })
  } catch { /* The files still go back. */ }
  const notPutBack = new Set<string>()
  for (const file of [...journal.files].reverse()) {
    if (file.entry === ownRecords) continue
    try {
      putBackFile(workspace, journal, file, activePath(workspace, file))
      announceSwap(workspace, file.entry)
      restored.add(file)
    } catch { for (const source of file.sources) notPutBack.add(source) }
  }
  const remaining=journal.files.filter(f=>!restored.has(f))
  let recordingError:string|undefined
  try {
    writeJournal(workspace,remaining.length ? {...journal,files:remaining} : {...journal,state:'undone'})
    if (restored.size) await appendChange(workspace,{...journal,files:[...restored]},true)
  } catch (error) { recordingError=(error as Error).message }
  return {recordingError,putBack:[...new Set([...restored].flatMap(f=>f.sources))],notPutBack:[...notPutBack],remaining:remaining.flatMap(f=>f.sources)}
}

export async function undoSourceChange(
  workspace: SourceActionWorkspace, change: string, options: { waitMs?: number; waiting?: (path: string) => void } = {},
) {
  const paths = loadJournal(workspace, change).files.map(f => activePath(workspace, f))
  return withSourceHolds(loadJournal(workspace, change).files.map((file,i) => file.child ? dirname(paths[i]) : paths[i]), async () => {
    // Another writer or undo may have finished while we waited.
    const journal = loadJournal(workspace, change)
    const prepared: Array<{commit():{restore:()=>void};discard():void}> = []
    const restored: Array<{ file: SavedFile; revert: () => void }> = []
    const toRestore: SavedFile[] = []
    let marked: Journal['undoing']
    try {
      for (const file of journal.files) {
        const path = activePath(workspace, file)
        if (!paths.includes(path)) throw new SourceError('changed-since', { key: 'sources:undo.sourceMoved' })
        const preparedFile = prepareSavedFile(workspace,journal,file,path)
        if (preparedFile) {
          prepared.push(preparedFile)
          toRestore.push(file)
        }
      }
      await probeHistory(disk, workspace.itemFolder, new Date().toISOString())
      // From here a crash leaves some files undone: the mark has the next start finish it.
      marked = { by: workspace.by }
      writeJournal(workspace, { ...journal, undoing: marked })
      for (const [i, swap] of prepared.entries()) {
        const reverted = swap.commit()
        const file = toRestore[i]
        announceSwap(workspace, file.entry)
        restored.push({ file, revert: reverted.restore })
        if (fileState(file, activePath(workspace, file)).fp !== file.before) throw new SourceError('check-failed', { key: 'sources:undo.restoredDiffers' })
      }
      writeJournal(workspace, { ...journal, undoing: undefined, state: 'undone' })
      await appendChange(workspace, journal, true)
      trackOwnRecordWrites(workspace, journal, 'before')
      return { ok: true as const, action: 'undo', change, changed: journal.files.flatMap(f => f.sources),
        ...(journal.serverChanges?.length && {serverChanges:journal.serverChanges,message:sourceText({ key: 'sources:undo.serverChangesRemain' })}) }
    } catch (error) {
      const putBack: string[] = [], notPutBack: string[] = []
      for (const { file, revert } of restored.reverse()) {
        try { revert(); putBack.push(...file.sources); announceSwap(workspace, file.entry) } catch { notPutBack.push(...file.sources) }
      }
      // An undo that couldn't be taken back stays marked: asking again, or the next start, finishes it.
      if (marked) try { writeJournal(workspace, notPutBack.length ? { ...journal, undoing: marked } : journal) } catch { /* The mark stays. */ }
      if (notPutBack.length) throw new SourceError('write-failed', { key: 'sources:undo.notPutBack' }, { putBack, notPutBack })
      throw error
    } finally {
      for (const swap of prepared) swap.discard()
    }
  }, options)
}

/** Changes whose journal is still pending, or marked as being undone, because the app stopped
 *  between steps of a write or of an undo (§7.4). */
export function interruptedSourceChanges(workspaceRoot: string): Array<{ change: string; item: string; ownRecords: boolean }> {
  const dir = join(workspaceRoot, PROJECT_DIR, 'sources', 'changes')
  let names: string[]
  try { names = readdirSync(dir) } catch { return [] }
  return names.sort().flatMap(name => {
    const change = name.slice(0, -'.json'.length)
    if (!name.endsWith('.json') || !CHANGE.test(change)) return []
    try {
      const j = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      return (j?.state === 'pending' || j?.state === 'complete' && j.undoing) && j.change === change && typeof j.item === 'string' ? [{ change, item: j.item, ownRecords: j.files?.some?.((file: SavedFile) => file?.entry === 'records_' + j.item) === true }] : []
    } catch { return [] }
  })
}

/** How the band names a source it can no longer reach: the file name the item still records,
 *  else the source's title from the extension's declaration, never its internal id. */
function shownSourceName(w: SourceActionWorkspace, source: string): string {
  const recorded = w.missingNames && Object.hasOwn(w.missingNames, source) ? w.missingNames[source] : undefined
  const title = w.sourceTitles && Object.hasOwn(w.sourceTitles, source) ? w.sourceTitles[source] : undefined
  return recorded || title || t('extensions:bands.interruptedSource')
}

export interface InterruptedChange {
  change: string
  /** Sources a swap had changed, now put back from their working snapshots. */
  putBack: string[]
  /** Sources changed since the crash (or no longer connected), left as they are. */
  leftChanged: string[]
  /** For the item's band, when something was left changed: the files left as they are. */
  notice?: InterruptedChangeNotice
}

/** Resolves a change the app stopped part way through, as the failed action would have (REQ-027):
 *  each source a swap changed is put back while it still holds exactly what was written, and the
 *  change is dropped. A source changed since then is left as it is; the change is logged for it
 *  and kept, so it isn't silently lost. Answers nothing when the change isn't pending (any more). */
export async function recoverInterruptedChange(workspace: SourceActionWorkspace, change: string): Promise<InterruptedChange | undefined> {
  let first: Journal
  try { first = loadJournal(workspace, change) } catch { return undefined }
  if (first.state !== 'pending' && !first.undoing) return undefined
  // Put-backs restore what was there before the action, whatever its connection's test state.
  const bindings: SourceActionWorkspace['bindings'] = Object.create(null)
  for (const [name, binding] of Object.entries(workspace.bindings)) bindings[name] = { ...binding, tested: true }
  for (const file of first.files) {
    if (file.entry !== 'records_' + workspace.itemId) continue
    for (const name of file.sources) if (!Object.hasOwn(bindings, name)) {
      bindings[name] = { entryId: file.entry, path: join(workspace.itemFolder, 'records'), folder: true, tested: true }
    }
  }
  const w: SourceActionWorkspace = { ...workspace, bindings, by: first.undoing?.by ?? first.by ?? workspace.by }
  const paths = first.files.flatMap(file => { try { const path = activePath(w, file); return [file.child ? dirname(path) : path] } catch { return [] } })
  return withSourceHolds(paths, async () => {
    // A writer in this process may have finished while we waited.
    let journal: Journal
    try { journal = loadJournal(w, change) } catch { return undefined }
    const { undoing } = journal
    if (journal.state !== 'pending' && !undoing) return undefined
    const ownRecords = 'records_' + w.itemId
    const back: SavedFile[] = [], swappedBack: SavedFile[] = [], left: Array<{ file: SavedFile; name: string }> = []
    const stays = undoing?.keepOwnRecords ? journal.files.filter(file => file.entry === ownRecords) : []
    for (const file of [...journal.files].reverse()) {
      if (stays.includes(file)) continue
      let name = file.child ?? shownSourceName(w, file.sources[0])
      try {
        const path = activePath(w, file)
        name = basename(path)
        const swapped = putBackFile(w, journal, file, path)
        back.push(file)
        if (swapped) swappedBack.push(file)
      } catch { left.unshift({ file, name }) }
    }
    trackOwnRecordWrites(w, { ...journal, files: swappedBack }, 'before')
    kept.delete(keptKey(w.workspaceRoot, w.itemId))
    const putBack = [...new Set(swappedBack.flatMap(file => file.sources))]
    const remaining = journal.files.filter(file => !back.includes(file))
    const rest: Journal = { ...journal, undoing: undefined, state: 'complete', files: remaining }
    // Logged first: a crash in between logs it twice rather than not at all. An undo is logged for
    // what went back; a write that never finished, for what was left as it is.
    if (undoing) { if (back.length) await appendChange(w, { ...journal, files: journal.files.filter(file => back.includes(file)) }, true) }
    else if (left.length) await appendChange(w, rest, false)
    if (remaining.length) writeJournal(w, rest)
    else rmSync(manifest(w, change), { force: true })
    for (const file of back) rmSync(blob(w, file, change), { force: true })
    if (!left.length) return { change, putBack, leftChanged: [] }
    return {
      change, putBack, leftChanged: [...new Set(left.flatMap(({ file }) => file.sources))],
      notice: { change, files: [...new Set(left.map(({ name }) => name))], putBack: back.length > 0 },
    }
  })
}
