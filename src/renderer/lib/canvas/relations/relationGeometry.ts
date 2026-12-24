import type { Point, Rect, Size } from '../../../../shared/types'
import { switcherScale } from '../../../canvas/switcher/switcherScale'
export const relationUnit = (size: Size, zoom: number): number => switcherScale(size) / zoom
export function viewportRect(viewport: { zoom: number; offset: Point }, size: Size): Rect {
  return { origin: { x: -viewport.offset.x / viewport.zoom, y: -viewport.offset.y / viewport.zoom }, size: { width: size.width / viewport.zoom, height: size.height / viewport.zoom } }
}
export const rectCentre = (rect: Rect): Point => ({ x: rect.origin.x + rect.size.width / 2, y: rect.origin.y + rect.size.height / 2 })
/** Item 2, E-1: where the straight line from the rect's centre toward `toward`
 *  crosses the rect's border (the concept's `edge()`). Toward the rect's own
 *  centre there is no direction, so the centre comes back and the caller skips. */
export function edgePoint(rect: Rect, toward: Point): Point {
  const c = rectCentre(rect), dx = toward.x - c.x, dy = toward.y - c.y
  if (!dx && !dy) return c
  const t = Math.min(dx ? (rect.size.width / 2) / Math.abs(dx) : Infinity, dy ? (rect.size.height / 2) / Math.abs(dy) : Infinity)
  return { x: c.x + dx * t, y: c.y + dy * t }
}
const overlaps = (centre: Point, label: Size, page: Rect): boolean =>
  centre.x - label.width / 2 < page.origin.x + page.size.width && centre.x + label.width / 2 > page.origin.x &&
  centre.y - label.height / 2 < page.origin.y + page.size.height && centre.y + label.height / 2 > page.origin.y

/** A1 REQ-016 c2: a pulse's route, a quadratic curve between two edge points.
 *  `pointOnRoute(route, 0)` is the start edge, `1` the end edge. */
export interface Route { p0: Point; p1: Point; p2: Point }
export type RouteCandidate = 0 | 1 | 2 | 3
/** Candidate order (A1 REQ-022 c3): left of travel, its mirror, then each side bent deeper. */
const CANDIDATES: ReadonlyArray<{ side: 1 | -1; bend: number; cap: number }> = [
  { side: 1, bend: 0.2, cap: 80 }, { side: -1, bend: 0.2, cap: 80 },
  { side: 1, bend: 0.4, cap: 160 }, { side: -1, bend: 0.4, cap: 160 },
]
export function pulseRoute(a: Point, b: Point, candidate: RouteCandidate, unit: number): Route {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy)
  const { side, bend, cap } = CANDIDATES[candidate]
  // Left of travel on a y-down canvas: (dy, −dx).
  const offset = d ? side * Math.min(bend * d, cap * unit) / d : 0
  return { p0: a, p1: { x: (a.x + b.x) / 2 + dy * offset, y: (a.y + b.y) / 2 - dx * offset }, p2: b }
}
export function pointOnRoute(route: Route, u: number): Point {
  const t = Math.max(0, Math.min(1, u)), v = 1 - t
  return { x: v * v * route.p0.x + 2 * v * t * route.p1.x + t * t * route.p2.x, y: v * v * route.p0.y + 2 * v * t * route.p1.y + t * t * route.p2.y }
}
const inRect = (p: Point, r: Rect, pad: number): boolean =>
  p.x > r.origin.x - pad && p.x < r.origin.x + r.size.width + pad && p.y > r.origin.y - pad && p.y < r.origin.y + r.size.height + pad
/** A1 REQ-022 c3: the first candidate whose route, padded by the halo's half-width,
 *  clears every live page; else candidate 0, masked where it crosses one. The
 *  caller leaves out the live pages of the pulse's own two windows (item 2). */
export function chooseRoute(a: Point, b: Point, livePages: Rect[], unit: number): { route: Route; candidate: RouteCandidate; masked: boolean } {
  const pad = 5.5 * unit
  for (const candidate of [0, 1, 2, 3] as const) {
    const route = pulseRoute(a, b, candidate, unit)
    let clear = true
    for (let i = 0; i <= 100 && clear; i++) { const p = pointOnRoute(route, i / 100); if (livePages.some(page => inRect(p, page, pad))) clear = false }
    if (clear) return { route, candidate, masked: false }
  }
  return { route: pulseRoute(a, b, 0, unit), candidate: 0, masked: true }
}
/** A1 REQ-016 c5, REQ-022 c4: the point at u closest to 0.5 (0.5 ∓ k/100, k = 0…50)
 *  whose whole box is inside the inset view and off every live page; else null. */
export function labelPositionOnRoute(route: Route, view: Rect, label: Size, inset: number, livePages: Rect[] = []): Point | null {
  const left = view.origin.x + inset + label.width / 2, right = view.origin.x + view.size.width - inset - label.width / 2
  const top = view.origin.y + inset + label.height / 2, bottom = view.origin.y + view.size.height - inset - label.height / 2
  for (let k = 0; k <= 50; k++) {
    for (const u of k ? [0.5 - k / 100, 0.5 + k / 100] : [0.5]) {
      const p = pointOnRoute(route, u)
      if (p.x < left || p.x > right || p.y < top || p.y > bottom) continue
      if (livePages.some(page => overlaps(p, label, page))) continue
      return p
    }
  }
  return null
}
