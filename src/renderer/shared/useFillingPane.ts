import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { isPaneNarrow } from './pane'
import { useInnerWidth } from './useInnerWidth'

/**
 * Narrow Panels REQ-003: in a narrow panel the open side pane covers the content beside it.
 * Put `rowRef` on the row holding the content and the pane. The covered content stays mounted;
 * spread `inertWhen(covered)` on it. Keyboard focus never stays in what is covered or gone.
 */
export function useFillingPane(panel: RefObject<HTMLElement>, paneKey: string | null) {
  const row = useRef<HTMLElement | null>(null)
  const [measure, narrow] = useInnerWidth(isPaneNarrow)
  const rowRef = useCallback((element: HTMLElement | null) => { row.current = element; measure(element) }, [measure])
  const covered = narrow && paneKey !== null
  const previousKey = useRef(paneKey)
  const focusPane = useCallback(() => {
    const pane = row.current?.querySelector<HTMLElement>(':scope > aside')
    if (pane?.contains(pane.ownerDocument.activeElement)) return
    const target = pane?.matches('[data-settings-sheet]') ? pane.querySelector<HTMLElement>('button') : pane
    target?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    const doc = panel.current?.ownerDocument
    const previous = previousKey.current
    previousKey.current = paneKey
    if (!doc) return
    const active = doc.activeElement
    const lost = !active || active === doc.body
    if (covered) {
      const pane = row.current?.querySelector<HTMLElement>(':scope > aside')
      const inCovered = !!pane && row.current!.contains(active) && !pane.contains(active)
      // Nothing has focus after a pane opened or replaced another: not after a resize, which takes no focus.
      const opened = lost && previous !== paneKey
      // Opened from the folded controls' "…" menu: its button is outside the panel, so keys pressed there wouldn't reach it.
      const fromMenu = previous !== paneKey && !!active?.matches('[data-title-overflow]')
        && !!active.closest('.dock-tab-bar')?.parentElement?.contains(panel.current)
      if (inCovered || opened || fromMenu) focusPane()
    } else if (narrow && previous !== null && paneKey === null && lost) panel.current?.focus({ preventScroll: true })
  }, [panel, covered, narrow, paneKey, focusPane])
  /** For handlers: measures now, so it's right even before the first resize report. */
  const isNarrow = useCallback(() => isPaneNarrow(row.current?.clientWidth ?? 0), [])
  return { rowRef, narrow, covered, isNarrow, focusPane }
}

/** React 18 has no `inert` prop; the empty string sets the attribute. */
export function inertWhen(covered: boolean): Record<string, unknown> {
  return covered ? { inert: '' } : {}
}
