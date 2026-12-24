// Phase 13 REQ-018 / REQ-020 — the switcher state machine, over fake seams
// and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { CanvasNodeState, DockLayoutNode, PanelState } from '../../../shared/types'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { useAppStore } from '../../stores/appStore'
import { setActivePanel } from '../../lib/activePanel'
import { handleSwitcherKeyUp } from './useSwitcherKeys'
import { setShortcut } from '../../stores/shortcutStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { storedShortcut } from '../../../shared/types'
import { runAction } from '../../lib/runAction'
import type { CommitEnv } from './commit'
import {
  defaultSwitcherEnv, SWITCHER_SHOW_DELAY_MS, cancelSwitcher, commitSwitcher, holdReleased, initialHighlight, moveHighlight, openSwitcher,
  resetSwitcherForTest, setSwitcherEnvForTest, useSwitcherStore,
} from './switcherStore'

const panel = (id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState => ({ id, type, title: id, isDirty: false, ...extra }) as PanelState
const stack = (id: string, panelIds: string[]): DockLayoutNode => ({ type: 'tabs', id, panelIds, activeIndex: 0 })
const node = (id: string, zOrder: number): CanvasNodeState => ({ id, origin: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zOrder, creationIndex: zOrder, dockLayout: null }) as unknown as CanvasNodeState

interface Fixture {
  mru: string[]
  currentKey: string | null
  modal: boolean
  committed: SwitcherItem[]
  calls: string[]
  pruned: string[][]
  hold: { command: boolean; control: boolean; option: boolean }
  layouts: Record<string, DockLayoutNode>
  nodes: Record<string, CanvasNodeState>
  panels: Record<string, PanelState>
}

let f: Fixture
let restore: () => void

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  // Three windows: n1 (z 3) with tabs a, b; n2 (z 2) with c; n3 (z 1) with d, e, f, g.
  return {
    mru: [],
    currentKey: null,
    modal: false,
    committed: [],
    calls: [],
    pruned: [],
    hold: { command: false, control: true, option: false },
    layouts: { n1: stack('s1', ['a', 'b']), n2: stack('s2', ['c']), n3: stack('s3', ['d', 'e', 'f', 'g']) },
    nodes: { n1: node('n1', 3), n2: node('n2', 2), n3: node('n3', 1) },
    panels: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => [id, panel(id, 'editor')])),
    ...overrides,
  }
}

function install(fx: Fixture): void {
  f = fx
  restore = setSwitcherEnvForTest({
    canvasPanelId: () => 'canvas-1',
    canvasInput: () => ({
      nodes: f.nodes,
      liveLayout: (id) => f.layouts[id] ?? null,
      panels: f.panels,
      mru: f.mru,
      containerSize: { width: 1200, height: 760 },
      pruneTo: (keys) => { f.pruned.push(keys) },
    }),
    currentItemKey: () => f.currentKey,
    holdModifiers: () => f.hold,
    modalOpen: () => f.modal,
    commitEnv: (): CommitEnv => ({
      canvas: {
        setNodeDockLayout: () => {},
      focusNode: (id) => f.calls.push(`focusNode:${id}`),
        touchItem: (key) => { f.calls.push(`touch:${key}`); f.mru = [key, ...f.mru.filter((k) => k !== key)] },
        zoomToSelection: () => f.calls.push('zoom'),
      },
      dockStoreFor: () => ({ getState: () => ({ zones: { center: { layout: null } }, setActiveTab: (stackId: string, index: number) => f.calls.push(`tab:${stackId}:${index}`) }) as never }),
      setActivePanel: (id) => { f.calls.push(`active:${id}`); f.currentKey = `p:${id}` },
    }),
  })
}

const keys = () => useSwitcherStore.getState().items.map((item) => item.key)
const highlighted = () => keys()[useSwitcherStore.getState().highlight]

beforeEach(() => { vi.useFakeTimers(); install(fixture()) })
afterEach(() => { resetSwitcherForTest(); restore(); vi.useRealTimers() })

describe('opening', () => {
  it('T-U-060 opening highlights index 1 when index 0 is current, and index 0 when the active panel is not on this canvas', () => {
    f.mru = ['p:c', 'p:a']
    f.currentKey = 'p:c'
    expect(openSwitcher('next')).toBe('opened')
    expect(keys()).toEqual(['p:c', 'p:a', 'p:b', 'p:d', 'p:e', 'p:f', 'p:g'])
    expect(useSwitcherStore.getState().highlight).toBe(1)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    expect(f.pruned).toEqual([keys()])
    cancelSwitcher()

    f.currentKey = null
    expect(openSwitcher('next')).toBe('opened')
    expect(useSwitcherStore.getState().highlight).toBe(0)
    expect(initialHighlight(useSwitcherStore.getState().items, f.mru, 'p:elsewhere', 'next')).toBe(0)
  })

  it('T-U-061 focusPrevious opens on the last visited item; one Shift+Tab moves to the second visited; wrapping past the first reaches the last unvisited; only the current visited → the last item', () => {
    // 3 visited (c, a, b), 4 unvisited (d, e, f, g)
    f.mru = ['p:c', 'p:a', 'p:b']
    f.currentKey = 'p:c'
    expect(openSwitcher('previous')).toBe('opened')
    expect(keys()).toEqual(['p:c', 'p:a', 'p:b', 'p:d', 'p:e', 'p:f', 'p:g'])
    expect(highlighted()).toBe('p:b')
    moveHighlight(-1)
    expect(highlighted()).toBe('p:a')
    moveHighlight(-1)
    expect(highlighted()).toBe('p:c')
    moveHighlight(-1)
    expect(highlighted()).toBe('p:g')
    cancelSwitcher()

    f.mru = ['p:c']
    expect(openSwitcher('previous')).toBe('opened')
    expect(highlighted()).toBe('p:g')
    cancelSwitcher()

    f.mru = []
    expect(openSwitcher('previous')).toBe('opened')
    expect(highlighted()).toBe('p:g')
  })

  it('T-U-062 Tab, Shift+Tab, Up and Down move and wrap at both ends; each auto-repeat moves once; focusNext while open acts as Tab', () => {
    f.mru = ['p:a']
    f.currentKey = 'p:a'
    openSwitcher('next')
    expect(useSwitcherStore.getState().highlight).toBe(1)
    for (let i = 0; i < 5; i += 1) moveHighlight(1)
    expect(useSwitcherStore.getState().highlight).toBe(6)
    moveHighlight(1)
    expect(useSwitcherStore.getState().highlight).toBe(0)
    moveHighlight(-1)
    expect(useSwitcherStore.getState().highlight).toBe(6)
    moveHighlight(-1)
    expect(useSwitcherStore.getState().highlight).toBe(5)
    expect(openSwitcher('next')).toBe('stepped')
    expect(useSwitcherStore.getState().highlight).toBe(6)
    expect(openSwitcher('previous')).toBe('stepped')
    expect(useSwitcherStore.getState().highlight).toBe(5)
    expect(openSwitcher('previous')).toBe('stepped')
    expect(useSwitcherStore.getState().highlight).toBe(4)
  })

  it('T-U-063 overlayShown turns true only at 150 ms', () => {
    openSwitcher('next')
    expect(SWITCHER_SHOW_DELAY_MS).toBe(150)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    vi.advanceTimersByTime(149)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    vi.advanceTimersByTime(1)
    expect(useSwitcherStore.getState().overlayShown).toBe(true)
    expect(useSwitcherStore.getState().open).toBe(true)
  })

  it('T-U-064 releasing before 150 ms commits to the highlight with the overlay never shown; two taps return to the first item', () => {
    f.mru = ['p:b', 'p:a']
    f.currentKey = 'p:b'
    openSwitcher('next')
    expect(highlighted()).toBe('p:a')
    vi.advanceTimersByTime(40)
    commitSwitcher()
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    vi.advanceTimersByTime(200)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    expect(f.calls).toContain('focusNode:n1')
    expect(f.calls).toContain('active:a')
    expect(f.mru[0]).toBe('p:a')
    // Second tap flips back to b.
    f.calls = []
    openSwitcher('next')
    expect(highlighted()).toBe('p:b')
    vi.advanceTimersByTime(40)
    commitSwitcher()
    expect(f.calls).toContain('active:b')
    expect(f.mru.slice(0, 2)).toEqual(['p:b', 'p:a'])
  })

  it('T-U-065 Escape and a window blur cancel: nothing changes', () => {
    f.mru = ['p:b', 'p:a']
    f.currentKey = 'p:b'
    openSwitcher('next')
    vi.advanceTimersByTime(200)
    moveHighlight(1)
    cancelSwitcher()
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    expect(f.calls).toEqual([])
    expect(f.mru).toEqual(['p:b', 'p:a'])
    expect(f.currentKey).toBe('p:b')
    // Cancelling when closed is a no-op.
    cancelSwitcher()
    expect(f.calls).toEqual([])
  })

  it('T-U-066 with focusNext rebound to Option+Tab, Option is the hold modifier: a Control release does not commit, an Option release does', () => {
    f.hold = { command: false, control: false, option: true }
    openSwitcher('next')
    expect(useSwitcherStore.getState().holdModifiers).toEqual({ command: false, control: false, option: true })
    expect(holdReleased({ meta: false, control: false, alt: true })).toBe(false)
    expect(holdReleased({ meta: true, control: true, alt: true })).toBe(false)
    expect(holdReleased({ meta: false, control: false, alt: false })).toBe(true)
    // The default hold (Control): releasing Shift mid-gesture is not a commit.
    const control = { command: false, control: true, option: false }
    expect(holdReleased({ meta: false, control: true, alt: false }, control)).toBe(false)
    expect(holdReleased({ meta: false, control: false, alt: false }, control)).toBe(true)
  })
})

describe('small canvases, menu and palette (REQ-020)', () => {
  it('T-U-072 with no items, opening is a no-op: no state, no overlay', () => {
    install(fixture({ nodes: {}, layouts: {} }))
    expect(openSwitcher('next')).toBe('ignored')
    expect(useSwitcherStore.getState().open).toBe(false)
    vi.advanceTimersByTime(300)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    expect(f.calls).toEqual([])
    // A modal owns the keyboard (REQ-018.1).
    install(fixture({ modal: true }))
    expect(openSwitcher('next')).toBe('ignored')
    expect(useSwitcherStore.getState().open).toBe(false)
  })

  it('T-U-073 with one item there is no overlay; the window is activated and the camera targets its framing', () => {
    install(fixture({ nodes: { n2: node('n2', 2) }, layouts: { n2: stack('s2', ['c']) } }))
    expect(openSwitcher('next')).toBe('committed')
    expect(useSwitcherStore.getState().open).toBe(false)
    vi.advanceTimersByTime(300)
    expect(useSwitcherStore.getState().overlayShown).toBe(false)
    expect(f.calls).toEqual(['focusNode:n2', 'tab:s2:0', 'active:c', 'touch:p:c', 'zoom'])
  })
})

test('T-U-060 released canvas uses the selected window MRU item as current; empty and multiple selection do not', () => {
  const canvas = getOrCreateCanvasStoreForPanel('released-canvas')
  useAppStore.setState({ workspaces: [{ id: 'released-ws', panels: {
    'released-canvas': panel('released-canvas', 'canvas'), a: panel('a', 'editor'), b: panel('b', 'editor'),
  } }] as never })
  canvas.setState({ nodes: { n1: { ...node('n1', 2), dockLayout: stack('s1', ['a']) }, n2: { ...node('n2', 1), dockLayout: stack('s2', ['b']) } }, mru: ['p:a', 'p:b'], selection: ['n1'], selectionActive: false })
  setActivePanel('released-canvas')
  const current = defaultSwitcherEnv.currentItemKey('released-canvas')
  expect(current).toBe('p:a')
  expect(initialHighlight([{ key: 'p:a' }, { key: 'p:b' }] as SwitcherItem[], ['p:a', 'p:b'], current, 'next')).toBe(1)
  canvas.setState({ selection: [] })
  expect(defaultSwitcherEnv.currentItemKey('released-canvas')).toBeNull()
  canvas.setState({ selection: ['n1', 'n2'] })
  expect(defaultSwitcherEnv.currentItemKey('released-canvas')).toBeNull()
  setActivePanel(null)
  releaseCanvasStoreForPanel('released-canvas')
})

test('T-U-066 a real Option+Tab override controls the default environment hold/release behavior', async () => {
  restore()
  restore = setSwitcherEnvForTest(defaultSwitcherEnv)
  const canvas = getOrCreateCanvasStoreForPanel('option-canvas')
  useAppStore.setState({ selectedWorkspaceId: 'option-ws', workspaces: [{ id: 'option-ws', panels: {
    'option-canvas': panel('option-canvas', 'canvas'), oa: panel('oa', 'editor'), ob: panel('ob', 'editor'),
  } }] as never })
  canvas.setState({ nodes: { n1: { ...node('n1', 2), dockLayout: stack('s1', ['oa']) }, n2: { ...node('n2', 1), dockLayout: stack('s2', ['ob']) } }, mru: ['p:oa', 'p:ob'], selection: ['n1'], selectionActive: true })
  setActivePanel('oa')
  const previous = useSettingsStore.getState().customShortcuts
  try {
    setShortcut('focusNext', storedShortcut('\t', { option: true }))
    await runAction('focusNext')
    expect(useSwitcherStore.getState().open).toBe(true)
    expect(useSwitcherStore.getState().holdModifiers).toEqual({ command: false, control: false, option: true })
    handleSwitcherKeyUp({ meta: false, control: false, alt: true })
    expect(useSwitcherStore.getState().open).toBe(true)
    handleSwitcherKeyUp({ meta: false, control: false, alt: false })
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(canvas.getState().mru[0]).toBe('p:ob')
  } finally {
    useSettingsStore.setState({ customShortcuts: previous })
    setActivePanel(null); releaseCanvasStoreForPanel('option-canvas')
  }
})

test('T-U-068 overlay is closed before focusNode starts the commit', () => {
  f.currentKey = 'p:a'; f.mru = ['p:a', 'p:c']
  const observed: boolean[] = []
  const undo = setSwitcherEnvForTest({ commitEnv: () => ({
    canvas: { focusNode: () => { observed.push(useSwitcherStore.getState().open) }, setNodeDockLayout: () => {}, touchItem: () => {}, zoomToSelection: () => {} },
    dockStoreFor: () => undefined,
    setActivePanel: () => {},
  }) })
  try {
    openSwitcher('next'); vi.advanceTimersByTime(150)
    expect(useSwitcherStore.getState().overlayShown).toBe(true)
    commitSwitcher()
    expect(observed).toEqual([false])
  } finally { undo() }
})
