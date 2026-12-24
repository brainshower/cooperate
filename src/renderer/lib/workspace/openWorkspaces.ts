// =============================================================================
// Open what the Workspace Chooser chose (Remote Works Like Local REQ-023,
// REQ-025, REQ-026; Spec §7.6). Main answers the "open workspaces" request with
// this window's plan (and makes the other windows, each starting with its own);
// here the plan's workspaces come into the window through the same session
// reads and restores as a launch: a folder here from its own files, a server
// workspace from its saved snapshot or, never opened here, connected fresh.
// =============================================================================

import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { ensureProjectTrusted, useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import type { MultiWorkspaceSession, SessionSnapshot, DockLayoutNode, PanelState } from '../../../shared/types'
import type { PlannedWorkspace, WindowPlan } from '../../../shared/workspaceChooser'
import { loadSession } from './sessionLoad'
import { restoreDetachedWindows, restoreMultiWorkspaceSession } from './sessionStartup'
import { deferredDockWindows, deferredSnapshots, onRestoresSettled } from './deferredRestore'
import { releaseStartWorkspace } from './startWorkspace'
import { resolvePanelLocation } from './canvasAccess'
import { revealDockTab } from './panelReveal'

/** The canvas panel a chosen canvas names: by id, else by its name. */
export function canvasPanelId(panels: Record<string, Pick<PanelState, 'type' | 'title'>> | undefined, canvas: string): string | undefined {
  if (!panels) return undefined
  if (panels[canvas]?.type === 'canvas') return canvas
  return Object.entries(panels).find(([, panel]) => panel.type === 'canvas' && panel.title === canvas)?.[0]
}

function showTab(node: DockLayoutNode, panelId: string): DockLayoutNode | null {
  if (node.type === 'tabs') {
    const index = node.panelIds.indexOf(panelId)
    return index < 0 ? null : { ...node, activeIndex: index }
  }
  for (let i = 0; i < node.children.length; i++) {
    const shown = showTab(node.children[i], panelId)
    if (shown) return { ...node, children: node.children.map((child, at) => at === i ? shown : child) }
  }
  return null
}

/** The snapshot with the chosen canvas the tab showing in its centre (REQ-023 AC2).
 *  Unchanged when the canvas isn't a centre tab. */
export function withShownCanvas(snapshot: SessionSnapshot, canvas: string | undefined): SessionSnapshot {
  if (!canvas) return snapshot
  const panelId = canvasPanelId(snapshot.panels, canvas)
  const center = snapshot.dockState?.zones.center
  if (!panelId || !center?.layout) return snapshot
  const layout = showTab(center.layout, panelId)
  if (!layout) return snapshot
  return { ...snapshot, dockState: { zones: { ...snapshot.dockState!.zones, center: { ...center, layout } } } }
}

/** A workspace with nothing saved here: its name and root, its connection when on a server. */
function freshSnapshot(workspace: PlannedWorkspace): SessionSnapshot {
  return { workspaceName: workspace.name, rootPath: workspace.rootPath, ...(workspace.connection ? { connection: workspace.connection } : {}) }
}

/** The plan as a session: each workspace's saved state where there is one. */
export async function sessionForPlan(plan: WindowPlan): Promise<MultiWorkspaceSession> {
  const roots = plan.workspaces.map(workspace => workspace.rootPath)
  const loaded = await loadSession(undefined, { roots }).catch(error => {
    log.warn('[chooser] the chosen workspaces could not be read: %O', error)
    return null
  })
  const workspaces: SessionSnapshot[] = []
  for (const workspace of plan.workspaces) {
    const saved = loaded?.workspaces.find(snapshot => snapshot.rootPath === workspace.rootPath)
    // A folder here that wasn't trusted when asked is left out, as at launch.
    if (!saved && !workspace.connection && !useWorkspaceTrustStore.getState().isTrusted(workspace.rootPath)) continue
    // A server workspace never opened here is asked about as one is at launch: on
    // its server once joined when the server is known by its identity, else here.
    if (!saved && workspace.connection && !workspace.connection.serverId && !(await ensureProjectTrusted(workspace.rootPath, workspace.connection))) continue
    workspaces.push(withShownCanvas(saved ?? freshSnapshot(workspace), workspace.canvas))
  }
  const shown = plan.workspaces[plan.selected]?.rootPath
  const selected = Math.max(0, workspaces.findIndex(snapshot => snapshot.rootPath === shown))
  return { version: 2, selectedWorkspaceIndex: selected, workspaces, ...(loaded?.dockWindows?.length ? { dockWindows: loaded.dockWindows } : {}) }
}

// -----------------------------------------------------------------------------
// The chosen canvas, for a workspace whose layout comes later (one on a server
// fills from its server once connected): shown when its restore settles.
// -----------------------------------------------------------------------------

const pendingCanvas = new Map<string, string>()
let watching = false

/** Show the canvas now, if the workspace's layout has it. */
export function showCanvasNow(workspaceId: string, canvas: string): boolean {
  const workspace = useAppStore.getState().getWorkspace(workspaceId)
  const panelId = canvasPanelId(workspace?.panels, canvas)
  if (!panelId) return false
  const where = resolvePanelLocation(workspaceId, panelId)
  if (where?.kind !== 'dock') return false
  return revealDockTab(workspaceId, panelId, where.zone, where.stackId)
}

function showWhenRestored(workspaceId: string, canvas: string): void {
  pendingCanvas.set(workspaceId, canvas)
  if (watching) return
  watching = true
  onRestoresSettled(restored => {
    for (const [id, name] of [...pendingCanvas]) {
      if (restored !== 'all' && !restored.has(id)) continue
      if (showCanvasNow(id, name)) pendingCanvas.delete(id)
    }
  })
}

function idOf(rootPath: string): string | undefined {
  return useAppStore.getState().workspaces.find(workspace => workspace.rootPath === rootPath)?.id
}

/** After the workspaces are in the window: each chosen canvas shown, now or once its layout is in. */
function showChosenCanvases(plan: WindowPlan): void {
  for (const workspace of plan.workspaces) {
    if (!workspace.canvas) continue
    const id = idOf(workspace.rootPath)
    if (!id) continue
    if (!showCanvasNow(id, workspace.canvas)) showWhenRestored(id, workspace.canvas)
  }
}

/** A window with nothing in it (the launch window, a window the request made):
 *  the plan's workspaces, the selected one showing, and their detached windows. */
export async function openPlanInEmptyWindow(plan: WindowPlan): Promise<MultiWorkspaceSession | null> {
  const session = await sessionForPlan(plan)
  if (!session.workspaces.length) return null
  await restoreMultiWorkspaceSession(session, { deferUnselected: true })
  showChosenCanvases(plan)
  return session
}

/** Add to this window (REQ-026 AC3): the plan's workspaces join the ones here,
 *  and the first of them shows. */
export async function addPlanToWindow(plan: WindowPlan): Promise<void> {
  const session = await sessionForPlan(plan)
  const app = useAppStore.getState()
  // Added beside it, the start folder stays as a workspace of this window.
  if (app.selectedWorkspaceId) releaseStartWorkspace(app.selectedWorkspaceId)
  let first: string | undefined
  for (const snapshot of session.workspaces) {
    const id = app.addWorkspace(snapshot.workspaceName, snapshot.rootPath ?? undefined, snapshot.workspaceId, snapshot.connection, snapshot.workspaceNameIsDefault)
    deferredSnapshots.set(id, snapshot)
    const docks = session.dockWindows?.filter(dock => dock.workspaceId === snapshot.workspaceId)
    if (docks?.length) deferredDockWindows.set(id, docks.map(dock => ({ ...dock, workspaceId: id })))
    first ??= id
  }
  if (first) await useAppStore.getState().selectWorkspace(first)
  showChosenCanvases(plan)
}

/** Open a plan here: into an empty window, or added to the ones here. */
export async function openPlan(plan: WindowPlan, mode: 'empty' | 'add'): Promise<void> {
  if (mode === 'add') {
    await addPlanToWindow(plan)
    return
  }
  const session = await openPlanInEmptyWindow(plan)
  if (session) await restoreDetachedWindows(session).catch(error => log.warn('[chooser] detached windows not restored: %O', error))
}
