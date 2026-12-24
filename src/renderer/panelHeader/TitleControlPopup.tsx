import { useLayoutEffect, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useHostWindow } from '../lib/hostWindow'
import { titleControlAnchor } from './titleControlAnchor'

/** Narrow Panels REQ-006: space kept between a fitted pop-up and its panel's edges. */
const PANEL_INSET = 12
const FIT_MIN_WIDTH = 220, FIT_MAX_WIDTH = 336

/** Mount above the panel content so overflow and panel zoom cannot clip it. */
export function TitleControlPopup({ trigger, width, align = 'end', fitPanel = false, children }: { trigger: RefObject<HTMLElement>; width: number; align?: 'start' | 'end'; /** Where `width` would hang outside the panel, match the panel instead; content reads `--title-popup-width`. */ fitPanel?: boolean; children: ReactNode }) {
  const { doc, win } = useHostWindow()
  const [position, setPosition] = useState<{ top: number; right: number; fitted?: number }>()
  useLayoutEffect(() => {
    const element = trigger.current
    const bar = element?.closest('.dock-tab-bar')
    if (!element || !bar) return
    const update = () => {
      const bounds = titleControlAnchor(element).getBoundingClientRect()
      const anchorRight = align === 'start' ? bounds.left + width : bounds.right
      let right = Math.max(8, Math.min(win.innerWidth - width - 8, win.innerWidth - anchorRight))
      let fitted: number | undefined
      const panel = bar.getBoundingClientRect()
      if (fitPanel && panel.width > 0 && anchorRight - width < panel.left + PANEL_INSET) {
        fitted = Math.max(FIT_MIN_WIDTH, Math.min(FIT_MAX_WIDTH, panel.width - 2 * PANEL_INSET))
        right = Math.max(8, Math.min(win.innerWidth - fitted - 8, win.innerWidth - (panel.left + PANEL_INSET + fitted)))
      }
      const top = bounds.bottom + 4
      setPosition(previous => previous?.top === top && previous.right === right && previous.fitted === fitted ? previous : { top, right, fitted })
    }
    update()
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    size?.observe(bar)
    size?.observe(element)
    const fit = new MutationObserver(update)
    fit.observe(bar, { attributes: true, attributeFilter: ['data-folded', 'data-short'], childList: true, subtree: true })
    win.addEventListener('resize', update)
    return () => { size?.disconnect(); fit.disconnect(); win.removeEventListener('resize', update) }
  }, [trigger, width, align, fitPanel, win])
  return trigger.current?.closest('.dock-tab-bar')
    ? createPortal(<div
      data-browser-occluder
      className="fixed z-50"
      style={position && { top: position.top, right: position.right, ...(position.fitted ? { '--title-popup-width': `${position.fitted}px`, '--title-popup-field': `${position.fitted}px` } : {}) } as CSSProperties}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
    >{children}</div>, doc.body)
    : <div className="absolute right-0 top-full z-50">{children}</div>
}
