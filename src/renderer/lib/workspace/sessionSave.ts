// =============================================================================
// Session save — serialize every persistable workspace to .cooperate/workspace.json +
// .cooperate/session.json (and remote/sidebar stores), with per-target dedup so the
// periodic autosave doesn't rewrite identical files.
// =============================================================================

import { completeDock } from './canvasTabs'
import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import {
  getWorkspaceCanvasPanelIds,
  captureCanvasPanel,
} from './canvasAccess'
import { captureAndSaveScrollback } from '../terminal/captureAndSaveScrollback'
import { deferredDockWindows, deferredSnapshots, lastCanvasWindows, layoutRestores } from './deferredRestore'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { isLocalLocator } from '../../../shared/runtimeLocator'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import { deriveSidebarSession } from './sidebarSession'
import { flushLiveLayouts } from './liveLayout'
import { isProjectTrusted } from '../../stores/workspaceTrustStore'
import { buildWorkspaceFile, buildSessionFile, collectPanelIdsFromDockState } from './sessionSerialize'
import { ownsMainWorkspace } from './mainWorkspaceOwnership'
import { awaitWorkspaceSync } from './workspaceSync'
import type {
  SessionSnapshot,
  DetachedDockWindowSnapshot,
  PanelState,
  CanvasSnapshot,
} from '../../../shared/types'

// Last serialized session payload — used to skip disk writes when nothing
// actually changed, so the periodic auto-save doesn't rewrite an identical file
// every ~1s.
const lastSerializedByRoot = new Map<string, string>()
// A read-only or broken mount must not trigger one failed `.cate` write every
// autosave tick forever. Stop scheduling writes for the root after a small
// consecutive-failure budget; relaunching Cate starts a fresh budget.
const MAX_PROJECT_STATE_SAVE_FAILURES = 3
const projectStateSaveFailuresByRoot = new Map<string, number>()
const projectStateSavesInFlight = new Map<string, Promise<void>>()
// Same idea for the global sidebar arrangement: skip the IPC + electron-store
// write when order/active-workspace haven't changed since the last save.
let lastSidebarSessionSerialized: string | null = null
// And for server workspaces' layouts as kept with the history.
let lastServerSnapshotsSerialized: string | null = null

/** Whether this workspace's canvases have no window because the user emptied them, rather than because they
 *  are still being filled (issue #220): each window they had is gone or is somewhere else now. `panels` is
 *  from before `onCanvases` was read, so a save that overlaps a change errs on the side of no. */
export function noteCanvasWindows(workspaceId: string, rootPath: string, onCanvases: readonly string[], elsewhere: ReadonlySet<string>, panels: Record<string, PanelState>): boolean {
  if (layoutRestores.running > 0) return false
  const last = lastCanvasWindows.get(workspaceId)
  if (onCanvases.length) {
    lastCanvasWindows.set(workspaceId, { rootPath, panelIds: onCanvases, emptied: false })
    return false
  }
  if (!last || last.rootPath !== rootPath) return false
  last.emptied ||= last.panelIds.every(id => !panels[id] || elsewhere.has(id))
  return last.emptied
}

export async function saveSession({ closing = false } = {}): Promise<void> {
  await awaitWorkspaceSync()
  // A live layout's changes go to its model first, as intents (Always-On Server REQ-019).
  flushLiveLayouts()
  const updatedState = useAppStore.getState()

  const snapshots: SessionSnapshot[] = []

  // Skip ephemeral workspaces (no panels, no rootPath, and not deferred)
  const persistableWorkspaces = updatedState.workspaces.filter(
    (ws) => ownsMainWorkspace(ws.id) && !ws.isRootPathPending &&
      (Object.keys(ws.panels).length > 0 || ws.rootPath || deferredSnapshots.has(ws.id)),
  )

  for (const workspace of persistableWorkspaces) {
    // If this workspace has a deferred snapshot (never switched to), re-use
    // the original snapshot data instead of serializing the empty store state.
    const deferred = deferredSnapshots.get(workspace.id)
    if (deferred) {
      snapshots.push(deferred)
      continue
    }

    // Dock layout from the workspace's OWN dock store if activated, else its
    // last-saved snapshot. The center-zone canvas panel is the primary canvas.
    const dockSnapshot = completeDock(workspace)

    // Geometry for EVERY canvas (primary + secondary alike), keyed by canvas
    // panel id. The live per-canvas store is the source of truth; each node's
    // mini-dock layout is refreshed on demand from the live per-node DockStore.
    // Every panel placed on a canvas (a node's seed + its tabbed children) is
    // collected so its record is persisted below.
    const canvasPanelIds = getWorkspaceCanvasPanelIds(workspace.id)
    let canvases: Record<string, CanvasSnapshot> | undefined
    const placedPanelIds = new Set<string>()
    for (const cpId of canvasPanelIds) {
      const snap = captureCanvasPanel(cpId)
      for (const panelId of snap.panelIds) placedPanelIds.add(panelId)
      ;(canvases ??= {})[cpId] = {
        id: cpId,
        canvasNodes: snap.nodes,
        sections: snap.sections,
        zoomLevel: snap.zoomLevel,
        viewportOffset: snap.viewportOffset,
      }
    }

    // Dock-zone panels (each canvas panel itself + docked terminals/agents/etc.).
    const docked = new Set(dockSnapshot ? collectPanelIdsFromDockState(dockSnapshot.zones) : [])
    const canvasesEmptied = noteCanvasWindows(workspace.id, workspace.rootPath, [...placedPanelIds], docked, workspace.panels)
    for (const id of docked) placedPanelIds.add(id)

    // One record per placed panel + scrollback for every terminal, keyed by the
    // (restore-stable) panel id so replay finds it on the next launch.
    let panels: Record<string, PanelState> | undefined
    const scrollbackPromises: Promise<void>[] = []
    for (const id of placedPanelIds) {
      const panel = workspace.panels[id]
      if (!panel) continue
      ;(panels ??= {})[id] = panel
      if (panel.type === 'terminal') {
        const entry = terminalRegistry.getEntry(id)
        if (entry?.ptyId) {
          // Key scrollback by the (restore-stable) panel id so replay finds it
          // on the next launch.
          const promise = captureAndSaveScrollback(entry, id)
          if (promise) scrollbackPromises.push(promise)
        }
      }
    }
    if (scrollbackPromises.length > 0) {
      await Promise.all(scrollbackPromises)
    }

    // Live working directory for every running terminal, keyed by panel id, so a
    // restored terminal respawns where it was. Batched. PTYs keep running in
    // non-selected (but previously activated) workspaces, so capture is NOT
    // limited to the selected one; never-activated workspaces took the deferred-
    // snapshot path above and keep their saved cwds.
    const terminalCwds: Record<string, string> = {}
    if (panels) {
      const cwdPromises: { id: string; promise: Promise<string | null> }[] = []
      for (const panel of Object.values(panels)) {
        if (panel.type !== 'terminal') continue
        const entry = terminalRegistry.getEntry(panel.id)
        if (entry?.ptyId) {
          cwdPromises.push({
            id: panel.id,
            promise: window.electronAPI.terminalGetCwd(entry.ptyId).catch(() => null),
          })
        }
      }
      const results = await Promise.all(cwdPromises.map((p) => p.promise))
      for (let j = 0; j < cwdPromises.length; j++) {
        if (results[j]) terminalCwds[cwdPromises[j].id] = results[j] as string
      }
    }

    snapshots.push({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      ...(workspace.nameIsDefault !== undefined ? { workspaceNameIsDefault: workspace.nameIsDefault } : {}),
      rootPath: workspace.rootPath || null,
      dockState: dockSnapshot,
      closedCanvasIds: workspace.closedCanvasIds?.filter(id => panels?.[id]?.type === 'canvas'),
      panels,
      // Geometry for every canvas, keyed by canvas panel id (incl. the primary).
      canvases,
      ...(canvasesEmptied ? { canvasesEmptied } : {}),
      terminalCwds: Object.keys(terminalCwds).length ? terminalCwds : undefined,
      // Persist the worktree registry (colors/labels) so they're stable across
      // restarts instead of re-assigned from the palette on rediscovery.
      worktrees: workspace.worktrees?.length ? workspace.worktrees : undefined,
      mediaTranscripts: workspace.mediaTranscripts,
      // Carry the remote reconnect info so it survives restart (Finding 2).
      connection: workspace.connection,
    })
  }

  // Workspaces with no folder have no file: the app keeps them in memory for a
  // window opened later in this run (Always-On Server REQ-009 AC7).
  await window.electronAPI.sessionKeepFolderless?.(snapshots.filter(snapshot => !snapshot.rootPath))
    .catch((err: unknown) => {
      if (closing) throw err
      log.warn('[session] Keeping workspaces with no folder failed: %s', err)
    })

  // Capture detached dock-window snapshots for inclusion in .cooperate/session.json
  let dockWindows: DetachedDockWindowSnapshot[] | undefined
  try {
    const dwList = await window.electronAPI.dockWindowsList()
    if (dwList && dwList.length > 0) {
      dockWindows = dwList
    }
  } catch (err) {
    if (closing) throw err
    log.warn('[session] Dock window listing failed:', err)
  }

  // One owner workspace per root. Legacy state may still contain duplicates;
  // the selected workspace owns persistence, otherwise the first one does.
  const workspacesByRoot = new Map<string, typeof persistableWorkspaces[number]>()
  for (const w of persistableWorkspaces) {
    if (!w.rootPath) continue
    const existing = workspacesByRoot.get(w.rootPath)
    if (!existing || w.id === updatedState.selectedWorkspaceId) {
      workspacesByRoot.set(w.rootPath, w)
    }
  }

  // A server workspace's layout as this window has it, kept with this computer's
  // history: what reopening it shows before its server answers (Remote Works Like
  // Local Spec §7.5). Its own `.cooperate/` files are written on the server below.
  const serverSnapshots: Array<{ rootPath: string; snapshot: SessionSnapshot }> = []
  for (const snapshot of snapshots) {
    if (!snapshot.rootPath || isLocalLocator(snapshot.rootPath)) continue
    if (!isRemoteRuntimeConnection(snapshot.connection)) continue
    if (workspacesByRoot.get(snapshot.rootPath)?.id !== snapshot.workspaceId) continue
    serverSnapshots.push({ rootPath: snapshot.rootPath, snapshot })
  }
  const serverSerialized = JSON.stringify(serverSnapshots)
  if (serverSerialized !== lastServerSnapshotsSerialized) {
    await window.electronAPI.workspaceSnapshotsSave(serverSnapshots)
      .then(() => { lastServerSnapshotsSerialized = serverSerialized })
      .catch((err) => {
        if (closing) throw err
        log.warn('[session] Saving server workspaces\' layouts failed: %s', err)
      })
  }

  // Save to .cooperate/workspace.json + .cooperate/session.json next to the repo for EVERY
  // workspace. Local writes to local disk; remote routes through the runtime to
  // the remote repo's .cooperate/ (projectStateSave is locator-aware). This is what
  // lets a closed remote workspace restore on reopen, exactly like local.
  for (const snapshot of snapshots) {
    if (!snapshot.rootPath) continue

    const ws = workspacesByRoot.get(snapshot.rootPath)
    // A single owner workspace per root writes its .cooperate/ files. Two workspaces
    // duplicated onto one rootPath would otherwise each write a different layout
    // every tick — the rootPath-keyed dedup never settles, .cooperate/workspace.json
    // flip-flops, and one layout is lost on restart. Skip the non-owner snapshot;
    // the owner (the selected one, else the first in order) wins.
    if (ws && ws.id !== snapshot.workspaceId) continue

    // NEVER write into an untrusted project. An open workspace is a trusted one
    // (the gate is on the open path), so this is an invariant check rather than
    // a filter — but it is what keeps a revoked-trust project from having its
    // `.cooperate/` files rewritten by a workspace that is still on screen.
    if (!isProjectTrusted(snapshot.rootPath)) continue

    const wsFile = buildWorkspaceFile(snapshot, snapshot.rootPath, ws?.color)

    // Filter detached dock windows belonging to this workspace
    const liveDockWindows = dockWindows?.filter((dw) => dw.workspaceId === ws?.id)
    const wsDockWindows = liveDockWindows?.length ? liveDockWindows : deferredDockWindows.get(ws?.id ?? '')
    const sessFile = buildSessionFile(snapshot, wsDockWindows)

    // Dedup: skip IPC when the payload hasn't changed
    const serialized = JSON.stringify({ ws: wsFile, sess: sessFile })
    // A newer snapshot must never disappear behind a slower prior write. Wait
    // for the root's current write, then re-check dedup/failure state before
    // claiming the slot. The loop also serializes multiple concurrent callers
    // that all woke after the same promise settled.
    while (projectStateSavesInFlight.has(snapshot.rootPath)) {
      await projectStateSavesInFlight.get(snapshot.rootPath)
    }
    if (lastSerializedByRoot.get(snapshot.rootPath) === serialized) continue
    if (!closing && (projectStateSaveFailuresByRoot.get(snapshot.rootPath) ?? 0) >= MAX_PROJECT_STATE_SAVE_FAILURES) continue

    const write = window.electronAPI.projectStateSave(snapshot.rootPath, wsFile, sessFile)
      .then(() => {
        lastSerializedByRoot.set(snapshot.rootPath!, serialized)
        projectStateSaveFailuresByRoot.delete(snapshot.rootPath!)
      })
      .catch((err) => {
        if (closing) throw err
        const failures = (projectStateSaveFailuresByRoot.get(snapshot.rootPath!) ?? 0) + 1
        projectStateSaveFailuresByRoot.set(snapshot.rootPath!, failures)
        log.warn('[session] Project state save failed for %s: %s', snapshot.rootPath, err)
        if (failures === MAX_PROJECT_STATE_SAVE_FAILURES) {
          log.warn('[session] Disabling project state saves for %s after %d consecutive failures', snapshot.rootPath, failures)
        }
      })
      .finally(() => { projectStateSavesInFlight.delete(snapshot.rootPath!) })
    projectStateSavesInFlight.set(snapshot.rootPath, write)
    await write
  }

  // Persist the sidebar arrangement (order + active workspace, keyed by root
  // path) so a manual reorder and the active tab survive a restart. Triggered by
  // the same autosave that runs on reorder/select.
  const sidebarSession = deriveSidebarSession(updatedState.workspaces, updatedState.selectedWorkspaceId)
  const sidebarSerialized = JSON.stringify(sidebarSession)
  if (sidebarSerialized !== lastSidebarSessionSerialized) {
    await window.electronAPI.sidebarSessionSet(sidebarSession)
      .then(() => { lastSidebarSessionSerialized = sidebarSerialized })
      .catch((err) => {
        if (closing) throw err
        log.warn('[session] Sidebar session save failed: %s', err)
      })
  }
}
