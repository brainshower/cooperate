// =============================================================================
// Session restore — the hub that rebuilds a single workspace from a snapshot,
// plus the deferred-restore handler, terminal scrollback replay, and the
// reload/hydrate-from-disk entry points. Registers the deferred-restore handler
// with the neutral injection slot at module load.
// =============================================================================

import { applyCanvasTabs } from './canvasTabs'
import { markRestoredTab } from '../browser/restoredTab'
import log from '../logger'
import {
  useAppStore,
  awaitWorkspaceSync,
  ensureCanvasOpsForPanel,
  getWorkspaceCanvasPanelId,
} from '../../stores/appStore'
import { setActivePanel } from '../activePanel'
import {
  getCanvasSnapshotForPanel,
  getWorkspaceCanvasPanelIds,
} from './canvasAccess'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { deferredDockWindows, deferredSnapshots, restoresRunning, setDeferredRestoreHandler, workspacePanelsNotLoaded } from './deferredRestore'
import { beginRestoreQuiescence } from './sessionAutosave'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { pendingTerminalStarts } from '../terminal/registryState'
import { terminalOfJoinedWorkspace } from '../terminal/captureAndSaveScrollback'
import { collectPanelIdsFromDockState, projectFilesToSnapshot } from './sessionSerialize'
import { dockWindowsFromSession } from './sessionLoad'
import { ensureProjectTrusted, isProjectTrusted, isServerTrusted } from '../../stores/workspaceTrustStore'
import { splitWorkspaceTabs } from './splitSavedPanelTabs'
import { previewRestoredCanvasPanels } from './restoredCanvasPreview'
import { t } from '../../../shared/i18n'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import type {
  SessionSnapshot,
  ProjectWorkspaceFile,
  ProjectSessionFile,
  RuntimeConnection,
} from '../../../shared/types'

/** Recreate every placed panel's record (dock-zone panels AND every canvas's
 *  child panels) into the workspace, preserving panel ids. The dock layout and
 *  canvas geometry below reference these by id; the panels themselves are
 *  instantiated lazily when their node/tab mounts. */
function restorePanelRecords(workspaceId: string, snapshot: SessionSnapshot): number {
  const appStore = useAppStore.getState()
  let restoredCount = 0

  if (!snapshot.panels) return 0

  const panels = previewRestoredCanvasPanels(snapshot.panels, Object.values(snapshot.canvases ?? {}).map(canvas => canvas.canvasNodes))
  for (const panel of Object.values(panels)) {
    const existing = appStore.getWorkspace(workspaceId)?.panels[panel.id]
    if (!existing) {
      if (panel.type === 'browser') {
        const tab = panel.tabs?.find(item => item.id === panel.activeTabId)
        if (tab) markRestoredTab(tab)
      }
      appStore.addPanel(workspaceId, panel)
      restoredCount += 1
    } else if (panel !== snapshot.panels[panel.id] && !existing.markdownPreview) {
      appStore.setPanelMarkdownPreview(workspaceId, panel.id, true)
    }
  }
  return restoredCount
}

function resolveSnapshotCanvasPanelId(snapshot: SessionSnapshot): string | null {
  if (snapshot.dockState) {
    const centerPanelIds = collectPanelIdsFromDockState({
      center: snapshot.dockState.zones.center,
      left: { position: 'left', visible: false, size: 0, layout: null },
      right: { position: 'right', visible: false, size: 0, layout: null },
      bottom: { position: 'bottom', visible: false, size: 0, layout: null },
    })
    for (const panelId of centerPanelIds) {
      if (!snapshot.panels || snapshot.panels[panelId]?.type === 'canvas') return panelId
    }

    const dockPanelIds = collectPanelIdsFromDockState(snapshot.dockState.zones)
    for (const panelId of dockPanelIds) {
      if (!snapshot.panels || snapshot.panels[panelId]?.type === 'canvas') return panelId
    }
  }

  const canvasPanel = Object.values(snapshot.panels ?? {}).find((panel) => panel.type === 'canvas')
  return canvasPanel?.id ?? null
}

/**
 * Re-read the active workspace's .cooperate/workspace.json from disk and rebuild the
 * canvas from it, discarding the current in-memory layout. This is how an
 * external edit to the file is applied without quitting the app — the autosave
 * guard in main keeps the edit from being clobbered until this runs.
 *
 * Tears down current panels then replays the on-disk snapshot through the
 * same restore path used at launch. A panel the file shows again keeps its
 * running terminal and shows it again; the others are closed.
 */
export async function reloadActiveWorkspaceFromDisk(): Promise<void> {
  await reloadWorkspaceFromDisk(useAppStore.getState().selectedWorkspaceId)
}

/** Same rebuild, for a specific workspace. */
export async function reloadWorkspaceFromDisk(wsId: string): Promise<void> {
  await awaitWorkspaceSync()
  const appStore = useAppStore.getState()
  const ws = appStore.workspaces.find((w) => w.id === wsId)
  if (!ws?.rootPath) return
  // Backstop: an open workspace is a trusted one (the gate is on the open path),
  // so this can only fire if trust was revoked under a live workspace.
  if (!isProjectTrusted(ws.rootPath)) return
  // projectStateLoad is locator-aware: a local rootPath reads local .cooperate/, a
  // remote cate-runtime:// locator reads .cooperate/ on the runtime next to the
  // remote repo. Both paths round-trip through the same restore below.

  const projectState = (await window.electronAPI.projectStateLoad(ws.rootPath)) as {
    workspace: ProjectWorkspaceFile
    session: ProjectSessionFile | null
  } | null
  if (!projectState?.workspace) return

  const snapshot = projectFilesToSnapshot(projectState.workspace, projectState.session, ws.rootPath)

  // Keep the workspace's display name/color in sync with the file.
  if (projectState.workspace.name) appStore.renameWorkspace(wsId, projectState.workspace.name)
  if (typeof projectState.workspace.color === 'string') {
    appStore.setWorkspaceColor(wsId, projectState.workspace.color)
  }

  // Discard the live layout, then rebuild from the file via the launch path.
  // remount bumps the reload epoch so the main shell remounts and its
  // terminals show their running terminals again; detached windows are rebuilt afterwards.
  await restoreWorkspaceLayout(snapshot, wsId, { teardown: true, remount: true })
  // sessionStartup imports from this module, so break the cycle with a dynamic
  // import (matches the deferred-restore handler injection at module load).
  const { restoreWorkspaceDetachedWindows } = await import('./sessionStartup')
  await restoreWorkspaceDetachedWindows(
    wsId,
    dockWindowsFromSession(projectState.session),
    { closeExisting: true },
  )
  log.info('[session] reloaded workspace %s from disk (%d panels)', wsId, Object.keys(snapshot.panels ?? {}).length)
}

/**
 * True when a workspace has no meaningful layout yet: no panels at all, or only
 * canvas panels that hold zero nodes (the blank center canvas a fresh workspace
 * mints). Used to decide whether opening it should load the on-disk `.cooperate/`
 * layout, and whether a just-opened workspace still needs a starter terminal.
 */
export function isWorkspaceEffectivelyEmpty(wsId: string): boolean {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
  if (!ws) return true
  for (const panel of Object.values(ws.panels)) {
    if (panel.type !== 'canvas') return false
  }
  for (const cpId of getWorkspaceCanvasPanelIds(wsId)) {
    const snap = getCanvasSnapshotForPanel(cpId)
    if (snap && Object.keys(snap.nodes).length > 0) return false
  }
  return true
}

/**
 * Load a workspace's saved layout from its `.cooperate/` files when it's opened at
 * runtime with no live layout yet — the close-then-reopen path. Without this,
 * opening a workspace folder again (after closing it, or via a fresh
 * addWorkspace) comes up as a blank canvas because the layout is only read at
 * app startup, never on a runtime open.
 *
 * Locator-agnostic: a local rootPath reads local `.cooperate/`, a remote
 * cate-runtime:// locator reads `.cooperate/` on the runtime next to the remote
 * repo (projectStateLoad routes either way). For remote, the caller MUST ensure
 * the runtime is connected first (restoreSession spawns terminals / reads
 * files through it).
 *
 * Guarded to be a safe no-op: it only acts when the workspace has a rootPath, no
 * live panels, and isn't owned by a pending deferred restore — so it never
 * clobbers an active layout and is idempotent across the several open paths that
 * call it.
 */
export function hydrateWorkspaceFromDiskIfEmpty(wsId: string): Promise<void> {
  // One load per workspace at a time: the open paths (connect, select) call this
  // together, and a second caller waits for the first instead of loading again.
  const running = hydratesRunning.get(wsId)
  if (running) return running
  const hydrate = hydrateIfEmpty(wsId).finally(() => {
    if (hydratesRunning.get(wsId) === hydrate) hydratesRunning.delete(wsId)
  })
  hydratesRunning.set(wsId, hydrate)
  return hydrate
}

const hydratesRunning = new Map<string, Promise<void>>()

/** Trusted already (this computer's list, or the server's answer this session);
 *  for a folder joined on a server app, the server is asked now (REQ-026 AC5). */
async function joinedFolderTrusted(rootPath: string | null | undefined, connection: RuntimeConnection | null | undefined): Promise<boolean> {
  if (!rootPath) return false
  // A joined folder: the server's answer only, never this computer's list.
  if (connection?.kind === 'server' && connection.serverId) return isServerTrusted(rootPath) || ensureProjectTrusted(rootPath, connection)
  return isProjectTrusted(rootPath)
}

/** A deferred restore owns the workspace, a restore is filling it, or it
 *  already has live content: a hydrate leaves it alone. "Live content" means
 *  any non-canvas panel (restored panel records count), or any canvas with
 *  nodes on it. A freshly-opened workspace has only an empty center canvas
 *  (minted by ensureCenterCanvas), which still counts as empty so the disk
 *  layout loads. */
function hydrateMustSkip(wsId: string): boolean {
  return workspacePanelsNotLoaded(wsId) || !isWorkspaceEffectivelyEmpty(wsId)
}

async function hydrateIfEmpty(wsId: string): Promise<void> {
  await awaitWorkspaceSync()
  const appStore = useAppStore.getState()
  const ws = appStore.workspaces.find((w) => w.id === wsId)
  if (!ws?.rootPath) return
  if (hydrateMustSkip(wsId)) return
  // This is the drive-by path from the advisory: opening a cloned repo restores
  // whatever its committed workspace.json names (GHSA-8769-jp52-985f). The user
  // was asked before the workspace was pointed at this folder, so a trusted
  // rootPath is the invariant here — this backstops it, and keeps the repo's
  // files unread if trust was revoked under a live workspace.
  if (!(await joinedFolderTrusted(ws.rootPath, ws.connection))) return

  const projectState = (await window.electronAPI.projectStateLoad(ws.rootPath)) as {
    workspace: ProjectWorkspaceFile
    session: ProjectSessionFile | null
  } | null
  if (!projectState?.workspace) return
  // Read again after the load: a restore (the startup one of a joined
  // workspace) may have filled it meanwhile. Tearing that down would stop the
  // terminals it already shows (Always-On Server REQ-006 AC2).
  if (hydrateMustSkip(wsId)) return

  const snapshot = projectFilesToSnapshot(projectState.workspace, projectState.session, ws.rootPath)
  // Nothing worth restoring (no panels) — let the normal empty-canvas path run.
  if (!snapshot.panels || Object.keys(snapshot.panels).length === 0) return

  // Keep the workspace's display name/color in sync with the file.
  if (projectState.workspace.name) appStore.renameWorkspace(wsId, projectState.workspace.name)
  if (typeof projectState.workspace.color === 'string') {
    appStore.setWorkspaceColor(wsId, projectState.workspace.color)
  }

  await restoreWorkspaceLayout(snapshot, wsId, { teardown: true, remount: true })
  const { restoreWorkspaceDetachedWindows } = await import('./sessionStartup')
  await restoreWorkspaceDetachedWindows(
    wsId,
    dockWindowsFromSession(projectState.session),
    { closeExisting: true },
  )
  log.info('[session] hydrated workspace %s on open (%d panels)', wsId, Object.keys(snapshot.panels).length)
}

// -----------------------------------------------------------------------------
// Restore
// -----------------------------------------------------------------------------

/**
 * Unified workspace-layout restore. The single building block shared by the
 * three load paths (initial multi-workspace restore, reload-from-disk, and
 * hydrate-on-open) so they can't drift:
 *   • teardown — clear the live layout first (closeAllPanels) before replaying;
 *     a panel the snapshot shows again is released, not closed, so its running
 *     terminal goes on and is shown again.
 *   • remount — bump the reload epoch so the main shell remounts and respawns
 *     terminals cleanly (used by the from-disk rebuilds, not the launch path).
 */
export async function restoreWorkspaceLayout(
  snapshot: SessionSnapshot,
  wsId: string,
  opts: { teardown: boolean; remount: boolean },
): Promise<void> {
  // Suppress autosave for the whole rebuild — the teardown's momentary empty
  // layout is exactly the transient state that must never reach disk.
  const endQuiescence = beginRestoreQuiescence(wsId)
  try {
    await awaitWorkspaceSync()
    if (!useAppStore.getState().getWorkspace(wsId)) return
    if (opts.teardown) {
      const restored = new Set(Object.keys(snapshot.panels ?? {}))
      const panelIds = Object.keys(useAppStore.getState().getWorkspace(wsId)?.panels ?? {}).filter(id => !restored.has(id))
      const { allowAttachedChatClose } = await import('../../../agent/renderer/attachedChatLifetime')
      if (!(await allowAttachedChatClose([{ workspaceId: wsId, panelIds }]))) return
      useAppStore.getState().closeAllPanels(wsId, restored)
    }
    await restoreSession(snapshot, wsId)
    if (opts.remount) useAppStore.getState().bumpReloadEpoch(wsId)
  } finally {
    endQuiescence()
  }
}

export async function restoreSession(snapshot: SessionSnapshot, workspaceId: string): Promise<void> {
  // Suppress autosave while the stores hydrate: between restorePanelRecords and
  // loadWorkspaceCanvas the workspace is observably half-built (records without
  // canvas nodes), and a save scheduled from those store changes would persist
  // it. One save is scheduled when the (outermost) restore ends.
  const endQuiescence = beginRestoreQuiescence(workspaceId)
  restoresRunning.set(workspaceId, (restoresRunning.get(workspaceId) ?? 0) + 1)
  try {
    await restoreSessionHydrate(snapshot, workspaceId)
  } finally {
    const left = (restoresRunning.get(workspaceId) ?? 1) - 1
    if (left > 0) restoresRunning.set(workspaceId, left)
    else restoresRunning.delete(workspaceId)
    endQuiescence()
  }
}

async function restoreSessionHydrate(snapshot: SessionSnapshot, workspaceId: string): Promise<void> {
  if (!snapshot) {
    log.warn('[session] invalid snapshot, skipping restore')
    return
  }

  // Restore strictly into the workspace identified by `workspaceId` and its own
  // stores — never the globally-selected workspace. This makes restore safe to
  // run for any workspace at any time (active or background), so a concurrent
  // switch can never redirect a restore into the wrong workspace.
  await awaitWorkspaceSync()
  const appStore = useAppStore.getState()
  if (!appStore.getWorkspace(workspaceId)) return
  const wsId = workspaceId
  snapshot = await splitWorkspaceTabs(snapshot)

  // Seed the worktree registry first, so the panels restored below can resolve
  // their persisted worktreeId, and so the colors/labels here win over anything
  // a background sync already discovered for the same checkout paths.
  if (snapshot.worktrees?.length) appStore.hydrateWorktrees(wsId, snapshot.worktrees)
  if (snapshot.mediaTranscripts) appStore.hydrateMediaTranscripts(wsId, snapshot.mediaTranscripts)

  const restoredCount = restorePanelRecords(wsId, snapshot)
  if (restoredCount > 0) {
    log.debug(`[session] restored ${restoredCount} panel records for workspace ${wsId}`)
  }

  // Restore the dock layout into the workspace's OWN dock store up front, so the
  // center canvas resolves to the same panel the snapshot used.
  if (snapshot.dockState) {
    try {
      applyCanvasTabs(wsId, snapshot.dockState, snapshot.closedCanvasIds ?? [])
      log.debug(`[session] dock state restored for workspace ${wsId}`)
    } catch (err) {
      log.warn('[session] failed to restore dock state:', err)
    }
  }

  const preferredCanvasPanelId = snapshot.closedCanvasIds?.length ? getWorkspaceCanvasPanelId(wsId)
    : resolveSnapshotCanvasPanelId(snapshot) ?? getWorkspaceCanvasPanelId(wsId)
  if (preferredCanvasPanelId) {
    ensureCanvasOpsForPanel(preferredCanvasPanelId)
    setActivePanel(preferredCanvasPanelId)
  }

  const t0 = performance.now()

  // Seed EVERY canvas (primary + secondary alike) directly from its persisted
  // geometry, keeping the ORIGINAL panel ids — one path for all canvases, no
  // node-by-node re-minting. The panel records recreated above resolve each
  // node's panel by id; each node's mini-dock layout rides on the geometry and
  // is hydrated into the per-node DockStore when the node first mounts.
  if (snapshot.canvases) {
    for (const [cpId, canvas] of Object.entries(snapshot.canvases)) {
      getOrCreateCanvasStoreForPanel(cpId)
        .getState()
        .loadWorkspaceCanvas(canvas.canvasNodes, canvas.viewportOffset, canvas.zoomLevel, canvas.sections)
    }
  }

  // Arm scrollback replay + respawn cwd for every terminal panel before its
  // TerminalPanel mounts. Scrollback is keyed by the (restore-stable) panel id.
  for (const panel of Object.values(snapshot.panels ?? {})) {
    if (panel.type !== 'terminal') continue
    terminalRegistry.setPendingRestore(panel.id, snapshot.terminalCwds?.[panel.id])
  }

  // Safety net: sweep orphans, and give an empty center zone a canvas, so a
  // session saved in a bad state never comes up as an empty center pane.
  appStore.ensureCenterCanvas(wsId)

  log.debug(`[session] workspace ${wsId} restored in ${(performance.now() - t0).toFixed(1)}ms`)
}

// -----------------------------------------------------------------------------
// Replay terminal scrollback log
//
// Called by terminalRegistry after the PTY is fully wired and the xterm
// instance is live. Reads the persisted log for the original panel ID,
// writes it to the terminal, then clears the restore entry.
// -----------------------------------------------------------------------------

export async function replayTerminalLog(panelId: string): Promise<void> {
  const data = pendingTerminalStarts.get(panelId)
  if (data?.kind !== 'restore') return
  // A joined workspace's terminal: the server's replay (attach) is what it shows;
  // nothing is replayed from this computer's logs (GAP-032).
  if (terminalOfJoinedWorkspace(terminalRegistry.getEntry(panelId)?.workspaceId)) {
    pendingTerminalStarts.delete(panelId)
    return
  }

  const logData = await window.electronAPI.terminalLogRead(data.replayFromId)
  if (!logData) {
    pendingTerminalStarts.delete(panelId)
    return
  }

  const entry = terminalRegistry.getEntry(panelId)
  if (!entry) {
    pendingTerminalStarts.delete(panelId)
    return
  }

  // logData is a SerializeAddon string (serializeTerminalState): escape sequences
  // that restore the saved buffer — text, styling, wrapping — verbatim. The fresh
  // shell's prompt then prints below the dim separator.
  entry.terminal.write(logData)
  entry.terminal.write(`\r\n\x1b[90m${t('workspace:session.restoredBanner')}\x1b[0m\r\n`)

  pendingTerminalStarts.delete(panelId)
}

// -----------------------------------------------------------------------------
// Restore a deferred workspace — called on first switch to an inactive workspace
// -----------------------------------------------------------------------------

export async function restoreDeferredWorkspace(workspaceId: string): Promise<void> {
  const snapshot = deferredSnapshots.get(workspaceId)
  if (!snapshot) return
  // A joined folder restored at startup is asked about now, after the join, on
  // the server (Always-On Server REQ-026 AC5). Not trusted, or the server can't
  // be asked: nothing is restored, and the snapshot waits for the next try.
  if (snapshot.connection?.kind === 'server' && snapshot.connection.serverId) {
    if (!(await joinedFolderTrusted(snapshot.rootPath, snapshot.connection))) return
    if (deferredSnapshots.get(workspaceId) !== snapshot) return
  }
  // restoreSession counts as running from its first line, before any await, so
  // no hydrate sees the workspace both unowned and empty in between.
  const dockWindows = deferredDockWindows.get(workspaceId)
  const finish = beginRestoreQuiescence(workspaceId)
  try {
    const restore = restoreSession(snapshot, workspaceId)
    deferredSnapshots.delete(workspaceId)
    deferredDockWindows.delete(workspaceId)
    await restore
    if (dockWindows?.length) {
      const live = await window.electronAPI.dockWindowsList()
      if (!live.some(window => window.workspaceId === workspaceId)) {
        const { restoreWorkspaceDetachedWindows } = await import('./sessionStartup')
        await restoreWorkspaceDetachedWindows(workspaceId, dockWindows, { closeExisting: false })
      }
    } else if (snapshot.connection?.kind === 'server' && snapshot.connection.serverId && snapshot.rootPath) {
      // A joined workspace's dock windows are this screen's, kept on this computer
      // (Always-On Server REQ-022 AC3): opened again once the workspace is back.
      await restoreJoinedDockWindows(workspaceId, snapshot.rootPath)
    }
  } finally {
    finish()
  }
  // A server workspace reopened with no layout saved here (only its name and
  // connection): its layout is read from its server now that it is reached. A
  // joined one gets its server's live layout instead (liveLayout.ts). A server that
  // can't be read leaves it empty: its next connect fills it (hydrateWorkspaceFromDisk).
  if (isRemoteRuntimeConnection(snapshot.connection) && !(snapshot.connection.kind === 'server' && snapshot.connection.serverId)
    && Object.keys(snapshot.panels ?? {}).length === 0) {
    try {
      await hydrateWorkspaceFromDiskIfEmpty(workspaceId)
    } catch (err) {
      log.warn('[session] reading a server workspace\'s layout failed: %s', err)
    }
  }
}

async function restoreJoinedDockWindows(workspaceId: string, rootPath: string): Promise<void> {
  try {
    const projectState = await window.electronAPI.projectStateLoad(rootPath) as { session: ProjectSessionFile | null } | null
    const dockWindows = dockWindowsFromSession(projectState?.session ?? null)
    if (dockWindows.length === 0) return
    const { restoreWorkspaceDetachedWindows } = await import('./sessionStartup')
    await restoreWorkspaceDetachedWindows(workspaceId, dockWindows, { closeExisting: true })
  } catch (err) {
    log.warn('[session] restoring a joined screen\'s dock windows failed: %s', err)
  }
}

// Register the real implementation with the neutral deferred-restore slot so
// appStore can trigger restore without importing session (cycle break).
setDeferredRestoreHandler(restoreDeferredWorkspace)
