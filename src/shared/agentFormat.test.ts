// @vitest-environment jsdom
// Test Plan: pi-agent-panel §4.2.4
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { SnapshotCard } from '../agent/renderer/cards/SnapshotCard'
import { describe, expect, it, test } from 'vitest'
import { formatAgentDuration, formatTokenCount } from './agentFormat'
import { formatTokensShort } from '../agent/renderer/chatShared'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h

describe('agent formats (REQ-030)', () => {
  it('T-U-069 durations and token counts follow the one format', () => {
    expect(formatAgentDuration(59 * s)).toBe('now')
    expect(formatAgentDuration(3 * m)).toBe('3m')
    expect(formatAgentDuration(h + 12 * m)).toBe('1h 12m')
    expect(formatAgentDuration(2 * h)).toBe('2h')
    expect(formatAgentDuration(2 * d + 5 * h)).toBe('2d')
    expect(formatAgentDuration(18 * m, { ended: true })).toBe('18m ago')
    expect(formatAgentDuration(20 * s, { ended: true })).toBe('now')
    expect(formatTokenCount(950)).toBe('950')
    expect(formatTokenCount(12_900)).toBe('12.9k')
    expect(formatTokenCount(99_900)).toBe('99.9k')
    expect(formatTokenCount(184_000)).toBe('184k')
    expect(formatTokenCount(1_240_000)).toBe('1.24M')
    expect(formatTokenCount(999)).toBe('999')
    expect(formatTokenCount(1000)).toBe('1.0k')
    expect(formatTokenCount(99_949)).toBe('99.9k')
    expect(formatTokenCount(100_000)).toBe('100k')
    // Both existing short formatters delegate to the shared helper.
    expect(formatTokensShort(184_000)).toBe('184k')
  })

  it('T-U-103 boundaries never round up across units', () => {
    expect(formatAgentDuration(59_900)).toBe('now')
    expect(formatAgentDuration(h - 1)).toBe('59m')
    expect(formatAgentDuration(d - 1)).toBe('23h 59m')
    expect(formatTokenCount(99_950)).toBe('100k')
    expect(formatTokenCount(99_950)).not.toBe('100.0k')
    expect(formatTokenCount(999_999)).toBe('1.00M')
    expect(formatTokenCount(999_500)).toBe('1.00M')
    expect(formatTokenCount(999_499)).toBe('999k')
  })
})

test('T-U-069 the snapshot replacing the composer popover uses the shared token format at unit boundaries', () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    act(() => root.render(createElement(SnapshotCard, { event: { kind: 'snapshot', trigger: 'click', at: '2026-09-27T10:00:00Z', stats: { tokens: { input: 184000, output: 999999, cacheRead: 12900, cacheWrite: 1000, total: 1197899 }, context: { used: 99950, window: 1240000 }, messages: { user: 1, agent: 1 }, models: [], toolCalls: 0, startedAt: '2026-09-27T09:00:00Z' }, tree: { tokens: 1197899, subAgents: 0, notMetered: 0 } } })))
    act(() => host.querySelector('button')!.click())
    for (const text of ['184k', '1.00M', '12.9k', '1.0k', '100k', '1.24M']) expect(document.body.textContent).toContain(text)
  } finally { act(() => root.unmount()); host.remove() }
})
