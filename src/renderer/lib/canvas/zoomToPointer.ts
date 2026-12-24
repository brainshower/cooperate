import type { Point } from '../../../shared/types'

type ZoomAtPointer = (point: Point) => void
type MovePointer = (previous: Point, next: Point) => Promise<Point | null>

const zoomHandlers = new WeakMap<Element, ZoomAtPointer>()

let lastPointer: { canvas: Element; point: Point } | undefined

export function zoomToLastCanvasPointer() {
  if (lastPointer) zoomHandlers.get(lastPointer.canvas)?.(lastPointer.point)
}

export function registerPointerZoom(canvas: Element, zoom: ZoomAtPointer): () => void {
  zoomHandlers.set(canvas, zoom)
  const track = (event: Event) => {
    const { clientX: x, clientY: y } = event as PointerEvent
    lastPointer = { canvas, point: { x, y } }
  }
  canvas.addEventListener('pointermove', track)
  return () => {
    canvas.removeEventListener('pointermove', track)
    if (lastPointer?.canvas === canvas) lastPointer = undefined
    zoomHandlers.delete(canvas)
  }
}

export async function zoomToPointer(): Promise<void> {
  // Ask the window for the live position. Native browser views and webviews
  // can receive mouse movement without the renderer seeing any DOM events.
  const point = await window.electronAPI.windowCursorPosition()
  if (!point) return
  const canvas = document.elementFromPoint(point.x, point.y)?.closest('[data-canvas-container]')
  if (canvas) zoomHandlers.get(canvas)?.(point)
}

export function followZoomPointer(start: Point, move: MovePointer) {
  let last = start
  let moving = false
  let stopped = false
  let queued: { point: Point; isCurrent: () => boolean } | undefined

  function stop() {
    stopped = true
    queued = undefined
  }

  async function flush() {
    if (stopped || moving || !queued) return
    const { point, isCurrent } = queued
    queued = undefined
    if (!isCurrent()) return

    moving = true
    try {
      const position = await move(last, point)
      if (position) last = position
      else stop()
    } catch {
      stop()
    } finally {
      moving = false
      if (queued) void flush()
    }
  }

  return {
    matches: (point: Point) => !stopped && point.x === last.x && point.y === last.y,
    update(point: Point, isCurrent: () => boolean) {
      if (stopped) return
      queued = { point, isCurrent }
      void flush()
    },
    stop,
  }
}
