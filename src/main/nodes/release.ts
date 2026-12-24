import type { ChangeVerb, HandoffBatch } from '../../shared/handoff'
import { KeyedLock } from '../keyedLock'
import { actorMarker, batchFromRows, changeVerb, outgoingThrough, type HandoffEvent } from './changes'
import { afterCursor, readJournal } from './cursor'
import { badArgs, BoardError } from './errors'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
export interface ReleaseDependencies {
  actor(id: string): { id: string; kind: string; endedAt?: string | number | null } | undefined | Promise<{ id: string; kind: string; endedAt?: string | number | null } | undefined>
  spawn(role: string, model: string, kind: 'map' | 'board'): Promise<string>
  wakeActor(id: string, text: string): Promise<void>
}
interface OwnerConfig { id: string; name: string; owner: string; owner_role?: string | null; owner_model?: string | null }
interface BriefInput {
  kind: 'board' | 'map'; config: OwnerConfig; actor: string; at: string; cursor: string
  items: HandoffBatch['items']; note?: string
}
export function composeBrief(input: BriefInput): string {
  const { kind, config, items } = input
  const line = (label: string, value: string) => `${`${label}:`.padEnd(9)}${value}`
  const counts = new Map<ChangeVerb, number>()
  for (const item of items) counts.set(item.verb, (counts.get(item.verb) ?? 0) + 1)
  const ids = [...new Set(items.map(item => item.id))]
  const chunks = Array.from({ length: Math.ceil(ids.length / 4) }, (_, i) => ids.slice(i * 4, i * 4 + 4).join(', '))
  const idText = ids.length > 25 ? `${ids.length} — omitted, call ${kind}_changes` : chunks.join(',\n         ')
  return [
    'review-released', line(kind, `${config.id}  (${config.name})`), line('by', input.actor), line('at', input.at),
    line('changes', [...counts].map(([verb, count]) => `${count} ${verb}`).join(', ')),
    line(kind === 'map' ? 'nodes' : 'cards', idText),
    line('cursor', `${input.cursor}   (this release's start — your own marker may be older)`),
    ...(input.note?.trim() ? [line('note', input.note.trim().replace(/[\r\n]+/g, ' '))] : []),
    line('next', `${kind}_changes({ ${kind}: ${JSON.stringify(config.id)} })`),
  ].join('\n')
}
export interface ReleaseInput {
  kind: 'board' | 'map'; folder: string; config: OwnerConfig; actor: string
  records: Array<{ id: string; title: string }>; note?: string; role?: string; model?: string; to?: string
  append(event: { actor: string; action: 'handoff-released'; marker: string; to: string; through: string; delivery: 'pending' | 'sent'; previousOwner?: string }): Promise<unknown>
  replaceOwner?(owner: string, role: string, model: string): Promise<void>
  clock?: () => number
}
const handoffs = new KeyedLock()
export async function dismissHandoff(folder: string, actor: string, through: string, append: (event: {
  actor: string; action: 'handoff-dismissed'; after: string; through: string
}) => Promise<unknown>): Promise<void> {
  await handoffs.run(folder, async () => {
    const rows = await readJournal<HandoffEvent>(folder)
    if (!rows.some(row => row.cursor === through && row.event.actor === actor && changeVerb(row.event))) {
      badArgs({ key: 'boards:map.dismissPendingFailed' })
    }
    const after = outgoingThrough(rows, actor, true)
    if (afterCursor(through, after)) await append({ actor, action: 'handoff-dismissed', after, through })
  })
}
export async function releaseHandoff(input: ReleaseInput, deps: ReleaseDependencies) {
  return handoffs.run(input.folder, async () => {
    const rows = await readJournal<HandoffEvent>(input.folder)
    const start = outgoingThrough(rows, input.actor, input.kind === 'map')
    const batch = batchFromRows(rows.filter(row => row.event.actor === input.actor && afterCursor(row.cursor, start)), input.config.owner, input.records)
    if (!batch) return { ok: true as const, to: input.config.owner, released: 0 }
    let to = input.kind === 'board' ? input.config.owner : input.to ?? input.config.owner
    let previousOwner: string | undefined
    const owner = await deps.actor(to)
    if (!owner || owner.endedAt != null || owner.kind === 'human') {
      const role = input.role ?? input.config.owner_role; const model = input.model ?? input.config.owner_model
      if (!role || !model) throw new BoardError('owner-required', { key: 'boards:errors.owner.required' })
      to = await deps.spawn(role, model, input.kind)
      await input.replaceOwner?.(to, role, model)
      if (input.replaceOwner) previousOwner = input.config.owner
    }
    const marker = actorMarker(rows, to) ?? outgoingThrough(rows, input.actor, false)
    // The marker line keeps the brief out of the chat; the agent reads all of it.
    const text = withReleaseBriefMarker(input.kind, input.config.id, composeBrief({ kind: input.kind, config: input.config, actor: input.actor, at: new Date((input.clock ?? Date.now)()).toISOString(), cursor: start, items: batch.items, note: input.note }))
    // Establish recipient provenance before starting its first read. Reads never acknowledge it.
    const event = { actor: input.actor, action: 'handoff-released' as const, marker, to, through: batch.cursor, ...(previousOwner !== undefined ? { previousOwner } : {}) }
    await input.append({ ...event, delivery: 'pending' })
    await deps.wakeActor(to, text)
    await input.append({ ...event, delivery: 'sent' })
    return { ok: true as const, to, released: batch.count, marker, cursor: batch.cursor }
  })
}
