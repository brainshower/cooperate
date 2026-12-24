import { englishT } from '../../shared/i18n'
// =============================================================================
// Handing an item back to its agent (REQ-055): what the user changed since the
// agent that controls the item last looked, and the brief Release → Send gives
// that agent. Built on the item's own change log (history.ts), the way board
// and map releases are built on theirs (nodes/changes.ts, nodes/release.ts).
//
// "Last looked" is one time per item, kept in the item registry: the newest
// change that was there when a controlling agent read the item's history, or
// when the user last sent their changes.
// =============================================================================

import type { HistoryEntry, ItemPendingChanges, ItemReleaseResult, KindCount } from '../../shared/extensionData'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
import { readHistory } from './history'
import type { ItemStore, LoadedItem } from './itemStore'
import { describeLink, labelOf } from './links'
import { kindOfRecordId, readRecord } from './records'

type Verb = 'added' | 'changed' | 'removed'
interface RecordChange { kind: string; verb: Verb; fields: Set<string> }

/** The user's changes in the log after `since` (all of them when the agent never looked), oldest first. */
export function userEntriesSince(entries: HistoryEntry[], since: string | undefined): HistoryEntry[] {
  return entries.filter(entry => entry.by.kind === 'user' && (since === undefined || entry.at > since)).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

/** What became of each record over the entries, and whether the item itself was changed. */
function netChanges(entries: HistoryEntry[]): { records: Map<string, RecordChange>; item: boolean } {
  const records = new Map<string, RecordChange>()
  let item = false
  for (const entry of entries) {
    for (const change of entry.changes) {
      if (!change.record) {
        // Making, archiving, restoring or moving the item's folder is not a change to what it holds.
        if (change.action === 'set' && !(change.fields?.length === 1 && change.fields[0] === 'location')) item = true
        continue
      }
      const kind = change.kind ?? kindOfRecordId(change.record)
      if (!kind) continue
      const before = records.get(change.record)
      if (change.action === 'add') records.set(change.record, { kind, verb: 'added', fields: new Set() })
      else if (change.action === 'remove') {
        // One the agent never saw: it was added and removed between two looks.
        if (before?.verb === 'added') records.delete(change.record)
        else records.set(change.record, { kind, verb: 'removed', fields: new Set() })
      } else if (change.action === 'edit' || change.action === 'attach' || change.action === 'detach') {
        const next = before ?? { kind, verb: 'changed' as const, fields: new Set<string>() }
        // An attachment is not a field: a record with one is never "moved".
        for (const field of change.action === 'edit' ? change.fields ?? [''] : ['']) next.fields.add(field)
        records.set(change.record, next)
      }
    }
  }
  return { records, item }
}

function countsOf(records: Map<string, RecordChange>, verb: Verb, order: string[]): KindCount[] {
  const counts = new Map<string, number>()
  for (const change of records.values()) if (change.verb === verb) counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1)
  const position = (kind: string) => { const index = order.indexOf(kind); return index === -1 ? order.length : index }
  return [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => position(a.kind) - position(b.kind))
}

export interface PendingChanges {
  summary: ItemPendingChanges
  /** The user's entries it is made of, oldest first. */
  entries: HistoryEntry[]
  /** Where the agent starts reading: after the last look or dismissal. */
  since: string
  /** The newest change in the log: what the agent will have seen once it reads. */
  through: string
}

/** The controllers that are still agents of this workspace. */
export function activeControllers(store: ItemStore, item: Pick<LoadedItem, 'file' | 'id'>): string[] {
  const agents = store.options.agents
  if (!agents) return []
  // Preserve the existing fallback to the last explicit controller when neither has edited yet.
  const attached = agents.attachedControllers?.(item.id) ?? []
  return [...attached.filter(id => !item.file.controllers.includes(id)), ...item.file.controllers].filter(id => agents.isActive(id))
}

/** What the strip of an item shows, or null when it shows none (REQ-055.1, .4 and its failure mode). */
export async function pendingChanges(store: ItemStore, item: LoadedItem): Promise<PendingChanges | null> {
  const data = item.known?.declaration.data
  const kind = data?.itemKinds[item.file.kind]
  // A single kind with no records holds nothing the user could have changed.
  if (kind?.single && kind.records.length === 0) return null
  if (store.readOnly(item) !== null) return null
  if (activeControllers(store, item).length === 0) return null
  const { entries: all } = await readHistory(store.fs, item.folder)
  const { agentLooked, dismissedThrough } = item.entry
  const since = dismissedThrough && (!agentLooked || dismissedThrough > agentLooked) ? dismissedThrough : agentLooked
  const entries = userEntriesSince(all, since).map(entry => ({ ...entry, changes: entry.changes.flatMap(change => {
    if (change.action !== 'edit' || !change.record || !change.fields?.length) return [change]
    const kind = change.kind ?? kindOfRecordId(change.record)
    const fields = change.fields.filter(field => field === 'body' || !data?.recordKinds[kind ?? '']?.fields[field]?.interactionState)
    return fields.length ? [{ ...change, fields }] : []
  }) })).filter(entry => entry.changes.length > 0)
  const { records, item: itemChanged } = netChanges(entries)
  if (records.size === 0 && !itemChanged) return null
  const order = Object.keys(data?.recordKinds ?? {})
  const summary: ItemPendingChanges = { added: countsOf(records, 'added', order), changed: countsOf(records, 'changed', order), removed: countsOf(records, 'removed', order), item: itemChanged }
  const through = new Set(entries.map(entry => (entry.by.kind === 'user' ? entry.by.through ?? '' : '')))
  if (through.size === 1 && !through.has('')) summary.through = [...through][0]
  if (records.size === 1 && !itemChanged) {
    const [recordId, change] = [...records][0]!
    const moved = change.verb === 'changed' && change.fields.size === 1 ? await movedTo(store, item, recordId, [...change.fields][0]!) : null
    if (moved) summary.moved = moved
  }
  const first = entries[0]!.at
  const newest = all.reduce((latest, entry) => (entry.at > latest ? entry.at : latest), first)
  return { summary, entries, since: since ?? new Date(Date.parse(first) - 1).toISOString(), through: newest }
}

/** A record whose one changed field says where it is (a choice, or a link to another record). */
async function movedTo(store: ItemStore, item: LoadedItem, recordId: string, fieldName: string): Promise<{ record: string; to: string } | null> {
  const record = await readRecord(store.fs, item.folder, recordId)
  const field = record ? item.known?.declaration.data.recordKinds[record.kind]?.fields[fieldName] : undefined
  const value = record?.fields[fieldName]
  if (!record || !field || typeof value !== 'string' || value.trim() === '') return null
  const label = labelOf(item, record).trim()
  if (!label) return null
  if (field.type === 'choice') return { record: label, to: value }
  if (field.type !== 'link' || !field.to) return null
  const link = await describeLink(store, item, field.to, value)
  return link.label?.trim() ? { record: label, to: link.label } : null
}

/** The controller the brief goes to: the one that changed the item last (REQ-055.3); when none of them
 *  changed it, the one given control last. */
export function releaseRecipient(entries: HistoryEntry[], controllers: string[]): string | null {
  let last: { id: string; at: string } | null = null
  for (const entry of entries) {
    if (entry.by.kind === 'agent' && controllers.includes(entry.by.id) && (!last || entry.at >= last.at)) last = { id: entry.by.id, at: entry.at }
  }
  return last?.id ?? controllers.at(-1) ?? null
}

export interface ItemBriefInput {
  item: { id: string; name: string }
  /** The other extension's name, when every change was made through it. */
  through?: string
  at: string
  summary: Pick<ItemPendingChanges, 'added' | 'changed' | 'removed' | 'item'>
  cursor: string
  note?: string | null
}

/** The brief an agent is given for an extension item, shaped like a board's (nodes/release.ts). */
export function composeItemBrief(input: ItemBriefInput): string {
  const line = (label: string, value: string) => `${`${label}:`.padEnd(9)}${value}`
  const counts = (['added', 'changed', 'removed'] as const).flatMap(verb => input.summary[verb].map(({ kind, count }) => `${count} ${kind} ${verb}`))
  if (input.summary.item) counts.push('the item itself changed')
  const note = input.note?.trim().replace(/[\r\n]+/g, ' ')
  return [
    'review-released', line('item', `${input.item.id}  (${input.item.name})`), line('by', input.through ? `the user, through ${input.through}` : 'the user'), line('at', input.at),
    line('changes', counts.join(', ')),
    line('cursor', `${input.cursor}   (this release's start — you may have read further)`),
    ...(note ? [line('note', note)] : []),
    line('next', `data_history({ item: ${JSON.stringify(input.item.id)}, since: ${JSON.stringify(input.cursor)} })`),
  ].join('\n')
}

/** A controlling agent was shown the log up to `through`: the user's changes up to there are no longer pending. */
export async function noteAgentLooked(store: ItemStore, itemId: string, through: string | undefined): Promise<void> {
  const entry = store.registry.get(itemId)
  if (!store.options.agents || !entry || through === undefined || (entry.agentLooked !== undefined && entry.agentLooked >= through)) return
  store.registry.update(itemId, { agentLooked: through })
  await store.saveRegistry()
  store.itemEvents.emit({ itemId, kind: 'pending' })
}

const sending = new WeakMap<ItemStore, Map<string, Promise<ItemReleaseResult>>>()

/** Clear only the reminder that the user saw, even if newer changes have arrived. */
export function dismissPendingChanges(store: ItemStore, itemId: string, cursor: string): Promise<boolean> {
  return store.lock(`#handoff:${itemId}`, () => store.lock(itemId, async () => {
    const item = await store.tryItem(itemId, false)
    if (!item) return false
    const previous = item.entry.dismissedThrough
    if (previous && previous >= cursor) return true
    const { entries } = await readHistory(store.fs, item.folder)
    if (!entries.some(entry => entry.at === cursor && entry.by.kind === 'user')) return false
    store.registry.update(itemId, { dismissedThrough: cursor })
    try {
      await store.registry.save()
    } catch (error) {
      store.registry.update(itemId, { dismissedThrough: previous })
      store.logger.warn('[extension data] could not save a dismissed reminder', error)
      store.itemEvents.emit({ itemId, kind: 'pending' })
      return false
    }
    store.itemEvents.emit({ itemId, kind: 'pending' })
    return true
  }))
}

/** Send: one brief to one agent, hidden from its chat. The changes stay pending unless it arrived.
 *  A second Send while one is on its way joins it, so the agent gets one brief. The item is not
 *  held meanwhile: the agent it wakes may start changing it at once. */
export function releaseChanges(store: ItemStore, itemId: string, note?: string): Promise<ItemReleaseResult> {
  const running = sending.get(store) ?? new Map<string, Promise<ItemReleaseResult>>()
  sending.set(store, running)
  const current = running.get(itemId)
  if (current) return current
  const send = store.lock(`#handoff:${itemId}`, () => release(store, itemId, note))
    .finally(() => { if (running.get(itemId) === send) running.delete(itemId) })
  running.set(itemId, send)
  return send
}

async function release(store: ItemStore, itemId: string, note?: string): Promise<ItemReleaseResult> {
  const fail = (code: Exclude<ItemReleaseResult, { ok: true }>['code'], message: string): ItemReleaseResult => ({ ok: false, code, message })
  const agents = store.options.agents
  const item = await store.tryItem(itemId)
  const pending = item ? await pendingChanges(store, item) : null
  if (!item || !pending) return fail('no-changes', englishT('extensions:releaseChanges.noChanges'))
  const controllers = activeControllers(store, item)
  if (!agents || controllers.length === 0) return fail('no-agent', englishT('extensions:releaseChanges.unowned'))
  const reachable: string[] = []
  for (const id of controllers) if (await agents.isReachable(id)) reachable.push(id)
  const { entries } = await readHistory(store.fs, item.folder)
  const to = releaseRecipient(entries, reachable)
  if (!to) return fail('no-chat', englishT('extensions:releaseChanges.agentNotRunning'))
  const through = pending.summary.through
  const brief = composeItemBrief({
    item: { id: item.id, name: item.file.name }, at: store.stamp(), summary: pending.summary, cursor: pending.since, note,
    ...(through ? { through: store.extensions.get(through)?.name ?? through } : {}),
  })
  // The marker line keeps the brief out of the chat; the agent reads all of it.
  try { await agents.wake(to, withReleaseBriefMarker('item', item.id, brief)) }
  catch (error) { return fail('delivery-failed', error instanceof Error ? error.message : String(error)) }
  await noteAgentLooked(store, itemId, pending.through)
  return { ok: true }
}
