export interface SlideoutRect { left: number; top: number; width: number; height: number }
export type SlideoutWindowKind = 'canvas' | 'docked' | 'maximized' | 'sidebar-chat'
export type SlideoutContentKind = 'question' | 'review'
export const SLIDEOUT_GAP = 6

export function openingWidth(content: SlideoutContentKind) {
  return content === 'review' ? 400 : 330
}

export function slideoutWidth(stored?: number, content: SlideoutContentKind = 'question'): number {
  return Math.max(300, Number.isFinite(stored) ? stored! : openingWidth(content))
}

/** Coordinates are in the window's world units, including the visible canvas. */
export function slideoutPlacement(window: SlideoutRect, canvas: SlideoutRect, storedWidth: number | undefined,
  kind: SlideoutWindowKind, header = 35, content: SlideoutContentKind = 'question') {
  const preferred = slideoutWidth(storedWidth, content)
  const right = window.left + window.width
  const available = canvas.left + canvas.width - right - SLIDEOUT_GAP
  const outside = kind === 'canvas' && available >= Math.min(preferred, openingWidth(content))
  const width = outside ? Math.min(preferred, available) : Math.min(preferred, Math.max(0, window.width), Math.max(0, canvas.width))
  return { form: outside ? 'outside' as const : 'overlay' as const, width,
    left: outside ? right + SLIDEOUT_GAP : right - width,
    top: window.top + (outside ? 0 : header),
    height: outside ? window.height : Math.max(0, window.height - header) }
}
