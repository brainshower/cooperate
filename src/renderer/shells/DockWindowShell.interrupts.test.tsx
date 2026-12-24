import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import type { DockWindowInitPayload, Interrupt, PanelState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { createDockStore } from '../stores/dockStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import type { AgentOverview } from '../../shared/agentOverview'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.hoisted(() => { Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: vi.fn(() => null) }) })
const fixture = vi.hoisted(() => ({ init: undefined as undefined | ((payload: DockWindowInitPayload) => void) }))
vi.mock(import('../lib/hooks/useWindowRuntime'), () => ({ useWindowRuntime: () => {} }))
vi.mock(import('../lib/useWindowFullscreen'), () => ({ useWindowFullscreen: () => false }))
vi.mock(import('../drag'), () => ({ setupCrossWindowDragListeners: () => () => {} }))
vi.mock('../drag/crossWindow', () => ({ createRemoteDropHandler: () => ({}) }))
vi.mock(import('../drag/fileDropTarget'), () => ({ useFileDropTracker: () => {}, FileDropOverlay: () => null }))
vi.mock(import('./dockWindowSyncScrollback'), () => ({ captureTerminalScrollbacks: async () => ({ terminalCwds: {}, savePromises: [] }) }))
vi.mock('./WindowChrome', () => ({ default: () => null }))
vi.mock(import('./WindowControls'), () => ({ default: () => null }))
vi.mock('./MacWindowChrome', () => ({ TRAFFIC_LIGHTS_WIDTH: 78 }))
vi.mock(import('./DockWindowActionResponder'), () => ({ default: () => null }))
vi.mock('../panels/PanelHost', () => ({ PanelHost: () => null }))
vi.mock(import('../docking/DockZone'), () => ({ default: () => null }))
import DockWindowShell from './DockWindowShell'
import { PanelOwnerZone } from '../panelHeader/PanelOwnerZone'

const initial = useAppStore.getState()
const host = document.createElement('div')
let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  host.remove()
  useAppStore.setState(initial, true)
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  useAgentOverviewStore.setState({ workspaces: {} })
})

test('T-U-060 a detached frame follows an overview question flag without an interrupt', async () => {
  Object.assign(window, { electronAPI: {
    onDockWindowInit: (callback: typeof fixture.init) => { fixture.init = callback; return () => {} },
    onPanelReceive: () => () => {}, onDockWindowFlushSync: () => () => {}, dockWindowSyncState: vi.fn(),
  } })
  document.body.appendChild(host); root = createRoot(host)
  await act(async () => root!.render(<DockWindowShell workspaceId="ws" />))
  const panel = { id: 'pi-panel', type: 'cateAgent', title: 'Research' } as PanelState
  const dock = createDockStore(); dock.getState().dockPanel(panel.id, 'center')
  await act(async () => fixture.init!({ workspaceId: 'ws', panels: { [panel.id]: panel }, dockState: dock.getState().getSnapshot().zones } as DockWindowInitPayload))
  const overview = { actor: { id: 'cate-agent:ws:chat', workspaceId: 'ws', panelId: panel.id, host: 'pi', name: 'Research' }, status: 'needs-input', stats: { tokens: { total: 0 } } } as AgentOverview
  act(() => useAgentOverviewStore.getState().put('ws', [overview]))
  expect(host.querySelector('.dock-window-root')?.classList.contains('interrupt-await')).toBe(true)
  act(() => useAgentOverviewStore.getState().put('ws', [{ ...overview, status: 'idle' }]))
  expect(host.querySelector('.interrupt-await')).toBeNull()
})

test('T-U-4.1.37 actual detached frames and attribution badges track asker, surface and terminal-hook pending records', async () => {
  Object.assign(window, { electronAPI: {
    onDockWindowInit: (callback: typeof fixture.init) => { fixture.init = callback; return () => {} },
    onPanelReceive: () => () => {}, onDockWindowFlushSync: () => () => {}, dockWindowSyncState: vi.fn(),
    panelAttribution: async () => ({ ok: true, actors: [], history: [] }),
  } })
  document.body.appendChild(host)
  root = createRoot(host)
  const actor = { id: 'agent:one', displayName: 'Researcher', kind: 'agent', color: '#123456' } as const
  const base: Interrupt = { id: 'record', actor, workspaceId: 'ws', askerPanelId: 'asker', surfaceId: 'surface', source: 'cate-ask', reason: 'disambiguate-input', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true }, payload: { questions: [{ text: 'Ready?' }] }, createdAt: 1, state: 'pending' }
  for (const panelId of ['asker', 'surface', 'terminal', 'unrelated']) {
    await act(async () => root!.render(<><DockWindowShell workspaceId="ws" /><PanelOwnerZone workspaceId="ws" panelId={panelId} /></>))
    const panels = { [panelId]: { id: panelId, type: 'editor', title: panelId, isDirty: false, owner: null, creatorActorId: actor.id } as PanelState }
    const dock = createDockStore(); dock.getState().dockPanel(panelId, 'center')
    await act(async () => fixture.init!({ workspaceId: 'ws', panels, dockState: dock.getState().getSnapshot().zones } as DockWindowInitPayload))
    const record = panelId === 'terminal' ? { ...base, source: 'terminal-hook' as const, askerPanelId: panelId, surfaceId: undefined, terminalId: 'pty', affordances: {} } : base
    act(() => useInterruptStore.setState({ pending: [record] }))
    expect(host.querySelector('.dock-window-root')?.classList.contains('interrupt-await'), panelId).toBe(panelId !== 'unrelated')
    expect(host.querySelector('[data-panel-needs-input]')?.textContent ?? null, panelId).toBe(panelId !== 'unrelated' ? 'Needs You' : null)
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
    expect(host.querySelector('.interrupt-await')).toBeNull()
    expect(host.querySelector('[data-panel-needs-input]')).toBeNull()
    // An FYI never asks for the person (13bd729b): no frame, no badge.
    act(() => useInterruptStore.setState({ pending: [{ ...record, id: 'fyi', reason: 'inform' }], resolvedIds: [] }))
    expect(host.querySelector('.interrupt-await')).toBeNull()
    expect(host.querySelector('[data-panel-needs-input]')).toBeNull()
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['fyi'] }))
  }
})
