// @vitest-environment jsdom
// Test Plan: phase-5-multi-agent-research §4.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { TeamUsageBadge, WorkspaceUsageTotal, estimateLabel } from './TeamUsageBadge'
import { useTeamStore } from '../stores/teamStore'
import type { TeamNode, WorkerUsage } from '../../shared/types'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); useTeamStore.setState({ workspaces: {} }) })
function render(cost?: number) {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
  const usage: WorkerUsage = { input: 1200, output: 300, total: 1500, ...(cost === undefined ? {} : { cost }) }
  const worker: TeamNode = { actor: { id: 'worker', kind: 'agent', displayName: 'Researcher', color: '#fff', createdAt: 'now', host: 'pi' }, cost: 99, usage, ownUsage: usage, children: [] }
  const terminal: TeamNode = { ...worker, actor: { ...worker.actor, id: 'terminal', displayName: 'External', host: 'terminal' }, usage: undefined }
  useTeamStore.getState().setState('ws', { usage, unmetered: 1, roots: [{ ...worker, actor: { ...worker.actor, id: 'lead' }, workers: 2, unmetered: 1, children: [worker, terminal] }] })
  const div = document.createElement('div'); document.body.append(div)
  const root = createRoot(div); dispose = () => { act(() => root.unmount()); div.remove() }
  act(() => root.render(<><TeamUsageBadge workspaceId="ws" actorId="lead" /><WorkspaceUsageTotal workspaceId="ws" /></>))
  return div
}
test('T-U-5.2.50 displays token totals and per-worker usage without deriving price from model or legacy cost', () => {
  const div = render()
  expect(div.textContent).toContain('team: 2 workers · 1.5k tokens · 1 not metered')
  act(() => div.querySelector('button')!.click())
  expect(div.textContent).toContain('Researcher · 1.5k tokens')
  expect(div.textContent).toContain('1,200 input · 300 output')
  expect(div.textContent).not.toContain('$')
})
test('T-U-5.2.51 no-price surfaces exclude unmetered workers visibly and never render $0.00', () => {
  const div = render(0)
  expect(div.querySelector('[data-workspace-usage]')!.textContent).toContain('1 not metered')
  expect(div.querySelector('[data-team-usage]')!.textContent).toContain('1 not metered')
  act(() => div.querySelector('button')!.click())
  expect(div.innerHTML).not.toContain('$0.00')
})
test('shows nonzero estimates only in expanded detail and workspace hover', () => {
  const div = render(0.42)
  expect(div.textContent).not.toContain('$')
  expect(div.querySelector('[data-workspace-usage]')!.getAttribute('title')).toContain('~$0.42 est.')
  act(() => div.querySelector('button')!.click())
  expect(div.textContent).toContain('~$0.42 est.')
  expect(estimateLabel(0.0001)).not.toContain('$0.00')
})
test('T-U-5.2.51 terminal-only fan-out names exclusions even with zero metered tokens', () => {
  const div = render()
  const current = useTeamStore.getState().workspaces.ws
  const root = current.roots[0]
  const usage = { input: 0, output: 0, total: 0 }
  act(() => useTeamStore.getState().setState('ws', { usage, unmetered: 2, roots: [{ ...root, usage, unmetered: 2, children: root.children.map(child => ({ ...child, actor: { ...child.actor, host: 'terminal' }, usage, ownUsage: undefined })) }] }))
  expect(div.querySelector('[data-team-usage]')!.textContent).toContain('0k tokens · 2 not metered')
  expect(div.querySelector('[data-workspace-usage]')!.textContent).toContain('0k tokens · 2 not metered')
  expect(div.innerHTML).not.toContain('$')
})
