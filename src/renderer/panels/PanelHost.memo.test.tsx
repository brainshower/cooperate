// @vitest-environment jsdom
// REQ-031 (Research §4.5.2): a memo boundary at PanelHost.
// Test Plan: ui-performance §4.7.3
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const registryMocks = vi.hoisted(() => ({ getPanelDef: vi.fn(), renderPanelComponent: vi.fn() }))
vi.mock(import('./registry'), () => registryMocks)
vi.mock('./PanelSuspense', () => ({ PanelSuspense: ({ children }: { children: React.ReactNode }) => children }))
import { PanelHost, arePanelHostPropsEqual } from './PanelHost'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import type { PanelState } from '../../shared/types'

let host: HTMLDivElement, root: Root
const panel = (id: string, type: PanelState['type'], title = id): PanelState => ({ id, type, title } as PanelState)
const rendered = () => registryMocks.renderPanelComponent.mock.calls.map((c) => (c[0] as PanelState).id)
beforeEach(() => {
  vi.clearAllMocks()
  registryMocks.getPanelDef.mockReturnValue({ canLiveOnCanvas: true })
  registryMocks.renderPanelComponent.mockImplementation((p: PanelState) => <span data-body={p.id}>{p.title}</span>)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('PanelHost memo boundary', () => {
  it('T-U-090 a record change to panel P re-renders the PanelHost for P and no other', () => {
    let panels = { a: panel('a', 'terminal'), b: panel('b', 'editor') }
    const tree = (p: typeof panels) => <><PanelHost panelId="a" panels={p} workspaceId="ws" /><PanelHost panelId="b" panels={p} workspaceId="ws" /></>
    act(() => root.render(tree(panels)))
    expect(rendered().sort()).toEqual(['a', 'b'])
    registryMocks.renderPanelComponent.mockClear()
    panels = { ...panels, a: panel('a', 'terminal', 'renamed') }
    act(() => root.render(tree(panels)))
    expect(rendered()).toEqual(['a'])
    expect(host.querySelector('[data-body="a"]')?.textContent).toBe('renamed')
  })

  it('T-U-091 a parent re-render with no record change re-renders no PanelHost beneath it', () => {
    const panels = { a: panel('a', 'terminal') }
    // CanvasNode calls renderPanel(panelId) on every one of its renders; each call
    // creates a fresh PanelHost element with the same props.
    const Parent = ({ tick }: { tick: number }) => <div data-tick={tick}><PanelHost panelId="a" panels={panels} workspaceId="ws" nodeId="n1" zoomLevel={1} /></div>
    act(() => root.render(<Parent tick={1} />))
    registryMocks.renderPanelComponent.mockClear()
    act(() => root.render(<Parent tick={2} />)); act(() => root.render(<Parent tick={3} />))
    expect(rendered()).toEqual([])
    expect(host.querySelector('[data-tick]')?.getAttribute('data-tick')).toBe('3')
  })

  it('T-U-092 a canvas-type PanelHost re-renders when one of its children\'s records changes', () => {
    const store = getOrCreateCanvasStoreForPanel('c')
    store.getState().addNode('x', 'terminal', { x: 0, y: 0 }, { width: 100, height: 100 })
    let panels = { c: panel('c', 'canvas'), x: panel('x', 'terminal'), other: panel('other', 'editor') }
    const tree = (p: typeof panels) => <><PanelHost panelId="c" panels={p} workspaceId="ws" /><PanelHost panelId="other" panels={p} workspaceId="ws" /></>
    act(() => root.render(tree(panels)))
    registryMocks.renderPanelComponent.mockClear()
    panels = { ...panels, x: panel('x', 'terminal', 'child changed') }
    act(() => root.render(tree(panels)))
    expect(rendered()).toEqual(['c'])
    // the pure comparator, for the record: own record, scalars, and children
    expect(arePanelHostPropsEqual({ panelId: 'other', panels, workspaceId: 'ws' }, { panelId: 'other', panels: { ...panels }, workspaceId: 'ws' })).toBe(true)
    expect(arePanelHostPropsEqual({ panelId: 'other', panels, workspaceId: 'ws', zoomLevel: 1 }, { panelId: 'other', panels, workspaceId: 'ws', zoomLevel: 2 })).toBe(false)
    expect(arePanelHostPropsEqual({ panelId: 'c', panels, workspaceId: 'ws' }, { panelId: 'c', panels: { ...panels, x: panel('x', 'terminal', 'again') }, workspaceId: 'ws' })).toBe(false)
    releaseCanvasStoreForPanel('c')
  })
})
