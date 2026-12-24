import { englishT } from '../../shared/i18n'
// =============================================================================
// Links between records (REQ-030). A link names a record of a declared kind,
// in the same item or in an item of a declared kind. It is checked when set,
// shows as missing when its target goes, and never cascades.
// =============================================================================

import type { LinkTarget } from '../../shared/extensionDeclaration'
import { ITEM_ID_PATTERN, type ItemDeleteInfo } from '../../shared/extensionData'
import type { ItemStore, LoadedItem } from './itemStore'
import { readRecord, readRecords, summaryOf, type StoredRecord } from './records'
import { refuse } from './types'

export interface LinkView { id: string; kind: string; label?: string; missing: boolean; item?: string }

const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a')

/** A link value as it is stored: a record id for the same item, `<item id>/<record id>` for another. */
export async function resolveLink(store: ItemStore, item: LoadedItem, local: ReadonlyMap<string, StoredRecord>, field: string, to: LinkTarget, value: string): Promise<string> {
  const missing = (why: string, details: Record<string, unknown> = {}): never => refuse('link-target-missing', englishT('extensions:recordLink.invalidTarget', { field: String(field), article: String(article(to.kind)), kind: String(to.kind), location: String(to.scope === 'same-item' ? 'in the same item' : `in ${article(to.itemKind ?? 'item')} ${to.itemKind ?? 'item'}`), value: String(why) }), { field, ...details })
  if (to.scope === 'same-item') {
    const target = local.get(value)
    if (!target) return missing(`there is no record ${value} here`)
    if (target.kind !== to.kind) return missing(`${value} is ${article(target.kind)} ${target.kind}`)
    return value
  }
  const slash = value.indexOf('/')
  const wantedItem = slash === -1 ? null : value.slice(0, slash)
  const recordId = slash === -1 ? value : value.slice(slash + 1)
  if (wantedItem !== null && !ITEM_ID_PATTERN.test(wantedItem)) return missing(`"${value}" is not <item id>/<record id>`)
  const found: string[] = []
  for (const [id, entry] of store.registry.all()) {
    if (entry.extension !== item.entry.extension || entry.kind !== to.itemKind || entry.missing || entry.archivedAt) continue
    if (wantedItem !== null && wantedItem !== id) continue
    const target = id === item.id ? local.get(recordId) ?? null : await readRecord(store.fs, store.registry.folderOf(entry), recordId)
    if (target && target.kind === to.kind) found.push(id)
  }
  if (found.length === 0) return missing(wantedItem ? `there is no ${to.kind} ${recordId} in ${wantedItem}` : `there is no ${to.kind} ${recordId} in this workspace`)
  if (found.length > 1) return missing(`${recordId} is in more than one item; give it as <item id>/${recordId}`, { candidates: found.map(id => `${id}/${recordId}`) })
  return `${found[0]}/${recordId}`
}

/** What a record is called: its `name`, else the start of its text. */
export function labelOf(item: Pick<LoadedItem, 'known'>, target: StoredRecord): string {
  const declared = item.known?.declaration.data.recordKinds[target.kind]
  const name = declared?.fields.name ? target.fields.name : undefined
  return typeof name === 'string' && name.trim() !== '' ? name : summaryOf(target.body)
}

/** A stored link as `data read` returns it: its label, or `missing` and no label (REQ-030.3, .6). */
export async function describeLink(store: ItemStore, item: LoadedItem, to: LinkTarget, value: string): Promise<LinkView> {
  if (to.scope === 'same-item') {
    const target = await readRecord(store.fs, item.folder, value)
    return target && target.kind === to.kind ? { id: value, kind: to.kind, label: labelOf(item, target), missing: false } : { id: value, kind: to.kind, missing: true }
  }
  const slash = value.indexOf('/')
  if (slash === -1) return { id: value, kind: to.kind, missing: true }
  const itemId = value.slice(0, slash)
  const recordId = value.slice(slash + 1)
  const entry = store.registry.get(itemId)
  const target = entry && !entry.missing && !entry.archivedAt ? await readRecord(store.fs, store.registry.folderOf(entry), recordId) : null
  return target && target.kind === to.kind ? { id: recordId, kind: to.kind, label: labelOf(item, target), missing: false, item: itemId } : { id: recordId, kind: to.kind, missing: true, item: itemId }
}

/** How many records link to one record, by the kind of the linking record (REQ-030.4). */
export async function linksTo(store: ItemStore, item: LoadedItem, target: StoredRecord, local: ReadonlyMap<string, StoredRecord>): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const kinds = item.known?.declaration.data.recordKinds ?? {}
  const count = (records: Iterable<StoredRecord>, scope: LinkTarget['scope'], value: string): void => {
    for (const record of records) {
      if (record.id === target.id && scope === 'same-item') continue
      const linked = Object.entries(kinds[record.kind]?.fields ?? {}).some(([name, field]) => field.type === 'link' && field.to?.scope === scope && field.to.kind === target.kind && record.fields[name] === value)
      if (linked) counts.set(record.kind, (counts.get(record.kind) ?? 0) + 1)
    }
  }
  count(local.values(), 'same-item', target.id)
  for (const [id, entry] of store.registry.all()) {
    if (entry.extension !== item.entry.extension || entry.missing) continue
    count(id === item.id ? local.values() : await readRecords(store.fs, store.registry.folderOf(entry)), 'other-item', `${item.id}/${target.id}`)
  }
  return counts
}

/** Records in other items that point at this item's records, for the Delete… dialog (REQ-017.3). */
export async function pointingAt(store: ItemStore, item: LoadedItem): Promise<ItemDeleteInfo['pointing']> {
  const pointing: ItemDeleteInfo['pointing'] = []
  const kinds = item.known?.declaration.data.recordKinds ?? {}
  for (const [id, entry] of store.registry.all()) {
    if (id === item.id || entry.extension !== item.entry.extension || entry.missing) continue
    const counts = new Map<string, number>()
    for (const record of await readRecords(store.fs, store.registry.folderOf(entry))) {
      const points = Object.entries(kinds[record.kind]?.fields ?? {}).some(([name, field]) => {
        const value = record.fields[name]
        return field.type === 'link' && field.to?.scope === 'other-item' && typeof value === 'string' && value.startsWith(`${item.id}/`)
      })
      if (points) counts.set(record.kind, (counts.get(record.kind) ?? 0) + 1)
    }
    for (const [kind, count] of counts) pointing.push({ count, recordLabel: kinds[kind]?.label ?? kind, recordPlural: kinds[kind]?.plural ?? `${kind}s`, itemName: store.nameOf(id) })
  }
  return pointing
}
