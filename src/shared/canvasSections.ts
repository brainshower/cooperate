import type { CanvasNodeState, CanvasSection, Rect } from './types'
import { recoverOverlaps, rectsOverlap, restingRect, validRect } from './canvasGeometry'

export const SECTION_COLORS = [
  'yellow',
  'gold',
  'orange',
  'red',
  'pink',
  'purple',
  'blue',
  'teal',
  'green',
  'gray',
] as const

/** The longest section name, in characters as a person counts them. */
export const SECTION_NAME_MAX = 60

/** `name` cut to `SECTION_NAME_MAX` characters. Counts what a person sees as one character
 *  (an emoji with modifiers, an accented letter), so a cut never splits one. */
export function limitSectionName(name: string): string {
  if (name.length <= SECTION_NAME_MAX) return name
  const characters = sectionNameCharacters(name)
  return characters.length <= SECTION_NAME_MAX ? name : characters.slice(0, SECTION_NAME_MAX).join('').trimEnd()
}

/** `name` as the characters a person counts. */
export function sectionNameCharacters(name: string): string[] {
  return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name), (s) => s.segment)
}

/** The name field's next value: typing into a full name adds nothing, wherever the caret is;
 *  any other change over the limit (a paste) is cut to its first `SECTION_NAME_MAX` characters. */
export function nextSectionName(current: string, typed: string): string {
  const cut = limitSectionName(typed)
  return cut !== typed && sectionNameCharacters(current).length >= SECTION_NAME_MAX ? current : cut
}

/** A section record whose name may be too long (a file, another screen), with its name cut. */
function limitedSection<T>(raw: T): T {
  const name = (raw as { name?: unknown } | null)?.name
  return typeof name === 'string' && limitSectionName(name) !== name ? { ...raw, name: limitSectionName(name) } : raw
}

/** Every section's name within `SECTION_NAME_MAX`, for names that arrive from another screen. */
export function limitSectionNames(sections: CanvasSection[]): CanvasSection[] {
  return sections.map(limitedSection)
}

export function sectionRect({ bounds: { x, y, w, h } }: CanvasSection): Rect {
  return { origin: { x, y }, size: { width: w, height: h } }
}

export function sectionInterior(section: CanvasSection): Rect {
  const { x, y, w, h } = section.bounds
  return { origin: { x: x + 24, y: y + 68 }, size: { width: w - 48, height: h - 92 } }
}

// Moving the frame and its windows adds the same delta to different origins.
// At fractional zoom their independently calculated edges can differ by a few
// floating-point steps. Never apply this allowance to collisions or saved positions.
export const SECTION_EPSILON = 1e-7

/** Largest distance a member extends past its padded interior, in canvas units. */
export function memberOverflow(area: Rect, member: Rect): number {
  return Math.max(
    0,
    area.origin.x - member.origin.x,
    area.origin.y - member.origin.y,
    (member.origin.x + member.size.width) - (area.origin.x + area.size.width),
    (member.origin.y + member.size.height) - (area.origin.y + area.size.height),
  )
}

function memberFits(area: Rect, member: Rect): boolean {
  return memberOverflow(area, member) <= SECTION_EPSILON
}

export function isSection(record: unknown): record is CanvasSection {
  const s = record as CanvasSection
  return (
    !!s &&
    typeof s.id === 'string' &&
    !!s.id &&
    typeof s.name === 'string' &&
    !!s.name.trim() &&
    !!s.bounds &&
    validRect(sectionRect(s)) &&
    SECTION_COLORS.includes(s.colorKey) &&
    (s.appearance === 'outline' || s.appearance === 'tinted') &&
    Array.isArray(s.memberNodeIds) &&
    s.memberNodeIds.every((id) => typeof id === 'string' && !!id) &&
    new Set(s.memberNodeIds).size === s.memberNodeIds.length
  )
}

/** Discard bad containers without discarding their windows. Live writes
 * are validated strictly, only file import normalizes stale metadata. */
export function restoreSections(input: unknown, nodes: Record<string, CanvasNodeState>): CanvasSection[] {
  return restoreSectionRecords(input, nodes).sections
}

/** `restoreSections`, also saying which of the input records each kept section came from. */
export function restoreSectionRecords(input: unknown, nodes: Record<string, CanvasNodeState>): { sections: CanvasSection[]; from: number[] } {
  if (!Array.isArray(input)) return { sections: [], from: [] }
  const kept: CanvasSection[] = []
  const from: number[] = []
  const claimed = new Set<string>()
  for (const [index, item] of input.entries()) {
    const raw = limitedSection(item as CanvasSection)
    if (!raw || !Array.isArray(raw.memberNodeIds)) continue
    const section: CanvasSection = {
      ...raw,
      colorKey: SECTION_COLORS.includes(raw.colorKey) ? raw.colorKey : 'teal',
      appearance: raw.appearance === 'tinted' ? 'tinted' : 'outline',
      memberNodeIds: [...new Set(raw.memberNodeIds.filter((id) => Object.hasOwn(nodes, id) && !claimed.has(id)))],
    }
    if (!isSection(section)) continue
    const rect = sectionRect(section)
    if (kept.some((s) => s.id === section.id || rectsOverlap(rect, sectionRect(s)))) continue
    const members = new Set(section.memberNodeIds)
    const area = sectionInterior(section)
    if (
      Object.values(nodes).some((n) =>
        members.has(n.id) ? !memberFits(area, restingRect(n)) : rectsOverlap(rect, restingRect(n)),
      )
    )
      continue
    kept.push(section)
    from.push(index)
    members.forEach((id) => claimed.add(id))
  }
  return { sections: kept, from }
}

/** The section records as a load reads them before any window is repaired. The records
 * a plain load keeps come first: their windows, space and ids are theirs. Any other record
 * is read as far as it can be without judging where windows sit (unknown colors and
 * appearances defaulted, members existing and not already owned) and kept only where it
 * conflicts with none of those, so the repair may still make it valid (Spec §7.3). */
export function normalizeSections(input: unknown, nodes: Record<string, CanvasNodeState>): CanvasSection[] {
  if (!Array.isArray(input)) return []
  const plain = restoreSectionRecords(input, nodes)
  const placed = new Map(plain.from.map((index, k) => [index, plain.sections[k]]))
  const kept = [...plain.sections]
  const claimed = new Set(kept.flatMap((s) => s.memberNodeIds))
  for (const [index, item] of input.entries()) {
    if (placed.has(index)) continue
    const raw = limitedSection(item as CanvasSection)
    if (!raw || !Array.isArray(raw.memberNodeIds)) continue
    // A record listing a window another section owns is stale: it is never trimmed into a
    // section of its own.
    if (raw.memberNodeIds.some((id) => claimed.has(id))) continue
    const section: CanvasSection = {
      ...raw,
      colorKey: SECTION_COLORS.includes(raw.colorKey) ? raw.colorKey : 'teal',
      appearance: raw.appearance === 'tinted' ? 'tinted' : 'outline',
      memberNodeIds: [...new Set(raw.memberNodeIds.filter((id) => Object.hasOwn(nodes, id)))],
    }
    if (!isSection(section)) continue
    if (kept.some((s) => s.id === section.id || rectsOverlap(sectionRect(section), sectionRect(s)))) continue
    kept.push(section)
    placed.set(index, section)
    section.memberNodeIds.forEach((id) => claimed.add(id))
  }
  return [...placed.entries()].sort(([a], [b]) => a - b).map(([, section]) => section)
}

export function retainMembers(sections: CanvasSection[], nodes: Record<string, CanvasNodeState>): CanvasSection[] {
  return sections.map((section) => {
    const ids = section.memberNodeIds.filter((id) => Object.hasOwn(nodes, id))
    return ids.length === section.memberNodeIds.length ? section : { ...section, memberNodeIds: ids }
  })
}

import type { Point } from './types'
import { clearOrigin, nearestFreePosition } from './canvasGeometry'

export type Scene = { nodes: Record<string, CanvasNodeState>; sections: CanvasSection[] }
type Bounds = CanvasSection['bounds']
export function owner(sections: CanvasSection[], id: string) {
  return sections.find((s) => s.memberNodeIds.includes(id))
}
export function sectionAt(sections: CanvasSection[], p: Point) {
  return sections.find(({ bounds: b }) => p.x >= b.x && p.y >= b.y && p.x < b.x + b.w && p.y < b.y + b.h)
}
export function fitTarget(
  state: Scene & { selection: string[]; activeSectionId?: string | null; zoomSectionId?: string | null },
  explicit?: string,
) {
  // A title click, unlike focusing a member, explicitly selects the section.
  const title = explicit ?? state.zoomSectionId
  if (title) return state.sections.find((s) => s.id === title && s.memberNodeIds.length)
  if (state.selection.length < 2) return undefined
  return state.sections.find((s) => state.selection.every((id) => s.memberNodeIds.includes(id)))
}
export function enclose(rects: Rect[], side = 0, top = side): Bounds {
  const x = Math.min(...rects.map((r) => r.origin.x)) - side,
    y = Math.min(...rects.map((r) => r.origin.y)) - top
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.origin.x + r.size.width)) + side - x,
    h: Math.max(...rects.map((r) => r.origin.y + r.size.height)) + side - y,
  }
}
export function paddedBounds(nodes: CanvasNodeState[], create = false) {
  return enclose(nodes.map(restingRect), create ? 28 : 24, create ? 80 : 68)
}
export function outside(state: Scene, s: CanvasSection) {
  return [
    ...state.sections.filter((o) => o.id !== s.id).map(sectionRect),
    ...Object.values(state.nodes)
      .filter((n) => !s.memberNodeIds.includes(n.id))
      .map(restingRect),
  ]
}
export function replaceSection(state: Scene, section: CanvasSection) {
  return state.sections.map((s) => (s.id === section.id ? section : s))
}
export function translated(n: CanvasNodeState, dx: number, dy: number) {
  const key = n.preMaximizeOrigin && n.preMaximizeSize ? 'preMaximizeOrigin' : 'origin'
  const p = n[key]!
  return { ...n, [key]: { x: p.x + dx, y: p.y + dy } }
}
export function moveSection(state: Scene, s: CanvasSection, delta: Point) {
  // A locked member is locked within its section and travels with it (INV-03).
  if (s.memberNodeIds.some((id) => !state.nodes[id])) return null
  const { origin, size } = sectionRect(s)
  const p = clearOrigin({ x: origin.x + delta.x, y: origin.y + delta.y }, size, outside(state, s))
  const nodes = { ...state.nodes }
  for (const id of s.memberNodeIds) nodes[id] = translated(nodes[id], p.x - origin.x, p.y - origin.y)
  return { nodes, sections: replaceSection(state, { ...s, bounds: { ...s.bounds, ...p } }) }
}
export function resizeSection(state: Scene, s: CanvasSection, corner: string, d: Point) {
  const { x, y, w, h } = s.bounds
  const min = s.memberNodeIds.length ? paddedBounds(s.memberNodeIds.map((id) => state.nodes[id])) : undefined
  const l = corner.includes('w') ? Math.min(x + d.x, x + w - 200, min?.x ?? Infinity) : x
  const t = corner.includes('n') ? Math.min(y + d.y, y + h - 120, min?.y ?? Infinity) : y
  const r = corner.includes('e') ? Math.max(x + w + d.x, x + 200, min ? min.x + min.w : -Infinity) : x + w
  const b = corner.includes('s') ? Math.max(y + h + d.y, y + 120, min ? min.y + min.h : -Infinity) : y + h
  const bounds = { x: l, y: t, w: r - l, h: b - t }
  return outside(state, s).some((o) => rectsOverlap(sectionRect({ ...s, bounds }), o)) ? s.bounds : bounds
}

// A drop owns the whole rigid group or none of it. Try existing interior
// space before proposing any boundary expansion.
export function planMembership(state: Scene, ids: string[], p: Point, destination: string | null) {
  const source = owner(state.sections, ids[0])
  const target = state.sections.find((s) => s.id === destination)
  if (
    (destination && !target) ||
    ids.some((id) => !state.nodes[id] || state.nodes[id].isPinned || owner(state.sections, id) !== source)
  )
    return null
  const group = enclose(ids.map((id) => restingRect(state.nodes[id])))
  const first = restingRect(state.nodes[ids[0]]).origin
  const size = { width: group.w, height: group.h }
  const wanted = { x: p.x + group.x - first.x, y: p.y + group.y - first.y }
  const fixed = Object.values(state.nodes)
    .filter((n) => !ids.includes(n.id))
    .map(restingRect)
  let sections = state.sections
  let next: Point
  if (target) {
    const area = sectionInterior(target)
    const peers = target.memberNodeIds.filter((id) => !ids.includes(id)).map((id) => restingRect(state.nodes[id]))
    const inside = nearestFreePosition(wanted, size, peers, area)
    next =
      inside ??
      clearOrigin({ x: Math.max(wanted.x, area.origin.x), y: Math.max(wanted.y, area.origin.y) }, size, peers)
    const bounds = inside
      ? target.bounds
      : enclose([
          sectionRect(target),
          {
            origin: { x: next.x - 24, y: next.y - 68 },
            size: { width: size.width + 48, height: size.height + 92 },
          },
        ])
    const updated = {
      ...target,
      bounds,
      memberNodeIds: source === target ? target.memberNodeIds : [...target.memberNodeIds, ...ids],
    }
    if (outside(state, updated).some((o) => rectsOverlap(sectionRect(updated), o))) return null
    sections = replaceSection(state, updated)
  } else next = clearOrigin(wanted, size, [...fixed, ...sections.map(sectionRect)])
  if (source && source !== target)
    sections = sections.map((s) =>
      s === source ? { ...s, memberNodeIds: s.memberNodeIds.filter((id) => !ids.includes(id)) } : s,
    )
  return { origin: { x: next.x - group.x + first.x, y: next.y - group.y + first.y }, sections }
}

/** Repair overlapping windows and keep every section that held before: a
 * section grows to enclose a member the repair had to move further down in it
 * (Spec §7.3 "Preserve valid containers"). Returns the inputs when nothing moved. */
export function recoverScene(nodes: Record<string, CanvasNodeState>, sections: CanvasSection[]): Scene {
  const repaired = recoverOverlaps(nodes, sections)
  if (repaired === nodes) return { nodes, sections }
  const result = { ...repaired }
  const final = sections.slice()
  const released: string[] = []
  sections.forEach((section, i) => {
    const members = section.memberNodeIds.filter((id) => result[id]).map((id) => restingRect(result[id]))
    if (!members.length) return
    const need = enclose(members, 24, 68)
    const b = section.bounds
    const bounds = {
      x: Math.min(b.x, need.x),
      y: Math.min(b.y, need.y),
      w: Math.max(b.x + b.w, need.x + need.w) - Math.min(b.x, need.x),
      h: Math.max(b.y + b.h, need.y + need.h) - Math.min(b.y, need.y),
    }
    if (bounds.x === b.x && bounds.y === b.y && bounds.w === b.w && bounds.h === b.h) return
    const rect = { origin: { x: bounds.x, y: bounds.y }, size: { width: bounds.w, height: bounds.h } }
    // Clear of every window outside it and of every other section as it stands now,
    // grown or not, so two sections never grow into each other.
    const blocked =
      Object.values(result).some((n) => !section.memberNodeIds.includes(n.id) && rectsOverlap(rect, restingRect(n))) ||
      final.some((o, k) => k !== i && rectsOverlap(rect, sectionRect(o)))
    if (!blocked) {
      final[i] = { ...section, bounds }
      return
    }
    // It cannot grow: keep the section as it is, and let go of the members the
    // repair had to move out of its interior.
    const area = sectionInterior(section)
    const keep = section.memberNodeIds.filter((id) => result[id] && memberFits(area, restingRect(result[id])))
    released.push(...section.memberNodeIds.filter((id) => result[id] && !keep.includes(id)))
    final[i] = { ...section, memberNodeIds: keep }
  })
  // A window let go of is a loose window now: clear of every section's frame and
  // of every other window (INV-02).
  for (const id of released) {
    const rect = restingRect(result[id])
    const obstacles = [
      ...final.map(sectionRect),
      ...Object.values(result).filter((n) => n.id !== id).map(restingRect),
    ]
    const origin = clearOrigin(rect.origin, rect.size, obstacles)
    if (origin === rect.origin) continue
    const node = result[id]
    result[id] = node.preMaximizeOrigin && node.preMaximizeSize ? { ...node, preMaximizeOrigin: origin } : { ...node, origin }
  }
  // Only sections a load would keep as they are: nothing invalid is ever kept or saved.
  const valid = new Set(restoreSections(final, result).map((s) => s.id))
  return { nodes: result, sections: final.filter((s) => valid.has(s.id)) }
}

/** What a load shows (Spec §7.3), the same on a screen and on the server: section records
 * normalized, overlapping windows repaired with the sections kept where possible, and any
 * section still invalid discarded with its windows left loose. `moved` says whether a
 * window was moved, which is what the repair notice reports. */
export function loadScene(nodes: Record<string, CanvasNodeState>, rawSections: unknown): Scene & { moved: boolean } {
  let sections = normalizeSections(rawSections, nodes)
  // Each pass repairs for the sections still in play. A section the repair could not
  // make valid is dropped and the repair is made again without it, so no window is
  // moved for a section that is then discarded. The set only shrinks, so this ends.
  for (;;) {
    const scene = recoverScene(nodes, sections)
    // No window had to move: exactly what a plain load keeps.
    if (scene.nodes === nodes) return { nodes, sections: restoreSections(rawSections, nodes), moved: false }
    const kept = restoreSections(scene.sections, scene.nodes)
    const ids = new Set(kept.map((section) => section.id))
    if (sections.every((section) => ids.has(section.id))) return { nodes: scene.nodes, sections: kept, moved: true }
    sections = sections.filter((section) => ids.has(section.id))
  }
}
