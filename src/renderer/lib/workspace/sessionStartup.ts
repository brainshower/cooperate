// =============================================================================
// Session startup — multi-workspace restore at launch, detached-window restore,
// and the pure reconstruction helpers for detached dock windows.
// =============================================================================

import log from '../logger'
import { awaitWorkspaceSync, useAppStore } from '../../stores/appStore'
import { deferredDockWindows, deferredSnapshots } from './deferredRestore'
import { collectPanelIdsFromDockState } from './sessionSerialize'
import { mark } from '../perfMarks'
import { restoreWorkspaceLayout } from './sessionRestore'
import type {
  MultiWorkspaceSession,
  PanelType,
  DetachedDockWindowSnapshot,
  DockWindowInitPayload,
  PanelTransferSnapshot,
  PanelState,
  WorkspaceInfo,
} from '../../../shared/types'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import { splitDetachedTabs } from './splitSavedPanelTabs'
import { previewRestoredCanvasPanels } from './restoredCanvasPreview'
import { ownsMainWorkspace } from './mainWorkspaceOwnership'
import { loadSession } from './sessionLoad'
import { holdWindowPanelReport } from './windowPanelReport'

// ---------------------------------------------------------------------------
// Session-aware panel chunk prefetch — kicks off dynamic imports for only the
// panel types present in the session being restored. Fresh sessions prefetch
// the common defaults (terminal + editor + canvas).
// ---------------------------------------------------------------------------
function prefetchPanelChunks(types: ReadonlySet<PanelType>): void {
  if (types.has('terminal')) void import('../../panels/TerminalPanel')
  if (types.has('editor')) void import('../../panels/EditorPanel')
  if (types.has('browser')) void import('../../panels/BrowserPanel')
  if (types.has('canvas')) void import('../../panels/CanvasPanel')
}

// -----------------------------------------------------------------------------
// Restore — multi-workspace
// -----------------------------------------------------------------------------

export function restoreMultiWorkspaceSession(
  session: MultiWorkspaceSession,
  options: { deferUnselected?: boolean } = {},
): Promise<void> {
  // Each workspace is added empty and filled after awaits on main; a report in
  // between would tell main its open panels closed.
  return holdWindowPanelReport(() => restoreWorkspaces(session, options))
}

async function restoreWorkspaces(
  session: MultiWorkspaceSession,
  { deferUnselected = false }: { deferUnselected?: boolean },
): Promise<void> {
  const appStore = useAppStore.getState()
  const tTotal = performance.now()
  log.debug(`[session] restoring multi-workspace session: ${session.workspaces.length} workspaces`)

  // Kick off dynamic imports for only the panel types this session uses, in
  // parallel with the restore work below. Terminal-only sessions skip Monaco.
  const presentTypes = new Set<PanelType>()
  for (const ws of session.workspaces) {
    for (const p of Object.values(ws.panels ?? {})) presentTypes.add(p.type as PanelType)
  }
  prefetchPanelChunks(presentTypes)

  // Clear any existing workspaces so we don't duplicate on every restart
  const existingIds = appStore.workspaces.map((w) => w.id)
  for (const id of existingIds) {
    appStore.removeWorkspace(id)
  }

  const selectedIdx = session.selectedWorkspaceIndex ?? 0

  // Create all workspaces (entries only) and only restore the active one's panels
  const wsIds: string[] = []
  for (let i = 0; i < session.workspaces.length; i++) {
    const snapshot = session.workspaces[i]
    log.debug(`[session] workspace ${i + 1}/${session.workspaces.length}: "${snapshot.workspaceName}" (${Object.keys(snapshot.panels ?? {}).length} panels)`)
    if (deferUnselected && i !== selectedIdx && snapshot.rootPath && (!snapshot.workspaceId || !ownsMainWorkspace(snapshot.workspaceId))) {
      const result = await window.electronAPI.workspaceCreate({
        id: snapshot.workspaceId,
        name: snapshot.workspaceName,
        nameIsDefault: snapshot.workspaceNameIsDefault,
        rootPath: snapshot.rootPath,
        connection: snapshot.connection,
        deferActivation: true,
      })
      if (result.ok) {
        // Keep the persisted sidebar order while leaving this workspace unselected.
        appStore.mergeWorkspaceInfos([...useAppStore.getState().workspaces, result.workspace])
      }
      wsIds.push(result.ok ? result.workspace.id : '')
      continue
    }
    const wsId = appStore.addWorkspace(
      snapshot.workspaceName,
      snapshot.rootPath ?? undefined,
      snapshot.workspaceId,
      snapshot.connection,
      snapshot.workspaceNameIsDefault,
    )
    wsIds.push(wsId)
    await awaitWorkspaceSync()
    if (!ownsMainWorkspace(wsId) || !useAppStore.getState().getWorkspace(wsId)) continue

    if (i === selectedIdx) {
      const isRemote = isRemoteRuntimeConnection(snapshot.connection)
      if (isRemote) {
        // Remote workspace: do NOT block app startup on the runtime connect.
        // selectWorkspace sets the selection + 'connecting' phase synchronously
        // (before its first await), so the sidebar shows this workspace
        // immediately. Defer the snapshot so selectWorkspace's deferred-restore
        // branch replays it AFTER the runtime is live (terminals/fs reads can't
        // race an unregistered runtime) — the same path non-selected workspaces
        // use, and it keeps the runtime hydrate-on-open hook from double-restoring.
        deferredSnapshots.set(wsId, snapshot)
        void appStore
          .selectWorkspace(wsId)
          .catch((error) => log.error('[session] background restore of remote workspace failed:', error))
      } else {
        // Local workspace: restore into its own stores FIRST (by id), then mark
        // it selected. Doing restore before select means selectWorkspace finds
        // the center canvas already present and won't mint a throwaway one. The
        // launch path neither tears down (nothing live yet) nor remounts.
        await restoreWorkspaceLayout(snapshot, wsId, { teardown: false, remount: false })
        await appStore.selectWorkspace(wsId)
      }
    } else {
      // Defer restoration — store the snapshot for lazy loading on first switch
      deferredSnapshots.set(wsId, snapshot)
    }
  }

  // Re-select the originally selected workspace (may be a no-op if already selected)
  if (selectedIdx < wsIds.length && ownsMainWorkspace(wsIds[selectedIdx])) {
    appStore.selectWorkspace(wsIds[selectedIdx])
  }

  log.debug(`[session] core session restored in ${(performance.now() - tTotal).toFixed(1)}ms`)
  mark('session-restored')
}

/** Load a newly claimed workspace through the same scoped trust and session reads as startup. */
export async function prepareClaimedWorkspace(workspace: WorkspaceInfo): Promise<void> {
  const session = await loadSession([workspace])
  const snapshot = session?.workspaces.find(candidate => candidate.workspaceId === workspace.id)
  if (!snapshot) return
  deferredSnapshots.set(workspace.id, snapshot)
  if (session?.dockWindows?.length) deferredDockWindows.set(workspace.id, session.dockWindows)
}

// -----------------------------------------------------------------------------
// Restore detached (panel + dock) windows — split out so the main window can
// paint before these (potentially slow) IPC calls run.
// -----------------------------------------------------------------------------

export async function restoreDetachedWindows(session: MultiWorkspaceSession): Promise<void> {
  // Recreate dock windows that were open at the time of last save. A restore
  // rebuilds the full window: every
  // top-level tab from dw.dockState.zones, each terminal tab's scrollback
  // replay, and each canvas tab's children.
  if (session.dockWindows && session.dockWindows.length > 0) {
    log.debug(`[session] restoring ${session.dockWindows.length} dock windows`)
    await recreateDockWindows(session.dockWindows.filter(dw => ownsMainWorkspace(dw.workspaceId)))
  }
}

/**
 * Recreate a batch of detached dock windows, isolating each window's failure so
 * one bad snapshot can't abort the rest. When `workspaceIdOverride` is set, every
 * snapshot is rebound to that live workspace id before recreation (see the
 * reload/reopen rationale in restoreWorkspaceDetachedWindows).
 */
async function recreateDockWindows(
  dockWindows: DetachedDockWindowSnapshot[],
  workspaceIdOverride?: string,
): Promise<void> {
  for (const dw of dockWindows) {
    try {
      await recreateDockWindow(
        workspaceIdOverride === undefined ? dw : { ...dw, workspaceId: workspaceIdOverride },
      )
    } catch (err) {
      log.warn(`[session] failed to restore dock window:`, err)
    }
  }
}

/**
 * Restore a single workspace's detached dock windows on demand (reload /
 * hydrate-from-disk). When `closeExisting` is set, this workspace's currently
 * open detached windows are destroyed first so a rebuild doesn't duplicate them.
 * The caller passes only the dock windows that belong to `wsId`.
 */
export async function restoreWorkspaceDetachedWindows(
  wsId: string,
  dockWindows: DetachedDockWindowSnapshot[] | undefined,
  opts: { closeExisting: boolean },
): Promise<void> {
  if (opts.closeExisting) {
    await window.electronAPI.windowsCloseForWorkspace(wsId)
  }
  if (!dockWindows?.length) return
  // Rebind every snapshot to the live workspace id: a reopened workspace gets a
  // fresh runtime id, so the snapshot's saved dw.workspaceId is stale. For the
  // reload-from-disk case wsId already equals dw.workspaceId (no-op). This keeps
  // the rebuilt window's rootPath/worktrees resolvable and its workspace
  // association correct for the next save / close.
  await recreateDockWindows(dockWindows, wsId)
}

/** Recreate one detached dock window from its persisted snapshot, resolving the
 *  owning workspace's rootPath/worktrees and skipping windows that have no
 *  top-level panels. */
async function recreateDockWindow(dw: DetachedDockWindowSnapshot): Promise<void> {
  const restoreWs = useAppStore.getState().workspaces.find((w) => w.id === dw.workspaceId)
  const rootPath = restoreWs?.rootPath || undefined
  dw = await splitDetachedTabs(dw, rootPath)
  const init = buildDockWindowRestoreInit(dw)
  if (init.topLevelPanelIds.length === 0) return
  await window.electronAPI.dockWindowRestore({
    ...dw,
    initPayload: {
      ...init.initPayload,
      rootPath: rootPath ?? init.initPayload.rootPath,
      worktrees: restoreWs?.worktrees ?? init.initPayload.worktrees,
    },
  })
  log.debug(`[session] dock window restored: ${init.topLevelPanelIds.length} top-level tabs, ${Object.keys(dw.panels).length} panels`)
}

/**
 * Pure, testable reconstruction of a detached dock window from its persisted
 * snapshot. Returns the list of TOP-LEVEL panels (those referenced by the dock
 * zones — canvas CHILDREN live in dw.panels WITHOUT a zone reference) and a full
 * DockWindowInitPayload that restores the ORIGINAL zone/stack/tab layout with:
 *   • `restore: true` + per-panel cwds, so the shell arms scrollback replay for
 *     EVERY terminal panel (top-level + canvas children) by its stable panelId —
 *     identical to the main window, no live-ptyId round-trip, and
 *   • every top-level canvas tab's layout hydrated via buildRestoredCanvasState
 *     (nodes + childPanels).
 */
export function buildDockWindowRestoreInit(
  dw: DetachedDockWindowSnapshot,
): { topLevelPanelIds: string[]; initPayload: DockWindowInitPayload } {
  dw = { ...dw, panels: previewRestoredCanvasPanels(dw.panels, Object.values(dw.canvasStates).map(canvas => canvas.nodes)) }
  const zones = dw.dockState.zones
  const topLevelIds = collectPanelIdsFromDockState(zones)
  if (topLevelIds.length === 0) {
    return {
      topLevelPanelIds: [],
      initPayload: {
        panels: dw.panels,
        dockState: zones,
        workspaceId: dw.workspaceId,
        restore: true,
        terminalCwds: dw.terminalCwds,
        canvasStates: {},
      },
    }
  }

  const topLevelSet = new Set(topLevelIds)

  const canvasStates: Record<string, PanelTransferSnapshot['canvasState']> = {}

  for (const panelId of topLevelIds) {
    const panel = dw.panels[panelId]
    if (!panel) continue
    if (panel.type === 'canvas') {
      const cs = buildRestoredCanvasState(dw, panel, topLevelSet)
      if (cs) canvasStates[panelId] = cs
    }
  }

  const initPayload: DockWindowInitPayload = {
    // Send EVERY persisted panel record (top-level tabs AND canvas children) so
    // the receiving shell can resolve types/titles AND arm replay for all of them.
    panels: dw.panels,
    dockState: zones,
    workspaceId: dw.workspaceId,
    // Cold restore: the shell replays every terminal panel by its panelId.
    restore: true,
    terminalCwds: dw.terminalCwds && Object.keys(dw.terminalCwds).length ? dw.terminalCwds : undefined,
    canvasStates,
  }

  return { topLevelPanelIds: topLevelIds, initPayload }
}

/**
 * Build the `canvasState` for a detached canvas window being restored from a
 * `DetachedDockWindowSnapshot`. Pure (no store/IPC access) so it's unit-testable.
 *
 * Returns undefined when the top-level panel isn't a canvas or its canonical
 * canvas snapshot is absent. When it IS a canvas:
 *   • nodes/viewport come from dw.canvasStates[canvasId].
 *   • childPanels = every dw.panels entry that is NOT a top-level dock panel.
 * Child terminal scrollback replay is NOT wired here: the shell arms replay for
 * EVERY terminal panel (children included) by its stable panelId on restore.
 */
export function buildRestoredCanvasState(
  dw: DetachedDockWindowSnapshot,
  topLevelPanel: PanelState,
  topLevelIds: Set<string>,
): PanelTransferSnapshot['canvasState'] | undefined {
  if (topLevelPanel.type !== 'canvas') return undefined

  const layout = dw.canvasStates[topLevelPanel.id]
  if (!layout) return undefined
  const childPanels: Record<string, PanelState> = {}
  for (const [panelId, panel] of Object.entries(dw.panels)) {
    if (topLevelIds.has(panelId)) continue // top-level dock panels aren't canvas children
    childPanels[panelId] = panel
  }

  return {
    nodes: layout.nodes,
    sections: layout.sections,
    viewportOffset: layout.viewportOffset,
    zoomLevel: layout.zoomLevel,
    childPanels,
  }
}
