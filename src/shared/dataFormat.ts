// =============================================================================
// What `cate data <command>` prints without `--json`: short rows for reading,
// built only from the command's JSON result (and its arguments where a line
// needs them). The layouts are the command reference's examples (Extensions
// Requirements §7.2). Pure, so the CLI and the tests share it.
// =============================================================================

import { BRAND } from './brand'
import type { By, HistoryEntry, LoggedChange } from './extensionData'
import type { DescribedField, DescribedItemKind, DescribedRecordKind } from './extensionDeclaration'
import { cliText } from './i18n/cliText'

/** Names the human output uses to say "notes", "Team Dashboard" and "Renamed Vendor renewal". They are not part
 *  of the reference's JSON: a result carries them (as `labels`) only when asked with `withLabels`, which the CLI
 *  sends when it is about to print these rows and never with `--json`. */
export interface DataLabels {
  /** The name of the extension the result is about. */
  extension?: string
  /** Extension names by id. */
  extensions?: Record<string, string>
  itemKind?: { label: string; plural: string }
  recordKinds?: Record<string, { label: string; plural: string }>
  /** The name of the item that was changed (add, remove, apply). */
  item?: string
  /** list: the ids of the items that are their extension's one item. */
  singles?: string[]
  /** list: what a board or a map holds, by its id ("12 cards"). */
  holds?: Record<string, string>
  /** set: what was changed, and the name before a rename. */
  changed?: string[]
  renamedFrom?: string
  /** remove: what linked to the record, as "2 notes". */
  linkedFrom?: string
  /** revert: when the copy that was put back was made. */
  revertedToAt?: string
}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const object = (value: unknown): Json => (isObject(value) ? value : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value))
const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a')
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)

/** `2026-11-12T15:42:10Z` → `2026-11-12 15:42` (UTC). */
export function formatDataTime(iso: unknown): string {
  const time = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isNaN(time) ? str(iso) : new Date(time).toISOString().slice(0, 16).replace('T', ' ')
}

/** Who made a change, as the reference words it (REQ-040.2). */
export function formatDataActor(by: unknown, labels: DataLabels = {}): string {
  const actor = object(by) as Partial<By> & Json
  switch (actor.kind) {
    case 'user': return typeof actor.through === 'string' ? `you, through ${labels.extensions?.[actor.through] ?? actor.through}` : 'you'
    case 'agent': return `${str(actor.name) || str(actor.id)} (agent)`
    case 'cate': return `${labels.extension ?? BRAND.name} (${str(actor.reason) || 'upgrade'})`
    case 'file': return 'a file edit'
    default: return 'unknown'
  }
}

/** Rows as aligned columns, two spaces apart; the last column is not padded. */
function columns(rows: string[][], indent = ''): string[] {
  const widths: number[] = []
  for (const row of rows) row.forEach((cell, index) => { if (index < row.length - 1) widths[index] = Math.max(widths[index] ?? 0, cell.length) })
  return rows.map(row => (indent + row.map((cell, index) => (index < row.length - 1 ? cell.padEnd(widths[index] ?? 0) : cell)).join('  ')).trimEnd())
}

function wrap(text: string, width = 78): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line !== '' && line.length + 1 + word.length > width) { lines.push(line); line = word } else line = line === '' ? word : `${line} ${word}`
  }
  if (line !== '') lines.push(line)
  return lines
}

const count = (number: number, label: string, plural: string): string => `${number} ${number === 1 ? label : plural}`
const recordWords = (number: number, kind: string | undefined, labels: DataLabels): string => {
  const names = kind ? labels.recordKinds?.[kind] : undefined
  return kind ? count(number, names?.label ?? kind, names?.plural ?? `${kind}s`) : count(number, 'record', 'records')
}
const more = (result: Json): string[] => (typeof result.nextCursor === 'string' ? [`More: --cursor ${result.nextCursor}`] : [])
const labelsOf = (result: Json): DataLabels => object(result.labels) as DataLabels
const itemName = (result: Json, args: Json): string => labelsOf(result).item || str(args.item)

// -----------------------------------------------------------------------------

function formatList(result: Json): string {
  const items = list(result.items).map(object)
  if (items.length === 0) return ['No items.', ...more(result)].join('\n')
  const singles = labelsOf(result).singles ?? []
  const holds = labelsOf(result).holds ?? {}
  const rows = items.map(item => {
    const extension = object(item.extension)
    const single = singles.includes(str(item.id))
    const details: string[] = []
    if (typeof extension.name === 'string') details.push(single ? 'single' : count(Number(item.records ?? 0), 'record', 'records'))
    else if (typeof item.records === 'number') details.push(count(item.records, 'record', 'records'))
    else if (holds[str(item.id)]) details.push(holds[str(item.id)]!)
    if (item.open === true) details.push('open')
    if (item.inControl === true && !single && typeof extension.name === 'string') details.push('in control')
    if (item.archived === true) details.push('archived')
    else if (typeof item.readOnly === 'string') details.push(`read-only (${item.readOnly})`)
    if (item.missing === true) details.push('missing')
    if (extension.installed === false && typeof extension.name === 'string') details.push('extension removed')
    return [str(item.id), str(item.name), typeof extension.name === 'string' ? `${extension.name} · ${str(item.kind)}` : str(item.kind) || str(extension.id), details.join(' · ')]
  })
  return [...columns(rows), ...more(result)].join('\n')
}

function fieldRow(field: DescribedField): string[] {
  const type = field.type === 'list' ? `list of ${field.of ?? 'text'}` : field.type === 'link' ? `link → ${field.to?.kind ?? '?'}` : field.type
  const notes: string[] = []
  if (field.setBy) notes.push(cliText('dataDescription.hostField', { appName: String(BRAND.name) }))
  if (field.allowed) notes.push(field.allowed.join(', '))
  if (field.required) notes.push('required')
  if (field.min !== undefined && field.max !== undefined) notes.push(cliText('dataDescription.fieldRange', { min: String(field.min), max: String(field.max) }))
  else if (field.min !== undefined) notes.push(cliText('dataDescription.fieldMin', { min: String(field.min) }))
  else if (field.max !== undefined) notes.push(cliText('dataDescription.fieldMax', { max: String(field.max) }))
  if (field.to) notes.push(field.to.scope === 'same-item' ? cliText('dataDescription.sameItem') : cliText('dataDescription.otherItem', { article: String(article(field.to.itemKind ?? 'item')), item: String(field.to.itemKind ?? 'item') }))
  return [field.name, field.meaning, type, notes.join(', ')]
}

function formatDescribe(result: Json): string {
  const extension = object(result.extension)
  const lines = [`${str(extension.name)} · version ${str(extension.version)}${extension.installed === false ? ' · removed' : ''}`]
  const item = isObject(result.item) ? result.item : null
  if (item) lines.push(cliText('dataDescription.itemHeading', { name: String(str(item.name)), id: String(str(item.id)), kind: String(str(item.kind)) }))
  lines.push(...wrap(`When to use it: ${str(extension.whenToUse)}`), '', cliText('dataDescription.itemKinds'))
  const kinds = list(result.itemKinds) as DescribedItemKind[]
  lines.push(...columns(kinds.map(kind => [kind.kind, ` ${kind.actions.map(capital).join(', ')} `, kind.single ? 'single' : `records: ${kind.recordKinds.join(', ') || 'none'}`]), '  '))
  for (const [name, kind] of Object.entries(object(result.recordKinds)) as Array<[string, DescribedRecordKind]>) {
    const rows = kind.fields.map(fieldRow)
    if (kind.body) rows.push(['(body)', kind.body.meaning, kind.body.type, kind.body.required ? 'required' : ''])
    lines.push('', name, ...columns(rows, '  '))
  }
  const access = (entries: unknown, nothing: string): string => {
    const parts = list(entries).map(object).map(entry => `${list(entry.kinds).join(', ')} in ${str(entry.extension)}`)
    return parts.length > 0 ? parts.join('; ') : nothing
  }
  lines.push('', cliText('dataDescription.crossAccess', { reads: String(access(result.reads, 'nothing from other extensions')), changes: String(access(result.changes, 'nothing in other extensions')) }))
  return lines.join('\n')
}

function formatShow(result: Json): string {
  const labels = object(result.labels) as DataLabels
  const extension = object(result.extension)
  const lines = [`${str(result.name)} (${str(result.id)}) · ${str(extension.name)} · ${str(result.kind)}`]
  if (str(result.description).trim() !== '') lines.push(cliText('dataDescription.description', { description: String(str(result.description)) }))
  const settings = Object.entries(object(result.settings))
  if (settings.length > 0) lines.push(cliText('dataDescription.settings', { settings: String(settings.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : str(value)}`).join(' · ')) }))
  const counts = Object.entries(object(result.counts)).filter(([, number]) => Number(number) > 0)
  lines.push(cliText('dataDescription.records', { records: String(counts.length > 0 ? counts.map(([kind, number]) => recordWords(Number(number), kind, labels)).join(', ') : 'none') }))
  const state = [result.savedIn === 'workspace' ? 'Saved in this workspace\'s own storage' : `Saved in ${str(result.path)}`]
  if (result.open === true) state.push('open')
  if (result.archived === true) state.push('archived')
  else if (typeof result.readOnly === 'string') state.push(`read-only (${result.readOnly})`)
  state.push(result.inControl === true ? 'you\'re in control' : 'not in your control')
  lines.push(state.join(' · '))
  const by = object(result.updatedBy)
  const who = by.kind === 'user' && typeof by.through !== 'string' ? 'you (the user)' : formatDataActor(by, { ...labels, extension: labels.extension ?? str(extension.name) })
  lines.push(cliText('dataDescription.lastChange', { change: String(formatDataTime(result.updated)), detail: String(result.updatedBy ? ` by ${who}` : '') }))
  return lines.join('\n')
}

const RECORD_REFERENCE = /^(itm_[0-9a-f]{6}\/)?[a-z][a-z0-9]*_[0-9a-f]{6}$/
const OWN_FIELDS = ['created', 'updated', 'updatedBy']

/** A record's fields in a few words: text and lists as they are, links by their field. Numbers are left out. */
function digest(fields: Json): string {
  const parts: string[] = []
  for (const [name, value] of Object.entries(fields)) {
    if (OWN_FIELDS.includes(name)) continue
    if (Array.isArray(value)) { if (value.length > 0) parts.push(value.join(', ')) }
    else if (typeof value === 'string' && value !== '') parts.push(RECORD_REFERENCE.test(value) ? `${name}: ${value}` : value)
  }
  return parts.join(' · ')
}

function formatRecords(result: Json, args: Json): string {
  const labels = object(result.labels) as DataLabels
  const records = list(result.records).map(object)
  const across = args.item === undefined || args.item === null
  const kind = typeof args.kind === 'string' ? args.kind : undefined
  const rows = records.map(record => [str(record.id), str(record.summary), across ? str(object(record.item).name) : digest(object(record.fields))])
  const total = Number(result.total ?? records.length)
  const items = Number(result.items ?? 0)
  const footer = across ? `${recordWords(total, kind, labels)} in ${count(items, labels.itemKind?.label ?? 'item', labels.itemKind?.plural ?? 'items')}` : recordWords(total, kind, labels)
  return [...columns(rows), footer, ...more(result)].join('\n')
}

function formatRead(result: Json): string {
  const fields = object(result.fields)
  const links = object(result.links)
  const lines = [`${str(result.id)} · ${str(result.kind)} in ${str(object(result.item).name)}`]
  let numbers: string[] = []
  const flush = () => { if (numbers.length > 0) { lines.push(numbers.join('   ')); numbers = [] } }
  for (const [name, value] of Object.entries(fields)) {
    if (OWN_FIELDS.includes(name)) continue
    if (typeof value === 'number') { numbers.push(`${name}: ${value}`); continue }
    flush()
    const link = isObject(links[name]) ? links[name] : null
    if (link) lines.push(`${name}: ${str(value)} (${link.missing === true ? 'missing' : str(link.label)})`)
    else lines.push(`${name}: ${Array.isArray(value) ? value.join(', ') : str(value)}`)
  }
  flush()
  lines.push(cliText('dataDescription.timestamps', { created: String(formatDataTime(fields.created)), updated: String(formatDataTime(fields.updated)), actor: String(fields.updatedBy ? ` by ${formatDataActor(fields.updatedBy)}` : '') }))
  const attachments = list(result.attachments).map(object)
  lines.push(cliText('dataDescription.attachments', { attachments: String(attachments.length > 0 ? attachments.map(file => str(file.name)).join(', ') : '(none)') }))
  const invalid = list(result.invalid)
  if (invalid.length > 0) lines.push(cliText('dataDescription.invalidFields', { fields: String(invalid.join(', ')) }))
  lines.push('', str(result.body))
  return lines.join('\n')
}

function changeWords(change: LoggedChange, labels: DataLabels): string {
  const fields = change.fields && change.fields.length > 0 ? change.fields.join(', ') : ''
  const kind = change.kind ? ` (${change.kind})` : ''
  switch (change.action) {
    case 'new': return `made the ${labels.itemKind?.label ?? 'item'}`
    case 'set': return fields === 'location' ? 'moved it to a folder in the workspace' : fields ? `changed ${fields}` : 'changed its settings'
    case 'add': return `added ${change.record ?? 'a record'}${kind}`
    case 'edit': return `edited ${change.record ?? 'a record'}${fields ? `: ${fields}` : ''}`
    case 'remove': return `removed ${change.record ?? 'a record'}${kind}`
    case 'attach': return `attached a file to ${change.record ?? 'a record'}`
    case 'detach': return `took a file off ${change.record ?? 'a record'}`
    case 'archive': return 'archived it'
    case 'restore': return 'restored it'
    case 'upgrade': return 'updated it to a new format'
    case 'revert': return 'put back an earlier copy'
    default: return str(change.action)
  }
}

function formatHistory(result: Json): string {
  const labels = object(result.labels) as DataLabels
  const entries = list(result.entries) as HistoryEntry[]
  if (entries.length === 0) return ['No changes.', ...more(result)].join('\n')
  const rows = entries.map(entry => [formatDataTime(entry.at), formatDataActor(entry.by, labels), list(entry.changes).map(change => changeWords(change as LoggedChange, labels)).join(', ')])
  const skipped = Number(result.skipped ?? 0)
  return [...columns(rows), ...(skipped > 0 ? [`${count(skipped, 'line', 'lines')} of the log couldn't be read`] : []), ...more(result)].join('\n')
}

function formatSet(result: Json): string {
  const item = object(result.item)
  const labels = labelsOf(result)
  const changed = (labels.changed ?? []).map(str)
  if (typeof labels.renamedFrom === 'string') {
    const others = changed.filter(name => name !== 'name')
    return `Renamed ${labels.renamedFrom} to ${str(item.name)} (${str(item.id)}).${others.length > 0 ? ` Also changed: ${others.join(', ')}.` : ''}`
  }
  return `Changed ${str(item.name)} (${str(item.id)})${changed.length > 0 ? `: ${changed.join(', ')}` : ''}.`
}

function formatRemove(result: Json, args: Json): string {
  const removed = object(result.removed)
  const linked = Number(result.linkedFrom ?? 0)
  const first = `Removed ${str(removed.id)} (${str(removed.kind)}) from ${itemName(result, args)}.`
  if (linked === 0) return first
  const who = labelsOf(result).linkedFrom ?? count(linked, 'record', 'records')
  return `${first} ${who} linked to it now ${linked === 1 ? 'shows' : 'show'} no ${str(removed.kind)}.`
}

function formatBackups(result: Json): string {
  const backups = list(result.backups).map(object)
  if (backups.length === 0) return 'No backups'
  return [...columns(backups.map(backup => [str(backup.id), `format ${str(backup.formatVersion)}`, formatDataTime(backup.at)])), count(backups.length, 'backup', 'backups')].join('\n')
}

function formatSheets(result: Json): string {
  const names = (value: unknown) => list(value).map(str).join(', ')
  const lines = [cliText('dataOutput.sheets', { file: str(result.file), sheets: names(result.sheets) })]
  if (typeof result.sheet === 'string') lines.push(cliText('dataOutput.inUse', { sheet: result.sheet }))
  for (const group of list(result.lookAlike).map(object)) lines.push(typeof group.latest === 'string'
    ? cliText('dataOutput.latest', { sheets: names(group.sheets), latest: group.latest }) : cliText('dataOutput.lookAlike', { sheets: names(group.sheets) }))
  const offered = object(result.offered)
  if (typeof offered.sheet === 'string') lines.push(typeof offered.failure === 'string'
    ? cliText('dataOutput.offeredFailed', { sheet: offered.sheet, reason: offered.failure }) : cliText('dataOutput.offered', { sheet: offered.sheet }))
  return lines.join('\n')
}

/** The human output of `cate data <command>`, from its JSON result. */
export function formatDataHuman(command: string, result: unknown, args: Record<string, unknown> = {}): string {
  const value = object(result)
  const item = object(value.item)
  switch (command) {
    case 'list': return formatList(value)
    case 'describe': return formatDescribe(value)
    case 'show': return formatShow(value)
    case 'records': return formatRecords(value, args)
    case 'read': return formatRead(value)
    case 'history': return formatHistory(value)
    case 'join': return `Asked for control of ${str(item.name)} (${str(item.id)}). The user will answer under Needs input.`
    case 'new': return `Made ${str(item.name)} (${str(item.id)}), ${article(str(item.kind))} ${str(item.kind)} in ${str(object(item.extension).name)}. ${item.open === false ? 'It couldn\'t be opened here' : 'Open beside this chat'}; you're in control.`
    case 'set': return formatSet(value)
    case 'add': return `Added ${str(object(value.record).id)} to ${itemName(value, args)}.`
    case 'edit': return `Edited ${str(object(value.record).id)}: ${list(value.changed).join(', ')}.`
    case 'remove': return formatRemove(value, args)
    case 'attach': return `Attached ${str(object(value.attachment).name)} to ${str(value.record)}.`
    case 'detach': return `Took ${str(value.detached) || str(args.attachment)} off ${str(value.record)} and deleted the copy.`
    case 'apply': return `Applied ${count(Number(value.applied ?? 0), 'change', 'changes')} to ${itemName(value, args)}: ${list(value.added).length} added, ${list(value.edited).length} edited, ${list(value.removed).length} removed.`
    case 'archive': return `Archived ${str(item.name)} (${str(item.id)}). It's listed under Archived in Open…, with Restore.`
    case 'restore': return `Restored ${str(item.name)} (${str(item.id)}).`
    case 'backups': return formatBackups(value)
    case 'sheets': return formatSheets(value)
    case 'switch': return cliText('dataOutput.switched', { name: str(item.name), id: str(item.id), sheet: str(value.sheet), source: str(value.source) })
    case 'revert': {
      const at = labelsOf(value).revertedToAt
      const when = typeof at === 'string' ? `the copy from ${formatDataTime(at)}` : `the copy ${str(value.revertedTo)}`
      return `Reverted ${str(item.name)} (${str(item.id)}) to ${when}${value.upgraded === true ? `, then updated it to format ${str(item.formatVersion)}` : ''}.`
    }
    default: return JSON.stringify(result, null, 2)
  }
}
