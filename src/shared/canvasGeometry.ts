import type { CanvasNodeState, CanvasSection, Point, Rect, Size } from './types'

/** Axis-aligned bounding-box overlap test for two rects (touching edges do not
 *  count as overlap). Shared by placement and marquee selection. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return !(
    a.origin.x + a.size.width <= b.origin.x ||
    b.origin.x + b.size.width <= a.origin.x ||
    a.origin.y + a.size.height <= b.origin.y ||
    b.origin.y + b.size.height <= a.origin.y
  )
}

/** Closest top-left for a fixed size. On each horizontal edge where the set
 * of obstacles can change, merge the blocked vertical ranges. */
export function nearestFreePosition(preferred: Point, size: Size, obstacles: readonly Rect[], area?: Rect): Point | null {
  const minX = area?.origin.x ?? -Infinity
  const minY = area?.origin.y ?? -Infinity
  const maxX = area ? minX + (area.size.width - size.width) : Infinity
  const maxY = area ? minY + (area.size.height - size.height) : Infinity
  if (minX > maxX || minY > maxY) return null

  const x0 = Math.min(maxX, Math.max(minX, preferred.x))
  const y0 = Math.min(maxY, Math.max(minY, preferred.y))
  const edges = new Set([x0])
  for (const obstacle of obstacles) {
    edges.add(obstacle.origin.x - size.width)
    edges.add(obstacle.origin.x + obstacle.size.width)
  }
  let closest: Point | null = null
  let distance = Infinity
  for (const x of [...edges].sort((a, b) => Math.abs(a - preferred.x) - Math.abs(b - preferred.x))) {
    const dx = x - preferred.x
    if (dx * dx > distance) break
    if (x < minX || x > maxX) continue

    const blocked = obstacles
      .filter(obstacle => x + size.width > obstacle.origin.x && x < obstacle.origin.x + obstacle.size.width)
      .map(obstacle => ({ from: obstacle.origin.y - size.height, to: obstacle.origin.y + obstacle.size.height }))
      .sort((a, b) => a.from - b.from)
    let interval: typeof blocked[number] | undefined
    for (const next of blocked) {
      if (next.from >= y0) break
      if (!interval || next.from >= interval.to) interval = next
      else interval.to = Math.max(interval.to, next.to)
    }
    // Extend a blocking interval through any later intervals that overlap it.
    if (interval && interval.to > y0) {
      for (const next of blocked) {
        if (next.from < y0) continue
        if (next.from >= interval.to) break
        interval.to = Math.max(interval.to, next.to)
      }
    }
    const candidates = interval && interval.to > y0 ? [interval.from, interval.to] : [y0]
    for (const y of candidates) {
      if (y < minY || y > maxY) continue
      const origin = { x, y }
      const d = dx * dx + (y - preferred.y) ** 2
      const betterTie = closest && d === distance && (y < closest.y || (y === closest.y && x < closest.x))
      if ((d < distance || betterTie) && !obstacles.some(obstacle => rectsOverlap({ origin, size }, obstacle))) {
        closest = origin
        distance = d
      }
    }
  }
  return closest
}

/** Temporary maximization never makes the underlying position available. */
export function restingRect(node: CanvasNodeState): Rect {
  return node.preMaximizeOrigin && node.preMaximizeSize
    ? { origin: node.preMaximizeOrigin, size: node.preMaximizeSize }
    : node
}

export function validRect({ origin, size }: Rect): boolean {
  return size.width > 0 && size.height > 0 &&
    [origin.x, origin.y, origin.x + size.width, origin.y + size.height].every(Number.isFinite)
}

export function containsRect(area: Rect, rect: Rect): boolean {
  return rect.origin.x >= area.origin.x && rect.origin.y >= area.origin.y &&
    rect.origin.x + rect.size.width <= area.origin.x + area.size.width &&
    rect.origin.y + rect.size.height <= area.origin.y + area.size.height
}

/** Respect an unobstructed request exactly. For collisions prefer visible space,
 * accepting touching edges when a gutter would force the window offscreen. */
export function clearOrigin(preferred: Point, size: Size, obstacles: readonly Rect[], viewport?: Rect): Point {
  if (!obstacles.some(other => rectsOverlap({ origin: preferred, size }, other))) return preferred
  const padded = obstacles.map(({ origin, size }) => ({
    origin: { x: origin.x - 12, y: origin.y - 12 },
    size: { width: size.width + 24, height: size.height + 24 },
  }))
  if (viewport) {
    const visible = nearestFreePosition(preferred, size, padded, viewport)
      ?? nearestFreePosition(preferred, size, obstacles, viewport)
    if (visible) return visible
  }
  return nearestFreePosition(preferred, size, padded) ?? {
    x: obstacles.reduce((right, node) => Math.max(right, node.origin.x + node.size.width), preferred.x),
    y: preferred.y,
  }
}

/** Translate a set rigidly. The forbidden anchor positions are the union of
 * each member's offsets against each stationary rectangle. Empty space
 * between members remains available to stationary windows. */
export function clearTranslation(nodes: Record<string, CanvasNodeState>, group: string[], preferred: Point): Point | null {
  const anchor = nodes[group[0]]
  if (!anchor || anchor.isPinned || group.some(id => !nodes[id])) return null
  // Locked windows in the group stay where they are; the rest move (REQ-003 AC2).
  const ids = group.filter(id => !nodes[id].isPinned)
  const moving = new Set(ids)
  const fixed = Object.values(nodes).filter(n => !moving.has(n.id)).map(restingRect)
  if (ids.length === 1) return clearOrigin(preferred, anchor.size, fixed)
  const forbidden = ids.flatMap(id => {
    const member = nodes[id]
    return fixed.map(({ origin, size }) => ({
      origin: {
        x: origin.x - member.size.width - (member.origin.x - anchor.origin.x),
        y: origin.y - member.size.height - (member.origin.y - anchor.origin.y),
      },
      size: { width: size.width + member.size.width, height: size.height + member.size.height },
    }))
  })
  return clearOrigin(preferred, { width: 0, height: 0 }, forbidden)
}

export type GeometryUpdate = { id: string; origin?: Point; size?: Size }

/** One interpolation fraction keeps a shared edge together. Find first
 * contact by intersecting the four time intervals of strict overlap. */
function contact(a: Rect, endA: Rect, b: Rect, endB: Rect): number {
  let enter = 0
  let leave = 1
  function edge(start: number, end: number) {
    if (start <= 0 && end <= 0) leave = 0
    else if (start <= 0) enter = Math.max(enter, start / (start - end))
    else if (end <= 0) leave = Math.min(leave, start / (start - end))
  }
  const right = (r: Rect) => r.origin.x + r.size.width
  const bottom = (r: Rect) => r.origin.y + r.size.height
  edge(right(a) - b.origin.x, right(endA) - endB.origin.x)
  edge(right(b) - a.origin.x, right(endB) - endA.origin.x)
  edge(bottom(a) - b.origin.y, bottom(endA) - endB.origin.y)
  edge(bottom(b) - a.origin.y, bottom(endB) - endA.origin.y)
  return enter < leave ? enter : 1
}

export function resizeTogether(
  nodes: Record<string, CanvasNodeState>,
  updates: GeometryUpdate[],
  boundaries: Array<{ rect: Rect; interior: Rect; members: string[] }> = [],
) {
  const targets = new Map<string, Rect>()
  for (const update of updates) {
    const node = nodes[update.id]
    if (!node) continue
    if (node.isPinned || node.preMaximizeOrigin) return nodes
    const rect = { origin: update.origin ?? node.origin, size: update.size ?? node.size }
    if (!validRect(rect)) return nodes
    targets.set(node.id, rect)
  }
  const all = Object.values(nodes)
  let fraction = 1
  for (const [id, rect] of targets) {
    const before = nodes[id]
    for (const boundary of boundaries) {
      if (!boundary.members.includes(id)) {
        fraction = Math.min(fraction, contact(before, rect, boundary.rect, boundary.rect))
        continue
      }
      // The four distances to the interior edges vary linearly with the gesture.
      const area = boundary.interior
      const gaps = (r: Rect) => [
        r.origin.x - area.origin.x,
        r.origin.y - area.origin.y,
        area.origin.x + area.size.width - r.origin.x - r.size.width,
        area.origin.y + area.size.height - r.origin.y - r.size.height,
      ]
      const start = gaps(before)
      gaps(rect).forEach((end, i) => {
        if (end < 0) fraction = Math.min(fraction, Math.max(0, start[i] / (start[i] - end)))
      })
    }
    if (fraction <= 0) return nodes
    for (const other of all) {
      if (other.id === id) continue
      const fixed = restingRect(other)
      fraction = Math.min(fraction, contact(nodes[id], rect, fixed, targets.get(other.id) ?? fixed))
      if (fraction <= 0) return nodes
    }
  }
  const next = { ...nodes }
  const lerp = (a: number, b: number) => (fraction === 1 ? b : a + fraction * (b - a))
  let changed = false
  for (const [id, to] of targets) {
    const n = nodes[id]
    const origin = { x: lerp(n.origin.x, to.origin.x), y: lerp(n.origin.y, to.origin.y) }
    const size = { width: lerp(n.size.width, to.size.width), height: lerp(n.size.height, to.size.height) }
    if (
      origin.x === n.origin.x &&
      origin.y === n.origin.y &&
      size.width === n.size.width &&
      size.height === n.size.height
    )
      continue
    next[id] = { ...n, origin, size }
    changed = true
  }
  // A fractional shared edge can round through its neighbor. Never publish
  // a partially applied resize, even in that case.
  for (const id of targets.keys()) {
    if (all.some((n) => n.id !== id && rectsOverlap(next[id], restingRect(next[n.id])))) return nodes
  }
  return changed ? next : nodes
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.origin.x === b.origin.x && a.origin.y === b.origin.y &&
    a.size.width === b.size.width && a.size.height === b.size.height
}

/** Preserve all pins and already-clear positions before relocating anything.
 * Stable IDs make the result independent of object insertion order. Sections
 * are kept (Spec §7.3): a loose window is moved out of any section, and a
 * member is moved within its own section's interior where there is room, so
 * a repair never makes a valid section invalid. */
export function recoverOverlaps(nodes: Record<string, CanvasNodeState>, sections: readonly CanvasSection[] = []): Record<string, CanvasNodeState> {
  const ordered = Object.keys(nodes).sort().map(id => nodes[id])
  const areaOf = new Map<string, CanvasSection>()
  for (const s of sections) for (const id of s.memberNodeIds) if (nodes[id] && !areaOf.has(id)) areaOf.set(id, s)
  const boxes = sections.map(s => ({ s, rect: { origin: { x: s.bounds.x, y: s.bounds.y }, size: { width: s.bounds.w, height: s.bounds.h } } }))
  const pinned = ordered.filter(n => n.isPinned).map(restingRect)
  const kept: { rect: Rect; area?: CanvasSection }[] = []
  // A window stays clear of every pin, of the windows kept before it in its own
  // area (the open canvas or one section) and of every section it is not in.
  const blocking = (area?: CanvasSection) => [
    ...pinned,
    ...kept.filter(k => k.area === area).map(k => k.rect),
    ...boxes.filter(b => b.s !== area).map(b => b.rect),
  ]
  const relocate: CanvasNodeState[] = []
  for (const node of ordered) {
    if (node.isPinned) continue
    const rect = restingRect(node)
    const area = areaOf.get(node.id)
    if (blocking(area).some(other => rectsOverlap(rect, other))) relocate.push(node)
    else kept.push({ rect, area })
  }
  if (!relocate.length) return nodes
  const result = { ...nodes }
  for (const node of relocate) {
    const rect = restingRect(node)
    const area = areaOf.get(node.id)
    const obstacles = blocking(area)
    const interior = area && {
      origin: { x: area.bounds.x + 24, y: area.bounds.y + 68 },
      size: { width: area.bounds.w - 48, height: area.bounds.h - 92 },
    }
    let origin = interior && nearestFreePosition(rect.origin, rect.size, obstacles, interior)
    if (!origin && interior) {
      // No room inside: stay in the section's columns, further down, clear of
      // everything outside it by the section's padding, so the section can grow
      // to hold it (recoverScene) instead of being dropped.
      // The section grows straight down to the member, so anything outside it
      // in these columns blocks every spot below its top edge.
      const outside = [
        ...kept.filter(k => k.area !== area).map(k => k.rect),
        ...ordered.filter(n => !area.memberNodeIds.includes(n.id) && !relocate.includes(n)).map(restingRect),
        ...boxes.filter(b => b.s !== area).map(b => b.rect),
      ].map(r => ({ origin: { x: r.origin.x - 24, y: r.origin.y - 24 }, size: { width: r.size.width + 48, height: Infinity } }))
      const column = { origin: interior.origin, size: { width: Math.max(interior.size.width, rect.size.width), height: Infinity } }
      origin = nearestFreePosition(rect.origin, rect.size, [...obstacles, ...outside], column)
    }
    // Last resort, outside its own area: clear of every window, whatever area it is in.
    origin ||= clearOrigin(rect.origin, rect.size, area ? [...obstacles, ...kept.filter(k => k.area !== area).map(k => k.rect)] : obstacles)
    kept.push({ rect: { origin, size: rect.size }, area })
    result[node.id] = node.preMaximizeOrigin && node.preMaximizeSize
      ? { ...node, preMaximizeOrigin: origin }
      : { ...node, origin }
  }
  return result
}

export function lockedConflict(nodes: Record<string, CanvasNodeState>) {
  const pinned = Object.values(nodes).filter(n => n.isPinned)
  for (let i = 0; i < pinned.length; i++) {
    for (let j = i + 1; j < pinned.length; j++) {
      if (rectsOverlap(restingRect(pinned[i]), restingRect(pinned[j]))) return [pinned[i], pinned[j]]
    }
  }
  return null
}
