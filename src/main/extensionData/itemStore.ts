import { englishT } from '../../shared/i18n'
import { isMcpBinding, type ItemSourceBinding, type LookAlikeOffer, type SourceMessage } from '../../shared/extensionData'
// =============================================================================
// Items and their folders (REQ-028, §7.1). An item is one folder an extension
// owns: `item.yaml`, a README, `records/`, `files/` and `.history/`. This is
// the one place that writes them: every change is logged with who made it,
// stamps the registry and is told to whoever listens (INV-02).
// =============================================================================

import { createHash, randomBytes } from 'crypto'
import { parse, stringify } from 'yaml'
import { BRAND } from '../../shared/brand'
import { describeRecordKind, type ExtensionDeclaration } from '../../shared/extensionDeclaration'
import {
  ITEM_ID_PATTERN, UPGRADE_STEP_TIMEOUT_MS, type By, type DataChangeSet, type ExtensionItemView, type ItemFile, type ItemRegistryEntry,
  type LoggedChange, type ReadOnlyReason,
} from '../../shared/extensionData'
import { KeyedLock } from '../keyedLock'
import { Listeners } from './changeDelivery'
import { appendHistory, newestEntry, probeHistory, readHistory } from './history'
import type { ItemFs } from './itemFs'
import { ItemRegistryFile } from './itemRegistry'
import { FILES_DIR, RECORDS_DIR, listRecordIds, kindOfRecordId, recordFilesDir, recordPath, serializeRecord, type StoredRecord } from './records'
import { Refused, refuse, type DataCaller, type ExtensionCatalogue, type ItemEvent, type KnownExtension, type WorkspaceItemsOptions } from './types'

export const ITEM_FILE = 'item.yaml'
export const README_FILE = 'README.md'
/** Work in progress beside an item folder; never an item, discarded at load. */
export const WORK_FOLDER = /^\.upgrade-(itm_[0-9a-f]{6})-(new|old)-[0-9a-f]+$/
/** What a change took out of an item, kept inside it until the change is logged. Never part of the item.
 *  The folder is named after the time of its change, which is the time its log line carries. */
export const STAGING_PREFIX = '.staged-'
const STAGED_AT = /^\.staged-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-/
/** The time of the change a staging folder belongs to, or null for one that doesn't say. */
export function stagedAt(name: string): string | null {
  const match = STAGED_AT.exec(name)
  return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z` : null
}
export const workFolderName = (itemId: string, role: 'new' | 'old'): string => `.upgrade-${itemId}-${role}-${randomBytes(4).toString('hex')}`

/** The walk of the workspace for item folders (REQ-028.5) never enters these, goes no deeper
 *  than this below the workspace, and stops after this many folders. */
const NOT_WALKED = /^(\..*|node_modules)$/
const WALK_DEPTH = 8
const WALK_FOLDERS = 5000
/** How many folders of one level are listed at a time: on a remote host each listing is a round trip. */
const WALK_AT_ONCE = 16

/** `work` on every entry, at most `atOnce` running, results in the entries' order. Once `stop`
 *  says so no further entry is started (what is running finishes), and the entries never started
 *  have no result. */
async function eachAtOnce<T, R>(entries: readonly T[], atOnce: number, work: (entry: T) => Promise<R>, stop?: () => boolean): Promise<Array<R | undefined>> {
  const results = new Array<R | undefined>(entries.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(atOnce, entries.length) }, async () => {
    while (next < entries.length && !stop?.()) {
      const index = next
      next += 1
      results[index] = await work(entries[index]!)
    }
  }))
  return results
}

/** What a change that was never logged took out of an item and that could not be put back: the
 *  staging folder it is still in, and the ids of the records it holds (their files, their attachments). */
export interface SetAside { folder: string; records: string[] }

export interface LoadedItem {
  id: string
  entry: ItemRegistryEntry
  folder: string
  file: ItemFile
  /** The item's extension, installed or removed; undefined when CoOperate never knew it. */
  known: KnownExtension | undefined
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a binding keeps about its workbook's sheets (REQ-031.9), as far as it is well formed. */
function sheetsOf(binding: Record<string, unknown>): Pick<ItemSourceBinding, 'sheet' | 'sheets' | 'lookAlike'> {
  const names = (value: unknown) => Array.isArray(value) && value.every(name => typeof name === 'string') ? value as string[] : undefined
  const offers = Array.isArray(binding.lookAlike) ? binding.lookAlike.flatMap(offer => isObject(offer) && typeof offer.sheet === 'string'
    && ['offered', 'failed', 'switched', 'kept'].includes(offer.answer as string)
    ? [{ sheet: offer.sheet, answer: offer.answer as LookAlikeOffer['answer'], ...(isObject(offer.failure) && typeof offer.failure.key === 'string'
      && { failure: { key: offer.failure.key as SourceMessage['key'], ...(isObject(offer.failure.params) && { params: offer.failure.params as NonNullable<SourceMessage['params']> }) } }) }] : []) : []
  return { ...(typeof binding.sheet === 'string' && binding.sheet && { sheet: binding.sheet }), ...(names(binding.sheets) && { sheets: names(binding.sheets) }),
    ...(offers.length && { lookAlike: offers }) }
}

export function parseItemFile(text: string): ItemFile | null {
  let raw: unknown
  try { raw = parse(text) } catch { return null }
  if (!isObject(raw) || typeof raw.extension !== 'string' || typeof raw.kind !== 'string') return null
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    extension: raw.extension, kind: raw.kind,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : 'Untitled',
    description: typeof raw.description === 'string' ? raw.description : '',
    ...(Array.isArray(raw.interruptedChanges) && {interruptedChanges: raw.interruptedChanges.flatMap(notice =>
      isObject(notice) && typeof notice.change === 'string' && Array.isArray(notice.files) && notice.files.every(name => typeof name === 'string')
        ? [{ change: notice.change, files: notice.files as string[], putBack: notice.putBack === true }] : [])}),
    ...(Array.isArray(raw.standInsSettled) && {standInsSettled: raw.standInsSettled.filter((id): id is string => typeof id === 'string')}),
    ...(isObject(raw.mcpSources) && {mcpSources: Object.fromEntries(Object.entries(raw.mcpSources).flatMap(([id,b]) => isMcpBinding(b) ? [[id,b]] : []))}),
    ...(isObject(raw.sources) ? { sources: Object.fromEntries(Object.entries(raw.sources).flatMap(([id, binding]) =>
      isObject(binding) && typeof binding.entryId === 'string' && typeof binding.path === 'string'
      && (binding.access === 'read' || binding.access === 'read-write')
        ? [[id, { entryId: binding.entryId, path: binding.path, access: binding.access, ...sheetsOf(binding) }]] : [])) } : {}),
    settings: isObject(raw.settings) ? raw.settings : {},
    formatVersion: typeof raw.formatVersion === 'number' && Number.isInteger(raw.formatVersion) && raw.formatVersion >= 1 ? raw.formatVersion : 1,
    created: typeof raw.created === 'string' ? raw.created : '',
    archivedAt: typeof raw.archivedAt === 'string' ? raw.archivedAt : null,
    controllers: Array.isArray(raw.controllers) ? raw.controllers.filter((entry): entry is string => typeof entry === 'string') : [],
  }
}

export function serializeItemFile(file: ItemFile): string {
  return stringify({
    id: file.id, extension: file.extension, kind: file.kind, name: file.name, description: file.description, settings: file.settings,
    ...(file.standInsSettled?.length && {standInsSettled: file.standInsSettled}),
    ...(file.interruptedChanges?.length && {interruptedChanges: file.interruptedChanges}),
    ...(file.mcpSources && Object.keys(file.mcpSources).length ? { mcpSources: file.mcpSources } : {}),
    ...(file.sources && Object.keys(file.sources).length ? { sources: file.sources } : {}),
    formatVersion: file.formatVersion, created: file.created, archivedAt: file.archivedAt, controllers: file.controllers,
  }, { lineWidth: 0 })
}

export function slugOf(name: string): string {
  const slug = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  return slug || 'item'
}

const fieldNote = (field: ReturnType<typeof describeRecordKind>['fields'][number]): string => {
  const notes: string[] = []
  if (field.setBy) notes.push(englishT('extensions:itemStore.hostField', { appName: String(BRAND.name) }))
  if (field.required) notes.push('required')
  if (field.allowed) notes.push(englishT('extensions:itemStore.choices', { choices: String(field.allowed.join(', ')) }))
  if (field.min !== undefined && field.max !== undefined) notes.push(englishT('extensions:itemStore.range', { min: String(field.min), max: String(field.max) }))
  else if (field.min !== undefined) notes.push(englishT('extensions:itemStore.min', { min: String(field.min) }))
  else if (field.max !== undefined) notes.push(englishT('extensions:itemStore.max', { max: String(field.max) }))
  if (field.of) notes.push(englishT('extensions:itemStore.listType', { type: String(field.of) }))
  if (field.to) notes.push(field.to.scope === 'same-item' ? englishT('extensions:itemStore.sameFolderLink', { kind: String(field.to.kind) }) : englishT('extensions:itemStore.crossItemLink', { kind: String(field.to.kind), itemKind: String(field.to.itemKind) }))
  return notes.join('; ')
}

/** What the folder is, its kinds and fields, for a person or a tool that finds it (§7.1). */
export function itemReadme(file: ItemFile, known: KnownExtension | undefined): string {
  const declaration = known?.declaration
  const kind = declaration?.data.itemKinds[file.kind]
  const extensionName = known?.name ?? file.extension
  const lines = [
    `# ${file.name}`, '',
    `This folder is a ${kind?.label ?? file.kind} made with the ${extensionName} extension in ${BRAND.name}. ${BRAND.name} wrote this file and rewrites it; notes added here are lost.`, '',
    '## What is here', '',
    `- \`${ITEM_FILE}\`: the ${kind?.label ?? file.kind}'s name, description, settings and data format version.`,
    `- \`${RECORDS_DIR}/\`: one markdown file per record. Its kind and fields are in the YAML at the top; its text is below.`,
    `- \`${FILES_DIR}/\`: files attached to records, in a folder named after each record.`,
    '- `.history/`: who changed what, one line per change.', '',
    `Agents and the ${extensionName} panel change these files through ${BRAND.name}, which checks every change against the fields below. A change made by hand is picked up; one that breaks the rules is shown as invalid until it is corrected.`,
  ]
  for (const recordKind of kind?.records ?? []) {
    const record = declaration?.data.recordKinds[recordKind]
    if (!record) continue
    const described = describeRecordKind(record)
    lines.push('', `## ${record.plural} (\`${RECORDS_DIR}/${recordKind}_<id>.md\`)`, '', '| Field | Meaning | Type | Rules |', '|---|---|---|---|')
    for (const field of described.fields) lines.push(`| ${field.name} | ${field.meaning} | ${field.type} | ${fieldNote(field)} |`)
    if (described.body) lines.push(`| (text) | ${described.body.meaning} | ${described.body.type} | ${described.body.required ? 'required' : ''} |`)
  }
  return `${lines.join('\n')}\n`
}

export const hashOf = (content: string): string => createHash('sha256').update(content).digest('hex')

export interface ItemStoreHooks {
  /** An item was registered (made here or found on disk). */
  registered?(itemId: string): void
  /** An item's folder was swapped or moved, so whoever watches it looks again. */
  moved?(itemId: string): void
  /** Start upgrading an item that is behind its extension's format; the run is recorded in `upgrading`. */
  upgrade?(itemId: string): void
  /** Settle what an unfinished action left in an item's own records, with the item's lock held;
   *  throws when it can't, so nothing is built from half-written records. */
  settle?(itemId: string): Promise<void>
}

export class ItemStore {
  readonly fs: ItemFs
  readonly workspacePath: string
  readonly extensions: ExtensionCatalogue
  readonly registry: ItemRegistryFile
  readonly logger: Pick<Console, 'warn' | 'error'> & Partial<Pick<Console, 'info'>>
  readonly changes: Listeners<DataChangeSet>
  readonly itemEvents: Listeners<ItemEvent>
  readonly hooks: ItemStoreHooks = {}
  /** Upgrades in progress, by item; commands on the item wait for them (REQ-034.7). */
  readonly upgrading = new Map<string, Promise<void>>()
  /** Items whose folder CoOperate is replacing or moving right now; they aren't missing. */
  private readonly swapping = new Set<string>()
  /** How many times CoOperate has replaced or moved each item's folder since the workspace opened: a
   *  look at the folder that overlapped one, even one that began and ended meanwhile, can tell. */
  private readonly folderMoves = new Map<string, number>()
  private readonly locks = new KeyedLock()
  private readonly names = new Map<string, string>()
  /** What CoOperate last wrote to each file (null: removed), so a hand edit can be told apart. */
  private readonly tracked = new Map<string, string | null>()
  private lastStamp = 0

  constructor(readonly options: WorkspaceItemsOptions) {
    this.fs = options.fs
    this.workspacePath = options.workspacePath
    this.extensions = options.extensions
    this.logger = options.logger ?? console
    this.registry = new ItemRegistryFile(this.fs, this.workspacePath, this.logger)
    const report = (error: unknown) => this.logger.error('[extension data] a listener failed', error)
    this.changes = new Listeners(report)
    this.itemEvents = new Listeners(report)
  }

  /** Now, as ISO 8601 UTC; never the same twice, so order is always clear. */
  stamp(): string {
    const now = (this.options.now?.() ?? new Date()).getTime()
    this.lastStamp = now > this.lastStamp ? now : this.lastStamp + 1
    return new Date(this.lastStamp).toISOString()
  }

  /** One piece of work at a time per item (or per `#name` for workspace-wide work). */
  lock<T>(key: string, work: () => Promise<T>): Promise<T> { return this.locks.run(key, work) }

  /** Replace or move an item's folder: for as long as `work` runs the folder may be gone from where
   *  the registry says it is, and whoever looks for it there must not take the item for missing. */
  async movingFolder<T>(itemId: string, work: () => Promise<T>): Promise<T> {
    this.swapping.add(itemId)
    this.folderMoves.set(itemId, (this.folderMoves.get(itemId) ?? 0) + 1)
    try { return await work() } finally { this.swapping.delete(itemId) }
  }

  nameOf(itemId: string): string { return this.names.get(itemId) ?? itemId }
  rememberName(itemId: string, name: string): void { this.names.set(itemId, name) }

  /** Whether the caller may know of an extension's items. One CoOperate never knew stays listed. */
  visible(extensionId: string, viewer: DataCaller): boolean {
    return this.extensions.find(extensionId, viewer) !== undefined || this.extensions.get(extensionId) === undefined
  }

  async saveRegistry(): Promise<void> {
    try { await this.registry.save() } catch (error) { this.logger.error('[extension data] could not save the item registry', error) }
  }

  async waitForUpgrade(itemId: string): Promise<void> {
    const running = this.upgrading.get(itemId)
    if (!running) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([running.catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, this.options.upgradeWaitMs ?? UPGRADE_STEP_TIMEOUT_MS) })])
    if (timer) clearTimeout(timer)
  }

  /** The item as it is on disk. Refused with `no-such-item` when it isn't registered or its folder is gone. */
  async item(itemId: string, wait = true): Promise<LoadedItem> {
    if (wait) await this.waitForUpgrade(itemId)
    const entry = this.registry.get(itemId)
    if (!entry) refuse('no-such-item', englishT('extensions:itemStore.itemMissing', { item: String(itemId) }))
    const folder = this.registry.folderOf(entry)
    const text = await this.fs.readText(this.fs.join(folder, ITEM_FILE))
    const file = text === null ? null : parseItemFile(text)
    if (!file) refuse('no-such-item', englishT('extensions:itemStore.unreadableItem', { item: String(this.nameOf(itemId)), itemId: String(itemId), folder: String(entry.path), reason: String(text === null ? 'gone' : 'damaged') }), { missing: true })
    file.id = itemId
    this.names.set(itemId, file.name)
    const known = this.extensions.get(entry.extension)
    // An item behind the installed format is upgraded before anyone reads or changes it (REQ-034.2, .7).
    // A replace makes the new declaration live at once, and its own pass over the items starts a moment
    // later: whoever gets here first starts the upgrade and waits for it like any other.
    if (wait && known?.installed && file.formatVersion < known.declaration.data.formatVersion && !entry.upgradeFailed) {
      if (!this.upgrading.has(itemId)) this.hooks.upgrade?.(itemId)
      if (this.upgrading.has(itemId)) {
        await this.waitForUpgrade(itemId)
        return this.item(itemId, false)
      }
    }
    return { id: itemId, entry, folder, file, known }
  }

  async tryItem(itemId: string, wait = true): Promise<LoadedItem | null> {
    try { return await this.item(itemId, wait) } catch (error) { if (error instanceof Refused) return null; throw error }
  }

  /** An item by id, or by name when that names one item the caller can see. */
  async resolve(reference: unknown, viewer: DataCaller): Promise<LoadedItem> {
    const text = typeof reference === 'string' ? reference.trim() : ''
    if (text === '') refuse('bad-args', englishT('extensions:itemStore.nameItem'))
    if (ITEM_ID_PATTERN.test(text)) {
      const entry = this.registry.get(text)
      if (!entry || !this.visible(entry.extension, viewer)) refuse('no-such-item', englishT('extensions:itemStore.itemMissing', { item: String(text) }))
      return this.item(text)
    }
    const named = (): Array<[string, ItemRegistryEntry]> => {
      const seen = this.registry.all().filter(([, entry]) => this.visible(entry.extension, viewer))
      const exact = seen.filter(([id]) => this.names.get(id) === text)
      return exact.length > 0 ? exact : seen.filter(([id]) => this.names.get(id)?.toLowerCase() === text.toLowerCase())
    }
    let matches = named()
    if (matches.length === 0) {
      // A single kind's one item is named after its extension and is made the first time it is read (REQ-028.3).
      await this.ensureSingles(viewer)
      matches = named()
    }
    if (matches.length > 1) {
      const live = matches.filter(([, entry]) => !entry.archivedAt && !entry.missing)
      if (live.length === 1) matches = live
    }
    if (matches.length === 0) refuse('no-such-item', englishT('extensions:itemStore.nameMissing', { name: String(text) }))
    if (matches.length > 1) {
      const candidates = matches.map(([id, entry]) => ({ id, name: this.nameOf(id), extension: entry.extension, kind: entry.kind }))
      refuse('ambiguous-item', englishT('extensions:itemStore.ambiguousName', { name: String(text), candidates: String(candidates.map(candidate => candidate.id).join(', ')) }), { candidates })
    }
    return this.item(matches[0]![0])
  }

  /** The declaration changes are checked against: the installed one, or the last one a removed extension had. */
  declarationOf(item: LoadedItem): ExtensionDeclaration {
    if (!item.known) refuse('no-such-extension', englishT('extensions:itemStore.extensionUninstalled', { item: String(item.file.name), itemId: String(item.id), extension: String(item.entry.extension) }))
    return item.known.declaration
  }

  /** Why the item can't be changed right now, most pressing first (REQ-018.9). */
  readOnly(item: Pick<LoadedItem, 'entry' | 'file' | 'known'>): ReadOnlyReason | null {
    if (item.known && item.file.formatVersion > item.known.declaration.data.formatVersion) return 'newer-version'
    if (item.entry.upgradeFailed) return 'upgrade-failed'
    if (item.entry.archivedAt) return 'archived'
    return null
  }

  // ---------------------------------------------------------------------------
  // Files
  // ---------------------------------------------------------------------------

  /** Whether a file's content is what CoOperate last wrote there. */
  isOwnWrite(file: string, content: string | null): boolean {
    if (!this.tracked.has(file)) return false
    const known = this.tracked.get(file)
    return content === null ? known === null : known === hashOf(content)
  }
  trackFingerprint(file: string, fingerprint: string | null): void { this.tracked.set(file, fingerprint) }
  track(file: string, content: string | null): void { this.tracked.set(file, content === null ? null : hashOf(content)) }

  /** Take an item's files as they are now for CoOperate's own (after a folder was swapped or moved). */
  async trackFolder(folder: string, previousFolder = folder): Promise<void> {
    for (const file of [...this.tracked.keys()]) if (file.startsWith(previousFolder)) this.tracked.set(file, null)
    const files = [this.fs.join(folder, ITEM_FILE), ...(await listRecordIds(this.fs, folder)).map(id => recordPath(this.fs, folder, id))]
    for (const file of files) {
      const content = await this.fs.readText(file)
      if (content !== null) this.track(file, content)
    }
  }

  private async writeTracked(file: string, content: string): Promise<void> {
    this.track(file, content)
    await this.fs.writeText(file, content)
  }

  async writeItemFile(item: Pick<LoadedItem, 'folder' | 'file' | 'id'>): Promise<void> {
    await this.writeTracked(this.fs.join(item.folder, ITEM_FILE), serializeItemFile(item.file))
    this.names.set(item.id, item.file.name)
  }

  async writeReadme(item: Pick<LoadedItem, 'folder' | 'file' | 'known'>): Promise<void> {
    await this.fs.writeText(this.fs.join(item.folder, README_FILE), itemReadme(item.file, item.known))
  }

  async writeRecord(item: LoadedItem, record: StoredRecord): Promise<void> {
    const order = Object.keys(item.known?.declaration.data.recordKinds[record.kind]?.fields ?? {})
    await this.writeTracked(recordPath(this.fs, item.folder, record.id), serializeRecord(record, order))
  }

  /** Where the change made at `at` keeps what it takes out of an item until its log line is written, so
   *  a failure can put it back (REQ-033 failure mode, REQ-044 "all or none"). Inside the item, so a move
   *  never crosses volumes; named after `at`, so a folder left by a change that never finished can be
   *  told from one whose change was logged (`recoverStaging`). */
  stagingFolder(item: Pick<LoadedItem, 'folder'>, at: string): string {
    return this.fs.join(item.folder, `${STAGING_PREFIX}${at.replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}`)
  }

  /** Take a record's file and its attachments out of the item, into `staging`. */
  async stageRecord(item: LoadedItem, recordId: string, staging: string): Promise<void> {
    const file = recordPath(this.fs, item.folder, recordId)
    this.track(file, null)
    if ((await this.fs.kind(file)) !== null) await this.fs.rename(file, recordPath(this.fs, staging, recordId))
    const files = recordFilesDir(this.fs, item.folder, recordId)
    if ((await this.fs.kind(files)) !== null) await this.fs.rename(files, recordFilesDir(this.fs, staging, recordId))
  }

  /** Put back whatever of a record `stageRecord` moved. */
  async unstageRecord(item: LoadedItem, recordId: string, staging: string): Promise<void> {
    const file = recordPath(this.fs, item.folder, recordId)
    const staged = recordPath(this.fs, staging, recordId)
    if ((await this.fs.kind(staged)) !== null) {
      await this.fs.rename(staged, file)
      const content = await this.fs.readText(file)
      if (content !== null) this.track(file, content)
    }
    const stagedFiles = recordFilesDir(this.fs, staging, recordId)
    if ((await this.fs.kind(stagedFiles)) !== null) await this.fs.rename(stagedFiles, recordFilesDir(this.fs, item.folder, recordId))
  }

  /** The change is logged: what it took out goes for good. */
  async discardStaging(staging: string): Promise<void> {
    await this.fs.remove(staging).catch(error => { this.logger.warn(`[extension data] could not clear ${staging}`, error) })
  }

  /** Staging folders left in an item: the app stopped between a change setting records or attachments
   *  aside and clearing them away. A change whose log line was written happened: what it set aside
   *  goes. One with no log line never happened (INV-02, REQ-044 "all or none"): what it set aside is
   *  put back where it was, unless something is there now. Either way the folder goes. */
  recoverStaging(itemId: string): Promise<void> {
    return this.lock(itemId, async () => { await this.recoverStagingLocked(itemId) })
  }

  /** `recoverStaging` for every registered item, a few at a time: on a remote host each look is a
   *  round trip, and an item with nothing set aside (nearly every one) costs exactly one. */
  async recoverAllStaging(): Promise<void> {
    await eachAtOnce(this.registry.ids(), WALK_AT_ONCE, id => this.recoverStaging(id).catch(error => {
      this.logger.error(`[extension data] could not look for unfinished changes in ${id}`, error)
    }), () => this.closing)
  }

  /** The work of `recoverStaging`, for a caller that holds the item's lock: an upgrade or a revert
   *  builds the item's folder anew, so what is set aside is settled before the old folder goes.
   *  Answers with what is still set aside though its change was never logged, because it could not
   *  be put back: each such folder, and the records (or records' attachments) in it. */
  async recoverStagingLocked(itemId: string): Promise<SetAside[]> {
    const still: SetAside[] = []
    const registered = this.registry.get(itemId)
    if (!registered) return still
    // The folder is listed first: only one that holds something set aside is read any further.
    const left = (await this.fs.list(this.registry.folderOf(registered))).filter(found => found.isDirectory && found.name.startsWith(STAGING_PREFIX))
    if (left.length === 0) return still
    const item = await this.tryItem(itemId, false)
    if (!item) return still
    const { entries } = await readHistory(this.fs, item.folder)
    const loggedAt = new Set(entries.map(entry => entry.at))
    /** For a folder that names no time: whether the last thing the log says of the record is that it was removed. */
    const lastSaidRemoved = (recordId: string): boolean => {
      let action: string | undefined
      for (const entry of entries) for (const change of entry.changes) if (change.record === recordId) action = change.action
      return action === 'remove'
    }
    for (const { name } of left) {
      const staging = this.fs.join(item.folder, name)
      const at = stagedAt(name)
      const records = (await this.fs.list(this.fs.join(staging, RECORDS_DIR))).filter(entry => !entry.isDirectory && entry.name.endsWith('.md')).map(entry => entry.name.slice(0, -3))
      const attached = (await this.fs.list(this.fs.join(staging, FILES_DIR))).filter(entry => entry.isDirectory).map(entry => entry.name)
      const back: string[] = []
      const unlogged = [...new Set([...records, ...attached])].filter(recordId => !(at === null ? lastSaidRemoved(recordId) : loggedAt.has(at)))
      try {
        for (const recordId of unlogged) {
          const file = recordPath(this.fs, item.folder, recordId)
          const staged = recordPath(this.fs, staging, recordId)
          if ((await this.fs.kind(staged)) !== null && (await this.fs.kind(file)) === null) {
            await this.fs.rename(staged, file)
            const content = await this.fs.readText(file)
            if (content !== null) this.track(file, content)
          }
          const files = recordFilesDir(this.fs, item.folder, recordId)
          const stagedFiles = recordFilesDir(this.fs, staging, recordId)
          if ((await this.fs.kind(files)) === null) { if ((await this.fs.kind(stagedFiles)) !== null) await this.fs.rename(stagedFiles, files) }
          else for (const entry of await this.fs.list(stagedFiles)) {
            if ((await this.fs.kind(this.fs.join(files, entry.name))) === null) await this.fs.rename(this.fs.join(stagedFiles, entry.name), this.fs.join(files, entry.name))
          }
          back.push(recordId)
        }
      } catch (error) {
        // What couldn't be put back stays where it is, to be tried at the next open.
        this.logger.error(`[extension data] could not put back what an unfinished change took out of ${itemId} (${name})`, error)
        still.push({ folder: staging, records: unlogged.filter(recordId => !back.includes(recordId)) })
        continue
      }
      if (back.length > 0) this.logger.warn(`[extension data] a change to ${itemId} never finished; ${back.join(', ')} ${back.length === 1 ? 'was' : 'were'} put back`)
      await this.discardStaging(staging)
    }
    return still
  }

  /** How many records of each kind an item holds, by their ids. */
  async counts(folder: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const id of await listRecordIds(this.fs, folder)) {
      const kind = kindOfRecordId(id)
      if (kind) counts[kind] = (counts[kind] ?? 0) + 1
    }
    return counts
  }

  // ---------------------------------------------------------------------------
  // Changes
  // ---------------------------------------------------------------------------

  /** Apply one change set: the log must be writable first, then the files, then the log line,
   *  the registry stamp and the notice to listeners. Anything that fails is `write-failed`, and
   *  nothing stays changed: `apply` undoes its own partial work before it throws, and returns how
   *  to undo all of it, which is done when the log line can't be written after all (INV-02). */
  async commit(item: LoadedItem, by: By, changes: LoggedChange[], apply: () => Promise<(() => Promise<void>) | void>, at = this.stamp()): Promise<string> {
    try {
      await probeHistory(this.fs, item.folder, at)
      const undo = await apply()
      try { await appendHistory(this.fs, item.folder, { at, by, changes }) } catch (error) {
        try { await undo?.() } catch (again) { this.logger.error(`[extension data] could not undo an unlogged change to ${item.id}`, again) }
        throw error
      }
    } catch (error) {
      if (error instanceof Refused) throw error
      refuse('write-failed', englishT('extensions:itemStore.saveFailed', { item: String(item.file.name), itemId: String(item.id), detail: String(error instanceof Error ? error.message : String(error)) }))
    }
    this.registry.update(item.id, { updatedAt: at })
    await this.saveRegistry()
    this.changes.emit({ item: item.id, changes, by })
    return at
  }

  private newItemId(): string {
    for (;;) {
      const id = `itm_${randomBytes(3).toString('hex')}`
      if (!this.registry.has(id)) return id
    }
  }

  /** Make an item's folder and register it (REQ-028.1). */
  createItem(input: { known: KnownExtension; kind: string; name: string; description?: string; controllers?: string[]; by: By }): Promise<LoadedItem> {
    return this.lock('#registry', async () => {
      const { known } = input
      const id = this.newItemId()
      const where = known.declaration.data.newItemsIn
      let folder: string
      if (where === 'workspace') folder = this.fs.join(this.registry.dataDir, known.id, id)
      else {
        const base = this.fs.join(this.workspacePath, ...where.folder.split(/[\\/]/))
        const slug = slugOf(input.name)
        let name = slug
        for (let number = 2; (await this.fs.kind(this.fs.join(base, name))) !== null; number += 1) name = `${slug}-${number}`
        folder = this.fs.join(base, name)
      }
      const at = this.stamp()
      const file: ItemFile = { id, extension: known.id, kind: input.kind, name: input.name, description: input.description ?? '', settings: {},
        formatVersion: known.declaration.data.formatVersion, created: at, archivedAt: null, controllers: input.controllers ?? [] }
      const entry: ItemRegistryEntry = { extension: known.id, kind: input.kind, path: this.registry.storedPath(folder), savedIn: where === 'workspace' ? 'workspace' : 'folder', archivedAt: null, updatedAt: at }
      const item: LoadedItem = { id, entry, folder, file, known }
      const changes: LoggedChange[] = [{ action: 'new' }]
      try {
        await this.fs.mkdir(this.fs.join(folder, RECORDS_DIR))
        await this.writeItemFile(item)
        await this.writeReadme(item)
        await appendHistory(this.fs, folder, { at, by: input.by, changes })
      } catch (error) {
        await this.fs.remove(folder).catch(() => undefined)
        refuse('write-failed', englishT('extensions:itemStore.createFailed', { item: String(input.name), folder: String(entry.path), detail: String(error instanceof Error ? error.message : String(error)) }))
      }
      this.registry.set(id, entry)
      await this.saveRegistry()
      this.hooks.registered?.(id)
      this.changes.emit({ item: id, changes, by: input.by })
      this.itemEvents.emit({ itemId: id, kind: 'changed' })
      return item
    })
  }

  /** A single kind's one item, made the first time it is listed, opened or read (REQ-028.3). */
  ensureSingles(viewer: DataCaller): Promise<void> {
    return this.lock('#singles', async () => {
      for (const known of this.extensions.list(viewer)) {
        if (!known.installed) continue
        for (const [kind, declared] of Object.entries(known.declaration.data.itemKinds)) {
          if (!declared.single || this.registry.all().some(([, entry]) => entry.extension === known.id && entry.kind === kind)) continue
          try { await this.createItem({ known, kind, name: known.name, by: { kind: 'user' } }) }
          catch (error) { this.logger.warn(`[extension data] could not make the ${kind} of ${known.id}`, error) }
        }
      }
    })
  }

  // ---------------------------------------------------------------------------
  // What is on disk (REQ-028.5, REQ-028.6)
  // ---------------------------------------------------------------------------

  /** The folders item folders are looked for in. */
  private async itemRoots(): Promise<string[]> {
    const roots = new Set<string>()
    for (const entry of await this.fs.list(this.registry.dataDir)) if (entry.isDirectory && !entry.name.startsWith('.')) roots.add(this.fs.join(this.registry.dataDir, entry.name))
    for (const known of this.extensions.list({ kind: 'user' })) {
      const where = known.declaration.data.newItemsIn
      if (where !== 'workspace') roots.add(this.fs.join(this.workspacePath, ...where.folder.split(/[\\/]/)))
    }
    for (const [, entry] of this.registry.all()) if (entry.savedIn === 'folder') roots.add(this.fs.dirname(this.registry.folderOf(entry)))
    for (const path of this.registry.recoveredPaths) roots.add(this.fs.dirname(this.registry.folderOf({ path })))
    return [...roots]
  }

  /** Folders holding an `item.yaml` in the workspace's ordinary folders (or, with `roots`, at or
   *  under those): an item Kept in the workspace travels with git or a copy, and the registry (in
   *  `.cooperate/`, which git ignores) doesn't. Breadth first, so the nearest are found even when the
   *  bound is reached; a level's folders are listed a few at a time. Nothing waits for it but its caller. */
  private async walkForItemFolders(skip: ReadonlySet<string>, roots?: readonly string[]): Promise<string[]> {
    const found: string[] = []
    let queue: readonly string[] = roots ?? [this.workspacePath]
    let room = WALK_FOLDERS
    for (let depth = 0; depth < WALK_DEPTH && queue.length > 0 && !this.closing; depth += 1) {
      const bounded = queue.length > room
      if (bounded) {
        if (!this.walkBoundReported) this.logger.warn(`[extension data] ${this.workspacePath} has more than ${WALK_FOLDERS} folders; item folders past those are found only where an extension saves its items`)
        this.walkBoundReported = true
        queue = queue.slice(0, room)
      }
      room -= queue.length
      // Closing stops the walk within the level: the listings already asked for finish, and no more are asked for.
      const listed = await eachAtOnce(queue, WALK_AT_ONCE, dir => this.fs.list(dir).catch(() => null), () => this.closing)
      const next: string[] = []
      queue.forEach((dir, index) => {
        const entries = listed[index]
        if (!entries) return
        // The workspace's own folder is never an item; a folder that just arrived may be one.
        if ((depth > 0 || roots) && entries.some(entry => !entry.isDirectory && entry.name === ITEM_FILE)) { found.push(dir); return }
        for (const entry of entries) {
          if (!entry.isDirectory || entry.isSymlink || NOT_WALKED.test(entry.name)) continue
          const child = this.fs.join(dir, entry.name)
          if (!skip.has(child)) next.push(child)
        }
      })
      if (bounded) break
      queue = next
    }
    return found
  }
  private walkBoundReported = false
  /** Set when the workspace closes: a walk under way asks for no further listing. */
  closing = false

  /** Folders left by an upgrade that didn't finish: put an item that was mid-swap back, discard the rest. */
  async discardWorkFolders(): Promise<void> {
    for (const root of await this.itemRoots()) {
      for (const entry of await this.fs.list(root)) {
        const match = entry.isDirectory ? WORK_FOLDER.exec(entry.name) : null
        if (!match) continue
        const work = this.fs.join(root, entry.name)
        const registered = this.registry.get(match[1]!)
        try {
          if (match[2] === 'old' && registered && (await this.fs.kind(this.registry.folderOf(registered))) === null) await this.fs.rename(work, this.registry.folderOf(registered))
          else await this.fs.remove(work)
        } catch (error) { this.logger.warn(`[extension data] could not clear ${work}`, error) }
      }
    }
  }

  private registeredFolders(): Set<string> {
    return new Set(this.registry.all().map(([, entry]) => this.registry.folderOf(entry)))
  }

  /** Register the folders among `candidates` that hold an item of a known extension and aren't registered. */
  private async registerCandidates(candidates: Iterable<string>): Promise<boolean> {
    const registered = this.registeredFolders()
    let changed = false
    for (const folder of candidates) {
      if (registered.has(folder)) continue
      const text = await this.fs.readText(this.fs.join(folder, ITEM_FILE))
      const file = text === null ? null : parseItemFile(text)
      if (!file || !this.extensions.get(file.extension)) continue
      try {
        if (!await this.registerFound(folder, file)) continue
        registered.add(folder)
        changed = true
      } catch (error) { this.logger.warn(`[extension data] could not register ${folder}`, error) }
    }
    return changed
  }

  /** Register item folders that appeared where items are normally saved, and mark the ones that went.
   *  `wide` then also walks the workspace's ordinary folders (`discoverKept`). */
  async discover(wide = false): Promise<void> {
    await this.lock('#registry', async () => {
      let changed = false
      // Each registered item's file is read, a few at a time: on a remote host each read is a round trip.
      const busy = (id: string): boolean => this.upgrading.has(id) || this.swapping.has(id)
      const looked = this.registry.all().filter(([id]) => !busy(id)).map(([id, entry]) => ({ id, folder: this.registry.folderOf(entry), moves: this.folderMoves.get(id) ?? 0 }))
      const texts = await eachAtOnce(looked, WALK_AT_ONCE, ({ folder }) => this.fs.readText(this.fs.join(folder, ITEM_FILE)))
      for (const [index, { id, folder, moves }] of looked.entries()) {
        // The reads take a while, and an upgrade, a revert, a move or a delete doesn't wait for them. What
        // was read of a folder that CoOperate was replacing or moving at any time since the reads began,
        // or of an item deleted or moved since, says nothing of whether the item is there: the next look does.
        const entry = this.registry.get(id)
        if (!entry || busy(id) || (this.folderMoves.get(id) ?? 0) !== moves || this.registry.folderOf(entry) !== folder) continue
        const text = texts[index] ?? null
        const file = text === null ? null : parseItemFile(text)
        if (file && !this.names.has(id)) this.names.set(id, file.name)
        if ((text === null) !== !!entry.missing) {
          this.registry.update(id, { missing: text === null })
          changed = true
          this.itemEvents.emit({ itemId: id, kind: 'changed' })
        }
      }
      const candidates = new Set<string>()
      for (const root of await this.itemRoots()) {
        for (const child of await this.fs.list(root)) if (child.isDirectory && !child.name.startsWith('.')) candidates.add(this.fs.join(root, child.name))
      }
      if (await this.registerCandidates(candidates)) changed = true
      if (changed) await this.saveRegistry()
    })
    if (wide) await this.discoverKept()
  }

  /** Register items kept in the workspace's ordinary folders (pulled, copied, or lost from the
   *  registry). The whole workspace is walked, or, with `under`, only those paths that just arrived.
   *  The walk holds no lock, so commands (and `data new`) answer while it runs; only registering
   *  what it found does (REQ-028.5). */
  async discoverKept(under?: readonly string[]): Promise<void> {
    const found = await this.walkForItemFolders(this.registeredFolders(), under)
    if (found.length === 0 || this.closing) return
    await this.lock('#registry', async () => { if (await this.registerCandidates(found)) await this.saveRegistry() })
  }

  /** Register a folder found on disk, keeping its id unless another item has it. False when it was left for the next look. */
  private async registerFound(folder: string, file: ItemFile): Promise<boolean> {
    const path = this.registry.storedPath(folder)
    const savedIn = folder.startsWith(this.registry.dataDir) ? 'workspace' : 'folder'
    const holder = ITEM_ID_PATTERN.test(file.id) ? this.registry.get(file.id) : undefined
    let id = file.id
    const moves = this.folderMoves.get(id) ?? 0
    const gone = !!holder && (await this.fs.kind(this.fs.join(this.registry.folderOf(holder), ITEM_FILE))) === null
    // CoOperate was replacing or moving the holder's folder while it was looked for: whether this folder
    // is the item moved, or another one carrying its id, can't be told now. The next look tells.
    if (holder && (this.swapping.has(id) || (this.folderMoves.get(id) ?? 0) !== moves)) return false
    if (holder && gone) {
      // The registered folder is gone and this one carries its id: the item was moved by hand.
      this.registry.update(id, { path, savedIn, missing: false, archivedAt: file.archivedAt })
    } else {
      const updatedAt = (await newestEntry(this.fs, folder))?.at ?? (file.created || this.stamp())
      if (holder || !ITEM_ID_PATTERN.test(id)) {
        id = this.newItemId()
        const at = this.stamp()
        this.logger.warn(`[extension data] ${path} carried the id ${file.id || '(none)'}, which ${holder ? 'another item has' : 'is not an item id'}; it is now ${id}`)
        const renamed = { ...file, id }
        await this.writeItemFile({ id, folder, file: renamed })
        await appendHistory(this.fs, folder, { at, by: { kind: 'file' }, changes: [{ action: 'set', fields: ['id'] }] })
        this.registry.set(id, { extension: file.extension, kind: file.kind, path, savedIn, archivedAt: file.archivedAt, updatedAt: at })
      } else {
        this.registry.set(id, { extension: file.extension, kind: file.kind, path, savedIn, archivedAt: file.archivedAt, updatedAt })
      }
    }
    this.names.set(id, file.name)
    this.hooks.registered?.(id)
    this.itemEvents.emit({ itemId: id, kind: 'changed' })
    return true
  }

  // ---------------------------------------------------------------------------
  // For the panel frame
  // ---------------------------------------------------------------------------

  async view(itemId: string): Promise<ExtensionItemView | null> {
    const entry = this.registry.get(itemId)
    if (!entry) return null
    const item = await this.tryItem(itemId)
    return {
      id: itemId, name: item?.file.name ?? this.nameOf(itemId), kind: entry.kind, extension: entry.extension, savedIn: entry.savedIn, path: entry.path,
      archived: entry.archivedAt !== null, missing: item === null, updatedAt: entry.updatedAt, readOnly: item ? this.readOnly(item) : entry.archivedAt ? 'archived' : null,
      ...(item?.file.interruptedChanges?.length && { interruptedChanges: item.file.interruptedChanges }),
    }
  }
}
