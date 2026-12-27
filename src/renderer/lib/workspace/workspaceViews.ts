import { useSiblingViews } from './siblingViews'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import { cycleCanvas } from '../../../shared/canvasCycle'
import type { DockLayoutNode, SessionSnapshot } from '../../../shared/types'
import type { ViewClose, SessionWindow } from '../../../shared/workspaceChooser'
import { useAppStore } from '../../stores/appStore'
import { showLaunchChooser } from '../../chooser/chooserStore'
import { checkWorkspaceClose, isJoinedWorkspace } from '../closePanelWithConfirm'
import { setActivePanel, getActivePanelId } from '../activePanel'
import { getWorkspaceDockStore } from './dockRegistry'
import { captureCanvasPanel, getWorkspaceCanvasPanelIds } from './canvasAccess'
import { completeDock } from './canvasTabs'
import { revealDockTab, resolvePanelLocation } from './panelReveal'
import { saveSession } from './sessionSave'
import log from '../logger'

export function frontTabs(node: DockLayoutNode | null | undefined): string[] {
  if (!node) return []
  if (node.type === 'tabs') return node.panelIds.slice(node.activeIndex, node.activeIndex + 1)
  return node.children.flatMap(frontTabs)
}

export function selectTab(id: string, panel: string): void {
  const where = resolvePanelLocation(id, panel)
  if (where?.kind === 'dock' && revealDockTab(id, panel, where.zone, where.stackId)) setActivePanel(panel)
}

export async function navigateCanvas(id: string, direction: 1 | -1): Promise<void> {
  const elsewhere = await window.electronAPI.workspaceView({ kind: 'siblings' })
  const workspace = useAppStore.getState().getWorkspace(id)
  const layout = getWorkspaceDockStore(id)?.getState().zones.center.layout
  const order = collectPanelIds(layout).filter(p => workspace?.panels[p]?.type === 'canvas')
  const visible = frontTabs(layout)
  const current = visible.find(panel => panel === getActivePanelId()) ?? visible.find(p => order.includes(p))
  const target = cycleCanvas(order, current, direction, elsewhere)
  if (target) selectTab(id, target)
}

export async function newWorkspaceWindow(id: string, saved?: SessionWindow): Promise<void> {
  await saveSession()
  const elsewhere = await window.electronAPI.workspaceView({ kind: 'siblings' })
  const ws = useAppStore.getState().getWorkspace(id)
  if (!ws) return
  // Closed canvas tabs go along, still closed: a canvas in neither place is removed as a leftover.
  const closed = ws.closedCanvasIds ?? []
  const dockState = completeDock(ws)
  const layout = dockState?.zones.center.layout
  const visible = new Set([...elsewhere, ...closed, ...frontTabs(getWorkspaceDockStore(id)?.getState().zones.center.layout)])
  const unseen = collectPanelIds(layout).filter(panel => !visible.has(panel))
  const target = saved?.front ?? unseen.find(panel => ws.panels[panel]?.type === 'canvas') ?? unseen[0]
  const canvases: SessionSnapshot['canvases'] = {}
  for (const panel of getWorkspaceCanvasPanelIds(id)) {
    const snap = captureCanvasPanel(panel)
    canvases[panel] = { id: panel, canvasNodes: snap.nodes, sections: snap.sections, zoomLevel: snap.zoomLevel, viewportOffset: snap.viewportOffset }
  }
  const snapshot: SessionSnapshot = { workspaceId: id, workspaceName: ws.name, rootPath: ws.rootPath || null,
    workspaceNameIsDefault: ws.nameIsDefault, panels: ws.panels, canvases, dockState, closedCanvasIds: ws.closedCanvasIds, connection: ws.connection }
  if (target && layout) {
    const choose = (node: DockLayoutNode): DockLayoutNode => {
      if (node.type !== 'tabs') return { ...node, children: node.children.map(choose) }
      const index = node.panelIds.indexOf(target)
      return index < 0 ? node : { ...node, activeIndex: index }
    }
    snapshot.dockState = { zones: { ...dockState.zones, center: { ...dockState.zones.center, layout: choose(layout) } } }
  }
  await window.electronAPI.workspaceView({ kind: 'new', snapshot, bounds: saved?.bounds })
}

async function closeStep({ workspaceId, step }: ViewClose): Promise<boolean> {
  if (step === 'picker') {
    showLaunchChooser(true)
    return true
  }
  const app = useAppStore.getState()
  if (app.selectedWorkspaceId !== workspaceId) return false
  if (step === 'save') {
    await saveSession({ closing: true })
    return true
  }
  if (step === 'check' || step === 'view') return checkWorkspaceClose([workspaceId], step)
  const leave = step === 'leave' || await isJoinedWorkspace(workspaceId)
  if (step === 'remove' && !await window.electronAPI.workspaceRemove(workspaceId)) return false
  app.removeWorkspace(workspaceId, true, leave, true)
  return true
}

export function installViewClose(): (() => void) | undefined {
  const stopEvents = window.electronAPI.onViewEvent?.(event => {
    if (event.kind === 'siblings') useSiblingViews.setState({ shared: event.shared, panels: event.panels })
  })
  const stopClose = window.electronAPI.onViewClose?.(request => {
    void closeStep(request).catch(error => {
      log.warn('Workspace close failed', error)
      return false
    }).then(accepted => window.electronAPI.answerViewClose(request.token, accepted))
  })
  return () => { stopEvents?.(); stopClose?.() }
}
