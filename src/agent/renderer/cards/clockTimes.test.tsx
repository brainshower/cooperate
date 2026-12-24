// Test Plan: pi-agent-panel §4.2.4
import React from 'react'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock(import('../chatShared'), async importOriginal => ({ ...await importOriginal<typeof import('../chatShared')>(), formatTime: vi.fn(() => 'CLOCK') }))
import { formatTime } from '../chatShared'
import { ExpandedRecord, fileRecord, resourceRecord } from '../sections/ExpandedRecord'
import { render, click, type Rendered } from '../test-support/overviewFixtures'

import { ReturnCard } from './ReturnCard'
import { CloseLine } from './CloseLine'
import { GoalEvent } from './GoalEvent'
import { SpawnCard } from './SpawnCard'
import { SnapshotCard } from './SnapshotCard'

let view: Rendered | undefined
afterEach(() => view?.unmount())

test('T-U-122 record clock times render through the chat formatTime', () => {
  const deleted = Date.parse('2026-09-26T14:12:00.000Z'); const read = Date.parse('2026-09-26T13:58:00.000Z'); const closed = Date.parse('2026-09-26T13:50:00.000Z')
  const record = fileRecord({ path: '/repo/a.md', marker: 'deleted', writeDeleted: false, lastAt: new Date(deleted).toISOString(), history: [
    { kind: 'delete', at: new Date(deleted).toISOString(), via: { tool: 'bash', detail: 'rm a.md' } },
    { kind: 'read', at: new Date(read).toISOString(), via: { tool: 'read' } },
  ] })
  const resource = resourceRecord({ key: 'panel:t', panelId: 't', type: 'terminal', name: 'build', access: 'read', lastAt: new Date(closed).toISOString(), open: false, closedAt: new Date(closed).toISOString(), history: [] })
  expect(vi.mocked(formatTime).mock.calls.map(([ms]) => ms)).toStrictEqual([deleted, read, closed])
  view = render(<><ExpandedRecord record={record} /><ExpandedRecord record={resource} /></>)
  expect(view.host.textContent).toContain('DeletedCLOCK · existed before this session')
  expect(view.host.textContent).toContain('Before thatread at CLOCK')
  expect(view.host.textContent).toContain('ClosedCLOCK')
})

test('T-U-122 every event-card clock and both snapshot since lines use chat formatTime', () => {
  const at = '2026-09-27T14:32:00Z'
  const snapshot = { kind: 'snapshot' as const, at, trigger: 'click' as const, stats: { tokens: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, total: 3 }, models: [], messages: { user: 1, agent: 1 }, toolCalls: 0, startedAt: '2026-09-27T13:45:00Z' }, previous: { at: '2026-09-27T14:02:00Z', tokens: 1 }, tree: { tokens: 3, subAgents: 0, notMetered: 0 } }
  const cards = [
    <ReturnCard event={{ kind: 'return', at, actorId: 'w', name: 'Worker', outcome: 'done', summary: 'Done' }} />,
    <CloseLine event={{ kind: 'close', at, actorId: 'w', name: 'Worker', how: 'window closed by you' }} />,
    <GoalEvent event={{ kind: 'goal', at, actorId: 'w', from: null, to: 'Read', by: { kind: 'human', name: 'you' } }} />,
    <SpawnCard msg={{ type: 'tool', id: 's', toolCallId: 's', name: 'spawn_agent', args: {}, status: 'success', createdAt: Date.parse(at), result: '{"spawnResults":[]}' }} />,
    <SnapshotCard event={snapshot} />,
  ]
  for (const card of cards) {
    view = render(card)
    if (card.type === CloseLine) expect(view.host.querySelector('[data-chat-event="close"]')!.textContent).toBe('ClosedWorkerwindow closed by you · CLOCK')
    else expect(view.host.querySelector('time')?.textContent).toBe('CLOCK')
    view.unmount(); view = undefined
  }
  view = render(<SnapshotCard event={snapshot} />)
  expect(view.host.querySelector('[data-snapshot-summary]')!.textContent).toContain('+2 since CLOCK')
  click(view.host.querySelector('button'))
  expect(view.host.querySelector('[data-stats-tile="Tokens"]')!.textContent).toContain('+2 since CLOCK')
  expect(view.host.querySelector('[data-stats-tile="Running"]')!.textContent).toContain('since CLOCK')
  expect(vi.mocked(formatTime)).toHaveBeenCalledWith(Date.parse(snapshot.previous.at))
  expect(vi.mocked(formatTime)).toHaveBeenCalledWith(Date.parse(snapshot.stats.startedAt))
})
