// Voice Build Spec C-24 — where the Voice view's overview flyout goes (REQ-041
// c2): on the canvas side of the sidebar that holds the view, over the canvas
// edge and never over the sidebar. Pure geometry; the shell applies it.

import { SLIDEOUT_MAX_WIDTH, SLIDEOUT_MIN_WIDTH } from './slideOutPrefs'

/** The direction the flyout opens: left of a right sidebar, right of a left one. */
export type FlyoutSide = 'left' | 'right'

export interface AnchorRect { top: number; bottom: number; left: number; right: number }

/** Which way the flyout opens for a view on `sidebar`. */
export function flyoutSide(sidebar: 'left' | 'right'): FlyoutSide {
  return sidebar === 'left' ? 'right' : 'left'
}

/** The flyout's width: the one remembered slide-out width, 240–600px. The
 *  canvas is the host, so no chat floor applies. */
export function flyoutWidth(stored: number): number {
  return Math.min(SLIDEOUT_MAX_WIDTH, Math.max(SLIDEOUT_MIN_WIDTH, stored))
}

/** Fixed-position offsets and available height beside the visible sidebar.
 *  The shell sizes to its content until it reaches this height. */
export function flyoutBox(anchor: AnchorRect, side: FlyoutSide, viewport: { width: number; height: number }): { top: number; maxHeight: number; left?: number; right?: number } {
  const top = Math.max(0, anchor.top)
  const maxHeight = Math.max(0, Math.min(viewport.height, anchor.bottom) - top)
  // Opening left: its right edge touches the sidebar's left edge. Opening
  // right: its left edge touches the sidebar's right edge.
  return side === 'left' ? { top, maxHeight, right: Math.max(0, viewport.width - anchor.left) } : { top, maxHeight, left: Math.max(0, anchor.right) }
}

/** A sidebar that is hidden or collapsed to nothing anchors no flyout. */
export function anchorShown(anchor: AnchorRect | null): anchor is AnchorRect {
  return !!anchor && anchor.right - anchor.left > 1 && anchor.bottom - anchor.top > 1
}
