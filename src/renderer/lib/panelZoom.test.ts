// @vitest-environment jsdom
// Per-panel zoom: 50-200 % in 10 % steps, kept on the panel record. A panel shown on
// the canvas uses the canvas zoom instead, so its tab zoom is set aside there and
// comes back when it returns to a tab.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: {
    release: vi.fn(), setPendingTransfer: vi.fn(), setPendingRestore: vi.fn(), dispose: vi.fn(),
    disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false),
  },
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../panels/registry', async () => {
  const { PanelHeader } = await import('../panelHeader/PanelHeader')
  return {
    getPanelDef: () => ({ canLiveOnCanvas: true }),
    renderPanelComponent: () => createElement(PanelHeader, { identity: 'Notes' }),
  }
})

import { clampScale } from './scale'
import { effectivePanelZoom } from './panelZoom'
import { PanelHost } from '../panels/PanelHost'
import { useAppStore } from '../stores/appStore'
import type { WorkspaceState } from '../../shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  useAppStore.setState({
    workspaces: [{
      id: 'ws', name: 'ws', color: '', rootPath: '/tmp/ws',
      panels: { doc: { id: 'doc', type: 'document', title: 'Notes', isDirty: false } },
    }] as unknown as WorkspaceState[],
    selectedWorkspaceId: 'ws',
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const record = () => useAppStore.getState().workspaces[0].panels.doc
const stepIn = () => useAppStore.getState().setPanelZoom('ws', 'doc', (record().zoom ?? 1) + .1)
const stepOut = () => useAppStore.getState().setPanelZoom('ws', 'doc', (record().zoom ?? 1) - .1)
/** Render the panel where it sits: on the canvas (a node id) or in a tab (none). */
function show(where: 'tab' | 'canvas') {
  const panels = useAppStore.getState().workspaces[0].panels
  const nodeId = where === 'canvas' ? 'node-1' : undefined
  act(() => root.render(createElement(PanelHost, { panelId: 'doc', panels, workspaceId: 'ws', nodeId })))
  return host.querySelector<HTMLElement>('[data-panel-content="doc"]')!.style.zoom
}

test('phase17 T-U-051 clamps panel zoom in tenths', () => {
  expect([.2, .56, 1.24, 3, NaN].map(clampScale)).toEqual([.5, .6, 1.2, 2, 1])
  expect(effectivePanelZoom(1.4, false)).toBe(1.4)
  expect(effectivePanelZoom(undefined, false)).toBe(1)
})

test('phase17 T-U-051 the store steps a panel in 10% steps and holds it within 50-200%', () => {
  stepIn(); stepIn(); stepIn()
  expect(record().zoom).toBe(1.3)
  stepOut()
  expect(record().zoom).toBe(1.2)
  for (let i = 0; i < 12; i++) stepIn()
  expect(record().zoom).toBe(2)
  for (let i = 0; i < 20; i++) stepOut()
  expect(record().zoom).toBe(.5)
  useAppStore.getState().setPanelZoom('ws', 'doc', 1)
  expect(record().zoom).toBeUndefined()
})

test('phase17 T-U-051 moving to the canvas sets the tab zoom aside and moving back restores it', () => {
  stepIn(); stepIn(); stepIn()
  expect(show('tab')).toBe('1.3')
  expect(show('canvas')).toBe('1')
  expect(effectivePanelZoom(record().zoom, true)).toBe(1)
  // Set aside, not lost: the record still holds the tab zoom while the panel is on the canvas.
  expect(record().zoom).toBe(1.3)
  expect(show('tab')).toBe('1.3')
})

test('phase17 T-U-051 a panel on the canvas never shows its tab zoom', () => {
  stepIn(); stepIn()
  show('tab')
  expect(host.querySelector('[data-panel-header]')!.textContent).toBe('Notes120%')
  show('canvas')
  expect(host.querySelector('[data-panel-header]')!.textContent).toBe('Notes')
})

test('phase17 T-U-051 a terminal in a tab is not CSS-zoomed; the header still shows its zoom', () => {
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { term: { id: 'term', type: 'terminal', title: 'zsh', isDirty: false, zoom: 1.5 } } }] as unknown as WorkspaceState[] })
  const panels = useAppStore.getState().workspaces[0].panels
  act(() => root.render(createElement(PanelHost, { panelId: 'term', panels, workspaceId: 'ws' })))
  // xterm scales its own font instead (TerminalPanel.renderScale.test.tsx T-I-167).
  expect(host.querySelector<HTMLElement>('[data-panel-content="term"]')!.style.zoom).toBe('1')
  const header = host.querySelector<HTMLElement>('[data-panel-header]')!
  expect(header.textContent).toBe('Notes150%')
  expect(header.style.zoom).toBe('1')
})
