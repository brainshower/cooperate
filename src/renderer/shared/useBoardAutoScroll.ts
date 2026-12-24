import { useCallback, useEffect, useRef } from 'react'
import type { DragEvent } from 'react'

/** Native drag autoscroll varies inside transformed canvas nodes; keep it local to the board. */
export function useBoardAutoScroll(enabled: boolean) {
  const frame = useRef<number | null>(null)
  const target = useRef<{ element: HTMLElement; x: number; y: number } | null>(null)
  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null; target.current = null
  }, [])
  useEffect(() => {
    if (!enabled) stop()
    return stop
  }, [enabled, stop])
  function onDragOverCapture(event: DragEvent<HTMLDivElement>) {
    if (!enabled) return
    target.current = { element: event.currentTarget, x: event.clientX, y: event.clientY }
    if (frame.current !== null) return
    const tick = () => {
      if (!target.current) return
      const { element, x, y } = target.current
      const rect = element.getBoundingClientRect()
      const velocity = (position: number, low: number, high: number) => position < low + 36 ? -8 : position > high - 36 ? 8 : 0
      element.scrollLeft += velocity(x, rect.left, rect.right)
      element.scrollTop += velocity(y, rect.top, rect.bottom)
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }
  return { onDragOverCapture, onDropCapture: stop, onDragEndCapture: stop,
    onDragLeave: (event: DragEvent<HTMLDivElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) stop() } }
}
