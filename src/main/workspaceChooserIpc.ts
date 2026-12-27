// =============================================================================
// The Workspace Chooser's requests (Remote Works Like Local REQ-021 to REQ-026,
// Spec §7.6): what it lists (this computer's history and sessions, each server's
// list as last fetched, what is open now), the quiet refresh of the servers'
// lists, Remove from list, and the one "open workspaces" request that places
// the chosen workspaces in their windows.
// =============================================================================

import path from 'node:path'
import { ipcMain, screen, type BrowserWindow } from 'electron'
import log from './logger'
import { createJsonStateFile } from './jsonStateFile'
import { quarantineCorruptFile } from './quarantineCorruptFile'
import {
  CHOOSER_DATA, CHOOSER_LAUNCH_SHOWING, CHOOSER_REFRESH_SERVERS, CHOOSER_REMOVE_ENTRY, CHOOSER_SERVER_LIST,
  WORKSPACE_SELECT, WORKSPACES_OPEN,
} from '../shared/ipc-channels'
import { formatLocator, isLocalLocator, parseLocator } from '../shared/runtimeLocator'
import { runtimeConnectionFromSpec } from '../shared/runtimeConnection'
import type { RemoteConnectSpec } from '../shared/types'
import type {
  ChooserData, ChooserRefreshResult, ChooserServer, HistoryEntry, OpenEntry, OpenFailure, OpenTarget, OpenWorkspacesResult, PlannedWorkspace, SavedSession,
  ServerListEntry, ServerRuntimeConnection, WindowPlan,
} from '../shared/workspaceChooser'
import { broadcastToAll, mainWorkspaceOwner, mainWorkspaceOf, getWindowType, listWindows, sendToWindow, windowFromEvent } from './windowRegistry'
import { createWindow } from './windows/windowFactory'
import { IS_E2E } from './windows/reveal'
import { bringWindowForward } from './windows/bringForward'
import { setWindowPlan } from './windowPlans'
import { setLaunchChooserShowing } from './lifecycle/launchChooser'
import { listWorkspaces } from './workspaceManager'
import { openNow } from './chooserOpenWorkspaces'
import { forgetServerHistory, openRootsByWindow, removeFromHistory, savedSessions, workspaceHistory } from './workspaceHistoryWiring'
import { listServerRecords, recordServerIdentity, serverRecordById } from './runtime/sshSecretStore'
import type { ServerRecord } from './runtime/serverRecords'
import { normalizeServerWorkspaces } from './serve/serverWorkspaces'
import { FOLDERS_FEATURE, WORKSPACE_LIST_FEATURE } from './serve/joinContract'
import { ServerSessionError } from './serve/serverSession'
import { refOf } from '../shared/i18n/messageError'
import { mintRuntimeId } from './ipc/runtime'
import { askServer } from './ipc/connectionSteps'
import { onServerForgotten, type ForgottenServer } from './runtime/serverForgotten'
import { signInNeededOf } from '../shared/serverSignIn'
import { MAX_OPEN_WORKSPACES } from '../shared/workspaceChooser'
import { resolveTrustedWorkspaceRoot } from './workspaceRoots'

// -----------------------------------------------------------------------------
// Each server's list as last fetched (REQ-024 AC6), by server record id.
// -----------------------------------------------------------------------------

interface ServerListsFile { lists: Record<string, ServerListEntry[]> }

function normalizeServerLists(parsed: unknown): ServerListsFile {
  const lists = (parsed as { lists?: unknown } | null)?.lists
  if (typeof lists !== 'object' || lists === null || Array.isArray(lists)) throw new Error('main:errors.serverListsInvalid')
  const out: Record<string, ServerListEntry[]> = {}
  for (const [id, entries] of Object.entries(lists as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue
    try { out[id] = normalizeServerWorkspaces({ seeded: true, workspaces: entries }).workspaces } catch { /* that server's list is dropped */ }
  }
  return { lists: out }
}

const listsStore = createJsonStateFile<ServerListsFile>({
  filename: 'server-lists.json',
  defaults: { lists: {} },
  normalize: normalizeServerLists,
  onCorrupt: file => { quarantineCorruptFile(file) },
})

type RecordView = Omit<ServerRecord, 'signIn'>

/** The server named as typed (Build Spec B.4 rule 2): its first address, with the port when not 22. */
export function serverLabel(record: Pick<RecordView, 'addresses'>): string {
  const first = record.addresses[0]
  if (!first) return ''
  return first.port !== undefined && first.port !== 22 ? `${first.host}:${first.port}` : first.host
}

function keepList(recordId: string, workspaces: ServerListEntry[] | null): void {
  const lists = { ...listsStore.get().lists }
  if (workspaces) lists[recordId] = workspaces
  else delete lists[recordId]
  listsStore.set({ lists })
}

const refreshing = new Set<string>()

/** Each server whose list didn't load the last time it was asked, with why: the chooser asks
 *  these again while it is open, and the log names a server once until its reason changes. */
const unloaded = new Map<string, string>()

/** How long an open chooser waits before asking again the servers whose list didn't load
 *  (an E2E run may set it shorter). */
export const CHOOSER_RETRY_MS = 15_000
function retryMs(): number {
  const e2e = process.env.CATE_E2E === '1' ? Number(process.env.CATE_E2E_CHOOSER_RETRY_MS) : NaN
  return Number.isFinite(e2e) && e2e > 0 ? e2e : CHOOSER_RETRY_MS
}

/** Fetch each server's list (or only those that didn't load last time) in the background; a
 *  failure leaves the rows as they are and says nothing on screen. Answers how many servers
 *  still have no list, and when to ask them again. */
async function refreshServerLists(onlyUnloaded = false): Promise<ChooserRefreshResult> {
  const records = await listServerRecords().catch(() => [])
  const asking = onlyUnloaded ? records.filter(view => unloaded.has(view.id)) : records
  await Promise.all(asking.map(async view => {
    if (refreshing.has(view.id)) return
    refreshing.add(view.id)
    try {
      const record = await serverRecordById(view.id)
      if (!record) { unloaded.delete(view.id); return }
      const asked = await askServer(record, async session => session.supports(WORKSPACE_LIST_FEATURE) ? session.workspaces() : null)
      // The screen stays quiet; the log says why (OpenSSH's own words, never a secret), once
      // for each server until the reason changes or the list loads.
      if (!asked.ok) {
        const reason = asked.error instanceof Error ? asked.error.message : String(asked.error ?? 'no address answered')
        if (unloaded.get(record.id) !== reason) log.info('[chooser] the list of server %s was not loaded: %s', record.id, reason)
        unloaded.set(record.id, reason)
        return
      }
      unloaded.delete(record.id)
      // The server named its identity: a record that didn't know it keeps it, and one of the
      // same account that knew that server by another address becomes one with it (REQ-011 AC3).
      const learned = !record.serverId && asked.serverId ? await recordServerIdentity({ id: record.id }, asked.serverId).catch(() => null) : null
      const id = learned ?? record.id
      if (id !== record.id) { keepList(record.id, null); unloaded.delete(id) }
      // A server without lists: the chooser still hears that the record was replaced.
      if (!asked.value) {
        if (id !== record.id) broadcastToAll(CHOOSER_SERVER_LIST, { serverId: id, workspaces: listsStore.get().lists[id] ?? [], replaces: record.id })
        return
      }
      keepList(id, asked.value)
      broadcastToAll(CHOOSER_SERVER_LIST, { serverId: id, workspaces: asked.value, ...(id !== record.id ? { replaces: record.id } : {}) })
    } catch (error) {
      log.info('[chooser] a server\'s list was not refreshed: %s', (error as Error)?.message ?? error)
    } finally {
      refreshing.delete(view.id)
    }
  }))
  const known = new Set((await listServerRecords().catch(() => [])).map(view => view.id))
  for (const id of unloaded.keys()) if (!known.has(id)) unloaded.delete(id)
  return { unloaded: unloaded.size, retryMs: retryMs() }
}

/** A forgotten server: its workspaces leave the history, the sessions and its cached list (REQ-018 AC2). */
function forgetServerWorkspaces(server: ForgottenServer): void {
  forgetServerHistory({ runtimeIds: server.runtimeIds, ...(server.serverId ? { serverId: server.serverId } : {}) })
  keepList(server.recordId, null)
}

// -----------------------------------------------------------------------------
// What the chooser lists.
// -----------------------------------------------------------------------------

async function chooserData(windowId: number | undefined): Promise<ChooserData> {
  const records = await listServerRecords().catch(() => [])
  const lists = listsStore.get().lists
  const history = workspaceHistory()
  const servers: ChooserServer[] = records.map(record => ({
    id: record.id,
    label: serverLabel(record),
    workspaces: (lists[record.id] ?? []).map(item => {
      const known = history.find(entry => onServerFolder(record, item.folder, entry.rootPath, entry.connection))
      return known ? { ...item, known: known.rootPath } : item
    }),
  }))
  const serverOf = (entry: HistoryEntry): string | undefined => {
    if (!entry.connection) return undefined
    const record = records.find(candidate => candidate.runtimeIds.includes(entry.connection!.runtimeId) || (!!entry.connection!.serverId && candidate.serverId === entry.connection!.serverId))
    return record ? serverLabel(record) : entry.connection.port !== undefined && entry.connection.port !== 22 ? `${entry.connection.host}:${entry.connection.port}` : entry.connection.host
  }
  // An open server workspace is matched to its server even before the history has it.
  const live = listWorkspaces()
  const connectionOf = (rootPath: string): ServerRuntimeConnection | undefined => {
    const connection = history.find(entry => entry.rootPath === rootPath)?.connection ?? live.find(workspace => workspace.rootPath === rootPath)?.connection
    return connection?.kind === 'server' ? connection : undefined
  }
  const open = openNow(openRootsByWindow(), windowId, records, connectionOf, serverLabel)
  return { history: history.map(entry => ({ ...entry, ...(serverOf(entry) ? { server: serverOf(entry) } : {}) })), sessions: savedSessions(), servers, open }
}

// -----------------------------------------------------------------------------
// Remove from list (REQ-024 AC3 to AC5).
// -----------------------------------------------------------------------------

type RemoveEntry = { kind: 'history'; rootPath: string } | { kind: 'server'; serverId: string; folder: string }

/** A history entry of a server workspace is the server's folder: it is the same workspace. */
function onServerFolder(record: RecordView, folder: string, rootPath: string, connection?: ServerRuntimeConnection): boolean {
  if (isLocalLocator(rootPath)) return false
  const sameServer = (!!connection?.serverId && connection.serverId === record.serverId) || record.runtimeIds.includes(parseLocator(rootPath).runtimeId)
  return sameServer && (connection?.serverFolder ?? connection?.remotePath ?? parseLocator(rootPath).path) === folder
}

async function removeEntry(entry: RemoveEntry): Promise<{ ok: boolean }> {
  if (entry.kind === 'history') {
    removeFromHistory(entry.rootPath)
    return { ok: true }
  }
  const record = await serverRecordById(entry.serverId).catch(() => undefined)
  if (!record) return { ok: false }
  const asked = await askServer(record, session => session.removeWorkspace(entry.folder))
  // Can't reach it: nothing is removed (AC5).
  if (!asked.ok) return { ok: false }
  const list = listsStore.get().lists[record.id]
  if (list) keepList(record.id, list.filter(item => item.folder !== entry.folder))
  for (const item of workspaceHistory()) {
    if (onServerFolder(record, entry.folder, item.rootPath, item.connection)) removeFromHistory(item.rootPath)
  }
  return { ok: true }
}

// -----------------------------------------------------------------------------
// The "open workspaces" request (Spec §7.6; REQ-025, REQ-026).
// -----------------------------------------------------------------------------

function nameOf(rootPath: string): string {
  const folder = isLocalLocator(rootPath) ? rootPath : parseLocator(rootPath).path
  return path.posix.basename(folder.replace(/\\/g, '/')) || folder
}

type Failure = OpenFailure

/** A server workspace chosen to open: is its folder there? Asked once the person
 *  opened it (INV-10), so what can't open is said before the window tries
 *  (REQ-032 AC2, AC3). An older server that can't be asked opens as before. */
async function checkOnServer(record: ServerRecord, folder: string): Promise<'ok' | Pick<Failure, 'reason' | 'messageRef' | 'recordId'>> {
  const asked = await askServer(record, async session => {
    if (!session.supports(FOLDERS_FEATURE)) return 'ok' as const
    try {
      await session.checkFolder(folder)
      return 'ok' as const
    } catch (error) {
      // The folder isn't there on the server; any other refusal is the server's to say once joined.
      return error instanceof ServerSessionError && error.reason === 'not-found' ? 'gone' as const : 'ok' as const
    }
  })
  if (asked.ok) return asked.value === 'gone' ? { reason: 'server-folder-missing' } : 'ok'
  // Its key refused, or its identity changed: the chooser asks to sign in again, or shows A3 (REQ-030).
  const needed = signInNeededOf(asked.error)
  if (needed) return { reason: needed === 'refused' ? 'sign-in-refused' : 'identity-changed', recordId: record.id }
  const ref = refOf(asked.error)
  return { reason: 'server-unreachable', ...(ref ? { messageRef: { key: ref.key, ...(ref.params ? { params: ref.params as Record<string, unknown> } : {}) } } : {}) }
}

/** The record of a server workspace known in the history, by its runtime id or its server's identity. */
async function recordOfHistory(rootPath: string, connection: ServerRuntimeConnection): Promise<ServerRecord | undefined> {
  const records = await listServerRecords().catch(() => [])
  const runtimeId = parseLocator(rootPath).runtimeId
  const view = records.find(record => record.runtimeIds.includes(runtimeId) || (!!connection.serverId && record.serverId === connection.serverId))
  return view ? serverRecordById(view.id).catch(() => undefined) : undefined
}

/** A row's workspace: what the window needs to open it, or why it can't be opened. */
async function planned(entry: OpenEntry): Promise<PlannedWorkspace | Failure> {
  if (entry.kind === 'history') {
    const known = workspaceHistory().find(item => item.rootPath === entry.rootPath)
    const name = known?.name ?? nameOf(entry.rootPath)
    // A folder here that is gone isn't opened (REQ-032 AC1): never an empty workspace in its place.
    if (isLocalLocator(entry.rootPath) && !(await resolveTrustedWorkspaceRoot(entry.rootPath))) {
      return { rootPath: entry.rootPath, name, reason: 'folder-missing', path: entry.rootPath, remove: { kind: 'history', rootPath: entry.rootPath } }
    }
    if (known?.connection) {
      const record = await recordOfHistory(entry.rootPath, known.connection)
      const folder = known.connection.serverFolder ?? known.connection.remotePath ?? parseLocator(entry.rootPath).path
      const checked = record ? await checkOnServer(record, folder) : 'ok'
      if (checked !== 'ok') {
        const server = record ? serverLabel(record) : known.connection.host
        return { rootPath: entry.rootPath, name, path: folder, server, ...checked, ...(checked.reason === 'server-folder-missing' ? { remove: { kind: 'history' as const, rootPath: entry.rootPath } } : {}) }
      }
    }
    return {
      rootPath: entry.rootPath,
      name,
      ...(known?.connection ? { connection: known.connection } : {}),
      ...(entry.canvas ? { canvas: entry.canvas } : {}),
    }
  }
  // A server's own workspace: reached as the server's record says, signed in as it is.
  const record = await serverRecordById(entry.serverId).catch(() => undefined)
  const first = record?.addresses[0]
  if (!record || !first) return { rootPath: entry.folder, name: entry.name || nameOf(entry.folder), reason: 'server-unknown' }
  const checked = await checkOnServer(record, entry.folder)
  if (checked !== 'ok') {
    return {
      rootPath: entry.folder, name: entry.name || nameOf(entry.folder), path: entry.folder, server: serverLabel(record), ...checked,
      ...(checked.reason === 'server-folder-missing' ? { remove: { kind: 'server' as const, serverId: record.id, folder: entry.folder } } : {}),
    }
  }
  const known = workspaceHistory().find(item => onServerFolder(record, entry.folder, item.rootPath, item.connection))
  if (known) return { rootPath: known.rootPath, name: known.name, ...(known.connection ? { connection: known.connection } : {}), ...(entry.canvas ? { canvas: entry.canvas } : {}) }
  const spec: Extract<RemoteConnectSpec, { kind: 'server' }> = {
    kind: 'server', host: first.host, user: record.user, remotePath: entry.folder,
    ...(first.port !== undefined ? { port: first.port } : {}),
  }
  const runtimeId = mintRuntimeId(spec)
  const connection = {
    ...runtimeConnectionFromSpec(runtimeId, spec),
    ...(record.serverId ? { serverId: record.serverId } : {}),
    ...(record.addresses.length > 1 ? { addresses: record.addresses.map(address => ({ host: address.host, user: record.user, ...(address.port !== undefined ? { port: address.port } : {}) })) } : {}),
  } as ServerRuntimeConnection
  return {
    rootPath: formatLocator({ runtimeId, path: entry.folder }),
    name: entry.name || nameOf(entry.folder),
    connection,
    ...(entry.canvas ? { canvas: entry.canvas } : {}),
  }
}

/** Split legacy groups, keeping the selected workspace in its old position. */
export function groupIntoWindows(
  workspaces: PlannedWorkspace[],
  session: SavedSession | undefined,
): Array<WindowPlan & { bounds?: { x: number; y: number; width: number; height: number } }> {
  const pending = new Map(workspaces.map(ws => [ws.rootPath, ws]))
  const windows: ReturnType<typeof groupIntoWindows> = []
  for (const saved of session?.windows ?? []) {
    const order = saved.selected ? [saved.selected, ...saved.workspaces] : saved.workspaces
    let offset = 0
    for (const root of order) {
      const workspace = pending.get(root)
      if (!workspace || !saved.workspaces.includes(root)) continue
      pending.delete(root)
      const bounds = saved.bounds && { ...saved.bounds, x: saved.bounds.x + offset, y: saved.bounds.y + offset }
      const siblings = session?.windows.filter(view => view !== saved && view.front && view.workspaces.includes(root)) ?? []
      windows.push({ workspaces: [workspace], selected: 0, ...(saved.front && (!workspace.canvas || siblings.length) ? { front: saved.front } : {}),
        ...(siblings.length ? { siblings } : {}), ...(bounds ? { bounds } : {}) })
      offset += 28
    }
  }
  for (const workspace of pending.values()) windows.push({ workspaces: [workspace], selected: 0 })
  return windows
}

/** A saved place, kept only on a display that exists now (as today's window restore). */
export function onScreen(bounds: { x: number; y: number; width: number; height: number } | undefined): typeof bounds {
  if (!bounds || IS_E2E) return undefined
  try {
    const area = screen.getDisplayMatching(bounds).workArea
    const overlaps = bounds.x < area.x + area.width && bounds.x + bounds.width > area.x && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y
    return overlaps ? bounds : undefined
  } catch {
    return undefined
  }
}

/** The main window that has a workspace open now, other than `except`. */
function windowWith(rootPath: string, except: number | undefined): number | undefined {
  const workspace = listWorkspaces().find(ws => ws.rootPath === rootPath)
  const owner = workspace && mainWorkspaceOwner(workspace.id)
  if (owner !== undefined && owner !== except) return owner
  for (const [windowId, roots] of openRootsByWindow()) {
    if (windowId !== except && roots.includes(rootPath)) return windowId
  }
  return undefined
}

async function openWorkspaces(win: BrowserWindow, request: { entries: OpenEntry[]; target: OpenTarget; session?: number }): Promise<OpenWorkspacesResult> {
  // Going to an open row must work even if its server is currently offline.
  const [entry] = request.entries
  if (request.entries.length === 1 && entry.kind === 'history') {
    const target = windowWith(entry.rootPath, win.id)
    const workspace = target && listWorkspaces().find(ws => ws.rootPath === entry.rootPath)
    const owner = listWindows().find(candidate => candidate.id === target)
    if (workspace && owner) {
      sendToWindow(owner.id, WORKSPACE_SELECT, workspace.id)
      bringWindowForward(owner)
      return { plan: null, newWindows: 0, failures: [] }
    }
  }
  const answers = await Promise.all(request.entries.slice(0, MAX_OPEN_WORKSPACES).map(planned))
  const failures = answers.filter((item): item is Failure => 'reason' in item)
  const plannedAll = answers.filter((item): item is PlannedWorkspace => !('reason' in item))
  // A workspace open in another window: that window comes forward (REQ-026 AC5).
  const toOpen: PlannedWorkspace[] = []
  let forward: { windowId: number; rootPath: string } | undefined
  for (const workspace of plannedAll) {
    const other = windowWith(workspace.rootPath, undefined)
    if (other === undefined) toOpen.push(workspace)
    else forward = { windowId: other, rootPath: workspace.rootPath }
  }
  if (forward) {
    const id = listWorkspaces().find(workspace => workspace.rootPath === forward!.rootPath)?.id
    const owner = listWindows().find(candidate => candidate.id === forward!.windowId)
    if (id) sendToWindow(forward.windowId, WORKSPACE_SELECT, id)
    if (owner) bringWindowForward(owner)
  }
  const session = request.target === 'launch' && request.session !== undefined
    ? savedSessions().find(saved => saved.savedAt === request.session)
    : undefined
  const windows = groupIntoWindows(toOpen, session)
  let plan: WindowPlan | null = null
  let newWindows = 0
  windows.forEach((window, index) => {
    const { bounds, ...windowPlan } = window
    if (index === 0 && request.target === 'launch' && !mainWorkspaceOf(win.id)) {
      plan = windowPlan
      const place = onScreen(bounds)
      if (place && request.target === 'launch') {
        try { win.setBounds(place) } catch { /* kept where it is */ }
      }
      return
    }
    const place = onScreen(bounds)
    const next = createWindow({ type: 'main' })
    setWindowPlan(next.id, windowPlan)
    if (place) {
      try { next.setBounds(place) } catch { /* kept where it opened */ }
    }
    newWindows += 1
  })
  log.info('[chooser] open %d workspace(s) (%s): %d here, %d new window(s)', toOpen.length, request.target, (plan as WindowPlan | null)?.workspaces.length ?? 0, newWindows)
  return { plan, newWindows, failures }
}

function asEntries(value: unknown): OpenEntry[] {
  if (!Array.isArray(value)) return []
  const out: OpenEntry[] = []
  for (const item of value) {
    const entry = item as Record<string, unknown> | null
    const canvas = typeof entry?.canvas === 'string' && entry.canvas ? { canvas: entry.canvas } : {}
    if (entry?.kind === 'history' && typeof entry.rootPath === 'string' && entry.rootPath) out.push({ kind: 'history', rootPath: entry.rootPath, ...canvas })
    else if (entry?.kind === 'server' && typeof entry.serverId === 'string' && typeof entry.folder === 'string' && entry.folder.startsWith('/')) {
      out.push({ kind: 'server', serverId: entry.serverId, folder: entry.folder, name: typeof entry.name === 'string' ? entry.name : '', ...canvas })
    }
  }
  return out
}

/** Once, at startup. */
export function registerWorkspaceChooserHandlers(): void {
  listsStore.load()
  onServerForgotten(forgetServerWorkspaces)
  ipcMain.handle(CHOOSER_DATA, event => chooserData(windowFromEvent(event)?.id))
  unloaded.clear()
  ipcMain.handle(CHOOSER_REFRESH_SERVERS, (_event, raw: unknown) => refreshServerLists((raw as { onlyUnloaded?: unknown } | null)?.onlyUnloaded === true))
  ipcMain.handle(CHOOSER_REMOVE_ENTRY, (_event, raw: unknown) => {
    const entry = raw as Record<string, unknown> | null
    if (entry?.kind === 'history' && typeof entry.rootPath === 'string') return removeEntry({ kind: 'history', rootPath: entry.rootPath })
    if (entry?.kind === 'server' && typeof entry.serverId === 'string' && typeof entry.folder === 'string') return removeEntry({ kind: 'server', serverId: entry.serverId, folder: entry.folder })
    return { ok: false }
  })
  ipcMain.on(CHOOSER_LAUNCH_SHOWING, (event, showing: unknown) => {
    const win = windowFromEvent(event)
    if (!win || getWindowType(win.id) !== 'main') return
    setLaunchChooserShowing(win.id, showing === true)
    // The launch chooser works down to phone width (REQ-034): its window narrows to 390;
    // once workspaces open, the main window's own minimum is back.
    const [, minHeight] = win.getMinimumSize()
    win.setMinimumSize(showing === true ? LAUNCH_CHOOSER_MIN_WIDTH : MAIN_WINDOW_MIN_WIDTH, minHeight)
    const [width, height] = win.getSize()
    if (showing !== true && width < MAIN_WINDOW_MIN_WIDTH) win.setSize(MAIN_WINDOW_MIN_WIDTH, height)
  })
  ipcMain.handle(WORKSPACES_OPEN, async (event, raw: unknown): Promise<OpenWorkspacesResult> => {
    const win = windowFromEvent(event)
    const request = raw as { entries?: unknown; target?: unknown; session?: unknown } | null
    const target: OpenTarget | null = request?.target === 'launch' || request?.target === 'new-window' ? request.target : null
    if (!win || getWindowType(win.id) !== 'main' || !target) return { plan: null, newWindows: 0, failures: [] }
    return openWorkspaces(win, { entries: asEntries(request?.entries), target, ...(typeof request?.session === 'number' ? { session: request.session } : {}) })
  })
}

/** The launch chooser's window can narrow to phone width (REQ-034; Build Spec C-30). */
export const LAUNCH_CHOOSER_MIN_WIDTH = 390
/** A main window's minimum width (windowFactory.ts), once it shows workspaces. */
const MAIN_WINDOW_MIN_WIDTH = 800

/** On quit: write a pending list change now. */
export function flushWorkspaceChooser(): void {
  try { listsStore.flushPendingWritesSync() } catch (error) { log.warn('[chooser] could not save the servers\' lists: %O', error) }
}
