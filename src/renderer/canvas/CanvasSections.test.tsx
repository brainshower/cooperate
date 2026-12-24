import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { CanvasSections } from './CanvasSections'

vi.mock('../drag/store', () => ({ useDragStore: () => undefined }))
vi.mock('./sectionTitle', async (load) => ({ ...(await load<typeof import('./sectionTitle')>()), titleCovered: () => false }))
vi.mock('./smartArrange', () => ({ relatedEdges: () => [] }))
vi.mock('./windowTitles', () => ({ windowTitle: () => '' }))
vi.mock('../lib/workspace/workspaceControl', () => ({ watchingWorkspace: () => false, thisWindowWorkspaceId: () => undefined }))
vi.mock('../stores/shortcutStore', () => ({ getResolvedShortcuts: () => ({}) }))

const host = document.createElement('div')
host.dataset.canvasWorld = ''
let root: ReturnType<typeof createRoot>
let store: ReturnType<typeof createCanvasStore>
let button: HTMLButtonElement

function pointer(target: EventTarget, type: string, buttons: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, buttons, clientY: type === 'pointerdown' ? 300 : 180 })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  act(() => { target.dispatchEvent(event) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  document.body.append(host)
  store = createCanvasStore()
  store.setState({ zoomLevel: 0.3, sections: [{
    id: 'a', name: 'Research', colorKey: 'teal', appearance: 'outline',
    bounds: { x: 0, y: 600, w: 1200, h: 800 }, memberNodeIds: [],
  }] })
  root = createRoot(host)
  act(() => root.render(<CanvasStoreProvider store={store}><CanvasSections /></CanvasStoreProvider>))
  button = host.querySelector('button')!
  button.setPointerCapture = vi.fn()
  button.hasPointerCapture = () => false
  pointer(button, 'pointerdown', 1)
  pointer(button, 'pointermove', 1)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('T-I-012 capture ends with no buttons down just before release over another element', () => {
  pointer(button, 'lostpointercapture', 0)
  pointer(host, 'pointerup', 0, 2)
  expect(store.getState().history).toHaveLength(0)
  act(() => { vi.advanceTimersByTime(10) })
  pointer(host, 'pointerup', 0)
  expect(store.getState().sections[0].bounds.y).toBe(200)
  act(() => { vi.runOnlyPendingTimers() })
  expect(store.getState().history).toHaveLength(1)
})

it('T-I-012 lost capture without a matching release restores the starting frame', () => {
  pointer(button, 'lostpointercapture', 0)
  act(() => { vi.advanceTimersByTime(500) })
  expect(button.closest<HTMLElement>('[data-section-id]')!.style.top).toBe('600px')
  pointer(host, 'pointerup', 0)
  expect(store.getState().history).toHaveLength(0)
})

it('T-I-012 losing capture mid-drag cancels even if the mouse is released soon after', () => {
  pointer(button, 'lostpointercapture', 1)
  pointer(host, 'pointerup', 0)
  expect(store.getState().history).toHaveLength(0)
  expect(button.closest<HTMLElement>('[data-section-id]')!.style.top).toBe('600px')
})

it('T-I-012 pointer cancellation during release wins over a later pointerup', () => {
  pointer(button, 'lostpointercapture', 0)
  pointer(host, 'pointercancel', 0)
  pointer(host, 'pointerup', 0)
  expect(store.getState().history).toHaveLength(0)
})

it('T-I-012 Escape during release cancels the pending drop', () => {
  pointer(button, 'lostpointercapture', 0)
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  pointer(host, 'pointerup', 0)
  expect(store.getState().history).toHaveLength(0)
  expect(button.closest<HTMLElement>('[data-section-id]')!.style.top).toBe('600px')
})

it('T-I-012 another press cannot finish the previous drag', () => {
  pointer(button, 'lostpointercapture', 0)
  pointer(host, 'pointerdown', 1)
  pointer(host, 'pointerup', 0)
  expect(store.getState().history).toHaveLength(0)
  expect(button.closest<HTMLElement>('[data-section-id]')!.style.top).toBe('600px')
})

it('positions canvas boundaries without styling unrelated section IDs', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync(resolve(__dirname, 'sections.css'), 'utf8')
  const unrelated = document.createElement('section')
  unrelated.dataset.sectionId = 'other'
  document.head.append(style)
  document.body.append(unrelated)
  try {
    const boundary = host.querySelector('[data-section-id="a"]')!
    expect(getComputedStyle(boundary).position).toBe('absolute')
    expect(getComputedStyle(unrelated).position).not.toBe('absolute')
    expect(getComputedStyle(unrelated).getPropertyValue('--ink')).toBe('')
  } finally {
    unrelated.remove()
    style.remove()
  }
})

it('T-I-017 zooms to the clicked heading until another title, window or background is selected', () => {
  pointer(button, 'pointercancel', 0)
  const canvas = store.getState()
  act(() => store.setState({ sections: [] }))
  const id = canvas.addNode('editor', 'editor', { x: 100, y: 700 }, { width: 300, height: 200 }, true)
  const first = { ...canvas.sections[0], memberNodeIds: [id] }
  const empty = { ...first, id: 'b', name: 'Empty', memberNodeIds: [], bounds: { x: 1800, y: 0, w: 3200, h: 2400 } }
  act(() => {
    store.setState({ sections: [first, empty], containerSize: { width: 1000, height: 800 } })
    canvas.focusNode(id)
  })
  button = host.querySelector('button')!
  const animate = vi.spyOn(store.getState(), 'animateCameraTo').mockImplementation(() => {})
  act(() => button.click())
  expect(store.getState().selectionActive).toBe(false)
  expect(store.getState().selection).toStrictEqual([id])
  expect(animate).not.toHaveBeenCalled()
  canvas.zoomToSelection()
  expect(animate).toHaveBeenLastCalledWith({ zoom: 0.75, offset: { x: 50, y: -350 } })

  act(() => host.querySelectorAll('button')[1].click())
  canvas.zoomToSelection()
  const target = animate.mock.calls[1][0]
  expect(target.zoom).toBeLessThan(0.5)
  expect(target.offset.y).toBeGreaterThanOrEqual(38)
  expect(target.offset.x + 3400 * target.zoom).toBeCloseTo(500)

  act(() => {
    button.click()
    canvas.focusNode(id)
  })
  canvas.zoomToSelection()
  expect(animate.mock.calls[2][0].zoom).toBeGreaterThan(0.75)
  act(() => {
    button.click()
    canvas.clearSelection()
  })
  const fit = vi.spyOn(store.getState(), 'zoomToFit')
  canvas.zoomToSelection()
  expect(fit).toHaveBeenCalledWith(true)
})
