// =============================================================================
// The workspace's saved layout (`<folder>/.cooperate/workspace.json`) as the
// server app changes it with no window (Always-On Server REQ-007, Spec §7.3,
// Phase A form): panels the agent opens are placed on the workspace's main
// canvas, and every screen shows them when it next opens the workspace.
//
// Pure functions on ProjectWorkspaceFile; reading and writing the file is the
// caller's (projectWorkspaceStore.ts's queue, one writer at a time).
// =============================================================================

import { retainMembers, sectionRect } from '../../shared/canvasSections'
import { clearOrigin, restingRect } from '../../shared/canvasGeometry'
import { getSharedPanelDef } from '../../shared/panels'
import type {
  CanvasNodeState, CanvasSnapshot, DockLayoutNode, DockZoneState, ProjectPanelRef, ProjectWorkspaceFile, WindowDockState,
} from '../../shared/types'

/** What the agent opens with no window. Paths are relative to the workspace folder. */
export interface NewPanel {
  panelId: string
  type: 'terminal' | 'browser' | 'editor' | 'document' | 'cateAgent' | Viewer['type']
  title: string
  name?: string
  creatorActorId?: string
  /** Editor: the file, relative to the workspace folder. */
  filePath?: string
  /** Browser: the page. */
  url?: string
  /** A viewer: what it shows. */
  viewer?: Viewer
}

/** A viewer of what the agent opened (`cooperate artifact|board|map|extension open`):
 *  the artifact, board, map or extension item it shows, as a window's panel records it. */
export type Viewer =
  | { type: 'artifact'; artifactId: string }
  | { type: 'kanban'; boardId: string }
  | { type: 'map'; mapId: string }
  | { type: 'extension'; extensionId: string; extensionPanelId: string; itemId: string; recordId?: string | null }

export interface ListedPanel {
  panelId: string
  type: string
  title: string
  name?: string
  creatorActorId?: string
  filePath?: string
  url?: string
  browserJar?: string
}

/** Gap between the agent's panel and what is already on the canvas. */
const GAP = 40

function panelIdsIn(node: DockLayoutNode | null | undefined): string[] {
  if (!node) return []
  if (node.type === 'tabs') return [...node.panelIds]
  return node.children.flatMap(panelIdsIn)
}

/** The canvas panel shown in the middle of the window, else the first one saved. */
export function primaryCanvasId(ws: ProjectWorkspaceFile): string | null {
  const center = panelIdsIn(ws.dockState?.zones.center.layout)
  const canvas = center.find(id => ws.panels?.[id]?.type === 'canvas' && ws.canvases?.[id])
  if (canvas) return canvas
  return Object.keys(ws.canvases ?? {})[0] ?? null
}

function zone(position: DockZoneState['position'], visible: boolean, size: number, layout: DockLayoutNode | null): DockZoneState {
  return { position, visible, size, layout }
}

/** A layout with one empty canvas in the middle: a folder no window has shown yet. */
export function emptyLayout(name: string, canvasTitle: string, newId: () => string): ProjectWorkspaceFile {
  const canvasId = newId()
  const zones: WindowDockState = {
    left: zone('left', false, 260, null),
    right: zone('right', false, 320, null),
    bottom: zone('bottom', false, 240, null),
    center: zone('center', true, 0, { type: 'tabs', id: newId(), panelIds: [canvasId], activeIndex: 0 }),
  }
  return {
    version: 1,
    name,
    color: '',
    dockState: { zones },
    panels: { [canvasId]: { type: 'canvas', title: canvasTitle } },
    canvases: { [canvasId]: { id: canvasId, canvasNodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } } },
  }
}

function refFor(panel: NewPanel): ProjectPanelRef {
  const ref: ProjectPanelRef = { type: panel.type, title: panel.title, owner: null }
  if (panel.name) ref.name = panel.name
  if (panel.creatorActorId) ref.creatorActorId = panel.creatorActorId
  if ((panel.type === 'editor' || panel.type === 'document') && panel.filePath) ref.filePath = panel.filePath
  if (panel.type === 'browser') {
    // Agent-opened pages go in the research jar, as every cate.* opening does (REQ-027 of phase 13).
    ref.tabs = [{ id: `${panel.panelId}-tab`, url: panel.url ?? '', title: '' }]
    ref.activeTabId = `${panel.panelId}-tab`
    ref.browserJar = 'research'
  }
  const viewer = panel.viewer
  if (viewer?.type === 'artifact') ref.artifactId = viewer.artifactId
  if (viewer?.type === 'kanban') ref.boardId = viewer.boardId
  if (viewer?.type === 'map') ref.mapId = viewer.mapId
  if (viewer?.type === 'extension') {
    ref.extensionId = viewer.extensionId
    ref.extensionPanelId = viewer.extensionPanelId
    ref.extensionItemId = viewer.itemId
    if (viewer.recordId) ref.extensionRecordId = viewer.recordId
  }
  return ref
}

/** The panel in the layout already showing `viewer`'s artifact, board, map or item, if any. */
export function viewerPanelId(ws: ProjectWorkspaceFile | null, viewer: Viewer): string | undefined {
  return Object.entries(ws?.panels ?? {}).find(([, ref]) => ref.type === viewer.type && (
    viewer.type === 'artifact' ? ref.artifactId === viewer.artifactId
      : viewer.type === 'kanban' ? ref.boardId === viewer.boardId
        : viewer.type === 'map' ? ref.mapId === viewer.mapId
          : ref.extensionItemId === viewer.itemId))?.[0]
}

/** Where a new node goes: to the right of everything already on the canvas, top-aligned. */
function nextOrigin(canvas: CanvasSnapshot): { x: number; y: number } {
  const nodes = Object.values(canvas.canvasNodes).map(restingRect)
  nodes.push(...(canvas.sections ?? []).map(sectionRect))
  if (nodes.length === 0) return { x: GAP * 2, y: GAP * 2 }
  const right = Math.max(...nodes.map(node => node.origin.x + node.size.width))
  const top = Math.min(...nodes.map(node => node.origin.y))
  return { x: right + GAP, y: top }
}

/**
 * Add a panel beside its origin when available, or on the main canvas.
 */
export function placePanel(
  current: ProjectWorkspaceFile | null,
  panel: NewPanel,
  fallback: { name: string; canvasTitle: string },
  newId: () => string,
  originPanelId?: string,
): ProjectWorkspaceFile {
  const ws: ProjectWorkspaceFile = structuredClone(current ?? emptyLayout(fallback.name, fallback.canvasTitle, newId))
  ws.panels ??= {}
  if (ws.panels[panel.panelId]) return ws
  let originNode: CanvasNodeState | undefined
  const originCanvasId = originPanelId && Object.keys(ws.canvases ?? {}).find(id => {
    originNode = Object.values(ws.canvases![id].canvasNodes).find(node => panelIdsIn(node.dockLayout).includes(originPanelId))
    return !!originNode
  })
  if (originPanelId && !originCanvasId && ws.dockState) {
    const beside = (node: DockLayoutNode | null): boolean => {
      if (!node) return false
      if (node.type === 'split') return node.children.some(beside)
      const index = node.panelIds.indexOf(originPanelId)
      if (index < 0) return false
      node.panelIds.splice(index + 1, 0, panel.panelId)
      if (node.activeIndex > index) node.activeIndex++
      return true
    }
    if (Object.values(ws.dockState.zones).some(zone => beside(zone.layout))) {
      ws.panels[panel.panelId] = refFor(panel)
      return ws
    }
  }
  let canvasId = originCanvasId || primaryCanvasId(ws)
  if (!canvasId) {
    const empty = emptyLayout(ws.name || fallback.name, fallback.canvasTitle, newId)
    canvasId = Object.keys(empty.canvases!)[0]
    ws.panels[canvasId] = empty.panels![canvasId]
    ws.canvases = { ...(ws.canvases ?? {}), [canvasId]: empty.canvases![canvasId] }
    if (!ws.dockState?.zones.center.layout) ws.dockState = empty.dockState
    delete ws.canvasesEmptied
  }
  const canvas = ws.canvases![canvasId]
  const nodes = Object.values(canvas.canvasNodes)
  const size = { ...getSharedPanelDef(panel.type).defaultSize }
  const anchor = originNode && restingRect(originNode)
  const origin = anchor ? clearOrigin({ x: anchor.origin.x + anchor.size.width + GAP, y: anchor.origin.y }, size,
    [...nodes.map(restingRect), ...(canvas.sections ?? []).map(sectionRect)]) : nextOrigin(canvas)
  const node: CanvasNodeState = {
    id: newId(),
    origin,
    size,
    zOrder: nodes.length ? Math.max(...nodes.map(n => n.zOrder)) + 1 : 0,
    creationIndex: nodes.length ? Math.max(...nodes.map(n => n.creationIndex)) + 1 : 0,
    dockLayout: { type: 'tabs', id: newId(), panelIds: [panel.panelId], activeIndex: 0 },
  }
  canvas.canvasNodes[node.id] = node
  ws.panels[panel.panelId] = refFor(panel)
  delete ws.canvasesEmptied
  return ws
}

function withoutPanel(node: DockLayoutNode, panelId: string): DockLayoutNode | null {
  if (node.type === 'tabs') {
    const panelIds = node.panelIds.filter(id => id !== panelId)
    if (panelIds.length === 0) return null
    return { ...node, panelIds, activeIndex: Math.min(node.activeIndex, panelIds.length - 1) }
  }
  const kept: DockLayoutNode[] = []
  const ratios: number[] = []
  node.children.forEach((child, i) => {
    const next = withoutPanel(child, panelId)
    if (next) { kept.push(next); ratios.push(node.ratios[i] ?? 1) }
  })
  if (kept.length === 0) return null
  if (kept.length === 1) return kept[0]
  const sum = ratios.reduce((a, b) => a + b, 0) || 1
  return { ...node, children: kept, ratios: ratios.map(r => r / sum) }
}

/** The layout without `panelId`: its record, and its tab wherever it is (a node left empty goes). */
export function removePanel(current: ProjectWorkspaceFile, panelId: string): ProjectWorkspaceFile {
  const ws = structuredClone(current)
  if (ws.panels) delete ws.panels[panelId]
  for (const canvas of Object.values(ws.canvases ?? {})) {
    for (const [nodeId, node] of Object.entries(canvas.canvasNodes)) {
      if (!panelIdsIn(node.dockLayout).includes(panelId)) continue
      const next = withoutPanel(node.dockLayout, panelId)
      if (next) node.dockLayout = next
      else delete canvas.canvasNodes[nodeId]
    }
    if (canvas.sections) canvas.sections = retainMembers(canvas.sections, canvas.canvasNodes)
  }
  for (const zoneState of Object.values(ws.dockState?.zones ?? {})) {
    if (zoneState.layout && panelIdsIn(zoneState.layout).includes(panelId)) zoneState.layout = withoutPanel(zoneState.layout, panelId)
  }
  // The last panel closed on purpose: the load doesn't take the empty canvas for a lost one (issue #220 guard).
  if (Object.values(ws.canvases ?? {}).every(canvas => Object.keys(canvas.canvasNodes).length === 0)) ws.canvasesEmptied = true
  return ws
}

/** Every panel placed in the layout (not the canvases themselves). */
export function listPanels(ws: ProjectWorkspaceFile | null): ListedPanel[] {
  if (!ws?.panels) return []
  return Object.entries(ws.panels)
    .filter(([, ref]) => ref.type !== 'canvas')
    .map(([panelId, ref]) => {
      const url = ref.type === 'browser' ? (ref.tabs?.find(tab => tab.id === ref.activeTabId) ?? ref.tabs?.[0])?.url : undefined
      return {
        panelId,
        type: ref.type,
        title: ref.title,
        ...(ref.name ? { name: ref.name } : {}),
        ...(ref.creatorActorId ? { creatorActorId: ref.creatorActorId } : {}),
        ...(ref.filePath ? { filePath: ref.filePath } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(ref.type === 'browser' && ref.browserJar ? { browserJar: ref.browserJar } : {}),
      }
    })
}

/** The layout with a panel's title (and, given, its name) changed. Null when no such panel. */
export function retitlePanel(current: ProjectWorkspaceFile, panelId: string, change: { title?: string; name?: string }): ProjectWorkspaceFile | null {
  const ref = current.panels?.[panelId]
  if (!ref || ref.type === 'canvas') return null
  const ws = structuredClone(current)
  const next = ws.panels![panelId]
  if (change.title !== undefined) { next.title = change.title; delete next.titleIsDefault }
  if (change.name !== undefined) next.name = change.name
  return ws
}
