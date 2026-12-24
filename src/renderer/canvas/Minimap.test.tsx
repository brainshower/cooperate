// Phase 13 REQ-024 — the Minimap's switcher inputs, and its unchanged defaults.
// Test Plans: canvas-keyboard-navigation §4.7.3
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../hooks/useAgentPanelInfo', () => ({ useAgentInfoByPanel: () => ({}) }))
vi.mock('./worktree/useWorktreeMembership', () => ({ useWorktreeMembership: () => ({ groups: [] }) }))

import Minimap, { MINIMAP_HOVER_RING } from './Minimap'
import { SELECTION_RING } from './useCanvasNodeStyle'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { createCanvasStore } from '../stores/canvasStore'
import { useChatsStore } from '../stores/chatsStore'
import { useAppStore } from '../stores/appStore'

let host: HTMLDivElement
let root: Root
let store: ReturnType<typeof createCanvasStore>
let near: string
let far: string

beforeEach(() => {
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{ id: 'ws', name: 'P', color: '', rootPath: '/tmp/p', panels: { a: { id: 'a', type: 'editor', title: 'a' }, b: { id: 'b', type: 'terminal', title: 'b' } } } as never],
  } as never)
  store = createCanvasStore()
  store.setState({ containerSize: { width: 1000, height: 800 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } })
  near = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 100 })
  far = store.getState().addNode('b', 'terminal', { x: 2000, y: 1500 }, { width: 100, height: 100 })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => { act(() => root.unmount()); host.remove() })

function render(props: React.ComponentProps<typeof Minimap>): void {
  act(() => {
    root.render(
      <CanvasStoreProvider store={store}>
        <div style={{ width: 300, height: 200 }}><Minimap {...props} /></div>
      </CanvasStoreProvider>,
    )
  })
}

const rect = (id: string) => host.querySelector<HTMLElement>(`[data-minimap-node="${id}"]`)!
const mapRoot = () => host.querySelector<HTMLElement>('[data-minimap-node]')!.parentElement!

/** The map's world→map scale and the far node's expected left edge for a
 *  given map size, from the store's actual node geometry (Minimap's own math:
 *  world = nodes ∪ viewport, padded 100; inner = size − 2·10). */
function expectedFarLeft(mapWidth: number, mapHeight: number): number {
  const s = store.getState()
  const list = Object.values(s.nodes)
  const vpLeft = -s.viewportOffset.x / s.zoomLevel
  const vpTop = -s.viewportOffset.y / s.zoomLevel
  const vpRight = vpLeft + s.containerSize.width / s.zoomLevel
  const vpBottom = vpTop + s.containerSize.height / s.zoomLevel
  const worldMinX = Math.min(...list.map((n) => n.origin.x), vpLeft) - 100
  const worldMinY = Math.min(...list.map((n) => n.origin.y), vpTop) - 100
  const worldMaxX = Math.max(...list.map((n) => n.origin.x + n.size.width), vpRight) + 100
  const worldMaxY = Math.max(...list.map((n) => n.origin.y + n.size.height), vpBottom) + 100
  const scale = Math.min((mapWidth - 20) / (worldMaxX - worldMinX), (mapHeight - 20) / (worldMaxY - worldMinY))
  return 10 + (s.nodes[far].origin.x - worldMinX) * scale
}

describe('Minimap switcher inputs', () => {
  it('T-I-009 highlightNodeId draws the exported SELECTION_RING; hoverNodeId draws the hover outline; both on one rect → ring only', () => {
    render({ mode: 'popover', highlightNodeId: near, hoverNodeId: far })
    expect(rect(near).style.boxShadow).toBe(SELECTION_RING)
    expect(rect(far).style.boxShadow).toBe(MINIMAP_HOVER_RING)
    render({ mode: 'popover', highlightNodeId: near, hoverNodeId: near })
    expect(rect(near).style.boxShadow).toBe(SELECTION_RING)
    expect(rect(far).style.boxShadow).toBe('')
    // The same window stays highlighted while the highlighted ITEM changes within it.
    render({ mode: 'popover', highlightNodeId: near, hoverNodeId: null })
    expect(rect(near).style.boxShadow).toBe(SELECTION_RING)
  })

  it('T-I-010 with pointer callbacks, clicking a node calls the callback, and focusAndCenter / the background pan are not called', () => {
    const onNodeClick = vi.fn()
    const onNodeHover = vi.fn()
    const focusAndCenter = vi.spyOn(store.getState(), 'focusAndCenter')
    const setViewportOffset = vi.spyOn(store.getState(), 'setViewportOffset')
    render({ mode: 'popover', onNodeClick, onNodeHover })
    act(() => { rect(far).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(onNodeClick).not.toHaveBeenCalled()
    // Reported at mouseup (a Ctrl+press has no click event).
    act(() => { rect(far).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })) })
    expect(onNodeClick).toHaveBeenCalledWith(far)
    expect(focusAndCenter).not.toHaveBeenCalled()
    // React synthesises onMouseEnter from mouseover.
    act(() => { rect(far).dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(onNodeHover).toHaveBeenCalledWith(far)
    act(() => { mapRoot().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })) })
    expect(setViewportOffset).not.toHaveBeenCalled()
    expect(mapRoot().style.cursor).toBe('default')
  })

  it('T-I-011 without the new props, clicking a node still calls focusAndCenter, and the popover map still scales as 218×158', () => {
    const focusAndCenter = vi.spyOn(store.getState(), 'focusAndCenter')
    render({ mode: 'popover' })
    act(() => { rect(near).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(focusAndCenter).toHaveBeenCalledWith(near)
    // The default popover form scales the world into 218×158.
    expect(parseFloat(rect(far).style.left)).toBeCloseTo(expectedFarLeft(218, 158), 1)
    expect(parseFloat(rect(far).style.left)).not.toBeCloseTo(expectedFarLeft(300, 190), 0)
    expect(mapRoot().style.cursor).toBe('crosshair')
    expect(rect(near).style.boxShadow).toBe('')
  })

  it('T-I-015 size={{width:300,height:190}} in popover mode lays the map out at 300×190 and draws a far-corner node inside it, not clipped to 218×158', () => {
    render({ mode: 'popover', size: { width: 300, height: 190 }, onNodeClick: vi.fn() })
    const left = parseFloat(rect(far).style.left)
    expect(left).toBeCloseTo(expectedFarLeft(300, 190), 1)
    expect(left).toBeGreaterThan(expectedFarLeft(218, 158))
    expect(left + parseFloat(rect(far).style.width)).toBeLessThanOrEqual(300)
    expect(left + parseFloat(rect(far).style.width)).toBeGreaterThan(198)
    expect(parseFloat(rect(far).style.top) + parseFloat(rect(far).style.height)).toBeLessThanOrEqual(190)
  })
})

test('T-I-009 leaving a rect for the map background removes its hover outline', () => {
  function HoverMap() {
    const [hover, setHover] = React.useState<string | null>(null)
    return <Minimap mode="popover" hoverNodeId={hover} onNodeHover={setHover} />
  }
  act(() => root.render(<CanvasStoreProvider store={store}><HoverMap /></CanvasStoreProvider>))
  act(() => rect(far).dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect(rect(far).style.boxShadow).toBe(MINIMAP_HOVER_RING)
  act(() => rect(far).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: mapRoot() })))
  expect(rect(far).style.boxShadow).toBe('')
})

describe('toolbar map', () => {
  it('T-I-1.1.01 identifies windows with icons and gives agents their own fill only on the toolbar', () => {
    const ws = useAppStore.getState().workspaces[0]
    useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, b: { id: 'b', type: 'cateAgent', title: 'Research' } } } as never] })
    store.getState().resizeNode(near, { width: 300, height: 250 })
    render({ mode: 'popover', toolbarCorner: 'bottom-right', size: { width: 398, height: 288 } })
    expect(rect(near).getAttribute('aria-label')).toContain('Editor · a')
    expect(rect(near).querySelector('svg')).toBeTruthy()
    expect(rect(far).querySelector('svg')).toBeNull()
    expect(rect(far).style.backgroundColor).toContain('agent-rgb')
    render({ mode: 'popover', onNodeClick: vi.fn() })
    expect(rect(far).style.backgroundColor).toBe('var(--text-muted)')
    expect(rect(near).querySelector('svg')).toBeNull()
  })

  it('T-I-1.1.03 reports the live agent goal and active browser tab title', () => {
    const ws = useAppStore.getState().workspaces[0]
    const previous = useChatsStore.getState().chatsByRoot
    const chat = { id: 'c', hostPanelId: 'a', goal: 'Review citations', title: 'Chat', createdAt: 1, updatedAt: 1 }
    useAppStore.setState({ workspaces: [{ ...ws, panels: {
      a: { id: 'a', type: 'cateAgent', title: 'Agent' },
      b: { id: 'b', type: 'browser', title: 'Browser', activeTabId: 'docs',
        tabs: [{ id: 'docs', url: 'https://example.org', title: 'References' }] },
    } } as never] })
    try {
      render({ mode: 'popover', toolbarCorner: 'bottom-right' })
      act(() => useChatsStore.setState({ chatsByRoot: { [ws.rootPath]: [chat] } }))
      expect(rect(near).getAttribute('aria-label')).toContain('Review citations')
      expect(rect(far).getAttribute('aria-label')).toContain('References')
    } finally {
      act(() => useChatsStore.setState({ chatsByRoot: previous }))
    }
  })

  it('T-I-1.1.02 centers an empty section, preserves zoom, and only reveals clipped names', async () => {
    store.setState({ nodes: {}, sections: [{
      id: 'empty', name: 'Archive', colorKey: 'blue', appearance: 'outline', memberNodeIds: [],
      bounds: { x: 1100, y: 300, w: 400, h: 300 },
    }] })
    render({ mode: 'popover', toolbarCorner: 'bottom-right' })
    const label = host.querySelector<HTMLButtonElement>('[data-minimap-section="empty"]')!
    expect(label?.textContent).toBe('Archive')
    act(() => label.click())
    expect(store.getState().viewportOffset).toStrictEqual({ x: -800, y: -50 })
    expect(store.getState().zoomLevel).toBe(1)
    Object.defineProperties(label, { clientWidth: { value: 50 }, scrollWidth: { value: 40, configurable: true } })
    act(() => label.focus())
    expect(document.querySelector('[role=tooltip]')).toBeNull()
    act(() => label.blur())
    Object.defineProperty(label, 'scrollWidth', { value: 90 })
    act(() => label.focus())
    await vi.waitFor(() => expect(document.querySelector('[role=tooltip]')?.textContent).toBe('Archive'))
  })
})
