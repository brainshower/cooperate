// Shared fixtures for the Phase 9.2 header / slide-out component tests: seeded
// overviews in `useAgentOverviewStore` and a createRoot + act render helper.

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { AgentOverview, SubAgentSummary } from '../../../shared/agentOverview'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useAppStore } from '../../../renderer/stores/appStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export const WS = 'ws'
export const NOW = Date.parse('2026-09-26T14:30:00.000Z')
export const ago = (ms: number) => new Date(NOW - ms).toISOString()
export const MIN = 60_000

export function overview(partial: Partial<AgentOverview> & { id?: string; name?: string } = {}): AgentOverview {
  const { id = 'lead', name = 'Lead', ...rest } = partial
  return {
    actor: { id, name, host: 'pi', workspaceId: WS, panelId: `${id}-panel`, color: "#3b82f6" },
    status: 'working', goal: 'Compare three payment providers', activity: 'Reading docs/fees.md', activityKind: 'file',
    since: ago(4 * MIN), stalled: false, lastActivityAt: ago(5 * MIN),
    stats: { tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 9100 }, models: [], messages: { user: 1, agent: 1 }, toolCalls: 0, startedAt: ago(12 * MIN) },
    subAgents: [], resources: [], files: [],
    ...rest,
  }
}

export function subAgent(partial: Partial<SubAgentSummary> & { id: string; name?: string; host?: 'pi' | 'terminal' }): SubAgentSummary {
  const { id, name = id, host = 'pi', ...rest } = partial
  return {
    actor: { id, name, host, parentId: 'lead', workspaceId: WS, panelId: `${id}-panel`, color: "#3b82f6" },
    status: 'working', goal: `Goal of ${name}`, activity: 'Browsing stripe.com', activityKind: 'browser',
    since: ago(4 * MIN), startedAt: ago(12 * MIN), stalled: false, lastActivityAt: ago(5 * MIN),
    tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 9100 },
    windowOpen: true, canReopen: false,
    ...rest,
  }
}

/** A workspace at `/repo`, so rows can show paths relative to its root. */
export function seedWorkspace(panels: Record<string, unknown> = {}): void {
  useAppStore.setState({ workspaces: [{ id: WS, rootPath: '/repo', panels }] as never })
}

export function seed(...overviews: AgentOverview[]): void {
  useAgentOverviewStore.setState({ workspaces: { [WS]: overviews } })
}

export function stubElectron(extra: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
  const api = {
    agentSetGoal: vi.fn(async () => ({ ok: true, previous: null })),
    pauseSet: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
    pauseState: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
    showContextMenu: vi.fn(async () => null),
    ...extra,
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: api })
  return api as never
}

export interface Rendered { host: HTMLDivElement; root: Root; unmount(): void }
export function render(element: React.ReactElement): Rendered {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  return { host, root, unmount: () => { act(() => root.unmount()); host.remove() } }
}

export function click(element: Element | null | undefined): void {
  if (!element) throw new Error('click target missing')
  act(() => { (element as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

export function key(element: Element, value: string): void {
  act(() => { element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })) })
}

/** Hover an element long enough for the app Tooltip (250 ms delay) to appear. */
export function hoverTooltip(element: Element): string | null {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => { element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(300) })
    const tip = [...document.body.querySelectorAll<HTMLElement>('[data-tooltip]')].at(-1)
    const text = tip?.textContent ?? null
    act(() => { element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    return text
  } finally {
    vi.useRealTimers()
  }
}
