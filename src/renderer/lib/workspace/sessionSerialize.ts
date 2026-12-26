// =============================================================================
// Session serialize — pure inverses between in-memory SessionSnapshot and the
// on-disk project files (.cooperate/workspace.json + .cooperate/session.json), plus the
// shared dock-state panel-id collector. No store/IPC access.
// =============================================================================

import { migrateEditorOutlines } from './migrateEditorOutlines'
import { clampScale } from '../scale'
import type {
  SessionSnapshot,
  DetachedDockWindowSnapshot,
  PanelType,
  ProjectWorkspaceFile,
  ProjectSessionFile,
  ProjectPanelRef,
  ProjectSessionPanel,
  PanelState,
  WindowDockState,
} from '../../../shared/types'
import { PROJECT_DIR } from '../../../shared/brandFolders'
import { resolveReference, storeReference } from '../../../shared/workspaceReference'
import { toRelativePath, toAbsolutePath } from '../../../shared/pathUtils'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import { PANEL_CREATOR_SENTINEL } from '../../../shared/actorIds'
import { isRuntimeLocator, layoutFilePath, panelFilePath } from '../../../shared/runtimeLocator'

// -----------------------------------------------------------------------------
// Project-local state builders (.cooperate/workspace.json + .cooperate/session.json)
// -----------------------------------------------------------------------------

// Panel fields that persist verbatim (no path relativization) in BOTH
// directions between the in-memory PanelState and the on-disk ProjectPanelRef.
// `type`/`title` are always required and `filePath` needs explicit
// relative/absolute conversion, so they're handled separately. Enumerated ONCE
// here — consulted by both buildWorkspaceFile and projectFilesToSnapshot — so
// the two paths can't drift and silently drop a field on round-trip.
const PASSTHROUGH_PANEL_FIELDS = [
  'titleIsDefault',
  'questionSlideoutWidth',
  'reviewSlideoutWidth',
  'boardId',
  'mapId',
  'artifactId',
  'tabs',
  'activeTabId',
  'proxyUrl',
  'browserJar',
  'documentType',
  'initialPage',
  'mediaTime',
  'captionsOn',
  'pdfThumbnails',
  'pdfThumbnailsWidth',
  'pdfPagesWindow',
  'extensionId',
  'extensionPanelId',
  'extensionItemId',
  'extensionRecordId',
  'sourceEditorPanelId',
  'outlineOpen',
  'outlineWidth',
  'name',
  'owner',
  'creatorActorId',
  'requestedActorName',
] as const

type PassthroughPanelFields = Pick<ProjectPanelRef, (typeof PASSTHROUGH_PANEL_FIELDS)[number]>

/** Copy the passthrough panel fields (see PASSTHROUGH_PANEL_FIELDS) from a
 *  PanelState or ProjectPanelRef, normalizing null → undefined. */
function pickPassthroughPanelFields(source: PassthroughPanelFields): PassthroughPanelFields {
  const out: Record<string, unknown> = {}
  for (const key of PASSTHROUGH_PANEL_FIELDS) {
    out[key] = key === 'owner' ? source[key] ?? null : source[key] ?? undefined
  }
  return out as PassthroughPanelFields
}

export function buildWorkspaceFile(
  snapshot: SessionSnapshot,
  rootPath: string,
  color?: string,
): ProjectWorkspaceFile {
  // Shareable per-panel metadata, keyed by id. Machine-local facts (worktree
  // tag, working directory, unsaved scratch content) are excluded — they live in
  // session.json. Geometry lives in `canvases`.
  let panels: Record<string, ProjectPanelRef> | undefined
  if (snapshot.panels) {
    panels = {}
    for (const [id, p] of Object.entries(snapshot.panels)) {
      const cwd = p.type === 'terminal' && snapshot.terminalCwds?.[id]
      const relative = cwd && storeReference(rootPath, cwd)
      panels[id] = {
        // A worktree checkout exists on this computer only: its folder stays in session.json.
        ...(relative && relative !== cwd && !relative.startsWith(`${PROJECT_DIR}/worktrees/`) ? { workingDirectory: relative } : {}),
        type: p.type,
        title: p.title,
        filePath: p.filePath ? layoutFilePath(p.filePath, rootPath) : undefined,
        search: p.search ? {
          ...p.search,
          results: p.search.results ? {
            ...p.search.results,
            hits: p.search.results.hits.map((hit) => ({
              ...hit,
              path: toRelativePath(hit.path, rootPath),
            })),
            stats: {
              ...p.search.results.stats,
              failures: p.search.results.stats.failures.map((failure) => ({
                ...failure,
                path: toRelativePath(failure.path, rootPath),
              })),
            },
          } : undefined,
        } : undefined,
        ...pickPassthroughPanelFields(p),
      }
    }
  }

  return {
    version: 1,
    name: snapshot.workspaceName,
    ...(snapshot.workspaceNameIsDefault !== undefined ? { nameIsDefault: snapshot.workspaceNameIsDefault } : {}),
    color: color ?? '',
    dockState: snapshot.dockState,
    panels,
    // Geometry for every canvas (primary + secondary), keyed by canvas panel id.
    canvases: snapshot.canvases,
    ...(snapshot.canvasesEmptied ? { canvasesEmptied: true as const } : {}),
    ...(snapshot.mediaTranscripts && Object.keys(snapshot.mediaTranscripts).length ? {
      mediaTranscripts: Object.fromEntries(Object.entries(snapshot.mediaTranscripts)
        .map(([media, transcript]) => [toRelativePath(media, rootPath), toRelativePath(transcript, rootPath)])),
    } : {}),
  }
}

export function buildSessionFile(
  snapshot: SessionSnapshot,
  dockWindows?: DetachedDockWindowSnapshot[],
): ProjectSessionFile {
  // Machine-local per-panel facts for every placed panel, keyed by id: the
  // terminal worktree tag, live working directory, and unsaved scratch
  // content — all kept out of the committed workspace.json.
  const panels: Record<string, ProjectSessionPanel> = {}
  for (const p of Object.values(snapshot.panels ?? {})) {
    const workingDirectory = snapshot.terminalCwds?.[p.id]
    const worktreeId = p.type === 'terminal' ? p.worktreeId : undefined
    if (
      !worktreeId &&
      !workingDirectory &&
      !p.unsavedContent &&
      !p.agentSession &&
      !p.codingAgentRun &&
      !p.attachedChat && !p.quickChats?.length &&
      !p.zoom
    ) continue
    panels[p.id] = {
      panelId: p.id,
      ...(p.quickChats?.length ? { quickChats: p.quickChats } : p.attachedChat ? { attachedChat: true } : {}),
      ...((p.quickChats?.length || p.attachedChat) && p.attachedChatRatio !== undefined ? { attachedChatRatio: p.attachedChatRatio } : {}),
      ...(p.zoom ? { zoom: p.zoom } : {}),
      workingDirectory,
      unsavedContent: p.unsavedContent,
      worktreeId,
      agentSession: p.agentSession,
      codingAgentRun: p.codingAgentRun,
    }
  }

  return {
    version: 1,
    workspaceId: snapshot.workspaceId,
    ...(snapshot.closedCanvasIds?.length ? { closedCanvasIds: snapshot.closedCanvasIds } : {}),
    panels,
    dockWindows: dockWindows?.length ? dockWindows : undefined,
    // Worktree registry is machine-local (gitignored checkouts) — kept here, not
    // in the committed workspace.json. Internal paths are relative.
    worktrees: snapshot.worktrees?.length ? snapshot.worktrees : undefined,
    // Machine-local reconnect info for a remote workspace (absent ⇒ local).
    connection: snapshot.connection,
  }
}

/**
 * Convert an on-disk workspace.json (+ optional session.json) into the in-memory
 * SessionSnapshot used to rebuild a workspace. Shared by initial load and the
 * "Reload Workspace from Disk" command so the two paths can't drift.
 */
export function projectFilesToSnapshot(
  ws: ProjectWorkspaceFile,
  sess: ProjectSessionFile | null,
  rootPath: string,
): SessionSnapshot {
  // Recreate each panel record by id, merging the committed shareable metadata
  // with the machine-local session facts (worktree tag, unsaved scratch content).
  let panels: Record<string, PanelState> | undefined
  const terminalCwds: Record<string, string> = {}
  if (ws.panels) {
    panels = {}
    for (const [id, ref] of Object.entries(ws.panels)) {
      const sp = sess?.panels?.[id]
      const savedDir = sp?.workingDirectory ?? ref.workingDirectory
      const cwd = savedDir && resolveReference(rootPath, savedDir)
      panels[id] = {
        id,
        type: ref.type as PanelType,
        title: ref.title,
        isDirty: false,
        // A server's folder (a locator) names the file there, each segment escaped once.
        filePath: ref.filePath ? (isRuntimeLocator(rootPath) ? panelFilePath(rootPath, ref.filePath) : toAbsolutePath(ref.filePath, rootPath)) : undefined,
        search: ref.search ? {
          ...ref.search,
          results: ref.search.results ? {
            ...ref.search.results,
            hits: ref.search.results.hits.map((hit) => ({
              ...hit,
              path: toAbsolutePath(hit.path, rootPath),
            })),
            stats: {
              ...ref.search.results.stats,
              failures: ref.search.results.stats.failures.map((failure) => ({
                ...failure,
                path: toAbsolutePath(failure.path, rootPath),
              })),
            },
          } : undefined,
        } : undefined,
        ...pickPassthroughPanelFields(ref),
        // Claims are process-local and reset on restart. The field remains in
        // the persisted schema, but a restored panel cannot retain a stale
        // visual owner after the corresponding claim has disappeared.
        owner: null,
        creatorActorId: ref.creatorActorId ?? PANEL_CREATOR_SENTINEL,
        // Re-attach the machine-local facts kept out of the committed file.
        worktreeId: ref.type === 'terminal' ? sp?.worktreeId : undefined,
        unsavedContent: sp?.unsavedContent,
        ...(sp?.attachedChat === true || sp?.quickChats?.length ? {
          attachedChat: true,
          quickChats: Array.isArray(sp.quickChats) ? sp.quickChats.filter(q => typeof q?.chatId === 'string') : [{ chatId: '' }],
          ...(typeof sp.attachedChatRatio === 'number' && sp.attachedChatRatio > 0 && sp.attachedChatRatio < 1
            ? { attachedChatRatio: sp.attachedChatRatio } : {}),
        } : {}),
        zoom: sp?.zoom && Number.isFinite(sp.zoom) ? clampScale(sp.zoom) : undefined,
        // The agent session to resume in this terminal — TerminalPanel types
        // the resume command into the fresh shell and retains the stamp until
        // observed agent evidence replaces or clears it.
        agentSession: sp?.agentSession,
        codingAgentRun: sp?.codingAgentRun,
        // Restore the per-panel cwd (worktree path / dropped folder) so the
        // terminal respawns there. TerminalPanel reads panel.cwd directly. The
        // terminalCwds map below feeds the separate scrollback-restore path.
        cwd,
      }
      if (cwd) terminalCwds[id] = cwd
    }
  }

  return migrateEditorOutlines({
    ...(Array.isArray(sess?.closedCanvasIds) ? { closedCanvasIds: sess.closedCanvasIds } : {}),
    workspaceId: sess?.workspaceId,
    workspaceName: ws.name,
    ...(ws.nameIsDefault !== undefined ? { workspaceNameIsDefault: ws.nameIsDefault } : {}),
    rootPath,
    dockState: ws.dockState,
    panels,
    // Canvas geometry carries no file paths (only node geometry referencing panel
    // ids), so it passes through verbatim.
    canvases: ws.canvases,
    ...(ws.canvasesEmptied ? { canvasesEmptied: true as const } : {}),
    ...(ws.mediaTranscripts && typeof ws.mediaTranscripts === 'object' ? {
      mediaTranscripts: Object.fromEntries(Object.entries(ws.mediaTranscripts)
        .filter(([media, transcript]) => typeof media === 'string' && typeof transcript === 'string')
        .map(([media, transcript]) => [toAbsolutePath(media, rootPath), toAbsolutePath(transcript, rootPath)])),
    } : {}),
    terminalCwds: Object.keys(terminalCwds).length ? terminalCwds : undefined,
    // Restore the persisted worktree registry so colors/labels
    // are stable and panel.worktreeId references resolve after restart.
    worktrees: sess?.worktrees,
    // Restore the machine-local reconnect info (absent ⇒ local). Only the
    // local-disk path carries it here; server workspaces come from the layout
    // kept with the history, their connection already on the snapshot.
    connection: sess?.connection,
  }, sess?.dockWindows?.flatMap(window => Object.values(window.panels)))
}

/** Collect all panel IDs referenced in a WindowDockState layout tree. */
/**
 * A saved joined or remote workspace's snapshot with each panel's file named for the
 * workspace (panelFilePath): a locator on its server. A file kept as the server's bare
 * path (as a layout loaded before GAP-043 left one) is otherwise read from this
 * computer's disk after a restart, refused, and its editor stays empty.
 */
export function remoteSnapshotWithNamedFiles(saved: SessionSnapshot): SessionSnapshot {
  const snapshot = migrateEditorOutlines(saved)
  const rootPath = snapshot.rootPath
  if (!snapshot.panels || !rootPath || !isRuntimeLocator(rootPath)) return snapshot
  let changed = false
  const panels: Record<string, PanelState> = {}
  for (const [id, panel] of Object.entries(snapshot.panels)) {
    const filePath = panel.filePath ? panelFilePath(rootPath, panel.filePath) : panel.filePath
    if (filePath !== panel.filePath) changed = true
    panels[id] = filePath === panel.filePath ? panel : { ...panel, filePath }
  }
  return changed ? { ...snapshot, panels } : snapshot
}

export function collectPanelIdsFromDockState(zones: WindowDockState): string[] {
  const ids = new Set<string>()
  for (const zone of Object.values(zones)) {
    for (const id of collectPanelIds(zone.layout)) ids.add(id)
  }
  return [...ids]
}
