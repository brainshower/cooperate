// Test Plan: pi-agent-panel §4.3.9
import { expect, vi, test } from 'vitest'
import type { AgentStats } from '../../shared/agentOverview'
import type { EventMessage, ChatEvent } from '../../shared/chatEvents'
import { createStatsSnapshots } from './statsSnapshot'
const initial: AgentStats = { tokens: { input: 7, output: 1, cacheRead: 1, cacheWrite: 1, total: 10 }, cost: { usd: 1, estimate: true }, models: ['p/m'], messages: { user: 1, agent: 1 }, toolCalls: 0, startedAt: '2026-09-27T10:00:00Z' }
test('T-U-095 T-U-110 writes only on explicit triggers, deduplicates concurrent unchanged clicks and persists previous figures', async () => {
  const rows: EventMessage[] = []
  let stats = initial
  const deps = { collect: async () => ({ stats, tree: { tokens: stats.tokens!.total, subAgents: 0, notMetered: 0 } }), read: async () => rows, append: vi.fn(async (_id: string, event: ChatEvent) => { const row: EventMessage = { type: 'event', id: String(rows.length), event }; rows.push(row); return row }), update: vi.fn(), now: () => '2026-09-27T10:02:00Z' }
  const snapshots = createStatsSnapshots(deps)
  expect(rows).toStrictEqual([])
  const [a, b] = await Promise.all([snapshots.take('a', 'click'), snapshots.take('a', 'click')])
  expect(a.id).toBe(b.id); expect(deps.append).toHaveBeenCalledOnce()
  stats = { ...initial, tokens: { ...initial.tokens!, total: 20 }, cost: { usd: 1.4, estimate: true } }
  const next = await snapshots.take('a', 'click')
  expect(next.event).toMatchObject({ previous: { at: '2026-09-27T10:02:00Z', tokens: 10, costUsd: 1 } })
  const final = await snapshots.take('a', 'final', 'failed')
  expect(final.event).toMatchObject({ trigger: 'final', outcome: 'failed' })
  const before = await snapshots.take('a', 'before-compaction')
  await snapshots.compacted('a', before.id, 4)
  expect(deps.update).toHaveBeenCalledWith('a', expect.objectContaining({ event: expect.objectContaining({ compactedTo: 4 }) }))
})
