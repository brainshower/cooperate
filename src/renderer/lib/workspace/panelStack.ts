import type { DockTabStack } from '../../../shared/types'
import { getOrCreateNodeDockStore } from '../../panels/nodeDockRegistry'
import { useAppStore } from '../../stores/appStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { findStackContainingPanelAcrossZones, findStackContainingPanel } from '../../stores/dockTreeUtils'
import { getCanvasOpsById, getCanvasSnapshotForPanel, getNodeDockLayout, resolvePanelLocation } from './canvasAccess'
import { getWorkspaceDockStore } from './dockRegistry'

interface PanelStack {
  stack: DockTabStack
  append(panelId: string, activate?: boolean): void
  select(panelId: string): boolean
}

/** Resolve the physical window containing a panel, including an unmounted canvas node. */
export function panelStack(workspaceId: string, panelId: string): PanelStack | null {
  const location = resolvePanelLocation(workspaceId, panelId)
  if (!location) return null
  if (location.kind === 'dock') {
    const dock = getWorkspaceDockStore(workspaceId)
    if (!dock) return null
    const stack = findStackContainingPanelAcrossZones(dock.getState().zones, panelId)
    if (!stack) return null
    return {
      stack,
      append: (id, activate) => dock.getState().dockPanel(id, location.zone, { type: 'tab', stackId: stack.id }, activate),
      select: id => {
        const index = stack.panelIds.indexOf(id)
        if (index < 0) return false
        if (index !== stack.activeIndex) dock.getState().setActiveTab(stack.id, index)
        return true
      },
    }
  }

  const { canvasPanelId } = location
  const node = Object.values(getCanvasSnapshotForPanel(canvasPanelId)?.nodes ?? {}).find(candidate =>
    findStackContainingPanel(getNodeDockLayout(canvasPanelId, candidate.id), panelId),
  )
  if (!node) return null
  const dock = getOrCreateNodeDockStore(canvasPanelId, node.id, getNodeDockLayout(canvasPanelId, node.id))
  const stack = findStackContainingPanelAcrossZones(dock.getState().zones, panelId)
  if (!stack) return null
  const persist = () => {
    const layout = dock.getState().zones.center.layout
    if (!layout) return
    const canvas = getCanvasOpsById(canvasPanelId)
    if (canvas) canvas.storeApi.getState().setNodeDockLayout(node.id, layout)
    else useAppStore.setState(state => ({
      workspaces: state.workspaces.map(workspace => {
        const saved = workspace.canvases?.[canvasPanelId]
        if (workspace.id !== workspaceId || !saved) return workspace
        return { ...workspace, canvases: { ...workspace.canvases, [canvasPanelId]: {
          ...saved, canvasNodes: { ...saved.canvasNodes, [node.id]: { ...node, dockLayout: layout } },
        } } }
      }),
    }))
  }
  return {
    stack,
    append: (id, activate) => {
      dock.getState().dockPanel(id, 'center', { type: 'tab', stackId: stack.id }, activate)
      persist()
    },
    select: id => {
      const index = stack.panelIds.indexOf(id)
      if (index < 0) return false
      if (index !== stack.activeIndex) {
        dock.getState().setActiveTab(stack.id, index)
        persist()
      }
      return true
    },
  }
}

export function createAgentTabBeside(rootPath: string, panelId: string): string | undefined {
  const app = useAppStore.getState()
  const workspace = app.workspaces.find(candidate => candidate.rootPath === rootPath && candidate.panels[panelId]?.type === 'cateAgent')
  if (!workspace) return
  const destination = panelStack(workspace.id, panelId)
  if (!destination) return
  const id = app.createCateAgent(workspace.id, undefined, { target: 'none' })
  if (id) destination.append(id)
  return id || undefined
}

export function createBrowserTabBeside(
  workspaceId: string,
  panelId: string,
  url?: string,
  creatorActorId?: string,
  options?: { background?: boolean },
): string | undefined {
  const app = useAppStore.getState()
  const panel = app.workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId]
  if (panel?.type !== 'browser') return
  const destination = panelStack(workspaceId, panelId)
  if (!destination) return
  const { browserNewTabBehavior, browserHomepage } = useSettingsStore.getState()
  const homepage = browserNewTabBehavior === 'homepage' ? browserHomepage : undefined
  const id = app.createBrowser(workspaceId, url || homepage || undefined, undefined, { target: 'none' }, panel.proxyUrl, panel.browserJar)
  if (!id) return
  if (creatorActorId) app.initializePanelCreatorActorId(workspaceId, id, creatorActorId)
  destination.append(id, !options?.background)
  return id
}
