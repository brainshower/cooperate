// =============================================================================
// The workspace's canvas layout as changes (Always-On Server REQ-019, REQ-022;
// Spec §7.3): a screen sends what it changed as intents, one per panel, canvas
// node or dock zone; the server app applies them to its model, saves the
// layout and sends the same intents to every other screen.
//
// Shared and per-screen. A layout (`workspace.json`) holds both: panels, their
// canvas nodes and the dock zones are the workspace's; each canvas's zoom and
// view position, and the dock zones' sizes, are the screen's own and are never
// carried by an intent. Selection and focus aren't in the layout at all.
//
// Intents are keyed by what they change, so applying one twice is the same as
// once, and two screens changing different things never undo each other. Two
// screens changing the same thing: the later intent wins (control, REQ-020,
// comes later and decides who may change things at all).
//
// Pure functions on ProjectWorkspaceFile; no I/O.
// =============================================================================

import { isSection, limitSectionNames, restoreSectionRecords, SECTION_EPSILON } from './canvasSections'
import { rectsOverlap, restingRect, sameRect, validRect } from './canvasGeometry'
import type { CanvasSection, CanvasNodeState, CanvasSnapshot, DockLayoutNode, DockStateSnapshot, DockZoneState, ProjectPanelRef, ProjectWorkspaceFile, WindowDockState } from './types'

export type LayoutIntent =
  /** A panel opened, or one of its fields changed (title, name, file, page…). */
  | { op: 'panel.put'; panelId: string; ref: ProjectPanelRef }
  | { op: 'panel.remove'; panelId: string }
  /** A canvas node placed, moved or resized, or its tabs changed. */
  | { op: 'node.put'; canvasId: string; node: CanvasNodeState }
  | { op: 'sections.set'; canvasId: string; sections: CanvasSection[] }
  | { op: 'node.remove'; canvasId: string; nodeId: string }
  /** A canvas added (its nodes come as node.put) or removed. */
  | { op: 'canvas.put'; canvasId: string }
  | { op: 'canvas.remove'; canvasId: string }
  /** What the window's dock zones hold and whether each shows (not their sizes). */
  | { op: 'dock.set'; zones: Record<keyof WindowDockState, { visible: boolean; layout: DockLayoutNode | null }> }
  /** The workspace's name and colour. */
  | { op: 'meta.set'; name: string; color: string; nameIsDefault?: boolean }

const ZONES: Array<keyof WindowDockState> = ['left', 'right', 'bottom', 'center']

/** JSON with every object's keys in order, so equal content compares equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(key => (value as Record<string, unknown>)[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** A dock tree with its generated ids taken out: two screens' trees of the same panels compare equal.
 *  Which tab is in front is not compared: it is each screen's own (REQ-022), so a tab switch sends nothing. */
function shapeOf(node: DockLayoutNode | null | undefined): unknown {
  if (!node) return null
  if (node.type === 'tabs') return { t: node.panelIds }
  return { d: node.direction, c: node.children.map(shapeOf), r: node.ratios.map(r => Math.round(r * 1000) / 1000) }
}

/** What of a node is the workspace's, in a form that compares equal across screens.
 *  Its stacking order is not: focusing a node raises it, and focus is each screen's
 *  (REQ-022). A node that changes otherwise still goes with its order. */
function nodeShape(node: CanvasNodeState): string {
  const { animationState: _animation, zOrder: _stacking, dockLayout, ...rest } = node
  return stable({ ...rest, dockLayout: shapeOf(dockLayout) })
}

/** Compare only the shared data of two canvas snapshots. This is also the
 * proof needed before dropping local history on a refused write. */
type WorkspaceScene = { nodes: Record<string, CanvasNodeState>; sections: CanvasSection[] }
export function sameSharedScene(before: WorkspaceScene, after: WorkspaceScene): boolean {
  if (stable(before.sections) !== stable(after.sections)) return false
  const ids = Object.keys(before.nodes)
  return ids.length === Object.keys(after.nodes).length && ids.every(id =>
    Object.hasOwn(after.nodes, id) && nodeShape(before.nodes[id]) === nodeShape(after.nodes[id]))
}

function refShape(ref: ProjectPanelRef | undefined): string {
  if (!ref) return ''
  return stable(ref)
}

function dockZones(dock: DockStateSnapshot | undefined): Extract<LayoutIntent, { op: 'dock.set' }>['zones'] | null {
  if (!dock?.zones) return null
  const out = {} as Extract<LayoutIntent, { op: 'dock.set' }>['zones']
  for (const zone of ZONES) {
    const state = dock.zones[zone]
    out[zone] = { visible: !!state?.visible, layout: state?.layout ?? null }
  }
  return out
}

function dockShape(dock: DockStateSnapshot | undefined): string {
  const zones = dockZones(dock)
  if (!zones) return ''
  return stable(ZONES.map(zone => [zones[zone].visible, shapeOf(zones[zone].layout)]))
}

/**
 * The intents that turn `prev` into `next`, for the shared part only. `prev`
 * null: everything in `next` is new. Removals come first, then additions and
 * changes, then the dock zones (which name panels the additions placed).
 */
export function diffLayouts(prev: ProjectWorkspaceFile | null, next: ProjectWorkspaceFile): LayoutIntent[] {
  const out: LayoutIntent[] = []
  const before = prev ?? { version: 1, name: '', color: '' } as ProjectWorkspaceFile
  const prevPanels = before.panels ?? {}
  const nextPanels = next.panels ?? {}
  const prevCanvases = before.canvases ?? {}
  const nextCanvases = next.canvases ?? {}

  for (const [canvasId, canvas] of Object.entries(prevCanvases)) {
    const after = nextCanvases[canvasId]
    if (!after) { out.push({ op: 'canvas.remove', canvasId }); continue }
    for (const nodeId of Object.keys(canvas.canvasNodes ?? {})) {
      if (!after.canvasNodes?.[nodeId]) out.push({ op: 'node.remove', canvasId, nodeId })
    }
  }
  for (const panelId of Object.keys(prevPanels)) {
    if (!nextPanels[panelId]) out.push({ op: 'panel.remove', panelId })
  }
  for (const [panelId, ref] of Object.entries(nextPanels)) {
    if (refShape(prevPanels[panelId]) !== refShape(ref)) out.push({ op: 'panel.put', panelId, ref })
  }
  for (const [canvasId, canvas] of Object.entries(nextCanvases)) {
    const was = prevCanvases[canvasId]
    if (!was) out.push({ op: 'canvas.put', canvasId })
    if (stable(was?.sections ?? []) !== stable(canvas.sections ?? [])) {
      out.push({ op: 'sections.set', canvasId, sections: canvas.sections ?? [] })
    }
    for (const [nodeId, node] of Object.entries(canvas.canvasNodes ?? {})) {
      const old = was?.canvasNodes?.[nodeId]
      if (!old || nodeShape(old) !== nodeShape(node)) out.push({ op: 'node.put', canvasId, node: stripNode(node) })
    }
  }
  const zones = dockZones(next.dockState)
  if (zones && dockShape(before.dockState) !== dockShape(next.dockState)) out.push({ op: 'dock.set', zones })
  if (prev === null || before.name !== next.name || before.color !== next.color || before.nameIsDefault !== next.nameIsDefault) {
    out.push({ op: 'meta.set', name: next.name, color: next.color, ...(next.nameIsDefault !== undefined ? { nameIsDefault: next.nameIsDefault } : {}) })
  }
  return out
}

function stripNode(node: CanvasNodeState): CanvasNodeState {
  const { animationState: _animation, ...rest } = node
  return structuredClone(rest)
}

function emptyZone(position: DockZoneState['position']): DockZoneState {
  return { position, visible: position === 'center', size: position === 'center' ? 0 : position === 'bottom' ? 240 : position === 'left' ? 260 : 320, layout: null }
}

/**
 * `ws` with `intents` applied, in order. Each screen's own view (zoom, view
 * position, dock zone sizes) is kept as it is in `ws`; a canvas new to `ws`
 * starts at zoom 1 at the origin. An intent about something already gone does
 * nothing. `ws` is not changed.
 */
export function applyLayoutIntents(ws: ProjectWorkspaceFile, intents: readonly LayoutIntent[]): ProjectWorkspaceFile {
  const out: ProjectWorkspaceFile = structuredClone(ws)
  for (const intent of intents) {
    switch (intent.op) {
      case 'panel.put':
        out.panels = { ...(out.panels ?? {}), [intent.panelId]: structuredClone(intent.ref) }
        break
      case 'panel.remove':
        if (out.panels) delete out.panels[intent.panelId]
        break
      case 'canvas.put':
        out.canvases ??= {}
        out.canvases[intent.canvasId] ??= { id: intent.canvasId, canvasNodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }
        break
      case 'canvas.remove':
        if (out.canvases) delete out.canvases[intent.canvasId]
        break
      case 'node.put': {
        out.canvases ??= {}
        const canvas = out.canvases[intent.canvasId] ??= { id: intent.canvasId, canvasNodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }
        canvas.canvasNodes = { ...canvas.canvasNodes, [intent.node.id]: stripNode(intent.node) }
        break
      }
      case 'sections.set': {
        const canvas = out.canvases?.[intent.canvasId]
        // A screen of another version may send a longer name: every screen keeps the same, cut name.
        if (canvas) canvas.sections = limitSectionNames(structuredClone(intent.sections))
        break
      }
      case 'node.remove': {
        const canvas = out.canvases?.[intent.canvasId]
        if (canvas) delete canvas.canvasNodes[intent.nodeId]
        break
      }
      case 'dock.set': {
        const zones = (out.dockState?.zones ?? {}) as Partial<WindowDockState>
        const next = {} as WindowDockState
        for (const zone of ZONES) {
          const own = zones[zone] ?? emptyZone(zone)
          next[zone] = { ...own, visible: intent.zones[zone]?.visible ?? own.visible, layout: structuredClone(intent.zones[zone]?.layout ?? null) }
        }
        out.dockState = { ...(out.dockState ?? {}), zones: next }
        break
      }
      case 'meta.set':
        out.name = intent.name
        out.color = intent.color
        if (intent.nameIsDefault !== undefined) out.nameIsDefault = intent.nameIsDefault
        else delete out.nameIsDefault
        break
    }
  }
  // The last panel closed on purpose: an empty canvas isn't taken for a lost one (issue #220 guard).
  const canvases = Object.values(out.canvases ?? {})
  if (canvases.length > 0 && canvases.every(canvas => Object.keys(canvas.canvasNodes).length === 0) && intents.some(i => i.op === 'node.remove' || i.op === 'panel.remove')) out.canvasesEmptied = true
  else if (intents.some(i => i.op === 'node.put')) delete out.canvasesEmptied
  return out
}

/**
 * `incoming` (a dock tree from another screen) with this screen's front tabs kept:
 * each tab group shows the panel this screen had in front when that panel is
 * still in the group (REQ-022: which tab is in front is each screen's own).
 */
export function keepFrontTabs(incoming: DockLayoutNode | null, own: DockLayoutNode | null | undefined): DockLayoutNode | null {
  if (!incoming || !own) return incoming
  const front = new Set<string>()
  const collect = (node: DockLayoutNode) => {
    if (node.type === 'tabs') { const id = node.panelIds[node.activeIndex]; if (id) front.add(id) }
    else node.children.forEach(collect)
  }
  collect(own)
  const keep = (node: DockLayoutNode): DockLayoutNode => {
    if (node.type !== 'tabs') return { ...node, children: node.children.map(keep) }
    const index = node.panelIds.findIndex(id => front.has(id))
    return index >= 0 && index !== node.activeIndex ? { ...node, activeIndex: index } : node
  }
  return keep(incoming)
}

/** True for a well-formed intent (what arrives from a screen is checked before it is applied). */
export function isLayoutIntent(value: unknown): value is LayoutIntent {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  const id = (key: string) => typeof v[key] === 'string' && (v[key] as string).length > 0
  switch (v.op) {
    case 'panel.put': return id('panelId') && !!v.ref && typeof v.ref === 'object' && typeof (v.ref as { type?: unknown }).type === 'string'
    case 'panel.remove': return id('panelId')
    case 'node.put': {
      const node = v.node as CanvasNodeState | undefined
      return id('canvasId') && !!node && typeof node.id === 'string' && !!node.id && !!node.origin && !!node.size && validRect(node)
        && !!node.dockLayout && !!node.preMaximizeOrigin === !!node.preMaximizeSize && validRect(restingRect(node))
    }
    case 'sections.set': return id('canvasId') && Array.isArray(v.sections) && v.sections.every(isSection)
    case 'node.remove': return id('canvasId') && id('nodeId')
    case 'canvas.put': case 'canvas.remove': return id('canvasId')
    case 'dock.set': return !!v.zones && typeof v.zones === 'object'
    case 'meta.set': return typeof v.name === 'string' && typeof v.color === 'string'
    default: return false
  }
}

/** The origin of the server's own overlap repair: every screen showing the workspace says so (REQ-016). */
export const REPAIR_ORIGIN = 'server:repair'

/** A numbered change as a window gets it, for the workspace at `rootPath` (in that app's terms). */
export interface LayoutChangeEvent {
  rootPath: string
  seq: number
  intents: LayoutIntent[]
  /** Who sent it; ends with `:<viewId>` for a view's own change. */
  origin: string
  /** The view lost changes (a reconnect): ask for the layout again. */
  resync?: true
}

/** What `layoutSnapshot` answers. */
export type LayoutSnapshotAnswer =
  | { live: false }
  | {
    live: true; layout: ProjectWorkspaceFile | null; seq: number
    /** Nothing saved yet and no window of the server app shows the folder: this
     *  screen gives the model its layout (`layoutApply` with `onlyIfEmpty`). */
    seedHere?: true
    /** Answering this ask repaired overlapping windows: say so here (REQ-016). */
    repaired?: true
  }

/** A locked window may move only with its whole section (INV-03): it stays a
 * member of the same section, its size is unchanged and it moves by the
 * section's own translation. */
function carried(previous: CanvasSnapshot, canvas: CanvasSnapshot, id: string, old: CanvasNodeState, n: CanvasNodeState): boolean {
  const before = previous.sections?.find(s => s.memberNodeIds.includes(id))
  const after = before && canvas.sections?.find(s => s.id === before.id && s.memberNodeIds.includes(id))
  if (!before || !after || after.bounds.w !== before.bounds.w || after.bounds.h !== before.bounds.h) return false
  const from = restingRect(old), to = restingRect(n)
  const dx = after.bounds.x - before.bounds.x
  const dy = after.bounds.y - before.bounds.y
  // Only a translating section can carry a pin. On a stationary axis the
  // window must stay exactly where it was.
  const follows = (delta: number, shift: number) =>
    shift === 0 ? delta === 0 : Math.abs(delta - shift) <= SECTION_EPSILON
  return from.size.width === to.size.width && from.size.height === to.size.height &&
    follows(to.origin.x - from.origin.x, dx) && follows(to.origin.y - from.origin.y, dy)
}

/** Validate the complete post-state, never an intermediate node.put. Older
 * writers without a base revision may not alter section-bearing canvases. */
export function acceptsGeometry(before: ProjectWorkspaceFile | null, after: ProjectWorkspaceFile,
  intents: readonly LayoutIntent[], revisionKnown: boolean): boolean {
  const touched = new Set(intents.flatMap(i => 'canvasId' in i ? [i.canvasId] : []))
  for (const id of touched) {
    const previous = before?.canvases?.[id]
    const canvas = after.canvases?.[id]
    if (!revisionKnown && (previous?.sections?.length || canvas?.sections?.length)) return false
    if (!canvas) continue
    const nodes = Object.values(canvas.canvasNodes)
    const changed = new Set<string>()
    for (const n of nodes) {
      if (!validRect(n) || !validRect(restingRect(n))) return false
      const old = previous?.canvasNodes[n.id]
      if (old && sameRect(restingRect(old), restingRect(n))) continue
      if (old?.isPinned && !carried(previous!, canvas, n.id, old, n) && (n.isPinned || !Object.values(previous!.canvasNodes).some(other =>
        other.id !== n.id && other.isPinned && rectsOverlap(restingRect(old), restingRect(other))))) return false
      changed.add(n.id)
    }
    for (const node of nodes) {
      if (!changed.has(node.id)) continue
      if (nodes.some(other => other.id !== node.id && rectsOverlap(restingRect(node), restingRect(other)))) return false
    }
    if (canvas.sections?.length) {
      // Every section must stay valid with all its members, except a record that was
      // already damaged or invalid before this change and that the change left as it
      // was: a bad record in the file never freezes the canvas.
      const kept = restoreSectionRecords(canvas.sections, canvas.canvasNodes)
      const whole = new Set(kept.from.filter((index, k) => kept.sections[k].memberNodeIds.length === canvas.sections![index].memberNodeIds.length))
      // Records that were bad before, by content and count: each may stay, untouched, once.
      const badBefore = new Map<string, number>()
      if (previous?.sections) {
        const keptBefore = new Set(restoreSectionRecords(previous.sections, previous.canvasNodes).from)
        previous.sections.forEach((record, index) => {
          if (keptBefore.has(index)) return
          const key = JSON.stringify(record)
          badBefore.set(key, (badBefore.get(key) ?? 0) + 1)
        })
      }
      for (const [index, record] of canvas.sections.entries()) {
        if (whole.has(index)) continue
        const key = JSON.stringify(record)
        const left = badBefore.get(key) ?? 0
        if (!left) return false
        badBefore.set(key, left - 1)
      }
    }
  }
  return true
}
