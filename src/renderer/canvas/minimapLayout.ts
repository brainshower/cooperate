import type { Rect, Size } from '../../shared/types'
import { boundsOf } from '../stores/canvas/focusFraming'

/** CSS pixels in this canvas, so OS scaling and split panes are respected. */
export function minimapSize({ width, height }: Size): Size {
  if (width >= 2560 && height >= 1280) return { width: 400, height: 290 }
  if (width >= 1920 && height >= 1000) return { width: 340, height: 248 }
  if (width >= 1440 && height >= 800) return { width: 280, height: 204 }
  const scale = Math.min(1, Math.max(0, width - 32) / 220, Math.max(0, height - 32) / 160)
  return { width: Math.max(64, Math.floor(220 * scale)), height: Math.max(64, Math.floor(160 * scale)) }
}

export function overlayBounds(frame: Rect, members: Rect[]): Rect {
  return boundsOf(members) ?? frame
}
