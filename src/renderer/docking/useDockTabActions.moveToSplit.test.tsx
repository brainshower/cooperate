// Artifacts REQ-009.4 (T-U-023): any tab can move into a split to its right
// from the tab menu. Drives the real menu, so the item has to be offered.
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    value: vi.fn(async (items: NativeContextMenuItem[]) => {
      seen.items = items
      return choose && items.some(item => (item as { id?: string }).id === choose && (item as { enabled?: boolean }).enabled !== false) ? choose : null
    }),
  })
  return seen
}
const ids = (items: NativeContextMenuItem[]) => items.map(item => (item as { id?: string }).id ?? '—')
const evt = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() }) as unknown as React.MouseEvent
function render() {
  act(() => {
    root.render(<CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('move-split-harness-cv')}><Harness stack={stackOf()} /></CanvasStoreProvider>)
  })
}

beforeEach(() => {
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
  render()
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  releaseCanvasStoreForPanel('move-split-harness-cv')
  useAppStore.setState(initialAppState, true)
})

describe('Move to Right Split', () => {
  it('T-U-023 is listed directly after Split Right', async () => {
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'chat-1') })
    const order = ids(seen.items)
    expect(order[order.indexOf('split-right') + 1]).toBe('move-to-right-split')
  })

  it('T-U-023 moves the existing tab into a new stack on the right', async () => {
    armMenu('move-to-right-split')
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    const layout = dockStore.getState().zones.center.layout!
    expect(layout.type).toBe('split')
    if (layout.type !== 'split') return
    expect(layout.direction).toBe('horizontal')
    const [left, right] = layout.children as DockTabStack[]
    expect(left.panelIds).toStrictEqual(['chat-1'])
    expect(right.panelIds).toStrictEqual(['artifact-1'])
  })

  it('T-U-023 Split Right still creates a new panel of the type', async () => {
    const createCateAgent = vi.fn(() => 'chat-new')
    useAppStore.setState({ createCateAgent } as never)
    armMenu('split-right')
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'chat-1') })
    expect(createCateAgent).toHaveBeenCalled()
    const layout = dockStore.getState().zones.center.layout!
    expect(layout.type === 'split' && (layout.children as DockTabStack[]).map(stack => stack.panelIds)).toStrictEqual([['chat-1', 'artifact-1'], ['chat-new']])
  })

  it('is offered but disabled when the tab is alone in its stack', async () => {
    dockStore.getState().undockPanel('artifact-1')
    render()
    const seen = armMenu('move-to-right-split')
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'chat-1') })
    expect(seen.items).toContainEqual(expect.objectContaining({ id: 'move-to-right-split', enabled: false }))
    expect(dockStore.getState().zones.center.layout?.type).toBe('tabs')
  })

  it('T-U-023 an artifact tab has no Split Right (a viewer needs an artifact), so Move to Right Split leads its group', async () => {
    const seen = armMenu(null)
    await act(async () => { await api.current!.handleTabContextMenu(evt(), 'artifact-1') })
    expect(ids(seen.items)).not.toContain('split-right')
    const at = seen.items.findIndex(item => item.id === 'move-to-right-split')
    expect(at).toBeGreaterThan(0)
    expect(seen.items[at - 1]).toMatchObject({ type: 'separator' })
    expect(seen.items[at]).toMatchObject({ enabled: true })
  })
})
