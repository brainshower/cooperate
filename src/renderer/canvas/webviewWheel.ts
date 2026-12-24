import { scaleOfWorld, WORLD_ZOOM_CHANGED } from './worldTransform'

export const CANVAS_WHEEL_EVENT = 'cooperate:canvas-wheel'
// Kept in sync with the standalone sandboxed guest preloads.
const CANVAS_WHEEL_ENABLED = 'cooperate:canvas-wheel-enabled'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function bindWebviewWheel(
  webview: HTMLElement & { send(channel: string, ...args: unknown[]): void },
): () => void {
  const canvasSelector = '[data-canvas-container]'
  const worlds: Element[] = []
  for (let el = webview.parentElement; el; el = el.parentElement) {
    if (el.hasAttribute('data-canvas-world')) worlds.push(el)
  }
  let frame: number | undefined
  const publishZoom = () => {
    frame = undefined
    const scale = worlds.reduce((value, world) => value * scaleOfWorld(world), 1)
    try { webview.send('cooperate:canvas-zoom', scale) } catch { /* retry at dom-ready */ }
  }
  const onZoom = () => { frame ??= requestAnimationFrame(publishZoom) }
  for (const world of worlds) world.addEventListener(WORLD_ZOOM_CHANGED, onZoom)
  const sync = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    publishZoom()
    try {
      webview.send(CANVAS_WHEEL_ENABLED, !!webview.closest(canvasSelector))
    } catch { /* The guest may not be attached yet. dom-ready will retry. */ }
  }
  const onMessage = (event: Event) => {
    const { channel, args } = event as Event & { channel?: string; args?: unknown[] }
    if (channel !== CANVAS_WHEEL_EVENT || !Array.isArray(args)) return
    const [payload] = args
    if (!payload || typeof payload !== 'object') return
    const { deltaX, deltaY, deltaMode, wheelDeltaY, ctrlKey, metaKey, x, y } = payload as Record<string, unknown>
    if (!isFiniteNumber(deltaX) || !isFiniteNumber(deltaY) || (!deltaX && !deltaY)
      || (deltaMode !== 0 && deltaMode !== 1 && deltaMode !== 2)
      || (wheelDeltaY !== undefined && !isFiniteNumber(wheelDeltaY))
      || typeof ctrlKey !== 'boolean' || typeof metaKey !== 'boolean'
      || !isFiniteNumber(x) || x < 0 || x > 1
      || !isFiniteNumber(y) || y < 0 || y > 1) return
    const canvas = webview.closest(canvasSelector)
    if (!canvas) return
    const rect = webview.getBoundingClientRect()
    if (!rect.width || !rect.height) return

    // Dispatch directly on the owning canvas so a parent canvas cannot also
    // handle the guest's update. The guest supplies fractions of its viewport
    // so the anchor follows the host's current CSS transform.
    const wheel = new WheelEvent(CANVAS_WHEEL_EVENT, {
      ctrlKey,
      metaKey,
      cancelable: true,
      deltaX,
      deltaY,
      deltaMode,
      clientX: rect.left + x * rect.width,
      clientY: rect.top + y * rect.height,
    })
    if (wheelDeltaY !== undefined) Object.defineProperty(wheel, 'wheelDeltaY', { value: wheelDeltaY })
    canvas.dispatchEvent(wheel)
  }
  webview.addEventListener('dom-ready', sync)
  webview.addEventListener('ipc-message', onMessage)
  sync()
  return () => {
    for (const world of worlds) world.removeEventListener(WORLD_ZOOM_CHANGED, onZoom)
    if (frame !== undefined) cancelAnimationFrame(frame)
    webview.removeEventListener('dom-ready', sync)
    webview.removeEventListener('ipc-message', onMessage)
  }
}
