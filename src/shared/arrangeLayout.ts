import {
  enclose,
  replaceSection,
  restoreSections,
  sectionInterior,
  sectionRect,
  translated,
  type Scene,
} from './canvasSections'
import { nearestFreePosition, restingRect, containsRect } from './canvasGeometry'
import type { Scope, Unit } from './arrangeScope'
import type { Point, Rect, Size } from './types'

export const layouts = ['tidy', 'compact', 'distribute', 'grid', 'related'] as const
export type Layout = (typeof layouts)[number]
export interface Proposal extends Scene {
  windows: number
  areas: number
  rect: Rect
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const max = (xs: number[]) => Math.max(...xs)
const reading = (a: Unit, b: Unit) =>
  a.origin.y - b.origin.y || a.origin.x - b.origin.x || a.index - b.index || a.key.localeCompare(b.key)
const across = (a: Unit, b: Unit) => a.origin.x - b.origin.x || a.index - b.index || a.key.localeCompare(b.key)
/** Reading order: windows whose tops are within half a window's height of the row's first window form one row, read left to right. */
function readingOrder(units: Unit[]): Unit[] {
  const rows: Unit[][] = []
  for (const u of [...units].sort(reading)) {
    const row = rows[rows.length - 1]
    const first = row?.[0]
    if (first && u.origin.y - first.origin.y <= Math.min(first.size.height, u.size.height) / 2) row.push(u)
    else rows.push([u])
  }
  return rows.flatMap((row) => row.sort(across))
}
/** Related moves manually dragged windows together within the current scope. Sections stay whole. */
function relatedUnits(state: Scene, units: Unit[]): Unit[] {
  const groups = new Map<string | Unit, Unit[]>()
  for (const unit of units) {
    const group = unit.section ? unit : state.nodes[unit.key].smartGroup ?? unit
    const members = groups.get(group)
    if (members) members.push(unit)
    else groups.set(group, [unit])
  }
  return Array.from(groups.values(), (members) => {
    const first = members[0]
    if (members.length === 1) return first
    const { x, y, w, h } = enclose(members)
    return {
      ...first,
      ids: members.flatMap((unit) => unit.ids),
      origin: { x, y },
      size: { width: w, height: h },
    }
  })
}
function relatedOrder(state: Scene, units: Unit[], edges: string[][]) {
  const map = new Map(units.flatMap((u) => u.ids.map((id) => [id, u] as const)))
  const groups = new Map<string, string>()
  const links = new Map(units.map((u) => [u, new Set<Unit>()]))
  function link(a: string, b: string) {
    const u = map.get(a),
      v = map.get(b)
    if (u && v && u !== v) {
      links.get(u)!.add(v)
      links.get(v)!.add(u)
    }
  }
  for (const [id] of map) {
    const n = state.nodes[id]
    for (const other of n.smartNeighbors ?? []) link(id, other)
    if (n.smartGroup) {
      link(id, groups.get(n.smartGroup) ?? id)
      groups.set(n.smartGroup, id)
    }
  }
  for (const [a, b] of edges) link(a, b)
  const order = new Set<Unit>()
  for (const start of [...units].sort((a, b) => Number(!!links.get(b)!.size) - Number(!!links.get(a)!.size))) {
    const queue = [start]
    for (const u of queue)
      if (!order.has(u)) {
        order.add(u)
        queue.push(...readingOrder(Array.from(links.get(u)!)))
      }
  }
  return Array.from(order)
}
function rowsFor(units: Unit[], cols: number, g: number) {
  const rows = []
  for (let i = 0; i < units.length; i += cols) {
    const row = units.slice(i, i + cols)
    rows.push({ row, w: sum(row.map((n) => n.size.width)), h: max(row.map((n) => n.size.height)) })
  }
  return {
    rows,
    w: max(rows.map((r) => r.w + g * (r.row.length - 1))),
    h: sum(rows.map((r) => r.h)) + g * (rows.length - 1),
  }
}
function shape(units: Unit[], cols: number, mode: Layout, target: Rect, view: Size) {
  const positions: Point[] = []
  if (mode === 'grid') {
    const columns = Array.from({ length: cols }, () => ({ w: 0, y: 0 }))
    for (const [i, u] of units.entries()) {
      const col = columns[i % cols]
      col.w = Math.max(col.w, u.size.width)
      positions.push({ x: 0, y: col.y })
      col.y += u.size.height + 30
    }
    let w = -30
    const xs = columns.map((c) => {
      const x = w + 30
      w = x + c.w
      return x
    })
    positions.forEach((p, i) => (p.x = xs[i % cols]))
    const h = max(columns.map((c) => c.y)) - 30
    return { w, h, positions, score: Math.max((w + 120) / view.width, (h + 120) / view.height) }
  }
  const compact = rowsFor(units, cols, 18)
  const even = mode === 'tidy' || mode === 'distribute'
  const shape = even ? rowsFor(units, cols, 30) : compact
  const { rows } = shape
  let { w, h } = shape
  let score =
    0.55 * compact.w * compact.h + 0.45 * Math.max((compact.w * view.height) / view.width, compact.h) ** 2
  if (mode === 'distribute') {
    w = Math.max(w, target.size.width)
    h = Math.max(h, target.size.height)
    score =
      w * h * (1 + 0.04 * Math.abs(Math.log(((cols / rows.length) * target.size.height) / target.size.width)))
  }
  const vertical = even ? (h - sum(rows.map((r) => r.h))) / Math.max(1, rows.length - 1) : 18
  let y = even && rows.length === 1 ? (h - rows[0].h) / 2 : 0
  for (const r of rows) {
    const gap = even ? (w - r.w) / Math.max(1, r.row.length - 1) : 18
    let x = even && r.row.length === 1 ? (w - r.w) / 2 : 0
    for (const u of r.row) {
      positions.push({ x, y })
      x += u.size.width + gap
    }
    y += r.h + vertical
  }
  return { w, h, positions, score }
}

/** The requested origin when it is clear; otherwise the nearest spot 12 units
 * clear of everything, and only then a flush one (§7.1). */
function settle(preferred: Point, size: Size, fixed: Rect[], area?: Rect): Point | null {
  const flush = nearestFreePosition(preferred, size, fixed, area)
  if (!flush || (flush.x === preferred.x && flush.y === preferred.y)) return flush
  const padded = fixed.map(({ origin, size }) => ({
    origin: { x: origin.x - 12, y: origin.y - 12 },
    size: { width: size.width + 24, height: size.height + 24 },
  }))
  return nearestFreePosition(preferred, size, padded, area) ?? flush
}

export function planLayout(
  state: Scene & { containerSize: Size },
  scope: Scope,
  mode: Layout,
  edges: string[][] = [],
): Proposal | null {
  if (scope.reason) return null
  const { parent } = scope
  let units = readingOrder(scope.units)
  if (mode === 'grid') units.sort((a, b) => a.index - b.index || a.key.localeCompare(b.key))
  if (mode === 'related') units = relatedOrder(state, readingOrder(relatedUnits(state, units)), edges)
  const bounds = enclose(units)
  const interior = parent && sectionInterior(parent)
  const target =
    interior && !scope.selection
      ? interior
      : { origin: { x: bounds.x, y: bounds.y }, size: { width: bounds.w, height: bounds.h } }
  const view = { width: state.containerSize.width || 1600, height: state.containerSize.height || 1000 }
  const moving = new Set(units.flatMap((u) => u.ids))
  const fixed = [
    ...Object.values(state.nodes)
      .filter((n) => !moving.has(n.id))
      .map(restingRect),
    ...state.sections.filter((s) => s !== parent && !units.some((u) => u.section === s)).map(sectionRect),
  ]
  let best: Proposal | null = null,
    bestScore = Infinity
  for (let cols = 1; cols <= units.length; cols++) {
    const { positions, w, h, score } = shape(units, cols, mode, target, view)
    if (score >= bestScore) continue
    const size = { width: w, height: h }
    const origin = (interior && settle(target.origin, size, fixed, interior)) ?? settle(target.origin, size, fixed)
    if (!origin) continue
    const rank =
      score + (mode === 'grid' ? 0 : 700 * Math.hypot(origin.x - target.origin.x, origin.y - target.origin.y))
    if (rank >= bestScore) continue
    const rect = { origin, size }
    const nodes = { ...state.nodes }
    let sections = state.sections,
      windows = 0,
      areas = 0
    for (const [i, u] of units.entries()) {
      const x = origin.x + positions[i].x,
        y = origin.y + positions[i].y
      const dx = x - u.origin.x,
        dy = y - u.origin.y
      if (Math.abs(dx) < 1e-7 && Math.abs(dy) < 1e-7) continue
      if (u.section) {
        areas++
        sections = replaceSection({ sections, nodes }, { ...u.section, bounds: { ...u.section.bounds, x, y } })
      } else windows += u.ids.length
      for (const id of u.ids) nodes[id] = translated(nodes[id], dx, dy)
    }
    if (parent && interior && !containsRect(interior, rect)) {
      const padded = { origin: { x: origin.x - 24, y: origin.y - 68 }, size: { width: w + 48, height: h + 92 } }
      sections = replaceSection(state, { ...parent, bounds: enclose([sectionRect(parent), padded]) })
    }
    if (restoreSections(sections, nodes).length !== sections.length) continue
    best = { nodes, sections, windows, areas, rect }
    bestScore = rank
  }
  return best
}
