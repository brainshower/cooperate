// =============================================================================
// Session load — read the on-disk project files (local + remote) and assemble a
// MultiWorkspaceSession for restore.
// =============================================================================

import log from '../logger'
import { isLocalLocator } from '../../../shared/runtimeLocator'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import { applySidebarSession, dedupeWorkspaceSnapshots } from './sidebarSession'
import { migrateEditorOutlines } from './migrateEditorOutlines'
import { projectFilesToSnapshot, remoteSnapshotWithNamedFiles } from './sessionSerialize'
import { mergeWorkspaceEntries } from '../../../shared/workspaceEntry'
import { ensureProjectTrusted } from '../../stores/workspaceTrustStore'
import type {
  SessionSnapshot,
  MultiWorkspaceSession,
  DetachedDockWindowSnapshot,
  ProjectWorkspaceFile,
  ProjectSessionFile,
  WorkspaceInfo,
} from '../../../shared/types'

/** `roots`: only these workspaces, in this order (what the chooser opens,
 *  Remote Works Like Local REQ-025); the sidebar's saved arrangement is not applied. */
export async function loadSession(owned?: WorkspaceInfo[], opts: { roots?: string[] } = {}): Promise<MultiWorkspaceSession | null> {
  return loadFromProjectFiles(owned, opts.roots)
}

export function dockWindowsFromSession(sess: ProjectSessionFile | null): DetachedDockWindowSnapshot[] {
  const windows = sess?.dockWindows ?? []
  const panels = windows.flatMap(window => Object.values(window.panels))
  return windows.flatMap(window => {
    const restored = migrateEditorOutlines(window, panels)
    return restored !== window && !Object.keys(restored.panels).length ? [] : [restored]
  })
}

/** "Don't open" is also "stop asking": a workspace declined at a start leaves the
 *  saved sessions, so the next start doesn't ask about it again (the history keeps it). */
async function forgetDeclined(rootPath: string): Promise<void> {
  log.info('[trust] %s declined at launch — not opening it, dropping it from the saved sessions', rootPath)
  await window.electronAPI.workspaceSessionsDrop(rootPath).catch(() => { /* noop */ })
}

type ReopenInfo = Awaited<ReturnType<typeof window.electronAPI.workspaceReopenInfo>>

/** The workspaces to read: the chooser's, a window's own, or (none given) the newest
 *  saved session's; and for those on a server, their layouts as last saved here
 *  (Remote Works Like Local Spec §7.5: never `recent-projects.json` or `remote-workspaces.json`). */
async function reopenInfo(owned?: WorkspaceInfo[], roots?: string[]): Promise<ReopenInfo> {
  const wanted = roots ?? (owned ? owned.map(ws => ws.rootPath).filter(Boolean) : null)
  try {
    return (await window.electronAPI.workspaceReopenInfo(wanted)) ?? { roots: wanted ?? [], servers: [] }
  } catch {
    return { roots: wanted ?? [], servers: [] }
  }
}

async function loadFromProjectFiles(owned?: WorkspaceInfo[], roots?: string[]): Promise<MultiWorkspaceSession | null> {
  const info = await reopenInfo(owned, roots)
  if (info.roots.length === 0) return null

  const snapshots: SessionSnapshot[] = []
  const dockWindowsByRoot = new Map<string, DetachedDockWindowSnapshot[]>()

  for (const rootPath of info.roots) {
    // A server workspace is read below, never through projectStateLoad here (a
    // remote locator would mangle into a junk local path).
    if (!isLocalLocator(rootPath)) continue

    // Trust gate, BEFORE the project's files are read. Reopening at launch is
    // an open like any other, so an untrusted project is asked about rather
    // than restored. Under the current model this only comes up for projects
    // opened before trust existed, or after the user revoked it.
    if (!(await ensureProjectTrusted(rootPath))) {
      await forgetDeclined(rootPath)
      continue
    }

    try {
      const projectState = await window.electronAPI.projectStateLoad(rootPath) as {
        workspace: ProjectWorkspaceFile
        session: ProjectSessionFile | null
      } | null
      if (!projectState?.workspace) continue

      const snapshot = projectFilesToSnapshot(projectState.workspace, projectState.session, rootPath)
      const registered = owned?.find(ws => ws.rootPath === rootPath)?.id
      // A filesystem copy also copied the original tab's session ID. Scope live
      // bindings independently before sidebar deduplication or chooser restore.
      const id = registered ?? snapshot.workspaceId
      const duplicate = id && snapshots.some(other => other.workspaceId === id && other.rootPath !== rootPath)
      const workspaceId = duplicate ? crypto.randomUUID() : id
      const windows = dockWindowsFromSession(projectState.session)
      if (workspaceId) {
        for (const dock of windows) dock.workspaceId = workspaceId
        for (const panels of [snapshot.panels, ...windows.map(dock => dock.panels)]) {
          for (const panel of Object.values(panels ?? {})) {
            if (panel.search) panel.search = { ...panel.search, workspaceId }
          }
        }
      }
      snapshots.push({ ...snapshot, workspaceId })

      // Detached dock windows for this project.
      dockWindowsByRoot.set(rootPath, windows)
    } catch (err) {
      log.warn('[session] Failed to load project state for %s: %s', rootPath, err)
    }
  }

  // Server workspaces: their layout as last saved here (self-contained: canvas
  // layout + connection, so no projectStateLoad is needed), or, with none saved,
  // just their name and connection, filled from the server once it is reached.
  // Same trust gate: reconnecting reads the remote repo's `.cooperate/` too.
  for (const server of info.servers) {
    // With nothing saved here, the chooser's server workspace is opened fresh by the
    // chooser itself (openWorkspaces.ts), and a window's own is added as it is
    // (App.tsx), each filled from its server once it is reached.
    if ((roots || owned) && !server.snapshot) continue
    const match = owned?.find(ws => ws.rootPath === server.rootPath)
    if (owned && !match) continue
    const saved: SessionSnapshot = server.snapshot ?? { workspaceName: server.name, rootPath: server.rootPath, connection: server.connection }
    if (!isRemoteRuntimeConnection(saved.connection)) continue
    // Each panel's file named on the workspace's server, never this computer's disk.
    const snap = remoteSnapshotWithNamedFiles(saved)
    // A saved workspace can get a fresh id when older state lacks one. Scope
    // the read to its locator and rebind the snapshot to the registered id.
    const snapshot = match ? { ...snap, workspaceId: match.id } : snap
    // A folder joined on a server app is answered once, on the server, which can
    // only be asked once the join is up (Always-On Server REQ-026 AC5): the
    // snapshot is kept and nothing is read until then (sessionRestore.ts).
    if (saved.connection?.kind === 'server' && saved.connection.serverId) {
      snapshots.push(snapshot)
      continue
    }
    if (!(await ensureProjectTrusted(snap.rootPath, saved.connection))) {
      await forgetDeclined(server.rootPath)
      continue
    }
    snapshots.push(snapshot)
  }

  if (snapshots.length === 0) return null

  if (roots) {
    const rank = (snap: { rootPath: string | null }) => roots.indexOf(snap.rootPath ?? '')
    const workspaces = [...snapshots].sort((a, b) => rank(a) - rank(b))
    const dockWindows = workspaces.flatMap(workspace => dockWindowsByRoot.get(workspace.rootPath ?? '') ?? [])
    return { version: 2, selectedWorkspaceIndex: 0, workspaces, ...(dockWindows.length ? { dockWindows } : {}) }
  }

  // Apply the persisted sidebar arrangement: reorder to the saved order and pick
  // the active workspace. Falls back to the session's order / index 0 when no
  // arrangement is stored yet.
  const sidebarSession = await window.electronAPI.sidebarSessionGet().catch(() => null)
  const { workspaces, selectedWorkspaceIndex } = applySidebarSession(
    // One workspace per server identity and folder (Always-On Server REQ-004 AC2).
    dedupeWorkspaceSnapshots(
      mergeWorkspaceEntries(snapshots, (snap) => snap.connection, (snap, connection) => ({ ...snap, connection })),
      sidebarSession?.selected,
    ),
    sidebarSession,
  )
  const dockWindows = workspaces.flatMap(workspace => dockWindowsByRoot.get(workspace.rootPath ?? '') ?? [])

  return {
    version: 2,
    selectedWorkspaceIndex,
    workspaces,
    dockWindows: dockWindows.length > 0 ? dockWindows : undefined,
  }
}
