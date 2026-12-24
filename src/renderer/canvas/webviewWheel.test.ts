// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { bindWebviewWheel, CANVAS_WHEEL_EVENT } from './webviewWheel'
import { isMouseWheel } from '../lib/wheelIntent'

const input = {
  deltaX: 0, deltaY: -8, deltaMode: 0, ctrlKey: false, metaKey: false, x: 0.25, y: 0.6,
}

function setup() {
  const outerCanvas = document.createElement('div')
  const canvas = document.createElement('div')
  outerCanvas.dataset.canvasContainer = ''
  canvas.dataset.canvasContainer = ''
  const webview = Object.assign(document.createElement('webview'), { send: vi.fn() })
  document.body.append(outerCanvas)
  outerCanvas.append(canvas)
  canvas.append(webview)
  vi.spyOn(webview, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 65, 450, 250))

  const zoom = vi.fn()
  const outerZoom = vi.fn()
  canvas.addEventListener(CANVAS_WHEEL_EVENT, zoom)
  outerCanvas.addEventListener(CANVAS_WHEEL_EVENT, outerZoom)
  const message = (channel: string, ...args: unknown[]) => {
    webview.dispatchEvent(Object.assign(new Event('ipc-message'), { channel, args }))
  }
  return { canvas, webview, zoom, outerZoom, message }
}

afterEach(() => document.body.replaceChildren())

describe('webview wheel routing', () => {
  it('maps a guest pinch to the cursor on its scaled, nearest canvas exactly once', () => {
    const { webview, zoom, outerZoom, message } = setup()
    const unbind = bindWebviewWheel(webview)
    webview.dispatchEvent(new Event('dom-ready'))
    expect(webview.send).toHaveBeenLastCalledWith('cooperate:canvas-wheel-enabled', true)

    message(CANVAS_WHEEL_EVENT, { ...input, ctrlKey: true })
    expect(zoom).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ctrlKey: true, deltaY: -8, clientX: 232.5, clientY: 215,
    }))
    expect(outerZoom).not.toHaveBeenCalled()
    unbind()
    message(CANVAS_WHEEL_EVENT, { ...input, ctrlKey: true })
    expect(zoom).toHaveBeenCalledTimes(1)
  })

  it('preserves trackpad deltas and physical wheel intent', () => {
    const { webview, zoom, message } = setup()
    const unbind = bindWebviewWheel(webview)
    message(CANVAS_WHEEL_EVENT, { ...input, deltaX: 12, wheelDeltaY: 8 })
    message(CANVAS_WHEEL_EVENT, { ...input, wheelDeltaY: 120, metaKey: true })
    expect(zoom.mock.calls[0][0]).toMatchObject({ deltaX: 12, deltaY: -8, deltaMode: 0, ctrlKey: false })
    expect(isMouseWheel(zoom.mock.calls[0][0])).toBe(false)
    expect(zoom.mock.calls[1][0]).toMatchObject({ metaKey: true, wheelDeltaY: 120 })
    expect(isMouseWheel(zoom.mock.calls[1][0])).toBe(true)
    unbind()
  })

  it('ignores malformed messages and leaves native host wheel events alone', () => {
    const { webview, zoom, message } = setup()
    const unbind = bindWebviewWheel(webview)
    const wheel = new WheelEvent('wheel', { deltaY: 20, cancelable: true })
    webview.dispatchEvent(wheel)
    expect(wheel.defaultPrevented).toBe(false)
    message('unrelated', input)
    message(CANVAS_WHEEL_EVENT, { ...input, deltaY: Infinity })
    message(CANVAS_WHEEL_EVENT, { ...input, wheelDeltaY: NaN })
    message(CANVAS_WHEEL_EVENT, { ...input, x: 1.1 })
    message(CANVAS_WHEEL_EVENT, { ...input, y: undefined })
    expect(zoom).not.toHaveBeenCalled()
    unbind()
  })

  it('disables guest interception after a move to the dock', () => {
    const { webview, zoom, message } = setup()
    bindWebviewWheel(webview)()
    document.body.append(webview)
    const unbind = bindWebviewWheel(webview)
    expect(webview.send).toHaveBeenLastCalledWith('cooperate:canvas-wheel-enabled', false)
    message(CANVAS_WHEEL_EVENT, input)
    expect(zoom).not.toHaveBeenCalled()
    unbind()
  })
})

test('publishes combined guest zoom on ready and coalesces nested canvas changes', async () => {
  const { createWorldTransformDriver } = await import('./worldTransform')
  const { webview, canvas } = setup()
  const outer = canvas.parentElement!
  outer.dataset.canvasWorld = canvas.dataset.canvasWorld = ''
  const parent = createWorldTransformDriver(() => outer)
  const child = createWorldTransformDriver(() => canvas)
  parent.apply(0.5, { x: 0, y: 0 })
  const dispose = bindWebviewWheel(webview)
  webview.dispatchEvent(new Event('dom-ready'))
  const scales = () => webview.send.mock.calls.filter(([channel]) => channel === 'cooperate:canvas-zoom').map(([, zoom]) => zoom)
  expect(scales().at(-1)).toBe(0.5)
  child.apply(1.5, { x: 0, y: 0 })
  child.apply(2, { x: 0, y: 0 })
  await new Promise(requestAnimationFrame)
  expect(scales().slice(-2)).toStrictEqual([0.5, 1])
  dispose()
  parent.dispose()
  child.dispose()
})
