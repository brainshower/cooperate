import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import type { EventMessage } from '../../../shared/chatEvents'
import type { CodingMessage } from '../codingStore'
import { groupLegacySnapshots } from './LegacySnapshotGroup'
import { ChatThread } from '../ChatThread'
import { highlightChatRow } from '../chatJump'
import { render, click, type Rendered } from '../test-support/overviewFixtures'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined; vi.unstubAllGlobals(); vi.useRealTimers() })
const snapshot = (id: string): EventMessage => ({ type: 'event', id, event: {
  kind: 'snapshot', trigger: 'final', at: `2026-11-03T10:0${id}:00Z`, outcome: 'stopped',
  stats: { tokens: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, total: 10 }, models: [], messages: { user: 1, agent: 1 }, toolCalls: 0, startedAt: '2026-11-03T09:00:00Z' },
  tree: { tokens: 10, subAgents: 0, notMetered: 0 },
} })
const changed = (id: string, patch: object): EventMessage => {
  const row = snapshot(id)
  return { ...row, event: { ...row.event, ...patch } } as EventMessage
}
test('groups only consecutive identical legacy final records, ignoring previous and timestamps and object property order', () => {
  const first = snapshot('1'), second = snapshot('2')
  if (second.event.kind !== 'snapshot') throw new Error('fixture')
  second.event.previous = { at: first.event.at, tokens: 10 }
  second.event.tree = { notMetered: 0, subAgents: 0, tokens: 10 }
  const original = structuredClone([first, second])
  expect(groupLegacySnapshots([first, second]).groups.get('1')).toStrictEqual([first, second])
  expect([first, second]).toStrictEqual(original)
  const barriers: CodingMessage[] = [
    { type: 'user', id: 'user', text: 'more work' },
    changed('3', { outcome: 'failed' }),
    changed('3', { trigger: 'click' }),
    changed('3', { ending: { cause: 'assignment-ended', workKey: 'prompt' } }),
    changed('3', { tree: { tokens: 11, subAgents: 0, notMetered: 0 } }),
    changed('3', { stats: { ...second.event.stats, toolCalls: 1 } }),
  ]
  for (const barrier of barriers) expect(groupLegacySnapshots([first, barrier, second]).folded.size).toBe(0)
})
test('renders one collapsed group, reveals every original ID on navigation, and regroups when history is paged', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const records = [snapshot('1'), snapshot('2'), snapshot('3')]
  const thread = (rows: CodingMessage[]) => <div data-cate-agent-host><ChatThread messages={rows} running={false} scrollKey="legacy" /></div>
  view = render(thread(records.slice(1)))
  expect(view.host.textContent).toContain('Usage unchanged · 2 saved snapshots')
  expect(view.host.querySelector('[data-message-id="3"]')!.closest('[hidden]')).not.toBeNull()
  act(() => view!.root.render(thread(records)))
  expect(view.host.querySelectorAll('[data-legacy-snapshot-group]')).toHaveLength(1)
  expect(view.host.textContent).toContain('Usage unchanged · 3 saved snapshots')
  const target = view.host.querySelector<HTMLElement>('[data-message-id="2"]')!
  act(() => highlightChatRow(target))
  await act(async () => vi.advanceTimersByTime(20))
  expect(target.closest('[hidden]')).toBeNull()
  expect(target.hasAttribute('data-jump-highlight')).toBe(true)
  for (const record of records) expect(view.host.querySelector(`[data-message-id="${record.id}"]`)).not.toBeNull()
  click(view.host.querySelector('[data-legacy-snapshot-group] > button'))
  expect(target.closest('[hidden]')).not.toBeNull()
})
