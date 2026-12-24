// =============================================================================
// The data commands (REQ-036 – REQ-046): what `cate.data.<command>` does, for
// an agent, the user, or an extension's panel. Each returns the JSON result of
// the command reference, or a refusal. There is no delete: only the user
// deletes an item (INV-01).
// =============================================================================

import os from 'os'
import path from 'path'
import { DATA_COMMAND_NAMES, DATA_COMMANDS, DATA_LIMIT_DEFAULT, DATA_LIMIT_MAX, isItemDeleteSpelling, parseWhere, type DataCommand, type WhereOperator } from '../../shared/dataCommands'
import type { DataLabels } from '../../shared/dataFormat'
import { describeItemKinds, describeRecordKind, singleKindOf, type FieldType, type RecordKindDeclaration } from '../../shared/extensionDeclaration'
import { ATTACHMENT_LIMIT_BYTES, ITEM_ID_PATTERN, refusal, type DataRefusal, type ReadOnlyReason } from '../../shared/extensionData'
import { applyRecordOps, linkedFromWords } from './apply'
import { attachmentIsLinked, attachmentName, attachmentType, freeName, listRecordFiles } from './attachments'
import { backupsDir, listBackups } from './backups'
import { byFor } from './changeDelivery'
import { controlRefusal, inControl } from './control'
import { isForeign, readableKinds, refuseForeignAction, requireChangeDeclared, requireReadDeclared } from './crossExtension'
import { checkFieldValue, heldValue, invalidFields } from './fieldChecks'
import { newestEntry, readHistory } from './history'
import { localItemFs } from './itemFs'
import type { ItemStore, LoadedItem } from './itemStore'
import { describeLink, type LinkView } from './links'
import { readRecord, readRecords, recordFilesDir, summaryOf, type StoredRecord } from './records'
import { noteAgentLooked } from './release'
import { BUILT_IN_ITEM_KINDS, Refused, refuse, type BuiltInItem, type DataCaller, type KnownExtension, type OpenTarget, type WorkspaceItems } from './types'
import { SourceError } from '../sources/fileSafety'
import { englishT } from '../../shared/i18n'
import type { ItemUpgrades } from './upgrades'

export interface OpsContext {
  store: ItemStore; upgrades: ItemUpgrades
  /** The item's sources, for the commands that look at or switch a workbook's sheets (REQ-031.9, REQ-007.8). */
  sources?: Pick<WorkspaceItems, 'sourceSheets' | 'fileSheets' | 'switchToLookAlikeSheet'>
}
type Args = Record<string, unknown>
type Handler = (context: OpsContext, caller: DataCaller, args: Args) => Promise<unknown>

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const given = (value: unknown): boolean => value !== undefined && value !== null
const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a')

function text(args: Args, key: string, what: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') refuse('bad-args', englishT('extensions:dataCommands.missingArgument', { argument: String(what) }))
  return value.trim()
}

function paging(args: Args): { limit: number; offset: number } {
  let limit = DATA_LIMIT_DEFAULT
  if (given(args.limit)) {
    const number = typeof args.limit === 'string' ? Number(args.limit) : args.limit
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) refuse('bad-args', englishT('extensions:dataCommands.limitRange', { limit: String(DATA_LIMIT_MAX) }))
    limit = Math.min(number, DATA_LIMIT_MAX)
  }
  let offset = 0
  if (given(args.cursor)) {
    const match = typeof args.cursor === 'string' ? /^[ch]_(\d+)$/.exec(args.cursor) : null
    if (!match) refuse('bad-args', englishT('extensions:dataCommands.cursor'))
    offset = Number(match[1])
  }
  return { limit, offset }
}

function pageOf<T>(rows: T[], { limit, offset }: { limit: number; offset: number }): { rows: T[]; nextCursor: string | null } {
  return { rows: rows.slice(offset, offset + limit), nextCursor: offset + limit < rows.length ? `c_${offset + limit}` : null }
}

const extensionRef = (id: string, known: KnownExtension | undefined) => ({ id, name: known?.name ?? id, version: known?.version ?? 0, installed: known?.installed ?? false })

/** A result as the command reference gives it (§7.2). Only a caller that asks (`withLabels`, which the
 *  CLI sends when it prints rows for reading, never with `--json`) also gets the names those rows use. */
const labelled = <T extends object>(args: Args, result: T, labels: () => DataLabels): T | (T & { labels: DataLabels }) =>
  (args.withLabels === true ? { ...result, labels: labels() } : result)

function labelsOf(store: ItemStore, caller: DataCaller, known: KnownExtension | undefined, itemKind?: string): DataLabels {
  const data = known?.declaration.data
  const extensions: Record<string, string> = {}
  for (const other of store.extensions.list(caller)) extensions[other.id] = other.name
  if (known) extensions[known.id] = known.name
  const kind = itemKind ? data?.itemKinds[itemKind] : undefined
  return {
    ...(known ? { extension: known.name } : {}),
    extensions,
    ...(kind ? { itemKind: { label: kind.label, plural: kind.plural } } : {}),
    recordKinds: Object.fromEntries(Object.entries(data?.recordKinds ?? {}).map(([name, record]) => [name, { label: record.label, plural: record.plural }])),
  }
}

const READ_ONLY_WHY: Record<ReadOnlyReason, (item: LoadedItem) => string> = {
  archived: item => `${item.file.name} (${item.id}) is archived, so it can't be changed. Bring it back first: data restore ${item.id}`,
  'upgrade-failed': item => `${item.file.name} (${item.id}) couldn't be updated for the new ${item.known?.name ?? item.entry.extension}, so it can be read but not changed until that is fixed`,
  'newer-version': item => `${item.file.name} (${item.id}) was saved by a newer version of ${item.known?.name ?? item.entry.extension}, so it can be read but not changed here`,
}

/** Find the item, take its lock, and check that this caller may change it now. */
async function changing<T>(context: OpsContext, caller: DataCaller, args: Args, checks: { manage?: string; evenArchived?: boolean }, work: (item: LoadedItem) => Promise<T>): Promise<T> {
  const { store } = context
  const found = await store.resolve(args.item, caller)
  return store.lock(found.id, async () => {
    const item = await store.item(found.id, false)
    if (checks.manage) refuseForeignAction(caller, item.entry.extension, checks.manage)
    else requireChangeDeclared(store, caller, item.entry.extension)
    const refused = controlRefusal(caller, item.file)
    if (refused) throw new Refused(refused)
    const reason = store.readOnly(item)
    if (reason && !(reason === 'archived' && checks.evenArchived)) refuse('read-only', READ_ONLY_WHY[reason](item), { reason })
    return work(item)
  })
}

// -----------------------------------------------------------------------------
// Records as results
// -----------------------------------------------------------------------------

function fieldsOf(declared: RecordKindDeclaration | undefined, record: StoredRecord): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const name of Object.keys(declared?.fields ?? {})) if (record.fields[name] !== undefined) fields[name] = heldValue(declared?.fields[name], record.fields[name])
  for (const [name, value] of Object.entries(record.fields)) if (!(name in fields)) fields[name] = value
  return { ...fields, created: record.created, updated: record.updated, updatedBy: record.updatedBy }
}

function invalidOf(declared: RecordKindDeclaration | undefined, record: StoredRecord): { invalid?: string[] } {
  if (record.malformed) return { invalid: ['(frontmatter)'] }
  const names = declared ? invalidFields(declared, record.fields, record.body) : []
  return names.length > 0 ? { invalid: names } : {}
}

const changedRecord = (item: LoadedItem, record: StoredRecord) =>
  ({ id: record.id, kind: record.kind, fields: fieldsOf(item.known?.declaration.data.recordKinds[record.kind], record), body: record.body })
const itemRef = (item: LoadedItem) => ({ id: item.id, name: item.file.name })

// -----------------------------------------------------------------------------
// Filtering (`--where`)
// -----------------------------------------------------------------------------

interface Clause { field: string; op: WhereOperator; value: string }

function clausesOf(where: unknown): Clause[] {
  if (!given(where)) return []
  const expressions = Array.isArray(where) ? where : [where]
  return expressions.map(expression => {
    const clause = typeof expression === 'string' ? parseWhere(expression) : null
    if (!clause) refuse('bad-args', englishT('extensions:dataCommands.filterSyntax', { filter: String(String(expression)) }))
    return clause
  })
}

const ordered = (op: WhereOperator, order: number): boolean =>
  op === '=' ? order === 0 : op === '!=' ? order !== 0 : op === '<' ? order < 0 : op === '<=' ? order <= 0 : op === '>' ? order > 0 : op === '>=' ? order >= 0 : false

function matches(declared: RecordKindDeclaration | undefined, record: StoredRecord, clause: Clause): boolean {
  const own: Record<string, [FieldType, unknown]> = { id: ['text', record.id], kind: ['text', record.kind], created: ['date', record.created], updated: ['date', record.updated] }
  const field = declared?.fields[clause.field]
  const [type, value] = own[clause.field] ?? [field?.type, heldValue(field, record.fields[clause.field])]
  if (!type) return false
  if (value === undefined || value === null || value === '') return clause.op === '!=' && clause.value !== ''
  const wanted = clause.value
  const contains = (candidate: unknown) => String(candidate).toLowerCase().includes(wanted.toLowerCase())
  switch (type) {
    case 'number': {
      const number = Number(wanted)
      return wanted !== '' && Number.isFinite(number) && typeof value === 'number' && ordered(clause.op, value - number)
    }
    case 'date': {
      const stored = String(value)
      if (clause.op === '~') return contains(stored)
      const [a, b] = wanted.length === 10 ? [Date.parse(stored.slice(0, 10)), Date.parse(wanted)] : [Date.parse(stored), Date.parse(wanted)]
      return !Number.isNaN(a) && !Number.isNaN(b) && ordered(clause.op, a - b)
    }
    case 'yesno': return clause.op === '=' ? String(value) === wanted : clause.op === '!=' ? String(value) !== wanted : false
    case 'list': {
      const entries = Array.isArray(value) ? value : [value]
      if (clause.op === '~') return entries.some(contains)
      const has = entries.some(entry => String(entry) === wanted)
      return clause.op === '=' ? has : clause.op === '!=' ? !has : false
    }
    case 'link': {
      const stored = String(value)
      const equal = stored === wanted || stored.endsWith(`/${wanted}`)
      return clause.op === '=' ? equal : clause.op === '!=' ? !equal : clause.op === '~' ? contains(stored) : false
    }
    default: {
      const stored = String(value)
      return clause.op === '~' ? contains(stored) : ordered(clause.op, stored < wanted ? -1 : stored > wanted ? 1 : 0)
    }
  }
}

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

const isBuiltInKind = (reference: string): reference is BuiltInItem['kind'] => (BUILT_IN_ITEM_KINDS as readonly string[]).includes(reference)

/** A board, a map or an artifact as a row of `data list`: its kind in place of an extension, and no `records` (REQ-037.3). */
function builtInRow(item: BuiltInItem): Record<string, unknown> & { id: string; updated: string } {
  return {
    id: item.id, name: item.name, extension: { id: item.kind }, kind: item.kind, savedIn: item.savedIn, ...(item.path === undefined ? {} : { path: item.path }),
    open: item.open, archived: item.archived, readOnly: item.archived ? 'archived' : null, inControl: item.inControl, updated: item.updated,
  }
}

const list: Handler = async ({ store }, caller, args) => {
  await store.ensureSingles(caller)
  let onlyExtension: string | null = null
  let onlyBuiltIn: BuiltInItem['kind'] | null = null
  if (given(args.extension)) {
    const reference = text(args, 'extension', 'the extension\'s id or name')
    if (isBuiltInKind(reference)) onlyBuiltIn = reference
    else {
      const known = store.extensions.find(reference, caller)
      if (!known) refuse('no-such-extension', englishT('extensions:dataCommands.extensionMissing', { extension: String(reference) }))
      onlyExtension = known.id
    }
  }
  const onlyKind = given(args.kind) ? text(args, 'kind', 'the kind of item') : null
  const rows: Array<Record<string, unknown> & { id: string; updated: string }> = []
  const singles = new Set<string>()
  const holds: Record<string, string> = {}
  for (const [id, entry] of onlyBuiltIn ? [] : store.registry.all()) {
    if (!store.visible(entry.extension, caller)) continue
    if (isForeign(caller, entry.extension) && readableKinds(store, caller, entry.extension)?.length === 0) continue
    if ((onlyExtension && entry.extension !== onlyExtension) || (onlyKind && entry.kind !== onlyKind)) continue
    if (entry.archivedAt && args.archived !== true) continue
    const item = await store.tryItem(id)
    const known = store.extensions.get(entry.extension)
    const counts = item ? await store.counts(item.folder) : {}
    rows.push({
      id, name: item?.file.name ?? store.nameOf(id), extension: extensionRef(entry.extension, known), kind: entry.kind,
      records: Object.values(counts).reduce((sum, count) => sum + count, 0), savedIn: entry.savedIn, path: entry.path,
      open: store.options.isOpen?.(id) === true, archived: entry.archivedAt !== null, readOnly: item ? store.readOnly(item) : entry.archivedAt ? 'archived' : null,
      inControl: item ? inControl(caller, item.file) : false, updated: entry.updatedAt,
      ...(item ? {} : { missing: true }),
    })
    if (known?.declaration.data.itemKinds[entry.kind]?.single) singles.add(id)
  }
  // Boards, maps and artifacts, so one call shows everything an agent can work with. An extension's
  // panel sees its own items and what it declared, so it gets none of them (INV-04).
  if (!onlyExtension && caller.kind !== 'panel' && store.options.builtInItems) {
    for (const item of await store.options.builtInItems(caller)) {
      if ((onlyBuiltIn && item.kind !== onlyBuiltIn) || (onlyKind && item.kind !== onlyKind)) continue
      if (item.archived && args.archived !== true) continue
      rows.push(builtInRow(item))
      if (item.holds) holds[item.id] = item.holds
    }
  }
  rows.sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
  const page = pageOf(rows, paging(args))
  return labelled(args, { items: page.rows, nextCursor: page.nextCursor }, () => {
    const shown = page.rows.map(row => row.id)
    const held = Object.fromEntries(shown.filter(id => holds[id]).map(id => [id, holds[id]!]))
    return { singles: shown.filter(id => singles.has(id)), ...(Object.keys(held).length > 0 ? { holds: held } : {}) }
  })
}

const describe: Handler = async ({ store }, caller, args) => {
  const target = text(args, 'target', 'an extension (its id or name) or an item')
  let item: LoadedItem | null = null
  let known = ITEM_ID_PATTERN.test(target) ? undefined : store.extensions.find(target, caller)
  if (!known) {
    try { item = await store.resolve(target, caller) } catch (error) {
      if (error instanceof Refused && error.refusal.code === 'no-such-item' && !ITEM_ID_PATTERN.test(target)) refuse('no-such-extension', englishT('extensions:dataCommands.extensionOrItemMissing', { target: String(target) }))
      throw error
    }
    store.declarationOf(item)
    known = item.known!
  }
  requireReadDeclared(store, caller, known.id)
  const { declaration } = known
  return {
    extension: { id: known.id, name: known.name, version: known.version, whenToUse: known.whenToUse ?? declaration.whenToUse, ...(known.installed ? {} : { installed: false }) },
    itemKinds: describeItemKinds(declaration.data),
    recordKinds: Object.fromEntries(Object.entries(declaration.data.recordKinds).map(([kind, record]) => [kind, describeRecordKind(record)])),
    reads: declaration.reads, changes: declaration.changes,
    item: item ? { id: item.id, name: item.file.name, kind: item.file.kind } : null,
  }
}

const show: Handler = async ({ store }, caller, args) => {
  const item = await store.resolve(args.item, caller)
  requireReadDeclared(store, caller, item.entry.extension)
  const counts = await store.counts(item.folder)
  const declared = Object.keys(item.known?.declaration.data.recordKinds ?? {}).filter(kind => item.known?.declaration.data.itemKinds[item.file.kind]?.records.includes(kind))
  return labelled(args, {
    id: item.id, name: item.file.name, description: item.file.description, extension: extensionRef(item.entry.extension, item.known), kind: item.file.kind,
    settings: item.file.settings,
    counts: Object.fromEntries([...declared, ...Object.keys(counts).filter(kind => !declared.includes(kind))].map(kind => [kind, counts[kind] ?? 0])),
    savedIn: item.entry.savedIn, path: item.entry.path, formatVersion: item.file.formatVersion,
    open: store.options.isOpen?.(item.id) === true, archived: item.entry.archivedAt !== null, readOnly: store.readOnly(item),
    inControl: inControl(caller, item.file), controlledBy: item.file.controllers,
    updated: item.entry.updatedAt, updatedBy: (await newestEntry(store.fs, item.folder))?.by ?? null,
  }, () => labelsOf(store, caller, item.known, item.file.kind))
}

const records: Handler = async ({ store }, caller, args) => {
  const clauses = clausesOf(args.where)
  const onlyKind = given(args.kind) ? text(args, 'kind', 'the kind of record') : null
  let targets: LoadedItem[]
  let known: KnownExtension | undefined
  if (given(args.item)) {
    const item = await store.resolve(args.item, caller)
    store.declarationOf(item)
    known = item.known
    targets = [item]
  } else {
    if (!given(args.extension) || !onlyKind) refuse('bad-args', englishT('extensions:dataCommands.lookupTarget'))
    const reference = text(args, 'extension', 'the extension\'s id or name')
    known = store.extensions.find(reference, caller)
    if (!known) refuse('no-such-extension', englishT('extensions:dataCommands.extensionMissing', { extension: String(reference) }))
    await store.ensureSingles(caller)
    targets = []
    for (const [id, entry] of store.registry.all()) {
      if (entry.extension !== known.id || entry.archivedAt || entry.missing) continue
      const item = await store.tryItem(id)
      if (item) targets.push(item)
    }
    targets.sort((a, b) => (a.file.created < b.file.created ? -1 : a.file.created > b.file.created ? 1 : 0))
  }
  const declaredKinds = known!.declaration.data.recordKinds
  if (onlyKind && !Object.hasOwn(declaredKinds, onlyKind)) refuse('no-such-kind', englishT('extensions:dataCommands.recordKindMissing', { extension: String(known!.name), kind: String(onlyKind), kinds: String(Object.keys(declaredKinds).join(', ') || 'none') }), { kinds: Object.keys(declaredKinds) })
  requireReadDeclared(store, caller, known!.id, onlyKind ?? undefined)
  const readable = readableKinds(store, caller, known!.id)
  const kinds = (onlyKind ? [onlyKind] : Object.keys(declaredKinds)).filter(kind => !readable || readable.includes(kind))
  const filterable = new Set(['id', 'kind', 'created', 'updated', ...kinds.flatMap(kind => Object.keys(declaredKinds[kind].fields))])
  for (const clause of clauses) {
    if (!filterable.has(clause.field)) {
      const fields = [...filterable]
      refuse('unknown-field', englishT('extensions:dataCommands.filterFieldMissing', {
        kind: onlyKind ?? known!.name, field: clause.field, filterable: fields.join(', '),
      }), { field: clause.field, filterable: fields })
    }
  }
  const rows: unknown[] = []
  let items = 0
  for (const item of targets) {
    const found = (await readRecords(store.fs, item.folder)).filter(record => kinds.includes(record.kind) && clauses.every(clause => matches(declaredKinds[record.kind], record, clause)))
    if (found.length > 0) items += 1
    for (const record of found) {
      rows.push({ id: record.id, kind: record.kind, item: itemRef(item), fields: fieldsOf(declaredKinds[record.kind], record), summary: summaryOf(record.body), ...invalidOf(declaredKinds[record.kind], record) })
    }
  }
  const page = pageOf(rows, paging(args))
  return labelled(args, { records: page.rows, total: rows.length, items, nextCursor: page.nextCursor }, () => labelsOf(store, caller, known, targets[0]?.file.kind))
}

const read: Handler = async ({ store }, caller, args) => {
  const item = await store.resolve(args.item, caller)
  const recordId = text(args, 'record', 'the record\'s id')
  const record = await readRecord(store.fs, item.folder, recordId)
  if (!record) refuse('no-such-record', englishT('extensions:dataCommands.recordMissing', { record: String(recordId), item: String(item.file.name), itemId: String(item.id) }))
  requireReadDeclared(store, caller, item.entry.extension, record.kind)
  const declared = item.known?.declaration.data.recordKinds[record.kind]
  const links: Record<string, LinkView> = {}
  const held: string[] = []
  for (const [name, field] of Object.entries(declared?.fields ?? {})) {
    const value = record.fields[name]
    if (field.type === 'link' && field.to && typeof value === 'string') links[name] = await describeLink(store, item, field.to, value)
    if (field.type === 'file' && typeof value === 'string') held.push(value)
  }
  const attachments = (await listRecordFiles(store.fs, item.folder, record.id)).filter(file => !held.includes(file.name))
  return { id: record.id, kind: record.kind, item: itemRef(item), fields: fieldsOf(declared, record), links, body: record.body, attachments, ...invalidOf(declared, record) }
}

const history: Handler = async ({ store }, caller, args) => {
  const item = await store.resolve(args.item, caller)
  requireReadDeclared(store, caller, item.entry.extension)
  const onlyRecord = given(args.record) ? text(args, 'record', 'the record\'s id') : null
  let since: number | null = null
  if (given(args.since)) {
    since = typeof args.since === 'string' ? Date.parse(args.since) : NaN
    if (Number.isNaN(since)) refuse('bad-args', englishT('extensions:dataCommands.sinceTime'))
  }
  const { limit } = paging({ limit: args.limit })
  const { entries, skipped } = await readHistory(store.fs, item.folder)
  entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  let upper = entries.length
  if (given(args.cursor)) {
    const match = typeof args.cursor === 'string' ? /^h_(\d+)$/.exec(args.cursor) : null
    if (!match) refuse('bad-args', englishT('extensions:dataCommands.cursor'))
    upper = Math.min(Number(match[1]), entries.length)
  }
  const wanted = (index: number): boolean => {
    const entry = entries[index]!
    return (since === null || Date.parse(entry.at) > since) && (!onlyRecord || entry.changes.some(change => change.record === onlyRecord))
  }
  const page: typeof entries = []
  let nextCursor: string | null = null
  for (let index = upper - 1; index >= 0; index -= 1) {
    if (!wanted(index)) continue
    if (page.length === limit) { nextCursor = `h_${index + 1}`; break }
    page.push(entries[index]!)
  }
  // An agent that controls the item has now seen its newest changes: they leave the pending strip
  // (REQ-055.1). A later page, or one record's changes, shows it nothing new.
  if (caller.kind === 'agent' && inControl(caller, item.file) && !given(args.cursor) && !onlyRecord) await noteAgentLooked(store, item.id, entries.at(-1)?.at)
  return labelled(args, { entries: page, nextCursor, ...(skipped > 0 ? { skipped } : {}) }, () => labelsOf(store, caller, item.known, item.file.kind))
}

const backups: Handler = async ({ store }, caller, args) => {
  const item = await store.resolve(args.item, caller)
  requireReadDeclared(store, caller, item.entry.extension)
  const found = await listBackups(store.fs, backupsDir(store.fs, store.workspacePath, item.entry.extension, item.id))
  return { backups: found.map(backup => ({ id: backup.id, formatVersion: backup.formatVersion, at: backup.at })) }
}

// -----------------------------------------------------------------------------
// Control and new items
// -----------------------------------------------------------------------------

const join: Handler = async ({ store }, caller, args) => {
  const item = await store.resolve(args.item, caller)
  if (caller.kind !== 'agent') refuse('bad-args', englishT('extensions:dataCommands.onlyAgentCanJoin'))
  if (typeof args.narrative !== 'string' || args.narrative.trim() === '') refuse('bad-args', englishT('extensions:dataCommands.joinNarrative'))
  const narrative = args.narrative.trim()
  return store.lock(`#join:${item.id}:${caller.id}`, async () => {
    const fresh = await store.item(item.id)
    if (inControl(caller, fresh.file)) refuse('already-in-control', englishT('extensions:dataCommands.alreadyInControl', { item: String(fresh.file.name), itemId: String(fresh.id) }))
    // Nothing in such an item can be changed, and Allow would rewrite its item.yaml (REQ-035.1, .5): say so now.
    const reason = store.readOnly(fresh)
    if (reason === 'newer-version' || reason === 'upgrade-failed') refuse('read-only', READ_ONLY_WHY[reason](fresh), { reason })
    if (!store.options.requestJoin) refuse('host-unavailable', englishT('extensions:dataCommands.joinUnavailable'))
    const request = await store.options.requestJoin({ id: fresh.id, name: fresh.file.name, extension: fresh.entry.extension, kind: fresh.file.kind }, { id: caller.id, name: caller.name }, narrative)
    return { pending: true, item: itemRef(fresh), requestId: request.requestId }
  })
}

const create: Handler = async ({ store }, caller, args) => {
  const reference = text(args, 'extension', 'the extension\'s id or name')
  const known = store.extensions.find(reference, caller)
  if (!known || !known.installed) refuse('no-such-extension', known ? englishT('extensions:dataCommands.extensionRemoved', { extension: String(known.name) }) : englishT('extensions:dataCommands.extensionMissing', { extension: String(reference) }))
  if (isForeign(caller, known.id)) requireChangeDeclared(store, caller, known.id)
  if (typeof args.name !== 'string' || args.name.trim() === '') refuse('bad-args', englishT('extensions:dataCommands.newItemName'))
  const kinds = known.declaration.data.itemKinds
  const names = Object.keys(kinds)
  let kind = given(args.kind) ? text(args, 'kind', 'the kind of item') : null
  if (!kind) {
    if (names.length !== 1) refuse('bad-args', englishT('extensions:dataCommands.extensionItemKinds', { extension: String(known.name), kinds: String(names.length === 0 ? 'no kinds of item' : `several kinds of item; give one with --kind: ${names.join(', ')}`) }), { kinds: names })
    kind = names[0]!
  }
  const declared = kinds[kind]
  if (!declared) refuse('no-such-kind', englishT('extensions:dataCommands.itemKindMissing', { extension: String(known.name), kind: String(kind), kinds: String(names.join(', ')) }), { kinds: names })
  if (declared.single) refuse('action-not-allowed', englishT('extensions:dataCommands.singleItem', { extension: String(known.name), kind: String(declared.label), target: String(known.id) }))
  if (!declared.actions.includes('new')) refuse('action-not-allowed', englishT('extensions:dataCommands.cannotCreate', { extension: String(article(declared.label)), item: String(declared.label) }))
  if (store.options.local === false && known.serverBacked) refuse('not-local', englishT('extensions:dataCommands.remoteProgram', { extension: String(known.name) }))
  const item = await store.createItem({ known, kind, name: args.name.trim(), description: typeof args.description === 'string' ? args.description : '',
    controllers: caller.kind === 'agent' ? [caller.id] : [], by: byFor(caller, known.id) })
  // The item is made either way; `open` says whether the user can now see it.
  let open = false
  try { open = store.options.openItem ? (await store.options.openItem(item.id, caller)) !== false : false } catch (error) { store.logger.warn(`[extension data] could not open ${item.id}`, error) }
  return { item: { id: item.id, name: item.file.name, extension: { id: known.id, name: known.name, version: known.version }, kind, savedIn: item.entry.savedIn, open, inControl: true } }
}

// -----------------------------------------------------------------------------
// Changing an item
// -----------------------------------------------------------------------------

const set: Handler = (context, caller, args) => changing(context, caller, args, { manage: 'change the name or settings of' }, async item => {
  const { store } = context
  const declaration = store.declarationOf(item)
  const file = { ...item.file, settings: { ...item.file.settings } }
  const changed: string[] = []
  if (given(args.name)) {
    if (typeof args.name !== 'string' || args.name.trim() === '') refuse('bad-args', englishT('extensions:dataCommands.blankName'))
    const kind = declaration.data.itemKinds[file.kind]
    if (kind && !kind.actions.includes('rename')) refuse('action-not-allowed', englishT('extensions:dataCommands.cannotRename', { extension: String(article(kind.label)), item: String(kind.label) }))
    file.name = args.name.trim()
    changed.push('name')
  }
  if (given(args.description)) {
    if (typeof args.description !== 'string') refuse('bad-args', englishT('extensions:dataCommands.descriptionText'))
    file.description = args.description
    changed.push('description')
  }
  if (given(args.settings)) {
    if (!isObject(args.settings)) refuse('bad-args', englishT('extensions:dataCommands.settingsObject'))
    for (const [key, value] of Object.entries(args.settings)) {
      const field = declaration.data.settings[key]
      if (!field) refuse('unknown-field', englishT('extensions:dataCommands.settingMissing', { extension: String(item.known?.name ?? 'This extension'), setting: String(key), detail: String(Object.keys(declaration.data.settings).length > 0 ? ` (it has ${Object.keys(declaration.data.settings).join(', ')})` : '') }), { field: key })
      if (field.setBy) refuse('field-not-changeable', englishT('extensions:dataCommands.settingReadOnly', { setting: String(key) }), { field: key })
      if (value === null) {
        if (field.required) refuse('field-required', englishT('extensions:dataCommands.settingRequired', { setting: String(key), detail: String(field.meaning || key) }), { field: key })
        delete file.settings[key]
      } else {
        const checked = checkFieldValue(key, field, value, args.fromText === true)
        if (!checked.ok) throw new Refused(checked.refusal)
        file.settings[key] = checked.value
      }
      changed.push(key)
    }
  }
  if (changed.length === 0) refuse('bad-args', englishT('extensions:dataCommands.emptyRename'))
  const renamedFrom = file.name !== item.file.name ? item.file.name : null
  const next = { ...item, file }
  const undo = async (): Promise<void> => {
    await store.writeItemFile(item)
    if (renamedFrom !== null) await store.writeReadme(item)
  }
  await store.commit(item, byFor(caller, item.entry.extension), [{ action: 'set', fields: changed }], async () => {
    try {
      await store.writeItemFile(next)
      if (renamedFrom !== null) await store.writeReadme(next)
    } catch (error) {
      await undo().catch(again => store.logger.error(`[extension data] could not undo a change to ${item.id}`, again))
      throw error
    }
    return undo
  })
  store.itemEvents.emit({ itemId: item.id, kind: 'changed' })
  return labelled(args, { item: { id: item.id, name: file.name, description: file.description, settings: file.settings } }, () => ({ changed, ...(renamedFrom !== null ? { renamedFrom } : {}) }))
})

function archiving(archive: boolean): Handler {
  return (context, caller, args) => changing(context, caller, args, { manage: archive ? 'archive' : 'restore', evenArchived: true }, async item => {
    const { store } = context
    const kind = store.declarationOf(item).data.itemKinds[item.file.kind]
    if (kind && !kind.actions.includes('archive')) refuse('action-not-allowed', englishT('extensions:dataCommands.cannotArchive', { extension: String(article(kind.label)), item: String(kind.label) }))
    const result = { item: { id: item.id, name: item.file.name, archived: archive } }
    if ((item.entry.archivedAt !== null) === archive) return result
    const at = store.stamp()
    const archivedAt = archive ? at : null
    await store.commit(item, byFor(caller, item.entry.extension), [{ action: archive ? 'archive' : 'restore' }], async () => {
      await store.writeItemFile({ ...item, file: { ...item.file, archivedAt } })
      return () => store.writeItemFile(item)
    }, at)
    store.registry.update(item.id, { archivedAt })
    await store.saveRegistry()
    store.itemEvents.emit({ itemId: item.id, kind: 'changed' })
    return result
  })
}

const revert: Handler = (context, caller, args) => changing(context, caller, args, { manage: 'revert' }, async item => {
  const { result, backupAt } = await context.upgrades.revert(caller, item, args.backup)
  return labelled(args, result, () => ({ revertedToAt: backupAt }))
})

// -----------------------------------------------------------------------------
// A workbook's sheets (REQ-031.9, REQ-007.8)
// -----------------------------------------------------------------------------

function sourcesOf(context: OpsContext, caller: DataCaller) {
  // A panel never names a path, and a sheet is the user's to choose, through the agent at most (REQ-031.9.2).
  if (caller.kind === 'panel') refuse('bad-args', englishT('sources:sheets.panel'))
  if (!context.sources) refuse('host-unavailable', englishT('sources:sheets.unavailable'))
  return context.sources
}

/** A source's refusal as a data refusal, keeping its code and, for a failed switch, the check's reason. */
async function asRefusal<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() } catch (error) {
    if (!(error instanceof SourceError)) throw error
    const reason = (error.details as { reason?: unknown } | undefined)?.reason
    throw new Refused({ ok: false, code: error.code as DataRefusal['code'], message: error.message, ...(reason !== undefined && { reason }) })
  }
}

const sheets: Handler = async (context, caller, args) => {
  const { store } = context
  const sources = sourcesOf(context, caller)
  if (given(args.file)) {
    if (given(args.item) || given(args.source)) refuse('bad-args', englishT('sources:sheets.fileOrSource'))
    const raw = text(args, 'file', englishT('sources:sheets.givePath'))
    const home = raw === '~' || raw.startsWith('~/')
    const file = home ? path.join(os.homedir(), raw.slice(1)) : path.isAbsolute(raw) ? raw : path.join(store.workspacePath, raw)
    const header = given(args.header) ? args.header : undefined
    if (header !== undefined && (typeof header !== 'number' || !Number.isInteger(header) || header < 1)) refuse('bad-args', englishT('sources:sheets.headerWhole'))
    return asRefusal(() => sources.fileSheets(path.resolve(file), header as number | undefined))
  }
  if (!given(args.item)) refuse('bad-args', englishT('sources:sheets.whichWorkbook'))
  const item = await store.resolve(args.item, caller)
  requireReadDeclared(store, caller, item.entry.extension)
  const source = text(args, 'source', englishT('sources:sheets.giveSource'))
  return asRefusal(() => sources.sourceSheets(item.id, source))
}

const switchSheet: Handler = async (context, caller, args) => {
  const { store } = context
  const sources = sourcesOf(context, caller)
  const found = await store.resolve(args.item, caller)
  const source = text(args, 'source', englishT('sources:sheets.giveSource')), sheet = text(args, 'sheet', englishT('sources:sheets.giveSheet'))
  // Checked before the switch, which takes the item's lock itself.
  const item = await store.item(found.id)
  requireChangeDeclared(store, caller, item.entry.extension)
  const refused = controlRefusal(caller, item.file)
  if (refused) throw new Refused(refused)
  await asRefusal(() => sources.switchToLookAlikeSheet(item.id, source, sheet))
  return { item: { id: item.id, name: item.file.name }, source, sheet }
}

// -----------------------------------------------------------------------------
// Changing records
// -----------------------------------------------------------------------------

const add: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const outcome = await applyRecordOps(context.store, caller, item, [{ op: 'add', kind: args.kind, set: args.set, body: args.body }], { fromText: args.fromText === true })
  return labelled(args, { record: changedRecord(item, outcome.records.get(outcome.added[0]!.id)!) }, () => ({ item: item.file.name }))
})

const edit: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const recordId = text(args, 'record', 'the record\'s id')
  const outcome = await applyRecordOps(context.store, caller, item, [{ op: 'edit', record: recordId, set: args.set, unset: args.unset, body: args.body }], { fromText: args.fromText === true })
  return { record: changedRecord(item, outcome.records.get(recordId)!), changed: outcome.changed.get(recordId) ?? [] }
})

const remove: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const recordId = text(args, 'record', 'the record\'s id')
  const outcome = await applyRecordOps(context.store, caller, item, [{ op: 'remove', record: recordId }])
  const linked = outcome.linkedFrom.get(recordId) ?? new Map<string, number>()
  const linkedFrom = [...linked.values()].reduce((sum, count) => sum + count, 0)
  return labelled(args, { removed: { id: recordId, kind: outcome.records.get(recordId)!.kind }, linkedFrom }, () => ({ item: item.file.name, ...(linkedFrom > 0 ? { linkedFrom: linkedFromWords(item, linked) } : {}) }))
})

const apply: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const outcome = await applyRecordOps(context.store, caller, item, args.ops, { indexed: true })
  return labelled(args, { applied: outcome.applied, added: outcome.added, edited: outcome.edited, removed: outcome.removed }, () => ({ item: item.file.name }))
})

/** The file to attach: the bytes handed over (`data`, `name`), or, for an agent, a path on its own disk.
 *  A panel is sandboxed web content with no disk of its own, so it never names a path (REQ-031.3, INV-04). */
async function attachmentSource(store: ItemStore, caller: DataCaller, args: Args): Promise<{ name: string; data: Buffer }> {
  if (caller.kind === 'panel' && typeof args.data !== 'string') refuse('bad-args', englishT('extensions:dataCommands.panelAttachmentNeedsContents'))
  if (typeof args.data === 'string') {
    const name = attachmentName(typeof args.name === 'string' ? args.name : typeof args.file === 'string' ? args.file : '')
    if (!name) refuse('bad-args', englishT('extensions:dataCommands.attachmentName'))
    const data = Buffer.from(args.data, 'base64')
    if (data.length > ATTACHMENT_LIMIT_BYTES) refuse('bad-args', englishT('extensions:dataCommands.attachmentSize', { file: String(name) }))
    return { name, data }
  }
  const raw = text(args, 'file', 'the file to attach')
  const homePath = raw === '~' || raw.startsWith('~/')
  const relative = !homePath && !path.isAbsolute(raw)
  const fs = relative ? store.fs : localItemFs()
  const file = relative ? fs.join(store.workspacePath, raw) : path.resolve(homePath ? path.join(os.homedir(), raw.slice(1)) : raw)
  if (relative && fs.relative(store.workspacePath, file).startsWith('..')) {
    refuse('bad-args', englishT('extensions:dataCommands.outsideWorkspace', { file: String(raw) }))
  }
  const name = attachmentName(fs.basename(file))
  if (!name) refuse('bad-args', englishT('extensions:dataCommands.attachmentNameRejected', { file: String(raw) }))
  const tooLarge = () => refuse('bad-args', englishT('extensions:dataCommands.attachmentSize', { file: String(name) }))
  try {
    const kind = await fs.kind(file)
    if (!kind) refuse('bad-args', englishT('extensions:dataCommands.fileMissing', { file: String(raw) }))
    if (kind !== 'file') refuse('bad-args', englishT('extensions:dataCommands.notFile', { file: String(raw) }))
    const size = await fs.size?.(file)
    if (size !== undefined && size !== null && size > ATTACHMENT_LIMIT_BYTES) tooLarge()
    const data = await fs.readBinary(file)
    if (!data) refuse('bad-args', englishT('extensions:dataCommands.fileMissing', { file: String(raw) }))
    if (data.length > ATTACHMENT_LIMIT_BYTES) tooLarge()
    return { name, data }
  } catch (error) {
    if (error instanceof Refused) throw error
    return refuse('bad-args', englishT('extensions:dataCommands.fileUnreadable', { file: String(raw) }))
  }
}

async function recordForFiles(context: OpsContext, caller: DataCaller, item: LoadedItem, args: Args): Promise<{ record: StoredRecord; declared: RecordKindDeclaration }> {
  const recordId = text(args, 'record', 'the record\'s id')
  const record = await readRecord(context.store.fs, item.folder, recordId)
  if (!record) refuse('no-such-record', englishT('extensions:dataCommands.recordMissing', { record: String(recordId), item: String(item.file.name), itemId: String(item.id) }))
  requireChangeDeclared(context.store, caller, item.entry.extension, record.kind)
  const declared = context.store.declarationOf(item).data.recordKinds[record.kind]
  if (!declared) refuse('no-such-kind', englishT('extensions:dataCommands.removedRecordKind', { extension: String(item.known?.name ?? 'The extension'), kind: String(record.kind) }))
  return { record, declared }
}

const attach: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const { store } = context
  const { record, declared } = await recordForFiles(context, caller, item, args)
  const field = given(args.field) ? text(args, 'field', 'the file field') : null
  if (field && declared.fields[field]?.type !== 'file') {
    const fileFields = Object.entries(declared.fields).filter(([, candidate]) => candidate.type === 'file').map(([name]) => name)
    refuse('unknown-field', englishT('extensions:dataCommands.fileFieldMissing', { kind: String(record.kind), field: String(field), detail: String(fileFields.length > 0 ? ` (its file fields: ${fileFields.join(', ')})` : '') }), { field })
  }
  const source = await attachmentSource(store, caller, args)
  const dir = recordFilesDir(store.fs, item.folder, record.id)
  if (await attachmentIsLinked(store.fs, item.folder, record.id)) refuse('bad-args', englishT('extensions:dataCommands.linkedFilesFolder', { item: String(record.id) }))
  const name = freeName(source.name, (await store.fs.list(dir)).map(entry => entry.name))
  const by = byFor(caller, item.entry.extension)
  const at = store.stamp()
  const previous = field ? record.fields[field] : undefined
  const next: StoredRecord = { ...record, fields: field ? { ...record.fields, [field]: name } : record.fields, updated: at, updatedBy: by }
  // The copy goes if the record or the log can't be written; the file it replaces goes only once the change is logged.
  const undo = async (): Promise<void> => {
    await store.fs.remove(store.fs.join(dir, name))
    if ((await store.fs.list(dir)).length === 0) await store.fs.remove(dir)
    await store.writeRecord(item, record)
  }
  await store.commit(item, by, [{ action: 'attach', record: record.id, kind: record.kind, ...(field ? { fields: [field] } : {}) }], async () => {
    try {
      await store.fs.writeBinary(store.fs.join(dir, name), source.data)
      await store.writeRecord(item, next)
    } catch (error) {
      await undo().catch(again => store.logger.error(`[extension data] could not undo an attachment to ${record.id} in ${item.id}`, again))
      throw error
    }
    return undo
  }, at)
  if (typeof previous === 'string' && previous !== name) {
    await store.fs.remove(store.fs.join(dir, previous)).catch(error => { store.logger.warn(`[extension data] could not delete ${previous}, which ${name} replaced`, error) })
  }
  return { record: record.id, attachment: { name, type: attachmentType(name), bytes: source.data.length } }
})

const detach: Handler = (context, caller, args) => changing(context, caller, args, {}, async item => {
  const { store } = context
  const { record, declared } = await recordForFiles(context, caller, item, args)
  const wanted = text(args, 'attachment', 'the attachment\'s file name')
  const dir = recordFilesDir(store.fs, item.folder, record.id)
  if (attachmentName(wanted) !== wanted || await attachmentIsLinked(store.fs, item.folder, record.id, wanted) || (await store.fs.kind(store.fs.join(dir, wanted))) !== 'file') refuse('bad-args', englishT('extensions:dataCommands.attachmentMissing', { record: String(record.id), name: String(wanted) }))
  const holding = Object.entries(declared.fields).filter(([name, field]) => field.type === 'file' && record.fields[name] === wanted).map(([name]) => name)
  const by = byFor(caller, item.entry.extension)
  const at = store.stamp()
  const fields = { ...record.fields }
  for (const name of holding) delete fields[name]
  // The file is set aside, not deleted, until the change is logged, so a failure puts it back.
  const staging = store.stagingFolder(item, at)
  // Laid out as in the item, so a file left here by a change that never finished can be put back.
  const aside = store.fs.join(recordFilesDir(store.fs, staging, record.id), wanted)
  const undo = async (): Promise<void> => {
    if ((await store.fs.kind(aside)) !== null) await store.fs.rename(aside, store.fs.join(dir, wanted))
    await store.writeRecord(item, record)
    await store.discardStaging(staging)
  }
  await store.commit(item, by, [{ action: 'detach', record: record.id, kind: record.kind, ...(holding.length > 0 ? { fields: holding } : {}) }], async () => {
    try {
      await store.writeRecord(item, { ...record, fields, updated: at, updatedBy: by })
      await store.fs.rename(store.fs.join(dir, wanted), aside)
    } catch (error) {
      await undo().catch(again => store.logger.error(`[extension data] could not undo a detach from ${record.id} in ${item.id}`, again))
      throw error
    }
    return undo
  }, at)
  await store.discardStaging(staging)
  return { record: record.id, detached: wanted }
})

/** The file behind an attachment, for a caller that may read the record (REQ-031.4). */
export async function attachmentPath(context: OpsContext, caller: DataCaller, itemReference: string, recordId: string, name: string): Promise<{ ok: true; path: string; type: string } | DataRefusal> {
  const { store } = context
  try {
    const item = await store.resolve(itemReference, caller)
    const record = await readRecord(store.fs, item.folder, recordId)
    if (!record) refuse('no-such-record', englishT('extensions:dataCommands.recordMissing', { record: String(recordId), item: String(item.file.name), itemId: String(item.id) }))
    requireReadDeclared(store, caller, item.entry.extension, record.kind)
    const file = store.fs.join(recordFilesDir(store.fs, item.folder, record.id), name)
    if (attachmentName(name) !== name || await attachmentIsLinked(store.fs, item.folder, record.id, name) || (await store.fs.kind(file)) !== 'file') refuse('bad-args', englishT('extensions:dataCommands.attachmentMissing', { record: String(record.id), name: String(name) }))
    return { ok: true, path: file, type: attachmentType(name) }
  } catch (error) {
    if (error instanceof Refused) return error.refusal
    throw error
  }
}

// -----------------------------------------------------------------------------
// extension open
// -----------------------------------------------------------------------------

export async function resolveOpenTarget(context: OpsContext, caller: DataCaller, target: string, record?: string): Promise<OpenTarget | DataRefusal> {
  const { store } = context
  try {
    const reference = typeof target === 'string' ? target.trim() : ''
    if (reference === '') refuse('bad-args', englishT('extensions:dataCommands.openTarget'))
    await store.ensureSingles(caller)
    let item: LoadedItem
    const known = ITEM_ID_PATTERN.test(reference) ? undefined : store.extensions.find(reference, caller)
    if (known) {
      const single = known.installed ? singleKindOf(known.declaration.data) : null
      const entry = single ? store.registry.all().find(([, candidate]) => candidate.extension === known.id && candidate.kind === single) : undefined
      if (!entry) refuse('bad-args', englishT('extensions:dataCommands.multipleItems', { extension: String(known.name), target: String(known.id), id: String(known.id) }))
      item = await store.item(entry[0])
    } else item = await store.resolve(reference, caller)
    let recordId: string | null = null
    if (typeof record === 'string' && record.trim() !== '') {
      recordId = record.trim()
      if (!(await readRecord(store.fs, item.folder, recordId))) refuse('no-such-record', englishT('extensions:dataCommands.recordMissing', { record: String(recordId), item: String(item.file.name), itemId: String(item.id) }))
    }
    return { item: { id: item.id, name: item.file.name, kind: item.file.kind, extension: item.entry.extension }, record: recordId }
  } catch (error) {
    if (error instanceof Refused) return error.refusal
    throw error
  }
}

// -----------------------------------------------------------------------------
// The table
// -----------------------------------------------------------------------------

const HANDLERS: Record<DataCommand, Handler> = {
  list, describe, show, records, read, history, join, new: create, set, add, edit, remove, attach, detach, apply,
  archive: archiving(true), restore: archiving(false), backups, revert, sheets, switch: switchSheet,
}

export async function runDataCommand(context: OpsContext, caller: DataCaller, command: string, args: unknown): Promise<unknown> {
  const name = String(command)
  if (isItemDeleteSpelling(name)) return refusal('human-only', englishT('extensions:dataCommands.humanOnlyDelete'))
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, name)) return refusal('bad-args', englishT('extensions:dataCommands.unknownCommand', { command: String(name), commands: String(DATA_COMMAND_NAMES.join(', ')) }))
  try {
    return await HANDLERS[name as DataCommand](context, caller, isObject(args) ? args : {})
  } catch (error) {
    if (error instanceof Refused) return error.refusal
    if (DATA_COMMANDS[name as DataCommand].access === 'write') {
      context.store.logger.error(`[extension data] data ${name} failed`, error)
      return refusal('write-failed', englishT('extensions:dataCommands.saveFailed', { detail: String(error instanceof Error ? error.message : String(error)) }))
    }
    throw error
  }
}
