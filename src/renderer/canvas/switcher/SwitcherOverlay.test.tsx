// Phase 13 REQ-021 – REQ-023 — the overlay over a seeded store (structure and
// behaviour only; glass, scrim and colour values are design-spec-verify's).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../../hooks/useAgentPanelInfo', () => ({ useAgentInfoByPanel: () => ({}) }))
vi.mock('../worktree/useWorktreeMembership', () => ({ useWorktreeMembership: () => ({ groups: [] }) }))

import type { PanelState } from '../../../shared/types'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { SwitcherOverlay } from './SwitcherOverlay'
import { useSwitcherKeys } from './useSwitcherKeys'
import { resetSwitcherForTest, setSwitcherEnvForTest, useSwitcherStore } from './switcherStore'
import { PALETTE_SELECTED_ROW_CLASS } from '../../ui/CommandPalette'
import { SELECTION_RING } from '../useCanvasNodeStyle'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { createCanvasStore } from '../../stores/canvasStore'
import { useAppStore } from '../../stores/appStore'
import { getActivePanelId, setActivePanel } from '../../lib/activePanel'
import { useSettingsStore } from '../../stores/settingsStore'

const CANVAS = 'canvas-1'
let host: HTMLDivElement
let root: Root
let store: ReturnType<typeof createCanvasStore>
let committed: Array<{ panelId: string; nodeId: string }>
let activated: string[]
let restore: () => void
let focusAndCenter: ReturnType<typeof vi.fn>
let items: SwitcherItem[]
let nodeIds: string[]

const panel = (id: string, type: PanelState['type']): PanelState => ({ id, type, title: `Panel ${id}`, isDirty: false }) as PanelState

function Harness(): JSX.Element {
  useSwitcherKeys()
  return <SwitcherOverlay canvasPanelId={CANVAS} />
}

/** `count` items: window n0 holds two tabs (p0, p1); every other window one tab. */
function seed(count: number): void {
  const panels: Record<string, PanelState> = {}
  nodeIds = []
  items = []
  for (let i = 0; i < count; i += 1) panels[`p${i}`] = panel(`p${i}`, i % 3 === 0 ? 'editor' : i % 3 === 1 ? 'terminal' : 'browser')
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'P', color: '', rootPath: '/tmp/p', panels } as never] } as never)
  store = createCanvasStore()
  store.setState({ containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } })
  const n0 = store.getState().addNode('p0', 'editor', { x: 0, y: 0 }, { width: 100, height: 100 })
  nodeIds.push(n0)
  items.push({ key: 'p:p0', kind: 'panel', panelId: 'p0', nodeId: n0, stackId: 's0', indexInStack: 0 })
  if (count > 1) items.push({ key: 'p:p1', kind: 'panel', panelId: 'p1', nodeId: n0, stackId: 's0', indexInStack: 1 })
  for (let i = 2; i < count; i += 1) {
    const n = store.getState().addNode(`p${i}`, 'editor', { x: 300 * i, y: 200 * (i % 4) }, { width: 100, height: 100 })
    nodeIds.push(n)
    items.push({ key: `p:p${i}`, kind: 'panel', panelId: `p${i}`, nodeId: n, stackId: `s${i}`, indexInStack: 0 })
  }
  focusAndCenter = vi.fn()
  store.getState().focusAndCenter = focusAndCenter as never
}

function open(highlight = 1, scale = 1, overlayShown = true): void {
  act(() => {
    useSwitcherStore.setState({
      open: true, canvasPanelId: CANVAS, items, highlight, holdModifiers: { command: false, control: true, option: false },
      overlayShown, scale, canvasSize: { width: 1200 * scale, height: 760 * scale }, pointerArmed: false,
    })
  })
}

function mount(): void {
  act(() => {
    root.render(
      <div data-canvas-area onPointerDown={() => setActivePanel(CANVAS)} style={{ position: 'relative', width: 1200, height: 760 }}>
        <CanvasStoreProvider store={store}><Harness /></CanvasStoreProvider>
      </div>,
    )
  })
}

const overlay = () => host.querySelector<HTMLElement>('[data-testid="window-switcher"]')
const rows = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'))
const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit & { key: string }) => act(() => { document.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })) })

beforeEach(() => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { onMenuTriggerAction: () => () => {}, onMenuLoadLayout: () => () => {}, canvasSwitcherState: vi.fn() }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  useSettingsStore.setState({ customShortcuts: {} })
  committed = []
  activated = []
  restore = setSwitcherEnvForTest({
    commitEnv: () => ({
      canvas: { setNodeDockLayout: () => {}, focusNode: (id) => activated.push(id), touchItem: () => {}, zoomToSelection: () => {} },
      dockStoreFor: () => undefined,
      browserController: () => null,
      writeActiveTab: () => {},
      setActivePanel: (panelId) => committed.push({ panelId, nodeId: items.find((i) => i.panelId === panelId)!.nodeId }),
    }),
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetSwitcherForTest()
  restore()
})

describe('SwitcherOverlay', () => {
  it('T-I-005 mounted inside [data-canvas-area] (not a portal), with the occluder attribute; nothing mounted before overlayShown', () => {
    seed(3)
    mount()
    open(1, 1, false)
    expect(overlay()).toBeNull()
    act(() => useSwitcherStore.setState({ overlayShown: true }))
    const el = overlay()!
    expect(el).not.toBeNull()
    expect(el.closest('[data-canvas-area]')).not.toBeNull()
    expect(el.parentElement).not.toBe(document.body)
    expect(el.hasAttribute('data-browser-occluder')).toBe(true)
    // CanvasPanel mounts it as the last child of its canvas area, not in a portal.
    const source = readFileSync(path.resolve(__dirname, '../../panels/CanvasPanel.tsx'), 'utf8')
    const area = source.indexOf('data-canvas-area')
    const mountAt = source.indexOf('<SwitcherOverlay canvasPanelId={panelId} />')
    expect(area).toBeGreaterThan(-1)
    expect(mountAt).toBeGreaterThan(area)
    expect(source.slice(mountAt)).not.toMatch(/createPortal/)
    // Another canvas's overlay does not render here.
    act(() => useSwitcherStore.setState({ canvasPanelId: 'other' }))
    expect(overlay()).toBeNull()
  })

  it('T-I-002 a pointer move over row 5 highlights it; a resting pointer at open does not; a later Tab takes the highlight back', () => {
    seed(8)
    mount()
    open(1)
    expect(useSwitcherStore.getState().highlight).toBe(1)
    // Layout-driven enter events must not arm a resting pointer.
    const mapNode = host.querySelector<HTMLElement>(`[data-minimap-node="${nodeIds[2]}"]`)!
    act(() => {
      rows()[4].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      mapNode.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(useSwitcherStore.getState().pointerArmed).toBe(false)
    expect(useSwitcherStore.getState().highlight).toBe(1)
    act(() => { rows()[4].dispatchEvent(new PointerEvent('pointermove', { bubbles: true })) })
    expect(useSwitcherStore.getState().highlight).toBe(4)
    expect(rows()[4].getAttribute('aria-selected')).toBe('true')
    key('keydown', { key: 'Tab' })
    expect(useSwitcherStore.getState().highlight).toBe(5)
    expect(rows()[5].getAttribute('aria-selected')).toBe('true')
    expect(rows()[4].getAttribute('aria-selected')).toBe('false')
  })

  it('T-I-003 clicking a row commits immediately (and once, through mouseup + click)', () => {
    seed(4)
    mount()
    open(1)
    act(() => { rows()[3].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(useSwitcherStore.getState().open).toBe(true)
    act(() => { rows()[3].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })) })
    expect(useSwitcherStore.getState().open).toBe(false)
    expect(committed).toStrictEqual([{ panelId: 'p3', nodeId: nodeIds[2] }])
    expect(activated).toStrictEqual([nodeIds[2]])
    expect(overlay()).toBeNull()
    // A programmatic click alone also commits.
    open(1)
    act(() => { rows()[2].click() })
    expect(committed).toHaveLength(2)
    expect(committed[1].panelId).toBe('p2')
  })

  it('T-I-004 map hover on a window highlights its first listed item; a map click commits to it; focusAndCenter is not called', () => {
    seed(4)
    mount()
    open(2)
    const n0rect = host.querySelector<HTMLElement>(`[data-minimap-node="${nodeIds[0]}"]`)!
    act(() => { n0rect.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })) })
    // React synthesises onMouseEnter from mouseover.
    act(() => { n0rect.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    // Window n0's first item is p0 (index 0), not p1.
    expect(useSwitcherStore.getState().highlight).toBe(0)
    expect(n0rect.style.boxShadow).toBe(SELECTION_RING)
    const n2rect = host.querySelector<HTMLElement>(`[data-minimap-node="${nodeIds[1]}"]`)!
    act(() => { n2rect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    act(() => { n2rect.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })) })
    expect(committed).toStrictEqual([{ panelId: 'p2', nodeId: nodeIds[1] }])
    expect(focusAndCenter).not.toHaveBeenCalled()
    expect(useSwitcherStore.getState().open).toBe(false)
  })

  it('T-I-006 no header or footer; the highlighted row has the palette selected-row classes and no other row does', () => {
    seed(5)
    mount()
    open(2)
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!
    expect(Array.from(list.children).every((child) => child.getAttribute('role') === 'option')).toBe(true)
    const selectedTokens = PALETTE_SELECTED_ROW_CLASS.split(' ')
    rows().forEach((row, index) => {
      const has = selectedTokens.every((token) => row.classList.contains(token))
      expect(has).toBe(index === 2)
      if (index !== 2) expect(selectedTokens.some((token) => row.classList.contains(token))).toBe(false)
    })
  })

  it('T-I-007 with 26 items, Tab ×15 keeps the highlighted row scrolled into view (nearest, not smooth); the list shows whole rows within half the canvas height', () => {
    seed(26)
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    mount()
    open(1)
    for (let i = 0; i < 15; i += 1) key('keydown', { key: 'Tab' })
    expect(useSwitcherStore.getState().highlight).toBe(16)
    expect(scrollIntoView).toHaveBeenCalled()
    expect(scrollIntoView.mock.calls.every((call) => JSON.stringify(call[0]) === JSON.stringify({ block: 'nearest' }))).toBe(true)
    expect(scrollIntoView.mock.lastCall?.[0]).toStrictEqual({ block: 'nearest' })
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!
    // rowsFit = floor((380 − 16) / 32) = 11 → 11·32 + 16 = 368px ≤ 380.
    expect(list.style.height).toBe('368px')
    expect(parseFloat(list.style.height)).toBeLessThanOrEqual(760 / 2)
    expect((parseFloat(list.style.height) - 16) % 32).toBe(0)
  })

  it('T-I-008 resizing the canvas while open does not change the scale', () => {
    seed(3)
    mount()
    open(1, 1)
    expect(rows()[0].style.height).toBe('32px')
    act(() => store.setState({ containerSize: { width: 2300, height: 1300 } }))
    expect(useSwitcherStore.getState().scale).toBe(1)
    expect(rows()[0].style.height).toBe('32px')
  })

  it('T-I-012 opening leaves document.activeElement unchanged and nothing inside is tabbable', () => {
    seed(4)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    expect(document.activeElement).toBe(input)
    mount()
    open(1)
    expect(document.activeElement).toBe(input)
    const tabbable = Array.from(overlay()!.querySelectorAll<HTMLElement>('*')).filter((el) => el.tabIndex >= 0 && !(el.tagName === 'A' && !el.hasAttribute('href')))
    expect(tabbable).toStrictEqual([])
    act(() => { rows()[2].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(input)
    input.remove()
  })

  it('T-I-013 the list is role=listbox "Switch to", rows are role=option, only the highlighted row is aria-selected, and its classes are the exported palette constant', () => {
    seed(4)
    mount()
    open(3)
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!
    expect(list.getAttribute('aria-label')).toBe('Switch to')
    expect(rows()).toHaveLength(4)
    expect(rows().map((row) => row.getAttribute('aria-selected'))).toStrictEqual(['false', 'false', 'false', 'true'])
    for (const token of PALETTE_SELECTED_ROW_CLASS.split(' ')) expect(rows()[3].classList.contains(token)).toBe(true)
    expect(PALETTE_SELECTED_ROW_CLASS).toContain('ring-inset')
  })

  it('T-I-014 at scale 1.71 no overlay element has a transform or zoom, and a row\'s inline height is 32 × 1.71 px', () => {
    seed(3)
    mount()
    open(1, 1.71)
    const all = Array.from(overlay()!.querySelectorAll<HTMLElement>('*'))
    expect(all.every((el) => !el.style.transform && !el.style.zoom)).toBe(true)
    expect(overlay()!.style.transform).toBe('')
    expect(rows()[0].style.height).toBe(`${32 * 1.71}px`)
    expect(host.querySelector<HTMLElement>('[role="listbox"]')!.style.width).toBe(`${380 * 1.71}px`)
  })

  it('REQ-024.4 moving the highlight between two items in the same window keeps that window highlighted on the map', () => {
    seed(4)
    mount()
    open(0)
    const n0rect = () => host.querySelector<HTMLElement>(`[data-minimap-node="${nodeIds[0]}"]`)!
    expect(n0rect().style.boxShadow).toBe(SELECTION_RING)
    key('keydown', { key: 'Tab' })
    expect(useSwitcherStore.getState().highlight).toBe(1)
    expect(n0rect().style.boxShadow).toBe(SELECTION_RING)
    key('keydown', { key: 'Tab' })
    expect(n0rect().style.boxShadow).toBe('')
  })
})

it('REQ-021 / REQ-018: pressing empty scrim then Escape preserves the active panel', () => {
  seed(3); mount(); open(1)
  setActivePanel('p0')
  document.elementsFromPoint = () => []
  const scrim = host.querySelector('[data-switcher-scrim]')!
  act(() => {
    scrim.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    scrim.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  expect(useSwitcherStore.getState().open).toBe(true)
  expect(getActivePanelId()).toBe('p0')
  key('keydown', { key: 'Escape' })
  expect(getActivePanelId()).toBe('p0')
  expect(useSwitcherStore.getState().open).toBe(false)
})
