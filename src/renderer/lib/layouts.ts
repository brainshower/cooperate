import type { StoreApi } from 'zustand'
import { restoreSections } from '../../shared/canvasSections'
import type { CanvasSection, CanvasNodeState, DockLayoutNode, PanelState, Point, ServedSettingsView } from '../../shared/types'
import type { CanvasStore } from '../stores/canvasStore'
import {
  useAppStore,
  getActiveCanvasPanelId,
  ensureCanvasOpsForPanel,
} from '../stores/appStore'
import { setActivePanel } from './activePanel'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { collectPanelIds } from '../../shared/collectPanelIds'
import { getNodeDockLayout } from './workspace/canvasAccess'
import { getDefaultSession } from '../drag/session'
import { generateId } from '../stores/canvas/helpers'
import log from './logger'
import { previewRestoredCanvasPanels } from './workspace/restoredCanvasPreview'
import { allowAttachedChatClose } from '../../agent/renderer/attachedChatLifetime'
import { loadedLayoutPath, savedLayoutPath } from '../../shared/runtimeLocator'

/** Reusable, lossless canvas template. Version 1 is the only accepted format. */
export interface LayoutSnapshot {
  version: 1
  canvas: {
    sections?: CanvasSection[]
    nodes: Record<string, CanvasNodeState>
    zoomLevel: number
    viewportOffset: Point
  }
  panels: Record<string, PanelState>
}

/** A panel record with each of its paths passed through `convert`: its file, a
 *  terminal's working directory, and a search panel's result paths. */
function withPanelPaths(panel: PanelState, convert: (path: string) => string): PanelState {
  const results = panel.search?.results
  return {
    ...panel,
    ...(panel.filePath ? { filePath: convert(panel.filePath) } : {}),
    ...(panel.cwd ? { cwd: convert(panel.cwd) } : {}),
    ...(panel.search && results ? {
      search: {
        ...panel.search,
        results: {
          ...results,
          hits: results.hits.map((hit) => ({ ...hit, path: convert(hit.path) })),
          stats: {
            ...results.stats,
            failures: results.stats.failures.map((failure) => ({ ...failure, path: convert(failure.path) })),
          },
        },
      },
    } : {}),
  }
}

/** A panel as a saved layout keeps it: its paths in the server's own form, so the
 *  layout opens the same files on every screen of the workspace (S2 REQ-022). */
export function savedLayoutPanel(panel: PanelState, rootPath: string | undefined): PanelState {
  return withPanelPaths(panel, (path) => savedLayoutPath(path, rootPath))
}

/** A saved layout's panel, its paths named for the workspace it loads into: on a
 *  joined or remote screen, locators on the server (Always-On Server Fixes REQ-009 AC3). */
export function loadedLayoutPanel(panel: PanelState, rootPath: string | undefined): PanelState {
  return withPanelPaths(panel, (path) => loadedLayoutPath(path, rootPath))
}

export function buildLayoutSnapshot(canvasApi: StoreApi<CanvasStore>): LayoutSnapshot {
  const state = canvasApi.getState()
  const app = useAppStore.getState()
  const workspace = app.workspaces.find((w) => w.id === app.selectedWorkspaceId)
  const canvasPanelId = getDefaultSession().getPanelIdForCanvasStore(canvasApi) ?? getActiveCanvasPanelId()
  const nodes: Record<string, CanvasNodeState> = {}
  const panelIds = new Set<string>()

  for (const [nodeId, node] of Object.entries(state.nodes)) {
    const dockLayout = canvasPanelId ? getNodeDockLayout(canvasPanelId, nodeId) : node.dockLayout ?? null
    if (!dockLayout) continue
    if (dockLayout) nodes[nodeId] = { ...node, dockLayout }
    collectPanelIds(dockLayout, panelIds)
  }

  const panels: Record<string, PanelState> = {}
  for (const panelId of panelIds) {
    const panel = workspace?.panels[panelId]
    if (panel && panel.type !== 'canvas') panels[panelId] = savedLayoutPanel(panel, workspace?.rootPath)
  }

  return {
    version: 1,
    canvas: {
      nodes,
      sections: restoreSections(state.sections, nodes),
      zoomLevel: state.zoomLevel,
      viewportOffset: { ...state.viewportOffset },
    },
    panels,
  }
}

// Saved layouts belong to the workspace in front: a joined workspace's are its
// server's one list (Always-On Server REQ-022 AC1, main's serve/joinedLayouts.ts),
// any other's this computer's.
const frontWorkspaceId = (): string | undefined => useAppStore.getState().selectedWorkspaceId || undefined

export async function saveLayout(name: string, canvasApi: StoreApi<CanvasStore>): Promise<void> {
  await window.electronAPI.layoutSave(name, buildLayoutSnapshot(canvasApi), frontWorkspaceId())
  useUIStore.getState().bumpLayoutsVersion()
}

export async function deleteLayout(name: string): Promise<void> {
  await window.electronAPI.layoutDelete(name, frontWorkspaceId())
  useUIStore.getState().bumpLayoutsVersion()
}

export async function listLayouts(workspaceId: string | undefined = frontWorkspaceId()): Promise<string[]> {
  return (await window.electronAPI.layoutList(workspaceId)).sort((a, b) => a.localeCompare(b))
}

const servedKey = (view: ServedSettingsView | null): string => view ? `${view.workspaceId}\n${view.serverId}\n${view.reachable}` : ''

/** Once per window: lists again (and so refreshes the Layouts menu, which shows the
 *  focused window's list) when the workspace in front changes, the window gains
 *  focus, or a joined server's list changes. Returns the stop. */
export function installSavedLayoutsFollower(): () => void {
  let front = frontWorkspaceId()
  const relist = () => {
    useUIStore.getState().bumpLayoutsVersion()
    void listLayouts().catch((error) => log.warn('[layouts] list failed', error))
  }
  const stopApp = useAppStore.subscribe((state) => {
    const next = state.selectedWorkspaceId || undefined
    if (next === front) return
    front = next
    relist()
  })
  // The join comes up (or drops) after the workspace is in front: its server's list then.
  let served = servedKey(useSettingsStore.getState()._served)
  const stopServed = useSettingsStore.subscribe((state) => {
    const next = servedKey(state._served)
    if (next === served) return
    served = next
    relist()
  })
  window.addEventListener('focus', relist)
  const stopChanged = window.electronAPI.onSavedLayoutsChanged?.(() => relist())
  return () => {
    stopApp()
    stopServed()
    window.removeEventListener('focus', relist)
    stopChanged?.()
  }
}

async function fetchSnapshot(name: string, workspaceId: string | undefined = frontWorkspaceId()): Promise<LayoutSnapshot | null> {
  const value = await window.electronAPI.layoutLoad(name, workspaceId)
  if (!value || typeof value !== 'object') return null
  const snapshot = value as Partial<LayoutSnapshot>
  if (snapshot.version !== 1 || !snapshot.canvas || !snapshot.panels) return null
  return snapshot as LayoutSnapshot
}

function remapDockTree(
  layout: DockLayoutNode | null | undefined,
  panelIds: Map<string, string>,
): DockLayoutNode | null {
  if (!layout) return null
  if (layout.type === 'tabs') {
    const mapped = layout.panelIds.flatMap((id) => panelIds.get(id) ?? [])
    if (mapped.length === 0) return null
    return {
      ...layout,
      id: generateId(),
      panelIds: mapped,
      activeIndex: Math.min(layout.activeIndex, mapped.length - 1),
    }
  }
  const children = layout.children
    .map((child) => remapDockTree(child, panelIds))
    .filter((child): child is DockLayoutNode => child !== null)
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return { ...layout, id: generateId(), children, ratios: children.map(() => 1 / children.length) }
}

function instantiateSnapshot(snapshot: LayoutSnapshot, rootPath: string | undefined): {
  nodes: Record<string, CanvasNodeState>
  panels: PanelState[]
  sections: CanvasSection[]
} {
  const panelIds = new Map(Object.keys(snapshot.panels).map((id) => [id, generateId()]))
  const previewPanels = previewRestoredCanvasPanels(snapshot.panels, [snapshot.canvas.nodes])
  const panels = Object.values(previewPanels).map((panel) => ({
    ...loadedLayoutPanel(panel, rootPath),
    id: panelIds.get(panel.id)!,
  }))
  const nodes: Record<string, CanvasNodeState> = {}
  const nodeIds = new Map<string, string>()
  for (const node of Object.values(snapshot.canvas.nodes)) {
    const dockLayout = remapDockTree(node.dockLayout, panelIds)
    if (!dockLayout) continue
    const id = generateId()
    nodeIds.set(node.id, id)
    nodes[id] = { ...node, id, dockLayout }
  }
  const sections = restoreSections(snapshot.canvas.sections, snapshot.canvas.nodes).map(section => ({
    ...section, id: generateId(),
    memberNodeIds: section.memberNodeIds.flatMap(id => nodeIds.get(id) ?? []),
  }))
  return { nodes, panels, sections }
}

async function applyLayoutToCanvas(
  wsId: string,
  canvasPanelId: string,
  canvasApi: StoreApi<CanvasStore>,
  snapshot: LayoutSnapshot,
): Promise<boolean> {
  const panelIds = Object.values(canvasApi.getState().nodes)
    .flatMap(node => collectPanelIds(getNodeDockLayout(canvasPanelId, node.id)))
  if (!(await allowAttachedChatClose([{ workspaceId: wsId, panelIds }]))) return false
  const app = useAppStore.getState()
  app.clearCanvas(wsId, canvasPanelId)
  const instance = instantiateSnapshot(snapshot, app.workspaces.find((w) => w.id === wsId)?.rootPath)
  for (const panel of instance.panels) app.addPanel(wsId, panel)
  canvasApi.getState().loadWorkspaceCanvas(
    instance.nodes,
    snapshot.canvas.viewportOffset,
    snapshot.canvas.zoomLevel,
    instance.sections,
  )
  ensureCanvasOpsForPanel(canvasPanelId)
  setActivePanel(canvasPanelId)
  canvasApi.getState().zoomToFit()
  return true
}

export async function loadLayoutIntoActiveCanvas(name: string): Promise<boolean> {
  try {
    const snapshot = await fetchSnapshot(name)
    if (!snapshot) return false
    const wsId = useAppStore.getState().selectedWorkspaceId
    const canvasPanelId = getActiveCanvasPanelId()
    if (!canvasPanelId) return false
    const ops = ensureCanvasOpsForPanel(canvasPanelId)
    return await applyLayoutToCanvas(wsId, canvasPanelId, ops.storeApi, snapshot)
  } catch (error) {
    log.error('[layouts] load (active canvas) failed', error)
    return false
  }
}

export async function loadLayoutIntoCanvas(
  name: string,
  wsId: string,
  canvasPanelId: string,
  canvasApi: StoreApi<CanvasStore>,
): Promise<boolean> {
  try {
    const snapshot = await fetchSnapshot(name, wsId)
    if (!snapshot) return false
    return await applyLayoutToCanvas(wsId, canvasPanelId, canvasApi, snapshot)
  } catch (error) {
    log.error('[layouts] load (into canvas) failed', error)
    return false
  }
}
