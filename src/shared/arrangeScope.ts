import { owner, sectionRect, type Scene } from './canvasSections'
import { restingRect } from './canvasGeometry'
import type { CanvasSection, Rect } from './types'

export interface Unit extends Rect {
  ids: string[]
  section?: CanvasSection
  index: number
  key: string
}
export type Context = { heading?: string; pointer?: string | null; entire?: boolean }
export type Scope = {
  units: Unit[]
  parent?: CanvasSection
  global: boolean
  selection: boolean
  reason?: 'mixed' | 'few'
}

export function resolveScope(
  state: Scene & { selection: string[]; activeSectionId?: string | null },
  context: Context = {},
): Scope {
  const { nodes, sections, selection } = state
  const all = Object.keys(nodes)
  const selected = !context.entire && !context.heading && selection.length >= 2
  const owners = new Set(selection.map((id) => owner(sections, id)))
  const mixed = selected && owners.size > 1
  if (mixed && (!all.every((id) => selection.includes(id)) || selection.some((id) => !nodes[id])))
    return { units: [], reason: 'mixed', global: false, selection: true }
  const id = context.heading ?? (context.pointer === undefined ? state.activeSectionId : context.pointer)
  const parent =
    context.entire || mixed
      ? undefined
      : selected
        ? owner(sections, selection[0])
        : sections.find((s) => s.id === id)
  if (context.heading && !parent) return { units: [], reason: 'few', global: false, selection: false }
  const global = !parent && (!selected || mixed)
  const units: Unit[] = []
  const ids = global
    ? all.filter((id) => !owner(sections, id))
    : selected
      ? selection
      : (parent?.memberNodeIds ?? [])
  for (const key of ids) {
    const n = nodes[key]
    if (n && !n.isPinned) units.push({ ...restingRect(n), key, index: n.creationIndex, ids: [key] })
  }
  if (global)
    sections.forEach((section, i) => {
      units.push({
        ...sectionRect(section),
        section,
        key: 'section:' + section.id,
        index: Math.min(
          ...section.memberNodeIds.map((id) => nodes[id].creationIndex),
          Number.MAX_SAFE_INTEGER - sections.length + i,
        ),
        ids: section.memberNodeIds,
      })
    })
  return { units, global, parent, selection: selected && !global, reason: units.length < 2 ? 'few' : undefined }
}
