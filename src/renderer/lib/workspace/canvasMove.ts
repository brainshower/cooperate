import { clearOrigin, restingRect, validRect } from '../../../shared/canvasGeometry'
import { restoreSectionRecords, sectionRect } from '../../../shared/canvasSections'
import { activeDockPanelId, collectPanelIds } from '../../../shared/collectPanelIds'
import type { NativeContextMenuItem } from '../../../shared/electron-api'
import { i18n, t } from '../../../shared/i18n'
import { PANEL_CANVAS_DROP_SIZES, type CanvasNodeState, type CanvasSection, type CanvasSnapshot, type PanelState, type Point, type Size } from '../../../shared/types'
import { prepareTerminalRemount } from '../../drag/terminalRemount'
import { getNodeDockStore } from '../../panels/nodeDockRegistry'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, peekCanvasStoreForPanel, type CanvasStore } from '../../stores/canvasStore'
import { focusFraming, frameTarget, panToShow } from '../../stores/canvas/focusFraming'
import { generateId } from '../../stores/canvas/helpers'
import { removePanelFromTree } from '../../stores/dockTreeUtils'
import { CANVAS_WARNING_HOLD_MS, showTransientNotice } from '../../ui/transientNoticeStore'
import { setActivePanel } from '../activePanel'
import { panelRowLabel } from '../panelTitle'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { getNodeDockLayout } from './canvasAccess'
import { getWorkspaceDockStore } from './dockRegistry'
import { revealDockTab } from './panelReveal'
import { collectPanelIdsFromDockState } from './sessionSerialize'
import { watchingWorkspace } from './workspaceControl'

type CanvasMoveLocation = { workspaceId: string; canvasId: string }
export type CanvasMoveSource = CanvasMoveLocation & { nodeId: string; panelId?: string }
type SectionMoveSource = CanvasMoveLocation & { sectionId: string }
type MainTabMoveSource = { kind: 'main-tab'; workspaceId: string; panelId: string }
type MoveSource = CanvasMoveSource | SectionMoveSource | MainTabMoveSource
type CanvasApi = ReturnType<typeof getOrCreateCanvasStoreForPanel>

const MOVE_PREFIX = 'move-to-canvas:'
const MAIN_TAB_MOVE_PREFIX = 'main-tab-move-to-canvas:'
const MOVE_TO_TAB = 'move-to-tab'

export function canvasMoveDestinations(panels: Record<string, PanelState>, dockIds: string[], sourceId: string) {
  const destinations = dockIds.filter(id => id !== sourceId && panels[id]?.type === 'canvas')
    .map(id => ({ id, label: panelRowLabel(panels[id]) }))
  const counts = new Map<string, number>()
  for (const { label } of destinations) counts.set(label, (counts.get(label) ?? 0) + 1)
  const seen = new Map<string, number>()
  return destinations.map(item => {
    if (counts.get(item.label) === 1) return item
    const number = (seen.get(item.label) ?? 0) + 1
    seen.set(item.label, number)
    return { id: item.id, label: t('canvas:moveToCanvas.numberedDestination', { name: item.label, number }) }
  })
}

export function canvasMoveMenu(source: MoveSource | undefined): NativeContextMenuItem[] {
  if (!source) return []
  if ('kind' in source) return mainTabCanvasMenu(source)
  const { workspaceId, canvasId } = source
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const state = peekCanvasStoreForPanel(canvasId)?.getState()
  if (!ws || !dock || !state || watchingWorkspace(workspaceId)) return []
  if ('sectionId' in source) {
    if (!state.sections.some(section => section.id === source.sectionId)) return []
  } else {
    const node = state.nodes[source.nodeId]
    if (!node || node.isPinned || node.animationState === 'exiting') return []
  }
  const destinations = canvasMoveDestinations(ws.panels, collectPanelIdsFromDockState(dock.zones), canvasId)
  return destinations.length ? [{
    label: t('canvas:moveToCanvas.label'),
    submenu: destinations.map(({ id, label }) => ({ id: MOVE_PREFIX + id, label })),
  }] : []
}

export function moveToTabMenu(source: CanvasMoveSource | undefined): NativeContextMenuItem[] {
  return source && canvasPanelForTabMove(source)
    ? [{ id: MOVE_TO_TAB, label: t('canvas:moveToCanvas.toTab') }]
    : []
}

function mainTabCanvasMenu(source: MainTabMoveSource): NativeContextMenuItem[] {
  const { workspaceId, panelId } = source
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const panel = ws?.panels[panelId]
  if (!ws || !dock || !panel || panel.type === 'canvas' ||
      dock.getPanelLocation(panelId)?.type !== 'dock' || watchingWorkspace(workspaceId)) return []
  const items = canvasMoveDestinations(ws.panels, collectPanelIdsFromDockState(dock.zones), panelId)
    .map(({ id, label }) => ({ id: MAIN_TAB_MOVE_PREFIX + id, label }))
  if (!items.length) return []
  const label = t('canvas:moveToCanvas.label')
  return items.length === 1 ? [{ ...items[0], label }] : [{ label, submenu: items }]
}

export function runCanvasMoveChoice(source: MoveSource | undefined, choice: string | null | undefined): boolean {
  if (!source || !choice) return false
  if ('kind' in source) {
    if (!choice.startsWith(MAIN_TAB_MOVE_PREFIX)) return false
    moveMainTabToCanvas(source, choice.slice(MAIN_TAB_MOVE_PREFIX.length))
    return true
  }
  if (choice === MOVE_TO_TAB && 'nodeId' in source) {
    moveCanvasPanelToTab(source)
    return true
  }
  if (!choice.startsWith(MOVE_PREFIX)) return false
  moveCanvasItem(source, choice.slice(MOVE_PREFIX.length))
  return true
}

function canvasPanelForTabMove(source: CanvasMoveSource) {
  const { workspaceId, canvasId, nodeId } = source
  const app = useAppStore.getState()
  const workspace = app.getWorkspace(workspaceId)
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const canvas = peekCanvasStoreForPanel(canvasId)
  const node = canvas?.getState().nodes[nodeId]
  if (app.selectedWorkspaceId !== workspaceId || !workspace || !dock || !canvas ||
      dock.getPanelLocation(canvasId)?.type !== 'dock' || !node || node.isPinned ||
      node.animationState === 'exiting' || watchingWorkspace(workspaceId)) return
  const layout = getNodeDockLayout(canvasId, nodeId)
  const panelIds = collectPanelIds(layout)
  const panelId = source.panelId ?? (panelIds.length === 1 ? panelIds[0] : undefined)
  if (!layout || !panelId || !panelIds.includes(panelId) || dock.getPanelLocation(panelId)?.type === 'dock') return
  const panel = workspace.panels[panelId]
  if (!panel || panel.type === 'canvas') return
  return { panel, dock, canvas, layout }
}

function moveCanvasPanelToTab(source: CanvasMoveSource): void {
  const resolved = canvasPanelForTabMove(source)
  if (!resolved) return
  const { panel, dock, canvas, layout } = resolved
  prepareMovingTerminals([panel.id], { [panel.id]: panel })
  removeCanvasPanelForTransfer(canvas, source.canvasId, source.nodeId, removePanelFromTree(layout, panel.id))
  dock.dockPanel(panel.id, 'center')
  setActivePanel(panel.id)
}

function moveMainTabToCanvas({ workspaceId, panelId }: MainTabMoveSource, canvasId: string): void {
  const app = useAppStore.getState()
  const ws = app.getWorkspace(workspaceId)
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const targetLocation = dock?.getPanelLocation(canvasId)
  const panel = ws?.panels[panelId]
  if (!ws || app.selectedWorkspaceId !== workspaceId || !dock || !panel || panel.type === 'canvas' ||
      ws.panels[canvasId]?.type !== 'canvas' || targetLocation?.type !== 'dock' ||
      dock.getPanelLocation(panelId)?.type !== 'dock' || watchingWorkspace(workspaceId)) return

  const canvas = loadDestinationCanvas(canvasId, ws.canvases?.[canvasId])
  const state = canvas.getState()
  if (state.nodeForPanel(panelId)) return
  const size = PANEL_CANVAS_DROP_SIZES[panel.type]
  const fallbackViewport = { width: window.innerWidth, height: window.innerHeight }
  const { origin, viewportSize } = movePlacement(fallbackViewport, state, size)
  if (!validRect({ origin, size })) return

  prepareMovingTerminals([panelId], ws.panels)
  dock.undockPanel(panelId)
  state.addNode(panelId, panel.type, origin, size, true, false)
  // Place across a history boundary. Canvas Undo alone cannot restore the dock tab.
  canvas.setState({ sharedRevision: state.sharedRevision + 1 })
  revealDockTab(workspaceId, canvasId, targetLocation.zone, targetLocation.stackId)
  const rect = { origin, size }
  const camera = panToShow(rect, state.zoomLevel, state.viewportOffset, viewportSize)
    ?? focusFraming(rect, viewportSize)
  canvas.getState().setZoomAndOffset(camera.zoom, camera.offset)
  setActivePanel(panelId)
}

function loadDestinationCanvas(canvasId: string, saved: CanvasSnapshot | undefined) {
  const existing = peekCanvasStoreForPanel(canvasId)
  if (existing) return existing
  const destination = getOrCreateCanvasStoreForPanel(canvasId)
  if (saved) destination.getState().loadWorkspaceCanvas(saved.canvasNodes, saved.viewportOffset, saved.zoomLevel, saved.sections)
  return destination
}

function removeCanvasPanelForTransfer(canvas: CanvasApi, canvasId: string, nodeId: string, remainder: CanvasNodeState['dockLayout'] | null): void {
  canvas.setState(state => ({ sharedRevision: state.sharedRevision + 1 }))
  if (!remainder) {
    canvas.getState().finalizeRemoveNode(nodeId)
    return
  }
  const dock = getNodeDockStore(canvasId, nodeId)?.getState()
  if (dock) {
    const { zones } = dock.getSnapshot()
    dock.restoreSnapshot({ zones: { ...zones, center: { ...zones.center, layout: remainder } } })
  }
  canvas.getState().setNodeDockLayout(nodeId, remainder)
}

export function moveCanvasItem(item: CanvasMoveSource | SectionMoveSource, destinationId: string): boolean {
  const { workspaceId, canvasId } = item
  const app = useAppStore.getState()
  const ws = app.getWorkspace(workspaceId)
  const dock = getWorkspaceDockStore(workspaceId)?.getState()
  const targetLocation = dock?.getPanelLocation(destinationId)
  if (!ws || app.selectedWorkspaceId !== workspaceId || canvasId === destinationId ||
      ws.panels[canvasId]?.type !== 'canvas' || ws.panels[destinationId]?.type !== 'canvas' ||
      dock?.getPanelLocation(canvasId)?.type !== 'dock' || targetLocation?.type !== 'dock' ||
      watchingWorkspace(workspaceId)) return false

  const source = peekCanvasStoreForPanel(canvasId)
  const sourceState = source?.getState()
  if (!source || !sourceState) return false
  const destinationStore = () => loadDestinationCanvas(destinationId, ws.canvases?.[destinationId])
  if ('sectionId' in item) {
    const section = sourceState.sections.find(section => section.id === item.sectionId)
    if (!section || !moveSectionToCanvas(section, source, destinationStore, canvasId, ws.panels)) return false
    revealDockTab(workspaceId, destinationId, targetLocation.zone, targetLocation.stackId)
    setActivePanel(destinationId)
    return true
  }

  const { nodeId, panelId } = item
  const node = sourceState.nodes[nodeId]
  if (!node || node.isPinned || node.animationState === 'exiting') return false
  const layout = getNodeDockLayout(canvasId, nodeId)
  const panels = collectPanelIds(layout)
  if (!layout || !panels.length || (panelId && !panels.includes(panelId))) return false
  const moving = panelId ? [panelId] : panels
  if (moving.some(id => !ws.panels[id])) return false

  const destination = destinationStore()
  const targetState = destination.getState()
  const smallerLayout = panelId ? removePanelFromTree(layout, panelId) : null
  if ((!smallerLayout && targetState.nodes[nodeId]) || moving.some(id => targetState.nodeForPanel(id))) return false

  const { size } = restingRect(node)
  const { origin, viewportSize } = movePlacement(sourceState.containerSize, targetState, size)
  if (!validRect({ origin, size })) return false
  const moved: CanvasNodeState = {
    ...node,
    id: smallerLayout ? generateId() : nodeId,
    dockLayout: smallerLayout && panelId ? { type: 'tabs', id: generateId(), panelIds: [panelId], activeIndex: 0 } : layout,
    origin, size, animationState: 'idle',
    zOrder: targetState.nextZOrder, creationIndex: targetState.nextCreationIndex,
    preMaximizeOrigin: undefined, preMaximizeSize: undefined, smartGroup: undefined, smartNeighbors: undefined,
  }

  prepareMovingTerminals(moving, ws.panels)

  // No await between the two store edits. Autosave and the live layout diff
  // see one relocation. Invalidate one-canvas snapshots on both sides.
  removeCanvasPanelForTransfer(source, canvasId, nodeId, smallerLayout)
  destination.setState({
    nodes: { ...targetState.nodes, [moved.id]: moved },
    nextCreationIndex: targetState.nextCreationIndex + 1,
    sharedRevision: targetState.sharedRevision + 1,
  })
  destination.getState().focusNode(moved.id)
  if (viewportSize.width > 0 && viewportSize.height > 0) {
    const camera = panToShow(moved, targetState.zoomLevel, targetState.viewportOffset, viewportSize)
      ?? focusFraming(moved, viewportSize)
    destination.getState().setZoomAndOffset(camera.zoom, camera.offset)
  }
  revealDockTab(workspaceId, destinationId, targetLocation.zone, targetLocation.stackId)
  setActivePanel(activeDockPanelId(moved.dockLayout))
  return true
}

function movePlacement(fallbackViewport: Size, target: CanvasStore, size: Size) {
  const viewportSize = target.containerSize.width && target.containerSize.height
    ? target.containerSize : fallbackViewport
  const center = target.viewToCanvas({ x: viewportSize.width / 2, y: viewportSize.height / 2 })
  const viewport = {
    origin: target.viewToCanvas({ x: 0, y: 0 }),
    size: { width: viewportSize.width / target.zoomLevel, height: viewportSize.height / target.zoomLevel },
  }
  const preferred = { x: center.x - size.width / 2, y: center.y - size.height / 2 }
  const obstacles = [...Object.values(target.nodes).map(restingRect), ...target.sections.map(sectionRect)]
  return { origin: clearOrigin(preferred, size, obstacles, viewport), viewportSize }
}

function prepareMovingTerminals(ids: string[], panels: Record<string, PanelState>) {
  for (const id of ids) {
    if (panels[id].type === 'terminal') prepareTerminalRemount(id, 'terminal', terminalRegistry)
  }
}

export function translateSectionMembers(bounds: CanvasSection['bounds'], members: CanvasNodeState[], origin: Point): CanvasNodeState[] {
  const dx = origin.x - bounds.x
  const dy = origin.y - bounds.y
  return members.map(node => {
    const rest = restingRect(node)
    return {
      ...node,
      origin: { x: rest.origin.x + dx, y: rest.origin.y + dy },
      size: rest.size, animationState: 'idle',
      preMaximizeOrigin: undefined, preMaximizeSize: undefined, smartGroup: undefined, smartNeighbors: undefined,
    }
  })
}

function moveSectionToCanvas(
  section: CanvasSection,
  source: CanvasApi,
  destinationStore: () => CanvasApi,
  canvasId: string,
  panels: Record<string, PanelState>,
): boolean {
  const before = source.getState()
  const members: CanvasNodeState[] = []
  for (const id of section.memberNodeIds) {
    const node = before.nodes[id]
    const dockLayout = getNodeDockLayout(canvasId, id)
    if (!node || node.animationState === 'exiting' || !dockLayout) return false
    members.push({ ...node, dockLayout })
  }
  const locked = members.filter(node => node.isPinned)
  if (locked.length) {
    const names = locked.map(node => {
      const id = activeDockPanelId(node.dockLayout)
      return id && panels[id] ? panelRowLabel(panels[id]) : t('canvas:app.panelTitleFallback')
    })
    const windows = new Intl.ListFormat(i18n.language).format(names)
    const text = t('canvas:moveToCanvas.unlockSectionMembers', { windows })
    showTransientNotice({ state: 'warning', lead: text, text, holdMs: CANVAS_WARNING_HOLD_MS })
    return false
  }

  const panelIds = members.flatMap(node => collectPanelIds(node.dockLayout))
  const destination = destinationStore()
  const target = destination.getState()
  if (target.sections.some(other => other.id === section.id) || members.some(node => target.nodes[node.id]) ||
      panelIds.some(id => !panels[id] || target.nodeForPanel(id))) return false

  const { size } = sectionRect(section)
  const { origin, viewportSize } = movePlacement(before.containerSize, target, size)
  const moved = { ...section, bounds: { ...section.bounds, ...origin } }
  const destinationNodes = { ...target.nodes }
  const stacking = [...members].sort((first, second) => first.zOrder - second.zOrder)
  const positions = new Map(stacking.map((node, index) => [node.id, index]))
  const ordered = [...members].sort((first, second) => first.creationIndex - second.creationIndex)
  translateSectionMembers(section.bounds, ordered, origin).forEach((node, index) => {
    destinationNodes[node.id] = {
      ...node,
      zOrder: target.nextZOrder + positions.get(node.id)!,
      creationIndex: target.nextCreationIndex + index,
    }
  })
  // Section validation must keep every member; an invalid or incomplete
  // destination cannot be saved by dropping the frame or one of its windows.
  const [accepted] = restoreSectionRecords([moved], destinationNodes).sections
  if (!accepted || accepted.memberNodeIds.length !== members.length) return false

  prepareMovingTerminals(panelIds, panels)
  const removed = new Set(section.memberNodeIds)
  const sourceNodes = { ...before.nodes }
  for (const id of removed) delete sourceNodes[id]
  for (const node of Object.values(sourceNodes)) {
    if (node.smartNeighbors?.some(id => removed.has(id))) {
      sourceNodes[node.id] = { ...node, smartNeighbors: node.smartNeighbors.filter(id => !removed.has(id)) }
    }
  }

  // Apply both sides in one synchronous turn, with a history boundary on both.
  const selection = before.selection.filter(id => !removed.has(id))
  source.setState({
    nodes: sourceNodes, sections: before.sections.filter(other => other.id !== section.id),
    selection, selectionActive: before.selectionActive && selection.length > 0,
    activeSectionId: before.activeSectionId === section.id ? null : before.activeSectionId,
    sharedRevision: before.sharedRevision + 1,
  })
  destination.setState({
    nodes: destinationNodes, sections: [...target.sections, moved],
    activeSectionId: moved.id, selection: [], selectionActive: false,
    nextZOrder: target.nextZOrder + members.length,
    nextCreationIndex: target.nextCreationIndex + members.length,
    sharedRevision: target.sharedRevision + 1,
  })
  if (viewportSize.width > 0 && viewportSize.height > 0) {
    const camera = frameTarget(sectionRect(moved), viewportSize, true)
    destination.getState().setZoomAndOffset(camera.zoom, camera.offset)
  }
  return true
}
