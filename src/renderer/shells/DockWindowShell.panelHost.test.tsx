// @vitest-environment jsdom
// REQ-031 T-I-002: a detached dock window renders and updates its panels from
// the window's own panel records (its stub workspace), not the main window's.
// Test Plans: ui-performance §4.7.3, always-on-server-fixes §4.6.5
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import type { DockWindowInitPayload, PanelState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { createDockStore } from '../stores/dockStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fixture: { init?: (payload: DockWindowInitPayload) => void } = {}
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
vi.mock('../panels/PanelSuspense', () => ({ PanelSuspense: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('../panels/registry', () => ({
  getPanelDef: () => ({ canLiveOnCanvas: true }),
  renderPanelComponent: (p: PanelState) => <span data-body={p.id}>{p.title}</span>,
}))
// The zone renders every panel the window knows through the shell's renderPanel.
vi.mock(import('../docking/DockZone'), () => ({ default: ({ renderPanel }: { renderPanel: (id: string) => React.ReactNode }) => <div data-zone>{['p1', 'p2'].map((id) => <div key={id} data-slot={id}>{renderPanel(id)}</div>)}</div> }))
import DockWindowShell from './DockWindowShell'

const initial = useAppStore.getState()
const host = document.createElement('div')
let root: ReturnType<typeof createRoot> | undefined
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; host.remove(); useAppStore.setState(initial, true) })

test('T-I-002 a detached dock window renders its panels from local state and updates them in place', async () => {
  Object.assign(window, { electronAPI: {
    onDockWindowInit: (callback: typeof fixture.init) => { fixture.init = callback; return () => {} },
    onPanelReceive: () => () => {}, onDockWindowFlushSync: () => () => {}, dockWindowSyncState: vi.fn(),
  } })
  document.body.appendChild(host); root = createRoot(host)
  await act(async () => root!.render(<DockWindowShell workspaceId="ws" />))
  const p1 = { id: 'p1', type: 'terminal', title: 'One' } as PanelState
  const p2 = { id: 'p2', type: 'editor', title: 'Two' } as PanelState
  const dock = createDockStore(); dock.getState().dockPanel('p1', 'center'); dock.getState().dockPanel('p2', 'center')
  await act(async () => fixture.init!({ workspaceId: 'ws', panels: { p1, p2 }, dockState: dock.getState().getSnapshot().zones } as DockWindowInitPayload))
  expect(host.querySelector('[data-body="p1"]')?.textContent).toBe('One')
  expect(host.querySelector('[data-body="p2"]')?.textContent).toBe('Two')
  // An update to this window's own record (the stub workspace the shell keeps) re-renders that panel only.
  await act(async () => {
    useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => w.id === 'ws' ? { ...w, panels: { ...w.panels, p2: { ...w.panels.p2, title: 'Two (renamed)' } } } : w) }))
  })
  expect(host.querySelector('[data-body="p2"]')?.textContent).toBe('Two (renamed)')
  expect(host.querySelector('[data-body="p1"]')?.textContent).toBe('One')
})

// Always-On Server Fixes REQ-015 AC1, AC4 — Test Plan T-I-23.3.18 (a dock window's root).
test('T-I-23.3.18 a dock window\'s root carries data-watching while its workspace is watched, and drops it on taking control', async () => {
  const { useControlStore, resetWorkspaceControlForTests } = await import('../lib/workspace/workspaceControl')
  resetWorkspaceControlForTests()
  Object.assign(window, { electronAPI: {
    onDockWindowInit: (callback: typeof fixture.init) => { fixture.init = callback; return () => {} },
    onPanelReceive: () => () => {}, onDockWindowFlushSync: () => () => {}, dockWindowSyncState: vi.fn(),
  } })
  document.body.appendChild(host); root = createRoot(host)
  await act(async () => root!.render(<DockWindowShell workspaceId="ws" />))
  const p1 = { id: 'p1', type: 'terminal', title: 'One' } as PanelState
  const dock = createDockStore(); dock.getState().dockPanel('p1', 'center')
  await act(async () => fixture.init!({ workspaceId: 'ws', panels: { p1 }, rootPath: '/tmp/watched', dockState: dock.getState().getSnapshot().zones } as DockWindowInitPayload))
  const shell = () => host.querySelector('.dock-window-root')!
  expect(shell().hasAttribute('data-watching')).toBe(false)
  await act(async () => { useControlStore.getState().set('/tmp/watched', { inControl: false, holderName: 'Server Copy', lost: false }) })
  expect(shell().hasAttribute('data-watching')).toBe(true)
  await act(async () => { useControlStore.getState().set('/tmp/watched', { inControl: true, holderName: null, lost: false }) })
  expect(shell().hasAttribute('data-watching')).toBe(false)
  resetWorkspaceControlForTests()
})
