// =============================================================================
// This computer's history of workspaces (Remote Works Like Local REQ-024,
// Spec §7.5): every workspace used here before, open or closed, local or on a
// server, most recent first, with no cap. Closing a workspace keeps it; only
// "Remove from list" takes it out (nothing on disk changes). On the first day it
// starts from `recent-projects.json` and the saved server workspaces (AC7).
// A server workspace's layout as this computer last saved it is kept beside its
// entry, for reopening it before its server answers (Spec §7.5).
//
// The rules are pure: the store and its wiring are workspaceHistoryWiring.ts.
// =============================================================================

import { englishT } from '../shared/i18n'
import type { HistoryCanvas, HistoryEntry, ServerRuntimeConnection } from '../shared/workspaceChooser'
import type { DockLayoutNode, RuntimeConnection, SessionSnapshot } from '../shared/types'

export const WORKSPACE_HISTORY_FILE = 'workspace-history.json'

export interface WorkspaceHistoryFile {
  /** The first-day seed ran (AC7). */
  seeded: boolean
  entries: HistoryEntry[]
  /** A server workspace's layout as last saved here, by its root: what reopening it
   *  shows before its server answers. Only for a root in `entries`. */
  snapshots?: Record<string, SessionSnapshot>
}

export const EMPTY_WORKSPACE_HISTORY: WorkspaceHistoryFile = { seeded: false, entries: [] }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function asCanvases(value: unknown): HistoryCanvas[] {
  if (!Array.isArray(value)) return []
  const canvases: HistoryCanvas[] = []
  for (const canvas of value) {
    if (!isRecord(canvas) || typeof canvas.name !== 'string') continue
    canvases.push({ ...(typeof canvas.id === 'string' && canvas.id ? { id: canvas.id } : {}), name: canvas.name })
  }
  return canvases
}

function asServerConnection(value: unknown): ServerRuntimeConnection | undefined {
  if (!isRecord(value) || value.kind !== 'server') return undefined
  const { runtimeId, host, user, remotePath } = value
  if (typeof runtimeId !== 'string' || typeof host !== 'string' || typeof user !== 'string' || typeof remotePath !== 'string') return undefined
  return value as unknown as ServerRuntimeConnection
}

/** The file's shape, checked; throws on a file that isn't one (the store quarantines it). */
export function normalizeWorkspaceHistory(parsed: unknown): WorkspaceHistoryFile {
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) throw new TypeError(englishT('main:errors.workspaceHistoryInvalid'))
  const seen = new Set<string>()
  const entries: HistoryEntry[] = []
  for (const raw of parsed.entries) {
    if (!isRecord(raw) || typeof raw.rootPath !== 'string' || !raw.rootPath || seen.has(raw.rootPath)) continue
    if (typeof raw.name !== 'string' || typeof raw.lastOpened !== 'number' || !Number.isFinite(raw.lastOpened)) continue
    seen.add(raw.rootPath)
    const connection = asServerConnection(raw.connection)
    entries.push({
      rootPath: raw.rootPath,
      name: raw.name,
      canvases: asCanvases(raw.canvases),
      ...(typeof raw.lastCanvas === 'string' && raw.lastCanvas ? { lastCanvas: raw.lastCanvas } : {}),
      lastOpened: raw.lastOpened,
      ...(connection ? { connection } : {}),
    })
  }
  const snapshots: Record<string, SessionSnapshot> = {}
  if (isRecord(parsed.snapshots)) {
    for (const [rootPath, snapshot] of Object.entries(parsed.snapshots)) {
      if (seen.has(rootPath) && isServerSnapshot(rootPath, snapshot)) snapshots[rootPath] = snapshot
    }
  }
  return { seeded: parsed.seeded === true, entries, ...(Object.keys(snapshots).length ? { snapshots } : {}) }
}

/** A server workspace's saved layout for this root: its own root and a server connection. */
function isServerSnapshot(rootPath: string, value: unknown): value is SessionSnapshot {
  return isRecord(value) && value.rootPath === rootPath && !!asServerConnection(value.connection)
}

/** The saved layouts of the roots still listed (`entries`). */
function snapshotsOf(file: WorkspaceHistoryFile, entries: HistoryEntry[]): Pick<WorkspaceHistoryFile, 'snapshots'> {
  if (!file.snapshots) return {}
  const kept = Object.fromEntries(Object.entries(file.snapshots).filter(([rootPath]) => entries.some(entry => entry.rootPath === rootPath)))
  return Object.keys(kept).length ? { snapshots: kept } : {}
}

const byLastOpened = (a: HistoryEntry, b: HistoryEntry) => b.lastOpened - a.lastOpened

/** Every entry, most recently opened first (AC2: no cap). */
export function historyEntries(file: WorkspaceHistoryFile): HistoryEntry[] {
  return [...file.entries].sort(byLastOpened)
}

export interface OpenedWorkspace {
  rootPath: string
  name: string
  connection?: RuntimeConnection
}

/** A workspace was opened in a window here: it goes to the top, keeping what was
 *  known of its canvases. */
export function historyOpened(file: WorkspaceHistoryFile, opened: OpenedWorkspace, now: number): WorkspaceHistoryFile {
  if (!opened.rootPath) return file
  const current = file.entries.find(entry => entry.rootPath === opened.rootPath)
  const connection = opened.connection?.kind === 'server' ? opened.connection : current?.connection
  const entry: HistoryEntry = {
    rootPath: opened.rootPath,
    name: opened.name || current?.name || opened.rootPath,
    canvases: current?.canvases ?? [],
    ...(current?.lastCanvas ? { lastCanvas: current.lastCanvas } : {}),
    lastOpened: now,
    ...(connection ? { connection } : {}),
  }
  return { ...file, entries: [entry, ...file.entries.filter(other => other.rootPath !== opened.rootPath)] }
}

export interface WorkspaceDescription {
  name: string
  canvases: HistoryCanvas[]
  /** The canvas showing (its id), when the layout says. */
  lastCanvas?: string
}

/** A listed workspace's file was saved: its name, canvases and the canvas showing,
 *  keeping when it was opened. Nothing for a workspace not listed. */
export function historyDescribed(file: WorkspaceHistoryFile, rootPath: string, description: WorkspaceDescription): WorkspaceHistoryFile {
  const current = file.entries.find(entry => entry.rootPath === rootPath)
  if (!current) return file
  const lastCanvas = description.lastCanvas ?? current.lastCanvas
  const next: HistoryEntry = {
    ...current,
    name: description.name || current.name,
    canvases: description.canvases,
    ...(lastCanvas ? { lastCanvas } : {}),
  }
  if (!lastCanvas) delete next.lastCanvas
  return { ...file, entries: file.entries.map(entry => entry.rootPath === rootPath ? next : entry) }
}

/** "Remove from list" (AC3): the entry leaves this computer's history; nothing else changes. */
export function historyRemove(file: WorkspaceHistoryFile, rootPath: string): WorkspaceHistoryFile {
  if (!file.entries.some(entry => entry.rootPath === rootPath)) return file
  const entries = file.entries.filter(entry => entry.rootPath !== rootPath)
  return { seeded: file.seeded, entries, ...snapshotsOf(file, entries) }
}

/** A forgotten server's workspaces leave the history (REQ-018 AC2): those whose
 *  connection is one of its runtimes, or names its identity. */
export function historyForgetServer(file: WorkspaceHistoryFile, server: { runtimeIds: string[]; serverId?: string }): WorkspaceHistoryFile {
  const gone = (entry: HistoryEntry) => !!entry.connection && (server.runtimeIds.includes(entry.connection.runtimeId)
    || (!!server.serverId && entry.connection.serverId === server.serverId))
  if (!file.entries.some(gone)) return file
  const entries = file.entries.filter(entry => !gone(entry))
  return { seeded: file.seeded, entries, ...snapshotsOf(file, entries) }
}

/** Server workspaces' layouts as just saved here (the session save): each kept by its
 *  root, for a server workspace only. The same file when nothing changed. A layout may
 *  come before its entry (saved the moment it connects): it is kept, and goes with the
 *  entry's removal or, if no entry ever comes, at the next load. */
export function historySnapshotsSaved(file: WorkspaceHistoryFile, saved: ReadonlyArray<{ rootPath: string; snapshot: SessionSnapshot }>): WorkspaceHistoryFile {
  let snapshots = file.snapshots
  for (const { rootPath, snapshot } of saved) {
    if (!rootPath || !isServerSnapshot(rootPath, snapshot)) continue
    if (snapshots?.[rootPath] && JSON.stringify(snapshots[rootPath]) === JSON.stringify(snapshot)) continue
    snapshots = { ...snapshots, [rootPath]: snapshot }
  }
  return snapshots === file.snapshots ? file : { ...file, snapshots }
}

/** A server workspace closed or pointed elsewhere: its saved layout goes, so it reopens
 *  from its server. The entry stays. */
export function historySnapshotDropped(file: WorkspaceHistoryFile, rootPath: string): WorkspaceHistoryFile {
  if (!file.snapshots?.[rootPath]) return file
  const kept = Object.fromEntries(Object.entries(file.snapshots).filter(([root]) => root !== rootPath))
  return { seeded: file.seeded, entries: file.entries, ...(Object.keys(kept).length ? { snapshots: kept } : {}) }
}

export interface HistorySeed {
  /** The folders of `recent-projects.json`, most recent first. */
  recentFolders: Array<{ rootPath: string; description: WorkspaceDescription | null }>
  /** The saved server workspaces (`remote-workspaces.json`), each with its saved layout. */
  serverWorkspaces: Array<{ rootPath: string; name: string; connection: RuntimeConnection; snapshot?: SessionSnapshot }>
}

/** The first day (AC7): the history starts from what this computer kept before.
 *  Idempotent: a seeded file is returned unchanged. */
export function seedHistory(file: WorkspaceHistoryFile, seed: HistorySeed, now: number): WorkspaceHistoryFile {
  if (file.seeded) return file
  let next: WorkspaceHistoryFile = { ...file, seeded: true }
  // Oldest first, each a moment earlier than the next, so the order stays as it was.
  const all: Array<{ rootPath: string; name: string; connection?: RuntimeConnection; description: WorkspaceDescription | null }> = [
    ...seed.recentFolders.map(recent => ({ rootPath: recent.rootPath, name: recent.description?.name ?? '', description: recent.description })),
    ...seed.serverWorkspaces.map(saved => ({ rootPath: saved.rootPath, name: saved.name, connection: saved.connection, description: null })),
  ]
  all.reverse().forEach((item, index) => {
    if (next.entries.some(entry => entry.rootPath === item.rootPath)) return
    const name = item.name || folderName(item.rootPath)
    next = historyOpened(next, { rootPath: item.rootPath, name, ...(item.connection ? { connection: item.connection } : {}) }, now - all.length + index)
    if (item.description) next = historyDescribed(next, item.rootPath, item.description)
  })
  return historySnapshotsSaved(next, seed.serverWorkspaces
    .filter(saved => !!saved.snapshot && !file.entries.some(entry => entry.rootPath === saved.rootPath))
    .map(saved => ({ rootPath: saved.rootPath, snapshot: saved.snapshot! })))
}

function folderName(rootPath: string): string {
  const parts = rootPath.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? rootPath
}

function activeCanvasIn(node: DockLayoutNode | null | undefined, isCanvas: (id: string) => boolean): string | undefined {
  if (!node) return undefined
  if (node.type === 'tabs') {
    const active = node.panelIds[node.activeIndex] ?? node.panelIds[0]
    return active && isCanvas(active) ? active : undefined
  }
  for (const child of node.children) {
    const found = activeCanvasIn(child, isCanvas)
    if (found) return found
  }
  return undefined
}

/** What a workspace's saved file says for the history: its name, its canvases (id
 *  and name, in the file's order) and the canvas showing in the main area. Null for
 *  a file that isn't one. */
export function describeForHistory(parsed: unknown): WorkspaceDescription | null {
  if (!isRecord(parsed) || typeof parsed.name !== 'string') return null
  const canvases: HistoryCanvas[] = []
  const panels = isRecord(parsed.panels) ? parsed.panels : {}
  for (const [id, ref] of Object.entries(panels)) {
    if (isRecord(ref) && ref.type === 'canvas' && typeof ref.title === 'string' && ref.title) canvases.push({ id, name: ref.title })
  }
  const dock = isRecord(parsed.dockState) && isRecord(parsed.dockState.zones) ? parsed.dockState.zones : null
  const center = dock && isRecord(dock.center) ? dock.center.layout as DockLayoutNode | null | undefined : null
  const lastCanvas = activeCanvasIn(center, id => canvases.some(canvas => canvas.id === id))
  return { name: parsed.name, canvases, ...(lastCanvas ? { lastCanvas } : {}) }
}
