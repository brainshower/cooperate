// =============================================================================
// The joining app's side of a joined server app's services (Always-On Server
// REQ-006, REQ-012, REQ-013; Spec §7.1): for a workspace joined to a server app
// that offers them (feature `serve.services`), this app runs no chat of its
// own. Its windows' chat requests go to the server app's chats; the server's
// chat events come back to the windows showing those chats; the questions the
// server's agent waits on are shown here and answered there; the model servers
// and sign-ins are the server's. Its coding agents are the server's too: their
// runs' copies come here, and the run cards' choices go there.
//
// A window that closes only stops showing its chats: nothing is ended on the
// server (INV-02). Deleting a chat (or replacing its process) ends it there.
// Workspaces on a server reached the sub-phase-1 way (a back end of their own),
// WSL and local workspaces keep this app's own chats.
// =============================================================================

import { shell, type WebContents } from 'electron'
import { PROJECT_TIMELINE_CHANGED, CAPTURE_SERVER_CHANGED, AUTH_CHANGED, AUTH_OAUTH_EVENT, PROJECT_CHATS_CHANGED, SAVED_LAYOUTS_CHANGED, CODING_AGENT_RUN_CHANGED, CODING_AGENT_SERVED_WORKTREES, CODING_EVENT, CONTROL_CHANGED, LIVE_LAYOUT_CHANGED, TERMINAL_PLACED } from '../../shared/ipc-channels'
import type { OAuthFlowEvent, WorkspaceControlEvent } from '../../shared/types'
import { joinedControlView } from './joinedControl'
import type { ControlView } from '../workspaceModel/control'
import type { LayoutChangeEvent } from '../../shared/layoutIntents'
import { MessageError } from '../../shared/i18n/messageError'
import type { MessageRef } from '../../shared/i18n'
import { LOCAL_RUNTIME_ID, parseLocator } from '../../shared/runtimeLocator'
import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../shared/runtimeConnection'
import type { Interrupt } from '../../shared/types'
import { runtimes } from '../runtime/runtimeManager'
import { PTY_ATTACH_FEATURE, SERVE_LAYOUT_FEATURE, SERVE_SECTIONS_FEATURE, SERVE_SERVICES_FEATURE } from '../runtime/runtimeContract'
import type { ServeEvent, ServeHost } from '../runtime/types'
import { getWorkspaceInfo, listWorkspaces, onWorkspaceRootSet } from '../workspaceManager'
import { broadcastToAll } from '../windowRegistry'
import { installJoinedRuntimeCheck } from './joinedRuntimes'
import { joinedServerConnection } from './joinedExtensionsPath'
import { SERVE_CHATS_EVENT, SERVE_QUESTIONS_EVENT, SERVE_TERMINAL_PLACED_EVENT, SERVE_TRIAL_EVENT, type ServeAnswer } from './chatsServed'
import { SERVE_BROWSER_EVENT } from '../browser/serverBrowser'
import { SERVE_CAPTURE_EVENT } from './captureServed'
import { SERVE_SETTINGS_EVENT } from './settingsServed'
import { SERVE_SAVED_LAYOUTS_EVENT } from './savedLayoutsServed'
import { SERVE_IDENTITY_EVENT } from './identityServed'
import { servedSettingsChanged } from './joinedSettings'
import { deliverServedBrowser, registerJoinedBrowserHandlers } from './joinedBrowser'
import { forgetJoinedRuns, joinedRunCopies, noteJoinedRun } from './joinedRunCopies'
import { SERVE_WORKTREES_EVENT } from './worktreesServed'
import { forgetJoinedWorktrees, joinedWorktreeLists, noteJoinedWorktrees } from './joinedWorktrees'
import type { CodingAgentRun, CodingAgentRunStatus } from '../../shared/codingAgentRuns'
import { createSignInRelay } from './serverSignInRelay'
import log from '../logger'

export interface JoinedServe {
  runtimeId: string
  workspaceId: string
  serve: ServeHost
  /** The server as the person typed it (messages name it so: INV-11). */
  label?: string
}

/** True when the runtime is a server app this app joined and that serves its chats. */
export function servesChats(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === LOCAL_RUNTIME_ID) return false
  try {
    return !!runtimes.backEndHello(runtimeId)?.features?.includes(SERVE_SERVICES_FEATURE)
  } catch { return false }
}

/** True when the runtime is a server app that holds the joined workspace's
 *  layout and sends its changes live (REQ-019): this app never writes the
 *  workspace's `workspace.json` or `session.json` there. */
export function servesLayout(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === LOCAL_RUNTIME_ID) return false
  try {
    return !!runtimes.backEndHello(runtimeId)?.features?.includes(SERVE_LAYOUT_FEATURE)
  } catch { return false }
}

export function servesSections(runtimeId: string): boolean {
  try {
    return !!runtimes.backEndHello(runtimeId)?.features?.includes(SERVE_SECTIONS_FEATURE)
  } catch { return false }
}

/** True when the runtime is a server app this app joined through its join
 *  channel (only a join server offers the terminal-attach feature). */
export function reachedByJoin(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === LOCAL_RUNTIME_ID) return false
  try {
    return !!runtimes.backEndHello(runtimeId)?.features?.includes(PTY_ATTACH_FEATURE)
  } catch { return false }
}

/** True when a workspace here is joined to a server app on `runtimeId` by its connection record
 *  (it holds while that server's hello isn't here). */
function joinedByRecord(runtimeId: string): boolean {
  return listWorkspaces().some(workspace => {
    if (!workspace.rootPath || !joinedServerConnection(workspace.connection)) return false
    try { return parseLocator(workspace.rootPath).runtimeId === runtimeId } catch { return false }
  })
}

/** The joined server app serving `workspaceId`'s chats, or null (they run here). */
export function joinedServeFor(workspaceId: string | undefined): JoinedServe | null {
  if (!workspaceId) return null
  const info = getWorkspaceInfo(workspaceId)
  if (!info?.rootPath) return null
  const { runtimeId } = parseLocator(info.rootPath)
  if (!servesChats(runtimeId)) return null
  let serve: ServeHost | undefined
  try { serve = runtimes.resolve(runtimeId).serve } catch { return null }
  if (!serve) return null
  ensureEvents(runtimeId, serve)
  const label = isRemoteRuntimeConnection(info.connection) ? runtimeConnectionLabel(info.connection) : undefined
  return { runtimeId, workspaceId, serve, ...(label ? { label } : {}) }
}

/** A service's answer, or its failure thrown with its code and message resource. */
export async function callServer(joined: JoinedServe, service: string, method: string, args: unknown[]): Promise<unknown> {
  const answer = await joined.serve.call(service, method, args) as ServeAnswer
  if (answer && answer.ok) return answer.value
  const error = answer?.error ?? { message: '' }
  const ref = error.messageRef as MessageRef | undefined
  const failure: Error & { code?: string } = ref && typeof ref.key === 'string' ? new MessageError(ref, error.code) : new Error(error.message)
  if (error.code && !(failure instanceof MessageError)) failure.code = error.code
  throw failure
}

// ---------------------------------------------------------------------------
// Chats shown here and run on the server
// ---------------------------------------------------------------------------

interface ChatRoute {
  joined: JoinedServe
  windows: Set<WebContents>
}

const routes = new Map<string, ChatRoute>()
const hooked = new Set<number>()

/** The server serving the chat `panelId`, when it is one of the server's. */
export function relayedChat(panelId: string): JoinedServe | null {
  return routes.get(panelId)?.joined ?? null
}

/** `window` shows the server's chat `panelId`: it gets its events from now on. */
export function showRelayedChat(panelId: string, joined: JoinedServe, window: WebContents): void {
  const route = routes.get(panelId) ?? { joined, windows: new Set<WebContents>() }
  route.joined = joined
  route.windows.add(window)
  routes.set(panelId, route)
  if (hooked.has(window.id)) return
  hooked.add(window.id)
  const id = window.id
  // A closed window stops showing the chats; they run on at the server (INV-02).
  window.once('destroyed', () => {
    hooked.delete(id)
    for (const [key, entry] of routes) {
      entry.windows.delete(window)
      if (entry.windows.size === 0) routes.delete(key)
    }
  })
}

/** The chat was ended (deleted): nothing here shows it any more. */
export function forgetRelayedChat(panelId: string): void {
  routes.delete(panelId)
}

// ---------------------------------------------------------------------------
// The server's events
// ---------------------------------------------------------------------------

/** Under Playwright (the trial harness's hooks). */
const IS_E2E = process.env.CATE_E2E === '1'

const subscribed = new WeakSet<ServeHost>()
/** Questions the joined servers wait on, per server, in this app's workspace ids. */
const waiting = new Map<string, Interrupt[]>()
let questionsChanged: () => void = () => {}

/** The sign-in page last opened here for signing a server in, per provider (C-12 "Open the sign-in page again"). */
const signInPages = new Map<string, string>()

/** The servers' sign-ins finished from this computer's browser, answered on the server that started each. */
const signInServers = new Map<string, string>()
const signInRelay = createSignInRelay({
  async answer(promptId, value) {
    const runtimeId = signInServers.get(promptId)
    signInServers.delete(promptId)
    const serve = runtimeId ? runtimes.resolve(runtimeId).serve : undefined
    // The server went away: its sign-in ended with it.
    if (!runtimeId || !serve) return
    await callServer({ runtimeId, workspaceId: '', serve }, 'auth', 'answerPrompt', [promptId, value])
  },
})

/** Opens the page of the server's sign-in for `providerId` again; false when there is none. */
export function openSignInPageAgain(providerId: string): boolean {
  const page = signInPages.get(providerId)
  if (!page) return false
  shell.openExternal(page).catch(error => log.warn('[joined server] could not open the sign-in page: %O', error))
  return true
}

/** Handlers of the server's events that belong to another part of this app, by channel. */
const servedEventHandlers = new Map<string, (runtimeId: string, event: ServeEvent) => void>()

/** Hear a joined server's events of `channel` (e.g. its extension panels' events, joinedExtensions.ts). */
export function onServedEvent(channel: string, handler: (runtimeId: string, event: ServeEvent) => void): void {
  servedEventHandlers.set(channel, handler)
}

function deliver(runtimeId: string, event: ServeEvent): void {
  const handler = servedEventHandlers.get(event.channel)
  if (handler) {
    try { handler(runtimeId, event) } catch (error) { log.warn('[joined server] an event could not be delivered: %O', error) }
    return
  }
  if (event.channel === CODING_EVENT) {
    const envelope = event.args[0] as { panelId?: unknown } | undefined
    const route = typeof envelope?.panelId === 'string' ? routes.get(envelope.panelId) : undefined
    for (const window of route?.windows ?? []) {
      if (!window.isDestroyed()) window.send(CODING_EVENT, ...event.args)
    }
    return
  }
  if (event.channel === AUTH_OAUTH_EVENT) {
    // Signing the server in: its sign-in page opens in this computer's browser (REQ-012 AC3).
    const flow = event.args[1] as { type?: unknown; url?: unknown; verificationUri?: unknown; promptId?: unknown } | undefined
    if (typeof flow?.promptId === 'string') signInServers.set(flow.promptId, runtimeId)
    if (typeof event.args[0] === 'string') signInRelay.onFlowEvent(event.args[0], flow as OAuthFlowEvent)
    const page = flow?.type === 'auth' ? flow.url : flow?.type === 'deviceCode' ? flow.verificationUri : undefined
    if (typeof page === 'string' && /^https?:\/\//.test(page)) {
      if (typeof event.args[0] === 'string') signInPages.set(event.args[0], page)
      shell.openExternal(page).catch(error => log.warn('[joined server] could not open the sign-in page: %O', error))
    }
    broadcastToAll(AUTH_OAUTH_EVENT, ...event.args)
    return
  }
  if (event.channel === AUTH_CHANGED) {
    broadcastToAll(AUTH_CHANGED)
    return
  }
  if (event.channel === SERVE_BROWSER_EVENT) {
    // A browser panel's picture or page event (REQ-024): to the windows showing it.
    deliverServedBrowser(event)
    return
  }
  if (event.channel === PROJECT_TIMELINE_CHANGED) {
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace?.rootPath) broadcastToAll(PROJECT_TIMELINE_CHANGED, workspace.rootPath, event.args[0])
    return
  }
  if (event.channel === SERVE_CHATS_EVENT) {
    // The joined folder's chat list changed on the server, by any path (Always-On Server
    // Fixes REQ-001 AC6): windows that read it read it again (followChatListChanges).
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace?.rootPath) broadcastToAll(PROJECT_CHATS_CHANGED, workspace.rootPath)
    return
  }
  if (event.channel === SERVE_TERMINAL_PLACED_EVENT) {
    // The server placed a terminal in a panel (REQ-022): a window showing that
    // panel with none (it rejoined before the server restored it) follows it.
    const panelId = event.args[0]
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace && typeof panelId === 'string') broadcastToAll(TERMINAL_PLACED, workspace.id, panelId)
    return
  }
  if (event.channel === SERVE_SAVED_LAYOUTS_EVENT) {
    // The server's saved layouts changed (REQ-022 AC1): windows list them again.
    broadcastToAll(SAVED_LAYOUTS_CHANGED, { runtimeId })
    return
  }
  if (event.channel === SERVE_CAPTURE_EVENT) {
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace) broadcastToAll(CAPTURE_SERVER_CHANGED, workspace.id)
    return
  }
  if (event.channel === SERVE_SETTINGS_EVENT || event.channel === SERVE_IDENTITY_EVENT) {
    // The server's settings changed (REQ-026): windows with it in front ask again.
    servedSettingsChanged(runtimeId)
    return
  }
  if (event.channel === SERVE_TRIAL_EVENT) {
    // E2E only: the browser-pictures trial's frames, to its harness's hook.
    if (IS_E2E) e2eBridge().serveTrialEvent?.(...event.args)
    return
  }
  if (event.channel === CODING_AGENT_RUN_CHANGED) {
    // A coding agent the server keeps: this app's windows show its copy on the
    // run's panel, in this app's workspace id (REQ-007 AC3). Its copy is kept
    // for a window that loads later (REQ-007 AC2).
    noteJoinedRun(runtimeId, event.args[0] as CodingAgentRun, event.args[1] as CodingAgentRunStatus | undefined)
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace) broadcastToAll(CODING_AGENT_RUN_CHANGED, workspace.id, ...event.args)
    return
  }
  if (event.channel === SERVE_WORKTREES_EVENT) {
    // The server's worktree list (GAP-039): windows keep its ids, so a run card
    // finds its run's worktree; kept for a window that loads later.
    const worktrees = noteJoinedWorktrees(runtimeId, event.args[0])
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace) broadcastToAll(CODING_AGENT_SERVED_WORKTREES, workspace.id, worktrees)
    return
  }
  if (event.channel === LIVE_LAYOUT_CHANGED) {
    // A change of the joined workspace's layout, made on any screen (REQ-019).
    const change = event.args[0] as Omit<LayoutChangeEvent, 'rootPath'> | undefined
    const workspace = workspaceOfRuntime(runtimeId)
    if (change && workspace?.rootPath) broadcastToAll(LIVE_LAYOUT_CHANGED, { ...change, rootPath: workspace.rootPath } satisfies LayoutChangeEvent)
    return
  }
  if (event.channel === CONTROL_CHANGED) {
    // Who is in control of the joined workspace changed (REQ-020, REQ-021).
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace?.rootPath) broadcastToAll(CONTROL_CHANGED, { rootPath: workspace.rootPath, view: joinedControlView(event.args[0] as ControlView, workspace.id) } satisfies WorkspaceControlEvent)
    return
  }
  if (event.channel === SERVE_QUESTIONS_EVENT) {
    const list = Array.isArray(event.args[0]) ? event.args[0] as Interrupt[] : []
    const workspace = listWorkspaces().find(info => info.rootPath && parseLocator(info.rootPath).runtimeId === runtimeId)
    waiting.set(runtimeId, workspace ? list.map(record => ({ ...record, workspaceId: workspace.id })) : [])
    questionsChanged()
  }
}

/** The E2E bridge object (`globalThis.__cateE2E`). */
function e2eBridge(): { serveTrialEvent?: (...args: unknown[]) => void } & Record<string, unknown> {
  const root = globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }
  return root.__cateE2E ??= {}
}

/** This app's workspace that a joined server's runtime id is. */
export function workspaceOfRuntime(runtimeId: string) {
  return listWorkspaces().find(info => info.rootPath && parseLocator(info.rootPath).runtimeId === runtimeId)
}

/** The latest worktree list each joined server sent, for a window that loads after it (GAP-039). */
export function joinedWorktreesForWindow(): ReturnType<typeof joinedWorktreeLists> {
  return joinedWorktreeLists(runtimeId => workspaceOfRuntime(runtimeId)?.id)
}

/** The latest copy of each run joined servers sent, for a window that loads after them (REQ-007 AC2). */
export function joinedRunsForWindow(): ReturnType<typeof joinedRunCopies> {
  return joinedRunCopies(runtimeId => workspaceOfRuntime(runtimeId)?.id)
}

function ensureEvents(runtimeId: string, serve: ServeHost): void {
  if (subscribed.has(serve)) return
  subscribed.add(serve)
  // The new join sends every run again.
  forgetJoinedRuns(runtimeId)
  forgetJoinedWorktrees(runtimeId)
  serve.subscribe(event => deliver(runtimeId, event)).then(() => {
    // Notices of placed terminals run from now: a panel that asked before them
    // and found none asks once more (REQ-022), so none placed in between is missed.
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace) broadcastToAll(TERMINAL_PLACED, workspace.id, null)
  }).catch(error => {
    subscribed.delete(serve)
    log.warn('[joined server] could not follow the server\'s events: %O', error)
  })
}

/** The questions joined servers wait on, shown here as this app's own (REQ-006 AC3). */
export function joinedQuestions(): Interrupt[] {
  return [...waiting.values()].flat()
}

/** Answers a question a joined server waits on; false when it isn't one of theirs. */
export async function answerJoinedQuestion(response: { id: string; resolution: string; answer?: unknown }): Promise<boolean> {
  for (const [runtimeId, list] of waiting) {
    const record = list.find(item => item.id === response.id)
    if (!record) continue
    const joined = joinedServeFor(record.workspaceId)
    if (!joined) return false
    await callServer({ ...joined, runtimeId }, 'questions', 'respond', [response])
    return true
  }
  return false
}

/** Once, at startup: follow each joined server's events as it connects, and
 *  tell the interrupt module when their questions change. */
export function installJoinedServer(onQuestionsChanged: () => void): void {
  questionsChanged = onQuestionsChanged
  installJoinedRuntimeCheck(servesChats, reachedByJoin, joinedByRecord)
  registerJoinedBrowserHandlers()
  if (IS_E2E) {
    // E2E only: the browser-pictures trial's harness calls the joined server's
    // `trial` service of a workspace through this (its answer as the server sent it).
    e2eBridge().serveCall = (workspaceId: string, service: string, method: string, args: unknown[]) => {
      const joined = joinedServeFor(workspaceId)
      return joined ? joined.serve.call(service, method, args) : Promise.resolve(null)
    }
  }
  // A server reached before its workspace is known (a Connect asks the server
  // whether it trusts the folder first, REQ-026 AC5): its events start once the
  // workspace is, so what it sends as they start (runs, control, questions) has
  // a workspace to go to.
  // The windows ask for its layout then too: one that asked before main knew the
  // workspace was told it isn't live, and a folder with nothing saved that no
  // server window shows gets its layout only from this screen (REQ-019 AC2).
  onWorkspaceRootSet(workspaceId => {
    const joined = joinedServeFor(workspaceId)
    if (joined) askWindowsForLayout(joined.runtimeId)
  })
  runtimes.onConnected((id, runtime) => {
    if (!servesChats(id) || !runtime.serve) return
    if (!workspaceOfRuntime(id)) return
    ensureEvents(id, runtime.serve)
    // Back after a drop: the windows ask for the layout again, so what changed
    // while this computer was away shows (REQ-019; Spec §7.3).
    askWindowsForLayout(id)
  })
}

/** This app's windows ask the joined server for its workspace's layout (again). */
function askWindowsForLayout(runtimeId: string): void {
  const workspace = servesLayout(runtimeId) ? workspaceOfRuntime(runtimeId) : undefined
  if (workspace?.rootPath) broadcastToAll(LIVE_LAYOUT_CHANGED, { rootPath: workspace.rootPath, seq: 0, intents: [], origin: 'server', resync: true } satisfies LayoutChangeEvent)
}
