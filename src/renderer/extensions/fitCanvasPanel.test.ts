// @vitest-environment jsdom
import { afterEach, expect, vi, test } from 'vitest'
import { createCanvasStore } from '../stores/canvasStore'
import { fitCanvasPanel } from './fitCanvasPanel'
import { usePanelContentSizes } from './panelContentSize'
import type { Size } from '../../shared/types'

afterEach(() => {
  document.body.replaceChildren()
  usePanelContentSizes.setState({}, true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function panel() {
  vi.useFakeTimers()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  const store = createCanvasStore()
  const canvas = store.getState()
  canvas.setContainerSize({ width: 1200, height: 800 })
  const origin = { x: 100, y: 100 }
  const id = canvas.addNode('board', 'extension', origin, { width: 300, height: 200 }, true)
  const frame = document.createElement('div')
  const guest = document.createElement('webview')
  guest.setAttribute('data-extension-panel-id', 'board')
  const node = () => store.getState().nodes[id]
  Object.defineProperties(guest, {
    clientWidth: { get: () => parseFloat(guest.style.width) || node().size.width - 2 },
    clientHeight: { get: () => parseFloat(guest.style.height) || node().size.height - 34 },
    currentCSSZoom: { value: 1 },
  })
  Object.defineProperty(frame, 'currentCSSZoom', { value: 1 })
  frame.append(guest)
  document.body.append(frame)
  const reply = (requestId: string, size: Size | null, viewport?: Size, fits?: boolean) => {
    guest.dispatchEvent(Object.assign(new Event('ipc-message'), {
      channel: 'cate:panelContentMeasured', args: [{ requestId, size, viewport, fits }],
    }))
  }
  const fit = (shrinkToMinimum?: Size) => fitCanvasPanel(store, id, frame, 'board', { shrinkToMinimum })
  return { store, id, frame, guest, fit, node, reply }
}

test('checks the live board again after resizing and finishes in one action', async () => {
  const { guest, fit, node, reply } = panel()
  usePanelContentSizes.setState({ board: { width: 500, height: 700 } }, true)
  const send = vi.fn((_channel: string, requestId: string) => {
    const { width, height } = node().size
    reply(requestId, {
      width: Math.max(0, 500 - width),
      height: width === 500 ? Math.max(0, 425 - height) : 0,
    })
  })
  Object.assign(guest, { send })
  const action = fit()
  await vi.runAllTimersAsync()
  await expect(action).resolves.toStrictEqual({ changed: true, capped: false, moved: false })
  expect(node().size).toStrictEqual({ width: 500, height: 425 })
  expect(send).toHaveBeenCalledTimes(3)

  await expect(fit()).resolves.toStrictEqual({ changed: false, capped: false, moved: false })
  expect(node().size).toStrictEqual({ width: 500, height: 425 })
})

const minimum = { width: 320, height: 200 }

function liveGuest(guest: HTMLElement, reply: ReturnType<typeof panel>['reply'], content: (width: number) => Size) {
  Object.assign(guest, { send: (_channel: string, requestId: string) => {
    const viewport = { width: guest.clientWidth, height: guest.clientHeight }
    const needed = content(viewport.width)
    const overflow = { width: Math.max(0, needed.width - viewport.width), height: Math.max(0, needed.height - viewport.height) }
    reply(requestId, overflow, viewport, !overflow.width && !overflow.height)
  } })
}

test.each([
  [{ width: 900, height: 760 }, { width: 504, height: 448 }],
  [{ width: 340, height: 760 }, { width: 500, height: 448 }],
  [{ width: 900, height: 230 }, { width: 504, height: 444 }],
])('fits %j in both directions without moving the window', async (start, size) => {
  const { store, id, guest, fit, node, reply } = panel()
  store.getState().resizeNode(id, start)
  store.getState().setZoomAndOffset(2, { x: -250, y: -115 })
  liveGuest(guest, reply, () => ({ width: 498, height: 410 }))
  const action = fit(minimum)
  await vi.runAllTimersAsync()
  await expect(action).resolves.toStrictEqual({ changed: true, capped: false, moved: false })
  expect(node()).toMatchObject({ size, origin: { x: 100, y: 100 } })
  expect(guest.style.width).toBe('')
  expect(guest.style.height).toBe('')
  expect(store.getState()).toMatchObject({ zoomLevel: 2, viewportOffset: { x: -250, y: -115 } })

  const repeat = fit(minimum)
  await vi.runAllTimersAsync()
  await expect(repeat).resolves.toMatchObject({ changed: false })
})

test('stops narrowing when responsive wrapping overflows vertically and respects minimum height', async () => {
  const { store, id, guest, fit, node, reply } = panel()
  store.getState().resizeNode(id, { width: 900, height: 420 })
  liveGuest(guest, reply, width => ({ width: 200, height: width < 478 ? 600 : 100 }))
  const action = fit(minimum)
  await vi.runAllTimersAsync()
  await expect(action).resolves.toMatchObject({ changed: true })
  expect(node().size).toStrictEqual({ width: 484, height: 200 })
})

test('accounts for a pixel lost when the real guest viewport rounds down', async () => {
  const { store, id, guest, fit, node, reply } = panel()
  store.getState().resizeNode(id, { width: 900, height: 760 })
  Object.assign(guest, { send: (_channel: string, requestId: string) => {
    const viewport = { width: guest.clientWidth, height: guest.clientHeight - (guest.style.height ? 0 : 1) }
    const overflow = { width: 0, height: Math.max(0, 438 - viewport.height) }
    reply(requestId, overflow, viewport, !overflow.height)
  } })
  const action = fit(minimum)
  await vi.runAllTimersAsync()
  await expect(action).resolves.toMatchObject({ changed: true })
  expect(node().size).toStrictEqual({ width: 320, height: 476 })
})

test('shrinks to an extension’s reported content size when its scroll area cannot be measured', async () => {
  const { store, id, frame, guest, fit, node, reply } = panel()
  store.getState().resizeNode(id, { width: 900, height: 760 })
  frame.getBoundingClientRect = () => new DOMRect(0, 0, node().size.width, node().size.height)
  guest.getBoundingClientRect = () => new DOMRect(0, 0, guest.clientWidth, guest.clientHeight)
  usePanelContentSizes.setState({ board: { width: 500, height: 410 } }, true)
  Object.assign(guest, { send: (_channel: string, requestId: string) => reply(requestId, null) })
  await expect(fit(minimum)).resolves.toMatchObject({ changed: true, capped: false })
  expect(node().size).toStrictEqual({ width: 502, height: 444 })
})

test.each(['resize', 'stale viewport', 'navigation'] as const)('discards temporary sizing after %s', async (reason) => {
  const { store, id, guest, fit, node, reply } = panel()
  const startingSize = { width: 900, height: 760 }
  const editedSize = { width: 780, height: 500 }
  store.getState().resizeNode(id, startingSize)
  Object.assign(guest, { send: (_channel: string, requestId: string) => {
    if (guest.style.width) {
      if (reason === 'resize') store.getState().resizeNode(id, editedSize)
      if (reason === 'navigation') guest.dispatchEvent(new Event('did-start-navigation'))
    }
    reply(requestId, { width: 0, height: 0 }, { width: 898, height: 726 }, true)
  } })
  const action = fit(minimum)
  await vi.runAllTimersAsync()
  await expect(action).resolves.toMatchObject({ changed: false })
  expect(node().size).toStrictEqual(reason === 'resize' ? editedSize : startingSize)
  expect(guest.style.width).toBe('')
  expect(guest.style.height).toBe('')
})

test('stops fitting when the user moves the window between measurements', async () => {
  const { store, id, guest, fit, node, reply } = panel()
  const send = vi.fn((_channel: string, requestId: string) => reply(requestId, { width: 40, height: 0 }))
  Object.assign(guest, { send })
  const action = fit()
  await vi.advanceTimersByTimeAsync(0)
  store.getState().moveNode(id, { x: 150, y: 150 })
  await vi.runAllTimersAsync()
  await expect(action).resolves.toMatchObject({ moved: false })
  expect(node()).toMatchObject({ origin: { x: 150, y: 150 }, size: { width: 340, height: 200 } })
  expect(send).toHaveBeenCalledTimes(1)
})

test('fits native scroll content past the visible canvas at the current zoom', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  const store = createCanvasStore()
  const canvas = store.getState()
  const id = canvas.addNode('map', 'map', { x: 100, y: 100 }, { width: 400, height: 300 }, true)
  canvas.setContainerSize({ width: 800, height: 600 })
  canvas.setZoomAndOffset(2, { x: -150, y: -150 })
  const frame = document.createElement('div')
  const scrollArea = document.createElement('div')
  scrollArea.setAttribute('data-fit-content', '')
  Object.assign(scrollArea.style, { overflowX: 'auto', overflowY: 'auto' })
  const width = () => store.getState().nodes[id].size.width - 2
  const height = () => store.getState().nodes[id].size.height - 34
  Object.defineProperties(scrollArea, {
    currentCSSZoom: { value: 2 },
    clientWidth: { get: width }, offsetWidth: { get: width }, scrollWidth: { value: 850 },
    clientHeight: { get: height }, offsetHeight: { get: height }, scrollHeight: { value: 720 },
  })
  Object.defineProperty(frame, 'currentCSSZoom', { value: 2 })
  frame.append(scrollArea)
  document.body.append(frame)

  const action = fitCanvasPanel(store, id, frame, 'map')
  await vi.runAllTimersAsync()
  await expect(action).resolves.toStrictEqual({ changed: true, capped: false, moved: false })
  expect(store.getState().nodes[id]).toMatchObject({ origin: { x: 100, y: 100 }, size: { width: 852, height: 754 } })
})
