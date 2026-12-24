// Tab menus — panel actions and current accelerators
// A panel with a menu of its own (an artifact, an extension's item) puts its
// items first in its tab's right-click menu, and its Rename replaces the tab's.
// Drives the real tab menu.
// Test Plans: hotkey-review §4.2.3, window-top-declutter §4.1.4
import { useSettingsStore } from "../stores/settingsStore"
import { storedShortcut } from "../../shared/types"
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import type { NativeContextMenuItem } from '../../shared/electron-api'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { useDockTabActions } from './useDockTabActions'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { useAppStore } from '../stores/appStore'
import { createDockStore } from '../stores/dockStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { usePanelMenus } from '../panels/panelMenu'
import type { DockLayoutNode, DockTabStack, PanelState } from '../../shared/types'

type Actions = ReturnType<typeof useDockTabActions>
const api: { current: Actions | null } = { current: null }
let dockStore = createDockStore()
let panels: Record<string, PanelState>

const stackOf = (): DockTabStack => {
  const layout = dockStore.getState().zones.center.layout
  const first = (node: DockLayoutNode | null): DockTabStack | null => !node ? null : node.type === 'tabs' ? node : first(node.children[0])
  return first(layout)!
}
const Harness: React.FC<{ stack: DockTabStack }> = ({ stack }) => {
  api.current = useDockTabActions({ stack, zone: 'center', dockStoreApi: dockStore, workspaceId: 'ws-1', getPanelProp: id => panels[id] })
  return null
}

let host: HTMLDivElement
let root: Root
const initialAppState = useAppStore.getState()
function armMenu(choose: string | null) {
  const seen: { items: NativeContextMenuItem[] } = { items: [] }
  Object.defineProperty(window.electronAPI, 'showContextMenu', {
    configurable: true, writable: true,
    value: vi.fn(async (items: NativeContextMenuItem[]) => { seen.items = items; return choose }),
  })
  return seen
}
const ids = (items: NativeContextMenuItem[]) => items.map(item => item.id ?? '—')
const evt = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as React.MouseEvent
const run = vi.fn()
const offer = (panelId: string, own: NativeContextMenuItem[]) =>
  usePanelMenus.setState(state => ({ menus: { ...state.menus, [panelId]: { items: () => own, run } } }))

beforeEach(() => {
  run.mockReset()
  usePanelMenus.setState({ menus: {} })
  dockStore = createDockStore()
  panels = {
    'chat-1': { id: 'chat-1', type: 'cateAgent', title: 'Chat' } as PanelState,
    'artifact-1': { id: 'artifact-1', type: 'artifact', title: 'Vendor comparison', artifactId: 'art_1a2b3c' } as PanelState,
  }
  dockStore.getState().dockPanel('chat-1', 'center')
  dockStore.getState().dockPanel('artifact-1', 'center', { type: 'tab', stackId: stackOf().id })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => {
    root.render(<CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('panel-menu-harness-cv')}><Harness stack={stackOf()} /></CanvasStoreProvider>)
  })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  releaseCanvasStoreForPanel('panel-menu-harness-cv')
  useAppStore.setState(initialAppState, true)
})

describe('a tab whose panel has a menu of its own', () => {
  it('lists the panel’s items first, then a separator, then the tab’s own, with one Rename', async () => {
    offer('artifact-1', [{ id: 'reload', label: 'Reload' }, { id: 'rename', label: 'Rename…' }, { type: 'separator' }, { id: 'delete', label: 'Delete…' }])
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    const order = ids(seen.items)
    expect(order.slice(0, 5)).toEqual(['panel:reload', 'panel:rename', '—', 'panel:delete', '—'])
    expect(order).not.toContain('rename')
    expect(order).toContain('close')
    expect(seen.items.filter(item => /rename/i.test(item.label ?? ''))).toHaveLength(1)
  })

  it('picking one of the panel’s items runs it on the panel, and nothing of the tab’s', async () => {
    offer('artifact-1', [{ id: 'rename', label: 'Rename…' }])
    const closePanel = vi.fn()
    useAppStore.setState({ closePanel } as never)
    armMenu('panel:rename')
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    expect(run).toHaveBeenCalledWith('rename')
    expect(api.current!.renameId).toBeNull()
  })

  it('a panel whose thing can’t be renamed offers no Rename at all', async () => {
    offer('artifact-1', [{ id: 'reload', label: 'Reload' }])
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    expect(ids(seen.items)).not.toContain('rename')
    expect(ids(seen.items)).not.toContain('panel:rename')
  })
})

describe('a tab whose panel has none', () => {
  it('keeps the tab’s own menu, Rename first, as before', async () => {
    offer('artifact-1', [{ id: 'reload', label: 'Reload' }])
    const seen = armMenu('rename')
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'chat-1') })
    expect(ids(seen.items).slice(0, 2)).toEqual(['rename', '—'])
    expect(ids(seen.items).some(id => id.startsWith('panel:'))).toBe(false)
    expect(api.current!.renameId).toBe('chat-1')
    expect(run).not.toHaveBeenCalled()
  })

  it('a panel offering an empty menu keeps the tab’s Rename', async () => {
    offer('artifact-1', [])
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    expect(ids(seen.items)[0]).toBe('rename')
  })
})

test('T-I-009 offers a portable Close shortcut and omits the Close All chord', async () => {
  const seen = armMenu(null)
  await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
  expect(seen.items.find(item => item.id === 'close')?.accelerator).toBe('CmdOrCtrl+W')
  const closeAll = seen.items.find(item => item.id === 'close-all')
  expect(closeAll).toBeDefined()
  expect(closeAll).not.toHaveProperty('accelerator')
})


test('T-I-033 file and terminal tab menus have path actions before their previous items', async () => {
  for (const [type, filePath, folder] of [
    ['editor', '/workspace/file.md', undefined],
    ['document', '/workspace/manual.pdf', undefined],
    ['document', '/workspace/clip.mp4', undefined],
    ['terminal', undefined, '/workspace/docs'],
  ] as const) {
    const id = 'file-panel'
    panels[id] = { id, type, filePath, title: 'File' } as PanelState
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), id, folder) })
    expect(ids(seen.items).slice(0, 5)).toEqual(['path:navigator', 'path:reveal', 'path:copy', '—', type === 'terminal' ? 'reset-terminal-rendering' : 'rename'])
  }
  for (const type of ['kanban', 'cateAgent'] as const) {
    const id = 'other-panel'
    panels[id] = { id, type, title: 'Other' } as PanelState
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), id) })
    expect(ids(seen.items).slice(0, 2)).toEqual(['rename', '—'])
    expect(ids(seen.items).some(id => id.startsWith('path:'))).toBe(false)
  }
})

// Requirement: REQ-013 AC2. The tab menu shall read the current Close Window key at open time.
test('T-U-27B.3.03 shows the default and rebound Close Window command', async () => {
  const previous = useSettingsStore.getState().customShortcuts
  async function closeItem() {
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    return seen.items.find(item => item.id === 'close')
  }
  try {
    expect(await closeItem()).toMatchObject({ label: 'Close Window', accelerator: 'CmdOrCtrl+W' })
    useSettingsStore.setState({ customShortcuts: { closePanel: storedShortcut('j', { command: true }) } })
    expect(await closeItem()).toMatchObject({ label: 'Close Window', accelerator: 'CmdOrCtrl+J' })
  } finally { useSettingsStore.setState({ customShortcuts: previous }) }
})

// Requirement: REQ-013 AC5. A background tab shall omit the shortcut that closes the foreground tab.
test('T-U-27B.3.09 an inactive tab offers Close Window without the foreground key', async () => {
  const seen = armMenu(null)
  await act(async () => { await api.current!.handleTabContextMenu(evt(), 'chat-1') })
  const close = seen.items.find(item => item.id === 'close')
  expect(close?.label).toBe('Close Window')
  expect(close?.accelerator).toBeUndefined()
})
