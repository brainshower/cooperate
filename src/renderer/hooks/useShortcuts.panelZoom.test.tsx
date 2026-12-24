// Panel zoom — keyboard and menu routing
// Test Plans: hotkey-review §4.1.9, settings-reorg §4.7.2
// NO-TRACE: The same focus cases run through keyboard and menu entry points.
// =============================================================================
// useShortcuts — where Cmd + / − / 0 and the View menu's zoom items land.
//
// The canvas keeps its own zoom, a browser zooms its page, and any other panel
// in a tab or split zooms its own contents. The keyboard and the native menu
// both reach runAction, so each focus case is run from both and must agree.
// =============================================================================

import { afterEach, beforeEach, describe, expect, vi, test } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    release: vi.fn(), setPendingTransfer: vi.fn(), setPendingRestore: vi.fn(), dispose: vi.fn(),
    disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false),
  },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import type { PanelType, WorkspaceState } from '../../shared/types'
import { useShortcuts } from './useShortcuts'
import { useAppStore } from '../stores/appStore'
import { createCleanDockSnapshot } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { getOrCreateWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import { registerBrowserZoom, type BrowserZoomAction } from '../lib/browserZoom'
import { useSettingsStore } from '../stores/settingsStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type ZoomAction = 'zoomIn' | 'zoomOut' | 'zoomReset'
type Origin = 'keyboard' | 'menu'

const KEYS: Record<ZoomAction, { key: string; code: string }> = {
  zoomIn: { key: '=', code: 'Equal' },
  zoomOut: { key: '-', code: 'Minus' },
  zoomReset: { key: '0', code: 'Digit0' },
}

let menuListener: ((action: string) => void) | null = null
let container: HTMLDivElement
let root: Root
let previousUrl: string
let n = 0
const canvasIds: string[] = []

function Harness() {
  useShortcuts()
  return null
}

const panel = (id: string, type: PanelType, zoom?: number) => ({ id, type, title: id, isDirty: false, zoom })

/** A canvas workspace (canvas tab + a window on it + a browser and an editor in tabs) beside a
 *  tabs-only workspace holding a tab and a split. Returns the ids the cases point focus at. */
function setup(selected: 'canvas' | 'tabs') {
  n += 1
  const canvasWs = `ws-canvas-${n}`
  const tabsWs = `ws-tabs-${n}`
  const canvas = `canvas-${n}`
  canvasIds.push(canvas)
  const kinds: PanelType[] = ['cateAgent', 'document', 'kanban', 'map', 'editor', 'terminal']
  const tabPanels = Object.fromEntries(kinds.map(kind => [`${kind}-${n}`, panel(`${kind}-${n}`, kind)]))
  useAppStore.setState({
    workspaces: [
      {
        id: canvasWs, name: canvasWs, color: '', rootPath: `/tmp/${canvasWs}`,
        panels: {
          [canvas]: panel(canvas, 'canvas'),
          [`node-${n}`]: panel(`node-${n}`, 'editor'),
          [`browser-${n}`]: panel(`browser-${n}`, 'browser'),
          [`canvas-browser-${n}`]: panel(`canvas-browser-${n}`, 'browser'),
          [`dock-editor-${n}`]: panel(`dock-editor-${n}`, 'editor'),
        },
      },
      {
        id: tabsWs, name: tabsWs, color: '', rootPath: `/tmp/${tabsWs}`,
        panels: { ...tabPanels, [`split-${n}`]: panel(`split-${n}`, 'terminal') },
      },
    ] as unknown as WorkspaceState[],
    selectedWorkspaceId: selected === 'canvas' ? canvasWs : tabsWs,
  })
  for (const ws of [canvasWs, tabsWs]) {
    getOrCreateWorkspaceDockStore(ws).getState().restoreSnapshot(createCleanDockSnapshot())
  }
  const canvasDock = getOrCreateWorkspaceDockStore(canvasWs).getState()
  canvasDock.dockPanel(canvas, 'center')
  canvasDock.dockPanel(`browser-${n}`, 'right')
  canvasDock.dockPanel(`dock-editor-${n}`, 'right')
  const tabsDock = getOrCreateWorkspaceDockStore(tabsWs)
  for (const kind of kinds) tabsDock.getState().dockPanel(`${kind}-${n}`, 'center')
  const stack = tabsDock.getState().getPanelLocation(`terminal-${n}`)
  if (stack?.type !== 'dock') throw new Error('terminal tab was not docked')
  tabsDock.getState().dockPanel(`split-${n}`, 'center', { type: 'split', stackId: stack.stackId, edge: 'right' })
  const canvasStore = getOrCreateCanvasStoreForPanel(canvas)
  canvasStore.getState().addNode(`node-${n}`, 'editor', { x: 0, y: 0 })
  canvasStore.getState().addNode(`canvas-browser-${n}`, 'browser', { x: 400, y: 0 })
  return { canvasWs, tabsWs, canvas, canvasStore, n }
}

function fire(action: ZoomAction, origin: Origin) {
  act(() => {
    if (origin === 'menu') {
      menuListener?.(action)
      return
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, metaKey: true, ...KEYS[action] }))
  })
}

const zoomOf = (workspaceId: string, panelId: string) =>
  useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels[panelId]?.zoom

beforeEach(() => {
  previousUrl = window.location.href
  window.history.replaceState({}, '', '?platform=darwin')
  useSettingsStore.setState({ customShortcuts: {} })
  menuListener = null
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: (listener: (action: string) => void) => {
      menuListener = listener
      return () => { menuListener = null }
    },
    onMenuLoadLayout: () => () => {},
    uiBreakpoint: vi.fn(),
    settingsSet: async () => {},
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  setActivePanel(null)
  for (const id of canvasIds.splice(0)) releaseCanvasStoreForPanel(id)
  window.history.replaceState({}, '', previousUrl)
})

/** Every focus case, run from one origin. The keyboard and the View menu must route alike. */
function routingCases(id: string, origin: Origin) {
  test(`${id} canvas focus zooms the canvas and leaves every panel's zoom alone`, () => {
    const t = setup('canvas')
    setActivePanel(t.canvas)
    const animate = vi.fn<(zoom: number) => void>()
    t.canvasStore.setState({ animateZoomTo: animate })
    fire('zoomIn', origin)
    fire('zoomOut', origin)
    fire('zoomReset', origin)
    expect(animate.mock.calls.map(([zoom]) => Math.round(zoom * 10) / 10)).toEqual([1.1, 0.9, 1])
    expect(zoomOf(t.canvasWs, t.canvas)).toBeUndefined()
  })

  test(`${id} a window focused on the canvas zooms the canvas, never a tab zoom on its panel`, () => {
    const t = setup('canvas')
    setActivePanel(`node-${t.n}`)
    const animate = vi.fn()
    t.canvasStore.setState({ animateZoomTo: animate })
    fire('zoomIn', origin)
    expect(animate).toHaveBeenCalledWith(expect.closeTo(1.1, 5))
    expect(zoomOf(t.canvasWs, `node-${t.n}`)).toBeUndefined()
  })

  test(`${id} a browser in a tab zooms its page, not the panel or the canvas`, () => {
    const t = setup('canvas')
    const page = vi.fn<(action: BrowserZoomAction) => void>()
    const unregister = registerBrowserZoom(`browser-${t.n}`, page)
    const animate = vi.fn()
    t.canvasStore.setState({ animateZoomTo: animate })
    try {
      setActivePanel(`browser-${t.n}`)
      fire('zoomIn', origin)
      fire('zoomOut', origin)
      fire('zoomReset', origin)
      expect(page.mock.calls.map(([action]) => action)).toEqual(['zoomIn', 'zoomOut', 'zoomReset'])
      expect(zoomOf(t.canvasWs, `browser-${t.n}`)).toBeUndefined()
      expect(animate).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  test(`${id} a browser on the canvas zooms its page, not the canvas`, () => {
    const t = setup('canvas')
    const page = vi.fn<(action: BrowserZoomAction) => void>()
    const unregister = registerBrowserZoom(`canvas-browser-${t.n}`, page)
    const animate = vi.fn()
    t.canvasStore.setState({ animateZoomTo: animate })
    try {
      setActivePanel(`canvas-browser-${t.n}`)
      fire('zoomIn', origin)
      fire('zoomReset', origin)
      expect(page.mock.calls.map(([action]) => action)).toEqual(['zoomIn', 'zoomReset'])
      expect(zoomOf(t.canvasWs, `canvas-browser-${t.n}`)).toBeUndefined()
      expect(animate).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  test(`${id} an editor tab beside a canvas zooms that tab and not the canvas`, () => {
    const t = setup('canvas')
    const animate = vi.fn()
    t.canvasStore.setState({ animateZoomTo: animate })
    setActivePanel(`dock-editor-${t.n}`)
    fire('zoomIn', origin)
    expect(zoomOf(t.canvasWs, `dock-editor-${t.n}`)).toBe(1.1)
    expect(animate).not.toHaveBeenCalled()
  })

  test.each(['cateAgent', 'document', 'kanban', 'map', 'editor', 'terminal'] as const)(
    `${id} a %s in a tab zooms that panel in 10%% steps and resets to 100%%`,
    kind => {
      const t = setup('tabs')
      const target = `${kind}-${t.n}`
      setActivePanel(target)
      fire('zoomIn', origin)
      fire('zoomIn', origin)
      expect(zoomOf(t.tabsWs, target)).toBe(1.2)
      fire('zoomOut', origin)
      expect(zoomOf(t.tabsWs, target)).toBe(1.1)
      fire('zoomReset', origin)
      expect(zoomOf(t.tabsWs, target)).toBeUndefined()
      const others = Object.keys(useAppStore.getState().workspaces[1].panels).filter(p => p !== target)
      for (const other of others) expect(zoomOf(t.tabsWs, other)).toBeUndefined()
    },
  )

  test(`${id} a terminal in a split zooms only that split`, () => {
    const t = setup('tabs')
    setActivePanel(`split-${t.n}`)
    fire('zoomIn', origin)
    expect(zoomOf(t.tabsWs, `split-${t.n}`)).toBe(1.1)
    expect(zoomOf(t.tabsWs, `terminal-${t.n}`)).toBeUndefined()
  })

  test(`${id} zoom stays within 50-200%`, () => {
    const t = setup('tabs')
    const target = `document-${t.n}`
    setActivePanel(target)
    for (let i = 0; i < 15; i++) fire('zoomIn', origin)
    expect(zoomOf(t.tabsWs, target)).toBe(2)
    for (let i = 0; i < 20; i++) fire('zoomOut', origin)
    expect(zoomOf(t.tabsWs, target)).toBe(0.5)
  })

  test(`${id} focus in the Navigator with no canvas zooms the active tab`, () => {
    const t = setup('tabs')
    setActivePanel(`cateAgent-${t.n}`)
    const nav = document.createElement('button')
    nav.setAttribute('data-nav-row', '')
    document.body.appendChild(nav)
    try {
      nav.focus()
      expect(document.activeElement).toBe(nav)
      fire('zoomIn', origin)
      expect(zoomOf(t.tabsWs, `cateAgent-${t.n}`)).toBe(1.1)
    } finally {
      nav.remove()
    }
  })
}

describe('panel zoom from the keyboard', () => routingCases('phase17 T-I-160', 'keyboard'))
describe('panel zoom from the View menu', () => routingCases('phase17 T-I-161', 'menu'))

// Requirement: REQ-009 AC3. Ctrl+= shall zoom the canvas while Ctrl+Shift+= changes only interface size.
test('T-I-27A.9.01 Linux keeps the two zoom targets separate', async () => {
  window.history.replaceState({}, '', '?platform=linux')
  const previous = useSettingsStore.getState()
  useSettingsStore.setState({ uiScale: 1 })
  const t = setup('canvas')
  setActivePanel(t.canvas)
  const plus = (shiftKey: boolean) => act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', {
      key: shiftKey ? '+' : '=', code: 'Equal', ctrlKey: true, shiftKey, bubbles: true, cancelable: true,
    }))
  })
  try {
    plus(false)
    await vi.waitFor(() => expect(t.canvasStore.getState().zoomLevel).toBeCloseTo(1.1, 4))
    expect(useSettingsStore.getState().uiScale).toBe(1)
    plus(true)
    expect(useSettingsStore.getState().uiScale).toBe(1.1)
    expect(t.canvasStore.getState().zoomLevel).toBeCloseTo(1.1, 4)
  } finally {
    t.canvasStore.getState().cancelZoomAnimation()
    useSettingsStore.setState(previous, true)
  }
})
