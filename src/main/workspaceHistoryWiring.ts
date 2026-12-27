// =============================================================================
// The history and the sessions in the app (Remote Works Like Local REQ-024,
// REQ-025; Spec §7.5): `workspace-history.json` and `sessions.json` in this
// computer's data folder.
//
// - A workspace a main window takes goes to the top of the history
//   (windowRegistry.onMainWorkspaceClaimed), and so does one it has when it is
//   given a folder (workspaceManager.onWorkspaceFolderGiven); a save of its file brings its name,
//   canvases and the canvas showing (projectWorkspaceStore.onWorkspaceFileSaved).
// - Each main window tells which workspaces it has, in order, and the one it
//   shows (WINDOW_WORKSPACES_STATE); a session is those, captured when CoOperate
//   quits or its last main window closes (saveSessionNow).
// - The first day: the history from `recent-projects.json` and the saved server
//   workspaces; the first session from what was open (the same files, in the
//   sidebar's order). After it, neither old file is read or written (§7.5), even
//   when a history or sessions file is set aside: the first day's mark is its own
//   file (firstDayMark.ts).
// - A window restoring at its start reopens the newest session's workspaces; a
//   server workspace with its layout as last saved here (kept with the history).
// =============================================================================

import { ipcMain, type IpcMainEvent } from 'electron'
import path from 'node:path'
import { firstDayDone, markFirstDayDone } from './firstDayMark'
import { createJsonStateFile } from './jsonStateFile'
import log from './logger'
import { quarantineCorruptFile } from './quarantineCorruptFile'
import { loadProjectState, onWorkspaceFileSaved } from './projectWorkspaceStore'
import { getRecentProjects, getRemoteProjects, getSidebarSession } from './workspaceStateStore'
import { getWindow, getWindowType, listWindows, visibleInView, mainWorkspaceOf, mainWorkspaceHolder, mainWorkspaceOwner, onMainWorkspaceClaimed, onWindowClosed, windowFromEvent } from './windowRegistry'
import { listWorkspaces, mainWindowOwnsRoot, onWorkspaceFolderGiven, onWorkspaceRootLeft } from './workspaceManager'
import { onSessionEnding } from './lifecycle/sessionEnding'
import { WINDOW_WORKSPACES_STATE, WORKSPACE_REOPEN_INFO, WORKSPACE_SESSIONS_DROP, WORKSPACE_SNAPSHOTS_SAVE } from '../shared/ipc-channels'
import { isLocalLocator, parseLocator } from '../shared/runtimeLocator'
import type { HistoryEntry, SavedSession, ServerRuntimeConnection, SessionWindow } from '../shared/workspaceChooser'
import type { RuntimeConnection, SessionSnapshot } from '../shared/types'
import {
  describeForHistory, EMPTY_WORKSPACE_HISTORY, historyDescribed, historyEntries, historyForgetServer, historyOpened,
  historyRemove, historySnapshotDropped, historySnapshotsSaved, normalizeWorkspaceHistory, seedHistory, WORKSPACE_HISTORY_FILE,
  type WorkspaceDescription, type WorkspaceHistoryFile,
} from './workspaceHistory'
import {
  EMPTY_WORKSPACE_SESSIONS, keepSession, normalizeWorkspaceSessions, seedSessions, sessionsWithout,
  WORKSPACE_SESSIONS_FILE, type WorkspaceSessionsFile,
} from './workspaceSessions'

const historyStore = createJsonStateFile<WorkspaceHistoryFile>({
  filename: WORKSPACE_HISTORY_FILE,
  defaults: EMPTY_WORKSPACE_HISTORY,
  normalize: parsed => normalizeWorkspaceHistory(parsed),
  onCorrupt: file => { quarantineCorruptFile(file) },
})

const sessionsStore = createJsonStateFile<WorkspaceSessionsFile>({
  filename: WORKSPACE_SESSIONS_FILE,
  defaults: EMPTY_WORKSPACE_SESSIONS,
  normalize: parsed => normalizeWorkspaceSessions(parsed),
  onCorrupt: file => { quarantineCorruptFile(file) },
})

/** Each main window's workspaces as it last told them: ids in its order, and the one shown. */
const windowStates = new Map<number, { order: string[]; selected: string | null }>()

/** A session was saved since the last workspace was opened: a second save is the same ending's. */
let sessionEnded = false

async function describeFolder(folder: string): Promise<WorkspaceDescription | null> {
  try {
    return describeForHistory((await loadProjectState(folder))?.workspace ?? null)
  } catch {
    return null
  }
}

/** What was open before this version (the first day): the sidebar's order over the
 *  recent folders and saved server workspaces, as the launch restored them. */
function firstDaySession(now: number): SavedSession | null {
  const roots = [
    ...getRecentProjects().filter(root => isLocalLocator(root) && path.isAbsolute(root)),
    ...getRemoteProjects().map(entry => entry.locator),
  ]
  if (!roots.length) return null
  const sidebar = getSidebarSession()
  const order = sidebar?.order ?? []
  const rank = (root: string) => { const index = order.indexOf(root); return index < 0 ? order.length : index }
  const workspaces = [...new Set(roots)].sort((a, b) => rank(a) - rank(b))
  const selected = sidebar?.selected && workspaces.includes(sidebar.selected) ? sidebar.selected : workspaces[0]
  return { savedAt: now, windows: [{ workspaces, ...(selected ? { selected } : {}) }] }
}

async function seedFirstDay(): Promise<void> {
  // The first day is over: marked, or (a data folder from before the mark) one of
  // the two files says so. A file set aside since then starts empty, never from the
  // old lists, which nothing has written since (§7.5).
  if (firstDayDone() || historyStore.get().seeded || sessionsStore.get().seeded) {
    if (!historyStore.get().seeded) historyStore.set({ ...historyStore.get(), seeded: true })
    if (!sessionsStore.get().seeded) sessionsStore.set({ ...sessionsStore.get(), seeded: true })
    if (!firstDayDone()) markFirstDayDone()
    return
  }
  const recentFolders = await Promise.all(getRecentProjects()
    .filter(root => isLocalLocator(root) && path.isAbsolute(root))
    .map(async rootPath => ({ rootPath, description: await describeFolder(rootPath) })))
  const serverWorkspaces = getRemoteProjects()
    .filter(entry => entry.connection.kind === 'server')
    .map(entry => ({ rootPath: entry.locator, name: entry.snapshot.workspaceName, connection: entry.connection, snapshot: entry.snapshot }))
  // Opened meanwhile: kept (the seed never replaces an entry).
  historyStore.set(seedHistory(historyStore.get(), { recentFolders, serverWorkspaces }, Date.now()))
  sessionsStore.set(seedSessions(sessionsStore.get(), firstDaySession(Date.now())))
  // Both seeds on disk first: a mark written before them would lose the first day for good.
  historyStore.flushPendingWritesSync()
  sessionsStore.flushPendingWritesSync()
  markFirstDayDone()
}

/** Roots recorded as opened in this run: a window's report adds only the others. */
const recordedRoots = new Set<string>()

function recordOpened(workspace: { rootPath: string; name: string; connection?: RuntimeConnection }): void {
  recordedRoots.add(workspace.rootPath)
  historyStore.set(historyOpened(historyStore.get(), workspace, Date.now()))
  if (isLocalLocator(workspace.rootPath)) {
    // What its file says now (its canvases and the one showing), until its next save.
    void describeFolder(workspace.rootPath).then(described => {
      if (described) historyStore.set(historyDescribed(historyStore.get(), workspace.rootPath, described))
    })
  }
}

/** A main window took a workspace: it is in use here (AC1 of REQ-024). */
function recordClaim(workspaceId: string): void {
  sessionEnded = false
  // The claim comes before the workspace is listed when a window makes it: read it next turn.
  setImmediate(() => {
    const workspace = listWorkspaces().find(candidate => candidate.id === workspaceId)
    if (workspace?.rootPath) recordOpened(workspace)
  })
}

/** A window's workspaces as it reports them: one that got its folder after the
 *  window took it (a new workspace given a folder) is in use here too. */
function recordReported(ids: string[]): void {
  const all = listWorkspaces()
  for (const id of ids) {
    const workspace = all.find(candidate => candidate.id === id)
    if (workspace?.rootPath && !recordedRoots.has(workspace.rootPath)) {
      sessionEnded = false
      recordOpened(workspace)
    }
  }
}

/** A workspace a main window has was given a folder (a new workspace given a folder, a join
 *  that reaches its server): it is in use here. Main has the folder only now; the window's
 *  report of it came before, and its claim before that (REQ-024 AC1). */
function recordFolderGiven(workspace: { id: string; rootPath: string; name: string; connection?: RuntimeConnection }): void {
  if (!workspace.rootPath || mainWorkspaceHolder(workspace.id) === undefined) return
  sessionEnded = false
  recordOpened(workspace)
}

/** The first day's seed, once started: what reads the history at a window's start waits for it. */
let seeding: Promise<void> = Promise.resolve()

/** Once, at startup. Never throws. */
export function installWorkspaceHistory(): void {
  try {
    historyStore.load()
    sessionsStore.load()
    seeding = seedFirstDay().catch(error => log.warn('[history] could not start the history: %O', error))
    onMainWorkspaceClaimed(recordClaim)
    onWorkspaceFolderGiven(recordFolderGiven)
    onWorkspaceFileSaved((folder, file) => {
      const described = describeForHistory(file)
      if (described) historyStore.set(historyDescribed(historyStore.get(), folder, described))
    })
    ipcMain.on(WINDOW_WORKSPACES_STATE, (event: IpcMainEvent, state: unknown) => {
      const windowId = event.sender && listWindows().find(win => !win.isDestroyed() && win.webContents.id === event.sender.id)?.id
      if (windowId === undefined || getWindowType(windowId) !== 'main') return
      const value = state as { order?: unknown; selected?: unknown } | null
      const order = Array.isArray(value?.order) ? value!.order.filter((id): id is string => typeof id === 'string') : []
      const selected = typeof value?.selected === 'string' ? value!.selected : null
      windowStates.set(windowId, { order, selected })
      recordReported(order)
    })
    onWindowClosed(windowId => { windowStates.delete(windowId) })
    onSessionEnding(reason => saveSessionNow(reason))
    onWorkspaceRootLeft(rootPath => { if (!isLocalLocator(rootPath)) dropServerSnapshot(rootPath) })
    ipcMain.handle(WORKSPACE_REOPEN_INFO, (_event, roots: unknown) => reopenInfo(Array.isArray(roots) ? roots.filter((root): root is string => typeof root === 'string') : null))
    ipcMain.handle(WORKSPACE_SNAPSHOTS_SAVE, (event, saved: unknown) => {
      const win = windowFromEvent(event)
      if (!win || getWindowType(win.id) !== 'main' || !Array.isArray(saved)) return
      // A window saves only the workspaces it holds.
      saveServerSnapshots(saved.filter(item => {
        const { rootPath, snapshot } = (item ?? {}) as { rootPath?: unknown; snapshot?: { workspaceId?: unknown } | null }
        return typeof rootPath === 'string' && typeof snapshot?.workspaceId === 'string'
          && mainWorkspaceOwner(snapshot.workspaceId) === win.id && mainWindowOwnsRoot(win.id, rootPath)
      }))
    })
    ipcMain.handle(WORKSPACE_SESSIONS_DROP, (event, rootPath: unknown) => {
      const win = windowFromEvent(event)
      if (win && getWindowType(win.id) === 'main' && typeof rootPath === 'string') dropFromSessions(rootPath)
    })
  } catch (error) {
    log.warn('[history] could not install the history: %O', error)
  }
}

/** A workspace to reopen on a server: how it is reached, its name, and its layout as last saved here. */
export interface ServerReopen {
  rootPath: string
  name: string
  connection: ServerRuntimeConnection
  snapshot?: SessionSnapshot
}

/** What a window restoring at its start reopens (`roots` null: the newest saved session's
 *  workspaces, its windows in order), and for each of those on a server how it is reached
 *  and its layout as last saved here. Waits for the first day's seed. */
export async function reopenInfo(roots: string[] | null): Promise<{ roots: string[]; servers: ServerReopen[] }> {
  await seeding
  const wanted = roots ?? [...new Set((savedSessions()[0]?.windows ?? []).flatMap(window => window.workspaces))]
  const history = historyStore.get()
  const servers: ServerReopen[] = []
  for (const rootPath of wanted) {
    if (isLocalLocator(rootPath)) continue
    const entry = history.entries.find(candidate => candidate.rootPath === rootPath)
    const snapshot = history.snapshots?.[rootPath]
    const connection = entry?.connection ?? (snapshot?.connection?.kind === 'server' ? snapshot.connection : undefined)
    if (!connection) continue
    servers.push({ rootPath, name: entry?.name || snapshot?.workspaceName || rootPath, connection, ...(snapshot ? { snapshot } : {}) })
  }
  return { roots: wanted, servers }
}

/** The session save's server workspaces, each with its layout now (in place of `remote-workspaces.json`). */
export function saveServerSnapshots(saved: ReadonlyArray<unknown>): void {
  const valid = saved.filter((item): item is { rootPath: string; snapshot: SessionSnapshot } =>
    typeof item === 'object' && item !== null && typeof (item as { rootPath?: unknown }).rootPath === 'string'
    && typeof (item as { snapshot?: unknown }).snapshot === 'object' && (item as { snapshot?: unknown }).snapshot !== null)
  const before = historyStore.get()
  const next = historySnapshotsSaved(before, valid)
  if (next !== before) historyStore.set(next)
}

/** A server workspace closed, or pointed at another folder: its saved layout goes. */
export function dropServerSnapshot(rootPath: string): void {
  const before = historyStore.get()
  const next = historySnapshotDropped(before, rootPath)
  if (next !== before) historyStore.set(next)
}

/** A workspace declined at a start ("Don't open" is also "stop asking"): it leaves the
 *  saved sessions, so the next start doesn't ask again. The history keeps it. */
export function dropFromSessions(rootPath: string): void {
  const before = sessionsStore.get()
  const next = sessionsWithout(before, root => root === rootPath)
  if (next !== before) sessionsStore.set(next)
}

/** The history, most recent first (REQ-024 AC2: no cap). */
export function workspaceHistory(): HistoryEntry[] {
  return historyEntries(historyStore.get())
}

/** Every workspace root in the history, most recent first, never capped, once the first
 *  day's seed has run; before it (the first moments of the first day) `recent-projects.json`'s,
 *  as the seed reads them (Spec §7.5: the old list isn't used after the first day). */
export function historyRoots(): string[] {
  if (!historyStore.get().seeded) return getRecentProjects()
  return workspaceHistory().map(entry => entry.rootPath)
}

/** The last three sessions, newest first. */
export function savedSessions(): SavedSession[] {
  return sessionsStore.get().sessions
}

/** "Remove from list" for a workspace of the history (REQ-024 AC3). */
export function removeFromHistory(rootPath: string): void {
  historyStore.set(historyRemove(historyStore.get(), rootPath))
  // Nor does a saved session bring it back.
  sessionsStore.set(sessionsWithout(sessionsStore.get(), root => root === rootPath))
}

/** A forgotten server's workspaces leave the history and the sessions (REQ-018 AC2). */
export function forgetServerHistory(server: { runtimeIds: string[]; serverId?: string }): void {
  const before = historyStore.get()
  const gone = new Set(before.entries
    .filter(entry => entry.connection && (server.runtimeIds.includes(entry.connection.runtimeId) || (!!server.serverId && entry.connection.serverId === server.serverId)))
    .map(entry => entry.rootPath))
  historyStore.set(historyForgetServer(before, server))
  const onServer = (root: string) => gone.has(root) || (!isLocalLocator(root) && server.runtimeIds.includes(parseLocator(root).runtimeId))
  sessionsStore.set(sessionsWithout(sessionsStore.get(), onServer))
}

/** Shared by session persistence and the live switcher. Includes deferred workspaces. */
export function workspacesInWindow(windowId: number) {
  const all = listWorkspaces()
  const byId = new Map(all.map(ws => [ws.id, ws]))
  const ids = new Set([...(windowStates.get(windowId)?.order ?? []), ...byId.keys()])
  return Array.from(ids).flatMap(id => {
    const workspace = byId.get(id)
    return workspace && (mainWorkspaceHolder(id) === windowId || mainWorkspaceOf(windowId) === id) ? [workspace] : []
  })
}

/** One main window's part of the session: its workspaces with a folder, in its
 *  order (what it told, then any it owns that it didn't), and the one it shows. */
function windowPart(windowId: number): SessionWindow | null {
  const win = getWindow(windowId)
  if (!win || win.isDestroyed()) return null
  const all = workspacesInWindow(windowId)
  const told = windowStates.get(windowId)
  const roots = [...new Set(all.flatMap(ws => ws.rootPath ? [ws.rootPath] : []))]
  if (!roots.length) return null
  const selected = all.find(ws => ws.id === told?.selected)?.rootPath
  let bounds: SessionWindow['bounds']
  try { bounds = win.getNormalBounds() } catch { bounds = undefined }
  const [front] = visibleInView(windowId)
  return { workspaces: roots, ...(front ? { front } : {}), ...(selected && roots.includes(selected) ? { selected } : {}), ...(bounds ? { bounds } : {}) }
}

/** The workspaces each main window has now, by root (the chooser's "Open now"). */
export function openRootsByWindow(): Map<number, string[]> {
  const open = new Map<number, string[]>()
  for (const win of listWindows()) {
    if (win.isDestroyed() || getWindowType(win.id) !== 'main') continue
    const part = windowPart(win.id)
    if (part) open.set(win.id, part.workspaces)
  }
  return open
}

/** The session as it is now: every main window's part. */
export function currentSession(now = Date.now()): SavedSession {
  const windows = listWindows()
    .filter(win => !win.isDestroyed() && getWindowType(win.id) === 'main')
    .map(win => windowPart(win.id))
    .filter((part): part is SessionWindow => !!part)
  return { savedAt: now, windows }
}

/** Save the session now: CoOperate quits, or its last main window closes (REQ-025
 *  AC1). An empty one isn't saved; a second save in the same ending replaces the first. */
export function saveSessionNow(reason: 'quit' | 'last-window'): void {
  try {
    const session = currentSession()
    const before = sessionsStore.get()
    const next = keepSession(before, session, sessionEnded)
    if (next !== before) {
      sessionsStore.set(next)
      sessionEnded = true
      log.info('[sessions] saved (%s): %d window(s)', reason, session.windows.length)
    }
  } catch (error) {
    log.warn('[sessions] could not save the session: %O', error)
  }
}

/** On quit: write pending changes now. */
export function flushWorkspaceHistory(): void {
  for (const store of [historyStore, sessionsStore]) {
    try { store.flushPendingWritesSync() } catch (error) { log.warn('[history] could not save: %O', error) }
  }
}
