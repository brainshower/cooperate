import type { ChatEvent, EventMessage } from '../../shared/chatEvents'
import { KeyedLock } from '../keyedLock'
type Snapshot = Extract<ChatEvent, { kind: 'snapshot' }>
export function createStatsSnapshots(deps: {
  collect(actorId: string): Promise<Pick<Snapshot, 'stats' | 'tree'>>
  read(actorId: string): Promise<EventMessage[]>
  append(actorId: string, event: Snapshot): Promise<EventMessage>
  update(actorId: string, message: EventMessage): Promise<void>
  now(): string
}) {
  const lock = new KeyedLock()
  return {
    take(actorId: string, trigger: Snapshot['trigger'], outcome?: Snapshot['outcome'], before?: { at: string; contextUsed?: number }, ending?: Snapshot['ending']) {
      return lock.run(actorId, async () => {
        const history = (await deps.read(actorId)).filter((row): row is EventMessage & { event: Snapshot } => row.event.kind === 'snapshot')
        const existing = ending && history.find(row => row.event.trigger === 'final' && row.event.ending?.workKey === ending.workKey)
        if (existing) return existing
        const current = await deps.collect(actorId)
        if (before?.contextUsed !== undefined && current.stats.context) current.stats = { ...current.stats, context: { ...current.stats.context, used: before.contextUsed } }
        const last = history.at(-1)
        if (trigger === 'click' && last && JSON.stringify({ stats: last.event.stats, tree: last.event.tree }) === JSON.stringify(current)) return last
        const event: Snapshot = { kind: 'snapshot', at: before?.at ?? deps.now(), trigger, ...current, ...(ending ? { ending } : {}), ...(outcome ? { outcome } : {}), ...(last ? { previous: { at: last.event.at, tokens: last.event.stats.tokens?.total ?? 0, ...(last.event.stats.cost ? { costUsd: last.event.stats.cost.usd } : {}) } } : {}) }
        return deps.append(actorId, event)
      })
    },
    compacted(actorId: string, entryId: string, tokens: number) {
      return lock.run(actorId, async () => {
        const row = (await deps.read(actorId)).find(row => row.id === entryId)
        if (row?.event.kind === 'snapshot') await deps.update(actorId, { ...row, event: { ...row.event, compactedTo: tokens } })
      })
    },
  }
}
