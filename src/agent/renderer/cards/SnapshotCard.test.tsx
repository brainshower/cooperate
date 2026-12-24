import React from 'react'
import { afterEach, expect, test } from 'vitest'
import { SnapshotCard } from './SnapshotCard'
import { render, click, hoverTooltip, type Rendered } from '../test-support/overviewFixtures'
import type { ChatEvent } from '../../../shared/chatEvents'
import { applyTheme } from '../../../renderer/lib/themeManager'
import { statsPalette } from './statsPalette'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined })
const event: Extract<ChatEvent, { kind: 'snapshot' }> = { kind: 'snapshot', at: '2026-09-27T10:47:00Z', trigger: 'click', stats: { tokens: { input: 100000, output: 39000, cacheRead: 41000, cacheWrite: 4000, total: 184000 }, context: { used: 76000, window: 200000 }, cost: { usd: 1.42, estimate: true }, models: ['anthropic/sonnet', 'openai/gpt'], messages: { user: 3, agent: 5 }, toolCalls: 7, startedAt: '2026-09-27T10:00:00Z' }, previous: { at: '2026-09-27T10:02:00Z', tokens: 142000, costUsd: 1.11 }, tree: { tokens: 612000, costUsd: 3.1, subAgents: 7, notMetered: 1 } }
test('T-U-096 T-U-111 T-U-132 stores previous figures independently of earlier cards, expands every former popover figure and exact segment tooltip', () => {
  view = render(<SnapshotCard event={event} />)
  expect(view.host.querySelector('[data-stats-tile]')).toBeNull()
  const summary = view.host.querySelector('[data-snapshot-summary]')!.textContent!
  expect(summary).toMatch(/^38%184k\+42\.0k since \d{1,2}:\d{2}(?: [AP]M)?~\$1\.42 est\.$/)
  expect(view.host.querySelectorAll('[data-snapshot-summary] [data-context-ring]')).toHaveLength(1)
  click(view.host.querySelector('button'))
  expect(view.host.querySelectorAll('[data-stats-tile]')).toHaveLength(4)
  expect(view.host.querySelector('[data-snapshot-summary]')).toBeNull()
  expect(view.host.textContent).toContain('76.0k of 200k')
  expect(view.host.textContent).toContain('est. · +$0.31')
  expect(view.host.textContent).toContain('With its 7 sub-agents')
  expect(view.host.textContent).toContain('1 terminal sub-agent not metered')
  expect(view.host.querySelector('[data-chat-event="snapshot"] > div:last-child')!.children[1].textContent).toBe('3 messages from you · 5 from the agent')
  expect(view.host.querySelector('[data-chat-event="snapshot"] > div:last-child')!.children[2].textContent).toBe('7 tool calls')
  expect(hoverTooltip(view.host.querySelector('[data-token-segment="Cache"]')!.parentElement!)).toBe('Cache: 45,000 tokens')
})
test('T-U-096 data palette follows theme kind and automatic/final cards preserve outcome', () => {
  expect(statsPalette).toStrictEqual({ dark: { input: '#3987e5', output: '#d55181', cache: '#9085e9' }, light: { input: '#2a78d6', output: '#d55181', cache: '#4a3aa7' } })
  for (const [theme, kind] of [['dark-cold', 'dark'], ['clay-light', 'light']] as const) {
    applyTheme(theme)
    view = render(<SnapshotCard event={{ ...event, trigger: 'final', outcome: 'failed', previous: undefined }} />)
    expect(view.host.firstElementChild!.getAttribute('style')).toContain('dashed')
    expect(view.host.textContent).toContain('Saved usage snapshot · recorded as failed')
    expect(view.host.textContent).toContain('184k tokens total')
    click(view.host.querySelector('button'))
    expect(view.host.querySelectorAll('[data-token-segment]')).toHaveLength(3)
    for (const [segment, key] of [['Input', 'input'], ['Output', 'output'], ['Cache', 'cache']] as const) {
      const color = view.host.querySelector<HTMLElement>(`[data-token-segment="${segment}"]`)!.style.background
      const expected = document.createElement('span'); expected.style.background = statsPalette[kind][key]
      expect(color).toBe(expected.style.background)
    }
    expect(view.host.textContent).toContain('Cache 45.0kread 41.0k · write 4.0k')
    expect([...view.host.querySelectorAll<HTMLElement>('span')].some(span => span.style.background === 'var(--surface-5)')).toBe(true)
    for (const node of view.host.querySelectorAll<HTMLElement>('[data-token-segment], i')) expect(node.style.background).not.toContain('--status-')
    view.unmount(); view = undefined
  }
})
test('T-U-109 T-U-130 no zero cost line; account absence carries the account name', () => {
  view = render(<SnapshotCard event={{ ...event, stats: { ...event.stats, cost: undefined, costAbsentReason: 'none' } }} />)
  click(view.host.querySelector('button'))
  expect(view.host.querySelector('[data-stats-tile="Cost"]')).toBeNull()
  view.unmount()
  view = render(<SnapshotCard event={{ ...event, stats: { ...event.stats, cost: undefined, costAbsentReason: 'account', costAbsentProvider: 'Claude' } }} />)
  click(view.host.querySelector('button'))
  expect(view.host.querySelector('[data-stats-tile="Cost"]')!.textContent).toContain('—signed in with a Claude account')
  expect(view.host.querySelector<HTMLElement>('[data-stats-tile="Cost"] > span:nth-child(2)')!.style.color).toBe('var(--text-muted)')
  expect(view.host.querySelector<HTMLElement>('[data-stats-tile="Tokens"] > span:nth-child(2)')!.style.color).toBe('var(--text-primary)')
})
test('T-U-096 facts counts agree with a count of one', () => {
  view = render(<SnapshotCard event={{ ...event, stats: { ...event.stats, messages: { user: 1, agent: 1 }, toolCalls: 1 } }} />)
  click(view.host.querySelector('button'))
  const facts = view.host.querySelector('[data-chat-event="snapshot"] > div:last-child')!
  expect(facts.children[1].textContent).toBe('1 message from you · 1 from the agent')
  expect(facts.children[2].textContent).toBe('1 tool call')
})
test('T-U-096 automatic summaries keep the three artboard pills even when cost and context exist', () => {
  for (const data of [{ ...event, trigger: 'before-compaction' as const, compactedTo: 23000 }, { ...event, trigger: 'final' as const, outcome: 'done' as const }]) {
    view = render(<SnapshotCard event={data} />)
    const summary = view.host.querySelector('[data-snapshot-summary]')!
    expect(summary.children).toHaveLength(data.trigger === 'final' ? 2 : 3)
    if (data.trigger === 'before-compaction') {
      expect(summary.textContent).toContain('context 76.0k → 23.0k after')
      expect(summary.textContent).not.toContain('since')
      expect(summary.textContent).not.toContain('$')
    } else {
      expect(summary.textContent).not.toContain('%')
      expect(summary.textContent).toContain('~$1.42 est.')
    }
    view.unmount(); view = undefined
  }
})

test('explains known endings, labels cumulative tokens, and omits the automatic label', () => {
  const by = { kind: 'human' as const, name: 'Matt', actorId: 'human' }
  for (const [ending, outcome, expected] of [
    [{ cause: 'assignment-ended' }, 'done', 'Assignment completed'],
    [{ cause: 'assignment-ended' }, 'failed', 'Assignment failed'],
    [{ cause: 'assignment-ended' }, 'incomplete', 'Assignment ended with work remaining'],
    [{ cause: 'terminated', by }, 'stopped', 'Agent ended by you'],
    [{ cause: 'terminated', by: { ...by, kind: 'agent', name: 'Lead' } }, 'stopped', 'Agent ended by Lead'],
    [{ cause: 'window-closed' }, 'stopped', 'Agent stopped because its window was closed'],
    [{ cause: 'process-exited' }, 'failed', 'Agent process exited unexpectedly'],
  ] as const) {
    view = render(<SnapshotCard event={{ ...event, trigger: 'final', outcome, ending: { ...ending, workKey: 'session:prompt' } }} />)
    expect(view.host.textContent).toContain(expected)
    expect(view.host.textContent).toContain('184k tokens total')
    expect(view.host.textContent).not.toContain('automatic')
    expect(view.host.textContent).not.toContain('+42')
    click(view.host.querySelector('button'))
    expect(view.host.textContent).toContain('including cache reads and writes')
    expect(view.host.textContent).toContain('Elapsed since conversation started')
    view.unmount(); view = undefined
  }
})
