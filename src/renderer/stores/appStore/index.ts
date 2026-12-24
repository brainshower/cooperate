// =============================================================================
// App Store — Zustand state for workspaces and panel management.
// Workspace metadata is delegated to the main process (source of truth).
// Canvas/panel state remains local to each renderer window.
//
// This is the directory-index barrel: `from '.../appStore'` resolves here, so
// the public surface (useAppStore, selectors, setupWorkspaceSync, the canvasAccess
// re-exports, WORKSPACE_COLORS, PanelPlacement/AppStore types, worktree-color
// helpers, awaitWorkspaceSync) must match the former single-file module exactly.
// =============================================================================

import { create } from 'zustand'
import { setActivePanelWorkspaceResolver } from '../../lib/activePanel'
import { createAgentTabBeside } from '../../lib/workspace/panelStack'
import { setAgentTabPlacement } from '../chatsStore'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import { shallow } from 'zustand/shallow'
import { arrayEqualBy } from '../selectorUtils'
import type { WorkspaceState, PanelState, RuntimePhase, RuntimeStatusEvent } from '../../../shared/types'
import type { ServerWorkspacesClose } from '../../../shared/serverSignIn'
import type { CanvasOperations } from '../../lib/canvas/canvasBridge'
import { LOCAL_RUNTIME_ID } from '../../../shared/runtimeLocator'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import { deferredSnapshots, restoreDeferredWorkspace } from '../../lib/workspace/deferredRestore'
import { isJoinedRecord } from '../../lib/workspace/joinedRecord'
import log from '../../lib/logger'

import type { AppStore } from './types'
import { createWorkspaceSlice } from './workspaceSlice'
import { createPanelSlice } from './panelSlice'
import { createRemoteSlice } from './remoteSlice'
import { createWorktreeSlice } from './worktreeSlice'
import { createSyncSlice } from './syncSlice'
import { countStoreUpdates } from '../../lib/perf/workCounts'

// --- Public type re-exports (byte-identical to the former module) ---
export type { CanvasOperations }
export type { PanelPlacement, AppStore } from './types'

// --- Public helper re-exports ---
export {
  WORKSPACE_COLORS,
  awaitWorkspaceSync,
  getWorktreeColorPalette,
  pickWorktreeColor,
} from './helpers'

export {
  ensureCanvasOpsForPanel,
  getActiveCanvasOps,
  getActiveCanvasPanelId,
  getWorkspaceCanvasPanelId,
  getWorkspaceCanvasStore,
  placementForActivePanel,
} from '../../lib/workspace/canvasAccess'
export { getCanvasOpsById } from '../../lib/workspace/canvasAccess'

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------

export const useAppStore = create<AppStore>((set, get) => ({
  // --- State ---
  // Start empty — a default workspace is created during init only if no session is restored.
  workspaces: [],
  selectedWorkspaceId: '',
  localRuntimePhase: null,
  reloadEpochs: {},

  // --- Slices ---
  ...createWorkspaceSlice(set, get),
  ...createPanelSlice(set, get),
  ...createRemoteSlice(set, get),
  ...createWorktreeSlice(set, get),
  ...createSyncSlice(set, get),
}))

// -----------------------------------------------------------------------------
// Cross-window workspace sync — subscribe to main-process broadcasts
// -----------------------------------------------------------------------------

let workspaceSyncCleanup: (() => void) | null = null
let runtimeStatusCleanup: (() => void) | null = null

/** The latest status per remote runtime id this window has heard (live or from
 *  the snapshot), so a workspace that appears later (restore, WORKSPACE_CHANGED
 *  with a connection and no phase) gets it at once (phase 23 REQ-002). */
const latestRuntimeStatus = new Map<string, RuntimeStatusEvent>()

/** Keep `event` if it is newer than what this window holds for its runtime. */
function rememberRuntimeStatus(event: RuntimeStatusEvent): boolean {
  const held = latestRuntimeStatus.get(event.runtimeId)
  if (held && held.seq !== undefined && event.seq !== undefined && event.seq < held.seq) return false
  latestRuntimeStatus.set(event.runtimeId, event)
  return true
}

/** Apply a remembered status to the workspace using its runtime, if any. */
function applyRuntimeStatusToWorkspace(event: RuntimeStatusEvent): void {
  const store = useAppStore.getState()
  const target = store.workspaces.find(
    (ws) => isRemoteRuntimeConnection(ws.connection) && ws.connection.runtimeId === event.runtimeId,
  )
  if (target) store.applyRuntimeStatus(target.id, event)
  // A joined folder in front whose restore waited (its server couldn't be asked
  // whether it trusts the folder, REQ-026 AC5): asked again now it's reached.
  if (target && event.phase === 'connected' && isJoinedRecord(target) && store.selectedWorkspaceId === target.id && deferredSnapshots.has(target.id)) {
    void restoreDeferredWorkspace(target.id).catch((error) => log.warn('[session] restore after the join failed:', error))
  }
}

const joinStatusesApplied = new Map<string, { held: RuntimeStatusEvent; connection: WorkspaceState['connection'] }>()

/** Remote workspaces with no phase yet take what this window already heard. */
function seedWorkspacesWithoutPhase(workspaces: WorkspaceState[]): void {
  for (const ws of workspaces) {
    if (!isRemoteRuntimeConnection(ws.connection)) continue
    const held = latestRuntimeStatus.get(ws.connection.runtimeId)
    // Also a joined server's status heard before the workspace was pointed at it
    // (a Connect reaches the server before asking whether it trusts the folder,
    // REQ-026 AC5): the workspace records the server's identity from it.
    const joinNotRecorded = held?.phase === 'connected' && !!held.server?.serverId && ws.connection.kind === 'server' && !ws.connection.serverId
    if (ws.runtime?.phase && !joinNotRecorded) continue
    if (!held) continue
    // Once per status heard, so a join that can't be recorded never loops.
    if (joinNotRecorded) {
      const applied = joinStatusesApplied.get(ws.id)
      if (applied?.held === held && applied.connection === ws.connection) continue
      joinStatusesApplied.set(ws.id, { held, connection: ws.connection })
    }
    useAppStore.getState().applyRuntimeStatus(ws.id, held)
  }
}

/**
 * Hear runtime statuses (phase 23 REQ-002). Subscribe FIRST, then read main's
 * snapshot: a status emitted before this window subscribed is in the snapshot,
 * and one emitted between the two wins over the older snapshot entry (`seq`).
 * Called at the very start of the window's init, before the session restore
 * awaits any connect. Idempotent.
 */
export function setupRuntimeStatusSync(): () => void {
  if (runtimeStatusCleanup) return runtimeStatusCleanup

  // This broadcast is the authoritative writer of a remote workspace's phase.
  // All writes funnel through applyRuntimeStatus so the canonical field can't
  // be set two different ways.
  const unsubscribeStatus = window.electronAPI.onRuntimeStatus((evt) => {
    // The LOCAL daemon is a singleton; its phase is global, not per-workspace.
    if (evt.runtimeId === LOCAL_RUNTIME_ID) {
      useAppStore.getState().setLocalRuntimePhase(evt.phase)
      return
    }
    if (rememberRuntimeStatus(evt)) applyRuntimeStatusToWorkspace(evt)
  })

  // A workspace that shows up later (restore, another window's connect) takes
  // the status already heard for its runtime.
  const unsubscribeStore = useAppStore.subscribe((state, prev) => {
    if (state.workspaces !== prev.workspaces) seedWorkspacesWithoutPhase(state.workspaces)
  })

  // Seed the LOCAL phase once: the startup connect may have finished (or failed)
  // before this listener attached, so a live event alone could miss it. Subscribe
  // FIRST (above), then snapshot — and don't clobber a live event that already
  // landed (only seed while still unknown).
  void window.electronAPI
    .runtimeLocalStatus()
    .then((s) => {
      if (useAppStore.getState().localRuntimePhase === null) {
        useAppStore.getState().setLocalRuntimePhase(s.phase as RuntimePhase)
      }
    })
    .catch(() => { /* best-effort seed; live events still drive updates */ })

  // Seed every remote runtime the same way (REQ-002 AC5).
  void window.electronAPI
    .runtimeStatusSnapshot()
    .then((snapshot) => {
      for (const evt of snapshot ?? []) {
        if (evt.runtimeId === LOCAL_RUNTIME_ID) continue
        if (rememberRuntimeStatus(evt)) applyRuntimeStatusToWorkspace(evt)
      }
    })
    .catch(() => { /* best-effort seed; live events still drive updates */ })

  runtimeStatusCleanup = () => {
    unsubscribeStatus()
    unsubscribeStore()
    latestRuntimeStatus.clear()
    runtimeStatusCleanup = null
  }
  return runtimeStatusCleanup
}

/** Close this window's workspaces on a forgotten server (REQ-018 AC5): those
 *  of its runtime ids, or joined to its identity. */
export function closeServerWorkspaces(close: ServerWorkspacesClose): void {
  const state = useAppStore.getState()
  for (const ws of state.workspaces) {
    const connection = ws.connection
    if (connection?.kind !== 'server') continue
    if (close.runtimeIds.includes(connection.runtimeId) || (!!close.serverId && connection.serverId === close.serverId)) {
      state.removeWorkspace(ws.id, true)
    }
  }
}

export function setupWorkspaceSync(): () => void {
  if (workspaceSyncCleanup) return workspaceSyncCleanup

  const unsubscribe = window.electronAPI.onWorkspaceChanged((infos) => {
    useAppStore.getState().mergeWorkspaceInfos(infos)
  })

  // A server forgotten (REQ-018 AC5): its workspaces open in this window close,
  // as closing them does. The person already confirmed Forget.
  const unsubscribeForget = window.electronAPI.onServerWorkspacesClose((close) => {
    closeServerWorkspaces(close)
  })

  // The cross-window panel union (onWindowPanelsChanged) is subscribed in
  // useWindowRuntime so EVERY window — not just main — receives it.

  const stopStatus = setupRuntimeStatusSync()

  workspaceSyncCleanup = () => {
    unsubscribe()
    unsubscribeForget()
    stopStatus()
    workspaceSyncCleanup = null
  }

  return workspaceSyncCleanup
}

// -----------------------------------------------------------------------------
// Granular selectors
// -----------------------------------------------------------------------------

/** Returns the selected workspace. Uses shallow equality to avoid re-renders
 *  when unrelated workspaces change. */
export function useSelectedWorkspace(): WorkspaceState | undefined {
  return useStoreWithEqualityFn(
    useAppStore,
    (s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId),
    shallow,
  )
}

/** Returns just the panels record of the selected workspace. */
export function useWorkspacePanels(): Record<string, PanelState> | undefined {
  return useAppStore(
    (s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId)?.panels,
  )
}

/** Returns workspaces array, re-rendering on add/remove/reorder and metadata changes (name, color, rootPath). */
export function useWorkspaceList(): WorkspaceState[] {
  return useStoreWithEqualityFn(
    useAppStore,
    (s) => s.workspaces,
    (a, b) => arrayEqualBy(a, b, (x, y) =>
      x.id === y.id &&
      x.holderWindowId === y.holderWindowId &&
      x.name === y.name &&
      x.color === y.color &&
      x.rootPath === y.rootPath &&
      x.rootPathError === y.rootPathError &&
      x.isRootPathPending === y.isRootPathPending &&
      x.runtime === y.runtime,
    ),
  )
}

// REQ-045: resolve focus breakpoints without a reverse dependency on this store.
setActivePanelWorkspaceResolver(panelId => {
  const state = useAppStore.getState()
  return state.workspaces.find(workspace => panelId && workspace.panels[panelId])?.id ?? state.selectedWorkspaceId
})
setAgentTabPlacement(createAgentTabBeside)

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('app', useAppStore)
