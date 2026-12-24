import { useInterruptStore } from '../interrupts/interruptStore'
import type { Interrupt } from '../../shared/types'
// =============================================================================
// CanvasNode group-drag regression — pins that grabbing a selected panel routes
// to a GROUP drag through the unified drag engine (it carries the whole
// selection), not a single-node move.
//
// A multi-selection is never "activated", so no node is focused and every node
// renders its dim overlay. Pressing a member must dispatch a canvas-node drag
// whose source carries the other selected nodes (`members`). The hazard this
// guards against: the dock-content wrapper has a CAPTURE-phase mousedown handler
// that focuses the node, and capture runs BEFORE the bubble-phase tab-bar
// handler that starts the drag. If that capture handler focuses unconditionally
// it collapses the selection to the grabbed node (focusNode → selection=[id])
// before handleDragStart reads it — so the drag sees a single-node selection and
// only the grabbed panel would move.
//
// Group MOVEMENT itself (members translate by the snapped delta on drop) is an
// integration concern of the drag engine and is covered end-to-end in
// drag/__tests__/scenarios.test.tsx (scenario 1c) + the resolve/commit unit
// tests. Here we render the REAL CanvasNode and assert the dispatch wiring: a
// mousedown on the `.dock-tab-bar` arms a drag whose published source carries
// `members`, and the selection is not collapsed. The only faked surface is
// terminalRegistry (import-time side effects explode under jsdom).
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    release: vi.fn(),
    dispose: vi.fn(),
    disposeWorkspace: vi.fn(),
    has: () => false,
    getEntry: () => undefined,
  },
}))

// WorktreePill (rendered inside the tab bar) calls useWorktrees, which arms a
// git-status fs-watch subscription via electronAPI — irrelevant to this test
// and a jsdom landmine. Stub it to a no-op empty list.
vi.mock('../stores/useWorktrees', () => ({
  useWorktrees: () => [],
}))

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import type { StoreApi } from 'zustand'
import CanvasNode from './CanvasNode'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { createCanvasStore, type CanvasStore } from '../stores/canvasStore'
import { createDockStore, createDefaultDockState, type DockStore } from '../stores/dockStore'
import { useAppStore } from '../stores/appStore'
import { useDragStore } from '../drag'
import { getDefaultSession } from '../drag/session'
import { INITIAL_DRAG_STATE } from '../drag/types'
import type { Point, Size, WindowDockState } from '../../shared/types'

// -----------------------------------------------------------------------------
// Scaffolding
// -----------------------------------------------------------------------------

let container: HTMLDivElement
let root: Root
let originalWorkspaceCreate: Window['electronAPI']['workspaceCreate']

function freshCanvasStore(): StoreApi<CanvasStore> {
  const store = createCanvasStore()
  act(() => store.getState().setZoomAndOffset(1, { x: 0, y: 0 }))
  return store
}

// Add a node with an explicit id, origin and size — and force animationState to
// 'idle' so CanvasNode's entering-animation rAF effect doesn't run.
function addNode(store: StoreApi<CanvasStore>, id: string, panelId: string, origin: Point, size: Size) {
  act(() => {
    const created = store.getState().addNode(panelId, 'editor', origin, size)
    store.setState((s) => {
      const node = s.nodes[created]
      if (!node) return s
      const next = { ...s.nodes }
      delete next[created]
      next[id] = { ...node, id, origin: { ...origin }, size: { ...size }, animationState: 'idle' }
      return { ...s, nodes: next }
    })
  })
}

// A per-node dock store whose center zone is a single-tab stack — this is what
// makes CanvasNode render its header tab bar (rootIsTabs) wired to the group
// drag handler.
function tabsDockStore(panelId: string): StoreApi<DockStore> {
  const zones: WindowDockState = {
    ...createDefaultDockState(),
    center: {
      position: 'center',
      visible: true,
      size: 0,
      layout: { type: 'tabs', id: `stack-${panelId}`, panelIds: [panelId], activeIndex: 0 },
    },
  }
  return createDockStore({ zones })
}

beforeEach(() => {
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  // A workspace that backs the rendered node's panel (CanvasNode derives its
  // primaryPanel from the active workspace). Reset directly so addWorkspace
  // auto-selects the fresh one (it only auto-selects when none exist).
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
  // addWorkspace syncs the create to main; the shared drag stub has no
  // workspaceCreate, so main would "reject" it and the rollback path would throw.
  originalWorkspaceCreate = window.electronAPI.workspaceCreate
  window.electronAPI.workspaceCreate = vi.fn(async (input: { id?: string; name?: string; rootPath?: string }) => ({
    ok: true,
    workspace: { id: input.id ?? 'gen', name: input.name ?? 'Workspace', color: '', rootPath: input.rootPath ?? '' },
  })) as never
  container = document.createElement('div')
  document.body.appendChild(container)
  act(() => { root = createRoot(container) })
})

afterEach(() => {
  window.electronAPI.workspaceCreate = originalWorkspaceCreate
  act(() => root.unmount())
  container.remove()
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  document.body.classList.remove('canvas-interacting', 'canvas-dragging')
  // Tests below leave a drag armed (mousedown without mouseup); reset the
  // singleton dispatch + published state so they don't leak into the next test.
  getDefaultSession().resetDispatch()
  useDragStore.getState().applyDragState(INITIAL_DRAG_STATE)
})

function dispatchMouse(el: EventTarget, type: string, client: Point, button = 0) {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, {
      button,
      clientX: client.x,
      clientY: client.y,
      bubbles: true,
    }))
  })
}

// =============================================================================

describe('CanvasNode — group drag from the title bar', () => {
  it('focuses the PDF under an inactive node overlay on the first click', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-pdf-focus')
    useAppStore.getState().addPanel(wsId, { id: 'pdf-A', type: 'document', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })
    const store = freshCanvasStore()
    addNode(store, 'A', 'pdf-A', { x: 0, y: 0 }, { width: 200, height: 150 })
    act(() => root.render(<CanvasStoreProvider store={store}><CanvasNode nodeId="A" isFocused={false} dockStoreApi={tabsDockStore('pdf-A')} renderPanel={() => <div data-panel-host="pdf-A"><div data-pdf-viewer tabIndex={0} /></div>} /></CanvasStoreProvider>))
    const overlay = container.querySelector<HTMLElement>('[data-unfocused-overlay]')!
    const viewer = container.querySelector<HTMLElement>('[data-pdf-viewer]')!
    const original = document.elementsFromPoint
    document.elementsFromPoint = vi.fn(() => [overlay, viewer])
    try {
      dispatchMouse(overlay, 'click', { x: 50, y: 60 })
      expect(document.activeElement).toBe(viewer)
    } finally {
      document.elementsFromPoint = original
    }
  })

  it('grabbing a multi-selected node by its tab bar arms a GROUP drag carrying the whole selection', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-group-drag')
    useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })

    const store = freshCanvasStore()
    addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 200, height: 150 })
    addNode(store, 'B', 'panel-B', { x: 400, y: 0 }, { width: 200, height: 150 })

    // A real, un-activated multi-selection (rings, no halo) — the state in which
    // no node is focused and every node shows its dim overlay.
    act(() => store.getState().selectNodes(['A', 'B'], false))
    expect(store.getState().selectionActive).toBe(false)

    const dockA = tabsDockStore('panel-A')
    act(() => {
      root.render(
        <CanvasStoreProvider store={store}>
          <CanvasNode
            nodeId="A"
            isFocused={false}
            dockStoreApi={dockA}
            renderPanel={() => <div data-testid="content" />}
          />
        </CanvasStoreProvider>,
      )
    })

    const tabBar = container.querySelector<HTMLElement>('.dock-tab-bar')
    if (!tabBar) throw new Error('tab bar not rendered')

    // Press the title bar, then drag past the dead zone (4px) to arm the drag.
    dispatchMouse(tabBar, 'mousedown', { x: 50, y: 10 })
    dispatchMouse(window, 'mousemove', { x: 60, y: 10 }) // arm (past dead zone)

    // The armed drag's published source is a canvas-node carrying the OTHER
    // selected node as a member — i.e. a group drag, not a single-node move.
    const src = useDragStore.getState().source
    expect(src?.origin.kind).toBe('canvas-node')
    if (src?.origin.kind !== 'canvas-node') throw new Error('expected canvas-node source')
    expect(src.origin.nodeId).toBe('A')
    expect(src.origin.startOrigin).toStrictEqual({ x: 0, y: 0 })
    expect(src.origin.members).toStrictEqual([{ nodeId: 'B', startOrigin: { x: 400, y: 0 } }])

    // The capture-phase focus must NOT have collapsed the selection to [A].
    expect(store.getState().selection).toStrictEqual(['A', 'B'])
    expect(store.getState().selectionActive).toBe(false)

    dispatchMouse(window, 'mouseup', { x: 60, y: 10 })
  })

  it('locks the window with one click, blocks drags from its body and header, and still allows focus', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-lock-position')
    useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })
    const store = freshCanvasStore()
    addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 300, height: 200 })
    const dock = tabsDockStore('panel-A')
    const render = (isFocused: boolean) => act(() => root.render(
      <CanvasStoreProvider store={store}>
        <CanvasNode nodeId="A" isFocused={isFocused} dockStoreApi={dock} renderPanel={() => <div />} />
      </CanvasStoreProvider>,
    ))
    render(true)

    const lock = container.querySelector<HTMLButtonElement>('button[aria-label="Lock position"]')!
    const openIcon = lock.querySelector('svg')!.innerHTML
    expect(lock.getAttribute('aria-pressed')).toBe('false')
    dispatchMouse(lock, 'click', { x: 250, y: 10 })
    expect(lock.getAttribute('aria-pressed')).toBe('true')
    expect(lock.querySelector('svg')!.innerHTML).not.toBe(openIcon)
    expect(container.querySelector('button[aria-label="Maximize"]:disabled')).not.toBeNull()
    expect(container.querySelector('[data-resize-frame-for="A"]')).toBeNull()

    render(false)
    expect(container.querySelector('[data-window-lock]')).not.toBeNull()
    act(() => store.getState().unfocus())
    const body = container.querySelector('[data-unfocused-overlay]')!
    const header = container.querySelector('.dock-tab-bar')!
    for (const surface of [body, header]) {
      dispatchMouse(surface, 'mousedown', { x: 50, y: 60 })
      dispatchMouse(window, 'mousemove', { x: 80, y: 80 })
      expect(useDragStore.getState().source).toBeNull()
      dispatchMouse(window, 'mouseup', { x: 80, y: 80 })
    }
    act(() => store.getState().unfocus())
    const originalElementsFromPoint = document.elementsFromPoint
    document.elementsFromPoint = vi.fn(() => [body])
    try {
      dispatchMouse(body, 'click', { x: 50, y: 60 })
      expect(store.getState().selectionActive).toBe(true)
    } finally {
      document.elementsFromPoint = originalElementsFromPoint
    }

    render(true)
    dispatchMouse(lock, 'click', { x: 250, y: 10 })
    expect(lock.getAttribute('aria-pressed')).toBe('false')
    expect(lock.querySelector('svg')!.innerHTML).toBe(openIcon)
    expect(container.querySelector('[data-resize-frame-for="A"]')).not.toBeNull()
    dispatchMouse(header, 'mousedown', { x: 50, y: 10 })
    dispatchMouse(window, 'mousemove', { x: 80, y: 10 })
    expect(useDragStore.getState().source?.origin.kind).toBe('canvas-node')
    dispatchMouse(window, 'mouseup', { x: 80, y: 10 })
  })

  it('keeps locked members out of a group drag and retains the group drag scope', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-locked-group')
    useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })
    const store = freshCanvasStore()
    addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 300, height: 200 })
    addNode(store, 'B', 'panel-B', { x: 400, y: 0 }, { width: 300, height: 200 })
    act(() => {
      store.getState().togglePin('B')
      store.getState().selectNodes(['A', 'B'], false)
      root.render(
        <CanvasStoreProvider store={store}>
          <CanvasNode nodeId="A" isFocused={false} dockStoreApi={tabsDockStore('panel-A')} renderPanel={() => <div />} />
        </CanvasStoreProvider>,
      )
    })
    dispatchMouse(container.querySelector('.dock-tab-bar')!, 'mousedown', { x: 50, y: 10 })
    dispatchMouse(window, 'mousemove', { x: 80, y: 10 })
    expect(useDragStore.getState().source?.origin).toMatchObject({ kind: 'canvas-node', nodeId: 'A', members: [] })
    dispatchMouse(window, 'mouseup', { x: 80, y: 10 })
  })

  it('clicking an already-focused node keeps it active (no blue-ring de-focus on the second click)', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-refocus')
    useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })

    const store = freshCanvasStore()
    addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 200, height: 150 })

    // First click already happened: the node is the sole, activated selection
    // (halo, keyboard focus, panel content holds DOM focus).
    act(() => store.getState().focusNode('A'))
    expect(store.getState().selectionActive).toBe(true)

    const dockA = tabsDockStore('panel-A')
    act(() => {
      root.render(
        <CanvasStoreProvider store={store}>
          <CanvasNode
            nodeId="A"
            isFocused={true}
            dockStoreApi={dockA}
            renderPanel={() => <div data-testid="content" />}
          />
        </CanvasStoreProvider>,
      )
    })

    // A second click inside the focused panel's content bubbles to the node's
    // onClick. It must NOT deactivate the selection — otherwise focus is derived
    // away (selectionActive=false), the panel loses mouse focus and renders the
    // blue selection ring instead of the active halo.
    const content = container.querySelector<HTMLElement>('[data-testid="content"]')
    if (!content) throw new Error('panel content not rendered')
    dispatchMouse(content, 'click', { x: 50, y: 80 })

    expect(store.getState().selection).toStrictEqual(['A'])
    expect(store.getState().selectionActive).toBe(true)
  })

  it('grabbing a single-selected node by its tab bar focuses it (no group takeover)', () => {
    const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-single')
    useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })

    const store = freshCanvasStore()
    addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 200, height: 150 })
    addNode(store, 'B', 'panel-B', { x: 400, y: 0 }, { width: 200, height: 150 })

    // Only A selected: the capture-phase focus SHOULD run (no group drag).
    act(() => store.getState().selectNodes(['A'], false))

    const dockA = tabsDockStore('panel-A')
    act(() => {
      root.render(
        <CanvasStoreProvider store={store}>
          <CanvasNode
            nodeId="A"
            isFocused={false}
            dockStoreApi={dockA}
            renderPanel={() => <div data-testid="content" />}
          />
        </CanvasStoreProvider>,
      )
    })

    const tabBar = container.querySelector<HTMLElement>('.dock-tab-bar')
    if (!tabBar) throw new Error('tab bar not rendered')

    // A plain press (no drag) focuses this node via the capture handler.
    dispatchMouse(tabBar, 'mousedown', { x: 50, y: 10 })

    expect(store.getState().selection).toStrictEqual(['A'])
    expect(store.getState().selectionActive).toBe(true)
    // B never moved.
    expect(store.getState().nodes['B'].origin).toStrictEqual({ x: 400, y: 0 })
  })
})


it('T-U-057 AUX-4.1.62 canvas frame alone tracks pending panels at minimum zoom and preserves selection styling', () => {
  const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-await')
  useAppStore.getState().addPanel(wsId, { id: 'panel-A', type: 'editor', title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })
  const store = freshCanvasStore()
  addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 200, height: 150 })
  act(() => { store.getState().setZoomAndOffset(0.3, { x: 0, y: 0 }); store.getState().selectNodes(['A'], false) })
  const dock = tabsDockStore('panel-A')
  act(() => root.render(<CanvasStoreProvider store={store}><CanvasNode nodeId="A" isFocused={false} dockStoreApi={dock} renderPanel={() => <div />} /></CanvasStoreProvider>))
  const frame = container.querySelector<HTMLElement>('[data-node-id="A"]')!
  const glowBefore = container.querySelector<HTMLElement>('[data-glow-for="A"]')?.style.boxShadow
  expect(glowBefore).toContain('var(--focus-blue)')
  const record = { id: 'pending', workspaceId: wsId, askerPanelId: 'panel-A', state: 'pending' } as Interrupt
  act(() => useInterruptStore.setState({ pending: [record] }))
  expect(frame.classList.contains('interrupt-await')).toBe(true)
  expect(frame.style.outline).toBe('')
  expect(container.querySelectorAll('.interrupt-await')).toHaveLength(1)
  expect(container.querySelector('[data-dock-stack-id]')?.classList.contains('interrupt-await')).toBe(false)
  expect(container.querySelector<HTMLElement>('[data-glow-for="A"]')?.style.boxShadow).toContain('var(--status-needs-input)')
  expect(container.querySelector<HTMLElement>('[data-glow-for="A"]')?.style.boxShadow).toContain('var(--focus-blue)')
  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
  expect(container.querySelector('.interrupt-await')).toBeNull()
})

it.each(['map', 'kanban'] as const)('%s changes do not glow, but a concurrent question does', type => {
  const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', `ws-changes-${type}`)
  useAppStore.getState().addPanel(wsId, { id: 'panel-A', type, title: 'A', isDirty: false, owner: null, creatorActorId: 'human:process' })
  const store = freshCanvasStore()
  addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 200, height: 150 })
  const dock = tabsDockStore('panel-A')
  act(() => root.render(<CanvasStoreProvider store={store}><CanvasNode nodeId="A" isFocused={false} dockStoreApi={dock} renderPanel={() => <div />} /></CanvasStoreProvider>))
  const arrival = { id: 'changes', workspaceId: wsId, surfaceId: 'panel-A', state: 'pending', reason: 'inform', payload: { message: 'Changes ready', handoffCursor: 'cursor-1' } } as Interrupt
  const question = { id: 'question', workspaceId: wsId, surfaceId: 'panel-A', state: 'pending', reason: 'disambiguate-input', payload: { questions: [{ text: 'Which source?' }] } } as Interrupt
  const glow = () => container.querySelector<HTMLElement>('[data-glow-for="A"]')?.style.boxShadow ?? ''
  act(() => useInterruptStore.setState({ pending: [arrival] }))
  expect(container.querySelector('.interrupt-await')).toBeNull()
  expect(glow()).not.toContain('var(--status-needs-input)')
  act(() => useInterruptStore.setState({ pending: [arrival, question] }))
  expect(container.querySelector('.interrupt-await')).not.toBeNull()
  expect(glow()).toContain('var(--status-needs-input)')
  act(() => useInterruptStore.setState({ pending: [arrival], resolvedIds: [question.id] }))
  expect(container.querySelector('.interrupt-await')).toBeNull()
  expect(glow()).not.toContain('var(--status-needs-input)')
})

it('keeps one outer attention outline when a canvas node contains split tab stacks', () => {
  const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-await-split')
  for (const panelId of ['panel-A', 'panel-B']) {
    useAppStore.getState().addPanel(wsId, { id: panelId, type: 'editor', title: panelId, isDirty: false, owner: null, creatorActorId: 'human:process' })
  }
  const store = freshCanvasStore()
  addNode(store, 'A', 'panel-A', { x: 0, y: 0 }, { width: 400, height: 200 })
  const zones: WindowDockState = {
    ...createDefaultDockState(),
    center: {
      position: 'center', visible: true, size: 0,
      layout: {
        type: 'split', id: 'split', direction: 'horizontal', ratios: [0.5, 0.5],
        children: [
          { type: 'tabs', id: 'stack-A', panelIds: ['panel-A'], activeIndex: 0 },
          { type: 'tabs', id: 'stack-B', panelIds: ['panel-B'], activeIndex: 0 },
        ],
      },
    },
  }
  const dock = createDockStore({ zones })
  act(() => root.render(<CanvasStoreProvider store={store}><CanvasNode nodeId="A" isFocused={false} dockStoreApi={dock} renderPanel={() => <div />} /></CanvasStoreProvider>))

  const record = { id: 'pending-split', workspaceId: wsId, askerPanelId: 'panel-B', state: 'pending' } as Interrupt
  act(() => useInterruptStore.setState({ pending: [record] }))
  expect(container.querySelectorAll('[data-dock-stack-id]')).toHaveLength(2)
  expect(container.querySelectorAll('.interrupt-await')).toHaveLength(1)
  expect(container.querySelector('[data-node-id="A"]')?.classList.contains('interrupt-await')).toBe(true)
  for (const stack of container.querySelectorAll<HTMLElement>('[data-dock-stack-id]')) {
    expect(stack.classList.contains('interrupt-await')).toBe(false)
    expect(stack.style.outline).toBe('')
  }

  act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
  expect(container.querySelector('.interrupt-await')).toBeNull()
})

it('T-I-070: claimed Browser panel offers Force Release in the canvas context menu', async () => {
  const wsId = useAppStore.getState().addWorkspace('WS', '/tmp/ws', 'ws-browser-release')
  useAppStore.getState().addPanel(wsId, { id: 'browser-1', type: 'browser', title: 'Browser', isDirty: false, owner: 'agent:worker', creatorActorId: 'human:process' })
  const store = freshCanvasStore()
  addNode(store, 'A', 'browser-1', { x: 0, y: 0 }, { width: 500, height: 400 })
  const zones = createDefaultDockState()
  zones.center = { position: 'center', visible: true, size: 0, layout: { type: 'split', id: 'browser-split', direction: 'horizontal', ratios: [1], children: [{ type: 'tabs', id: 'browser-tabs', panelIds: ['browser-1'], activeIndex: 0 }] } }
  const dock = createDockStore({ zones })
  const originalMenu = window.electronAPI.showContextMenu
  const originalRelease = window.electronAPI.actorForceReleasePanel
  const menu = vi.fn(async () => 'force-release')
  const release = vi.fn(async () => ({ ok: true }))
  window.electronAPI.showContextMenu = menu
  window.electronAPI.actorForceReleasePanel = release
  try {
    act(() => root.render(<CanvasStoreProvider store={store}><CanvasNode nodeId="A" isFocused dockStoreApi={dock} renderPanel={() => <div />} /></CanvasStoreProvider>))
    const strip = container.querySelector<HTMLElement>('[data-node-grab-strip]')!
    expect(strip).not.toBeNull()
    await act(async () => strip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
    expect(menu).toHaveBeenCalledWith(expect.arrayContaining([{ id: 'force-release', label: 'Force Release Claim' }]))
    expect(release).toHaveBeenCalledExactlyOnceWith(wsId, 'browser-1')
  } finally { window.electronAPI.showContextMenu = originalMenu; window.electronAPI.actorForceReleasePanel = originalRelease }
})
