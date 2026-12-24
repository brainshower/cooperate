// Test Plan: pi-agent-panel §4.3.8
import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import { StatLine } from './StatLine'
import { useCodingStore } from '../codingStore'
import { render, hoverTooltip, stubElectron, type Rendered } from '../test-support/overviewFixtures'
import type { AgentStats } from '../../../shared/agentOverview'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined; vi.useRealTimers() })
const stats: AgentStats = { tokens: { input: 100000, output: 1000, cacheRead: 82000, cacheWrite: 1000, total: 184000 }, context: { used: 76000, window: 200000 }, models: [], messages: { user: 1, agent: 1 }, toolCalls: 0, startedAt: '2026-09-27T10:00:00Z' }
test('T-U-093 neutral ring, compact/unknown formats, hidden before stats and bold at 85%', () => {
  for (const [data, narrow, expected] of [[stats, false, '38%·184k'], [stats, true, '38%'], [{ ...stats, context: undefined }, false, '184k'], [{ ...stats, tokens: undefined }, false, '']] as const) {
    view = render(<StatLine actorId="cate-agent:ws:chat" stats={data} narrow={narrow} />)
    expect(view.host.textContent).toBe(expected)
    for (const ring of view.host.querySelectorAll('circle')) expect(ring.getAttribute('stroke')).toBe('currentColor')
    if (data.tokens) expect(hoverTooltip(view.host.firstElementChild!)).toBe('Take a stats snapshot')
    view.unmount(); view = undefined
  }
  for (const [used, percentWeight, buttonWeight] of [[84, '600', '400'], [85, '800', '800']] as const) {
    view = render(<StatLine actorId="a" stats={{ ...stats, context: { used, window: 100 } }} />)
    expect(view.host.querySelector<HTMLButtonElement>('button')!.style.fontWeight).toBe(buttonWeight)
    const figure = [...view.host.querySelectorAll('span')].find(span => span.textContent === `${used}%`)!
    expect(figure.style.fontWeight).toBe(percentWeight)
    view.unmount(); view = undefined
  }
})
test('T-U-094 T-U-131 closed totals are inert without Final stats, and jump to a loaded final without snapshot IPC', async () => {
  useCodingStore.setState({ panels: {} })
  view = render(<StatLine actorId="cate-agent:ws:chat" stats={stats} closed />)
  expect(view.host.querySelector('button')).toBeNull()
  view.unmount()
  const store = useCodingStore.getState(); store.init('chat'); store.loadMessages('chat', [{ type: 'event', id: 'final', event: { kind: 'snapshot', at: 'now', trigger: 'final', stats, tree: { tokens: 184000, subAgents: 0, notMetered: 0 }, outcome: 'done' } }])
  view = render(<div data-cate-agent-host><StatLine actorId="cate-agent:ws:chat" stats={stats} closed /><div data-pi-transcript><div data-message-id="final" /></div></div>)
  const button = view.host.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe('View usage summary')
  await act(async () => button.click())
  expect(view.host.querySelector('[data-message-id="final"]')!.hasAttribute('data-jump-highlight')).toBe(true)
})

test('T-U-131 Enter and Space each request a snapshot from the focused stat line', async () => {
  const api = stubElectron({ agentSnapshotStats: vi.fn(async () => ({ entryId: undefined })) })
  view = render(<StatLine actorId="cate-agent:ws:chat" stats={stats} />)
  const button = view.host.querySelector<HTMLElement>('[data-stat-line]')!
  button.focus()
  expect(document.activeElement).toBe(button)
  for (const [index, key] of ['Enter', ' '].entries()) {
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      button.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
    })
    expect(api.agentSnapshotStats).toHaveBeenCalledTimes(index + 1)
    expect(api.agentSnapshotStats).toHaveBeenLastCalledWith('cate-agent:ws:chat')
  }
})
