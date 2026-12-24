// @vitest-environment jsdom
// Test Plan: canvas-keyboard-navigation §4.10.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasStore } from '../../stores/canvasStore'
import { setActivePanel } from '../activePanel'
import { useUIStore } from '../../stores/uiStore'
import { useAppStore } from '../../stores/appStore'
import { installHoverZoomTarget, activateHoverZoomTarget, clearHoverZoomTarget } from './hoverZoomTarget'

let store: ReturnType<typeof createCanvasStore>
let canvas: HTMLDivElement
let left: string
let right: string
let hit: Element | null
let cleanup: () => void
const nodeEl = (id: string) => canvas.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!
const move = (x = 100, y = 100, buttons = 0) => document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, buttons, bubbles: true }))
const target = () => canvas.querySelector('[data-zoom-hover-target]')?.getAttribute('data-node-id') ?? null

beforeEach(() => {
  store = createCanvasStore()
  left = store.getState().addNode('editor', 'editor', { x: 0, y: 0 }, { width: 400, height: 300 })
  right = store.getState().addNode('terminal', 'terminal', { x: 500, y: 0 }, { width: 400, height: 300 })
  store.setState({ selection: [left], selectionActive: false, suppressAutoFocus: true })
  canvas = document.createElement('div')
  canvas.dataset.canvasContainer = ''
  canvas.dataset.canvasPanelId = 'canvas'
  canvas.innerHTML = `<div data-node-id="${left}"><div data-unfocused-overlay></div></div><div data-node-id="${right}"><div data-unfocused-overlay></div></div>`
  document.body.append(canvas)
  hit = nodeEl(right).firstElementChild
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => hit) })
  setActivePanel('canvas')
  useUIStore.setState({ activeTool: 'select', showCommandPalette: false, marquee: null })
  cleanup = installHoverZoomTarget(canvas, store, 'canvas')
})
afterEach(() => {
  cleanup()
  canvas.remove()
  setActivePanel(null)
  vi.restoreAllMocks()
})

describe('hover zoom target', () => {
  it('T-U-082 hover previews without changing selection, focus, stacking or history; activation is deliberate', () => {
    const before = store.getState()
    move()
    expect(target()).toBe(right)
    expect(store.getState()).toBe(before)
    expect(activateHoverZoomTarget(store)).toBe(true)
    expect(store.getState().selection).toStrictEqual([right])
    expect(store.getState().selectionActive).toBe(true)
    expect(target()).toBeNull()
  })

  it('T-U-083 mouseenter and repeated coordinates cannot acquire a target after invalidation', () => {
    nodeEl(right).dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    expect(target()).toBeNull()
    move()
    clearHoverZoomTarget(store)
    move()
    expect(target()).toBeNull()
    move(101)
    expect(target()).toBe(right)
  })

  it.each(['active', 'multi', 'other canvas', 'typing', 'palette', 'drag'] as const)('preserves existing behavior for %s', (reason) => {
    if (reason === 'active') store.getState().focusNode(left)
    if (reason === 'multi') store.setState({ selection: [left, right] })
    if (reason === 'other canvas') setActivePanel('another-canvas')
    if (reason === 'palette') useUIStore.setState({ showCommandPalette: true })
    const input = document.createElement('input')
    if (reason === 'typing') { document.body.append(input); input.focus() }
    move(100, 100, reason === 'drag' ? 1 : 0)
    expect(target()).toBeNull()
    expect(activateHoverZoomTarget(store)).toBe(false)
    input.remove()
    useUIStore.setState({ showCommandPalette: false })
  })

  it.each(['camera', 'selection', 'removal', 'blur', 'leave', 'press', 'workspace', 'panel', 'palette'] as const)('clears on %s and requires new pointer movement', (reason) => {
    move()
    expect(target()).toBe(right)
    if (reason === 'camera') store.setState({ viewportOffset: { x: 10, y: 0 } })
    if (reason === 'selection') store.setState({ selection: [right] })
    if (reason === 'removal') store.setState({ nodes: { [left]: store.getState().nodes[left] } })
    if (reason === 'blur') window.dispatchEvent(new Event('blur'))
    if (reason === 'leave') canvas.dispatchEvent(new MouseEvent('mouseleave'))
    if (reason === 'press') document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    if (reason === 'workspace') useAppStore.setState({ selectedWorkspaceId: 'changed' + Math.random() })
    if (reason === 'panel') setActivePanel('terminal')
    if (reason === 'palette') useUIStore.setState({ showCommandPalette: true })
    expect(target()).toBeNull()
    expect(activateHoverZoomTarget(store)).toBe(false)
    move()
    expect(target()).toBeNull()
    useUIStore.setState({ showCommandPalette: false })
  })

  it('T-U-084 does not look through an overlay or into a nested canvas', () => {
    const overlay = document.createElement('div')
    canvas.append(overlay)
    hit = overlay
    move()
    expect(target()).toBeNull()
    const nested = document.createElement('div')
    nested.dataset.canvasContainer = ''
    nodeEl(right).append(nested)
    hit = nested
    move(101)
    expect(target()).toBeNull()
  })

  it('T-U-085 revalidates what is under the pointer when the shortcut runs', () => {
    move()
    hit = document.body
    expect(activateHoverZoomTarget(store)).toBe(false)
    expect(store.getState().selection).toStrictEqual([left])
    expect(target()).toBeNull()
  })

  it('T-U-086 Hand tool uses the frontmost visible node geometry despite pointer-events:none', () => {
    useUIStore.setState({ activeTool: 'hand' })
    hit = canvas
    for (const id of [left, right]) vi.spyOn(nodeEl(id), 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect)
    move()
    expect(target()).toBe(right)
    // An actual UI overlay still blocks geometric targeting.
    hit = document.createElement('button')
    canvas.append(hit)
    move(101)
    expect(target()).toBeNull()
  })

  it('T-U-087 cleans up its target and dispatch registration on unmount', () => {
    move()
    cleanup()
    expect(target()).toBeNull()
    expect(activateHoverZoomTarget(store)).toBe(false)
    move(101)
    expect(target()).toBeNull()
  })
})

// Requirement: REQ-022 AC5. An open non-modal help view shall not block hover zoom.
it('T-I-27D.1.05 keeps hover targeting over the canvas while help is open', () => {
  useUIStore.getState().setShowShortcutHelp(true)
  try {
    move()
    expect(target()).toBe(right)
    expect(activateHoverZoomTarget(store)).toBe(true)
  } finally {
    useUIStore.getState().setShowShortcutHelp(false)
  }
})
