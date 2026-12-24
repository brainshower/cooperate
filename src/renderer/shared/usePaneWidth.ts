import { useCallback, type MutableRefObject } from 'react'
import { clampPaneWidth, DETAIL_MIN_WIDTH } from './pane'
import { useInnerWidth } from './useInnerWidth'

const asMeasured = (width: number) => width

/**
 * Narrow Panels REQ-004: a side pane's drawn width, limited so its content keeps some room. The
 * limit doesn't change the remembered width; a drag starts from what is drawn.
 */
export function usePaneWidth(pane: MutableRefObject<HTMLElement | null>, width: number) {
  const [measure, rowWidth] = useInnerWidth(asMeasured)
  const paneRef = useCallback((element: HTMLElement | null) => { pane.current = element; measure(element?.parentElement ?? null) }, [pane, measure])
  return {
    paneRef,
    drawn: clampPaneWidth(width, rowWidth),
    dragged: (value: number, delta: number) => Math.max(DETAIL_MIN_WIDTH, clampPaneWidth(value, rowWidth) - delta),
  }
}
