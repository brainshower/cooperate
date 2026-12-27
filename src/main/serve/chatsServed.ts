import { SERVE_CAPTURE_EVENT, type servedCapture } from './captureServed'
// =============================================================================
// The server app's own services for a joined screen (Always-On Server REQ-006,
// REQ-012, REQ-013; Spec §7.1, §7.2): the screen shows the server's chats and
// sends its input; the chats run here, with the server's sign-ins and model
// servers, and go on when the screen leaves (INV-02).
//
// Services, each answered here and never by the screen's own app:
//   - `chat`: start or open a chat (create), send, steer, stop, the model and
//     its settings, the chat's state; the screen gets the chat's events as a
//     window would (a `ChatReceiver` marked `screen`, codingManager.ts). A chat
//     a screen opens that is already running here is joined, not restarted.
//   - `questions`: what the agent asked and is waiting on in this workspace,
//     and the screen's answer to it (REQ-006 AC3).
//   - `models`: the server's model servers; an address is looked up from here
//     (REQ-013 AC1, AC2); a change is saved here (AC3).
//   - `auth`: the server's sign-ins: their status, signing the server in (the
//     sign-in page opens on the screen's computer, the session is the server's
//     own: REQ-012 AC3, AC6), and a key the screen chose to copy (AC4).
//   - `codingAgent`: the coding agents the server keeps (REQ-007 AC3): the
//     screen gets a copy of each run of its workspace (`codingAgent:runChanged`,
//     the ones there when it subscribes first), and its run cards' calls
//     (apply, keep, discard) are answered here.
//   - `layout`: the workspace's canvas layout, held by the server app's model
//     (REQ-019): the screen's changes as intents (`apply`), the layout now
//     (`snapshot`), and every change made on any screen as an event
//     (`LIVE_LAYOUT_CHANGED`, numbered). The screen never writes the layout file.
//   - `settings`: the server's S and D-override settings, an S setting changed
//     from the screen (REQ-026; settingsServed.ts).
//   - `spawn`: the Spawn workers dialog's roles and models, and its request,
//     started here as the server's own workers (REQ-026 AC5; spawnServed.ts).
//
// Ids differ between the apps: the screen names the workspace by its own id and
// the folder by its own locator. Every chat call is put in this app's terms
// (the workspace here for the folder, its local paths); a chat outside the
// screen's folder is refused.
//
// Answers travel as `{ ok, value }` or `{ ok: false, error }` with the error's
// code and message resource, which a plain rpc error would lose.
//
// Plain node: the chat driver, interrupt store, model servers and sign-ins are
// injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { sameOpenAIAddress } from '../../shared/openAIAddress'
import { PROJECT_TIMELINE_CHANGED, AUTH_CHANGED, CODING_AGENT_RUN_CHANGED, CODING_EVENT, CONTROL_CHANGED, LIVE_LAYOUT_CHANGED } from '../../shared/ipc-channels'
import type { WorkspaceControl } from '../workspaceModel/control'
import { isLayoutIntent } from '../../shared/layoutIntents'
import type { LayoutModel, LayoutSnapshot } from '../workspaceModel/model'
import { folderKey } from '../workspaceModel/terminals'
import type { CodingAgentRun, CodingAgentRunStatus } from '../../shared/codingAgentRuns'
import { englishT } from '../../shared/i18n'
import { validateToolApproval } from '../externalTools/approvals'
import { refOf } from '../../shared/i18n/messageError'
import type {
  AuthProviderStatus,
  CodingExtensionUIResponse,
  ProviderVerification,
  CustomOpenAIProvider,
  Interrupt,
  InterruptResolution,
  KeySaveResult,
} from '../../shared/types'
import type { ChatReceiver, WorkerCodingCreateOptions } from '../../agent/main/codingManager'
import type { JoinedScreen, ScreenServices } from './joinServer'
import type { ServedBrowsers } from '../browser/serverBrowser'
import type { ServeEvent } from '../runtime/types'
import { createSettingsService, SERVE_SETTINGS_EVENT, type ServedSettings } from './settingsServed'
import { createIdentityService, SERVE_IDENTITY_EVENT, type ServedIdentity } from './identityServed'
import { createListsService, type ServedLists } from './listsServed'
import { createOverviewService, SERVE_OVERVIEW_EVENT, type ServedOverview } from './overviewServed'
import { createExtensionsService, type ServedExtensions } from './extensionsServed'
import { SERVE_ARTIFACTS_FEATURE, SERVE_BOARDS_FEATURE, SERVE_MAPS_FEATURE, SERVE_SEARCH_FEATURE, SERVE_VOICE_LOG_FEATURE, SERVE_OVERVIEW_SKILLS_FEATURE, SERVE_WALLPAPERS_FEATURE, SERVE_BROWSER_SIGN_INS_FEATURE, SERVE_GRANTS_FEATURE, serveExtensionApprovalsAdvertised, serveExtensionsAdvertised, serveFeatureAdvertised } from '../runtime/runtimeContract'
import { createKeysService, type ServedKeys } from './keysServed'
import { createScreenSpawnService, type ServedSpawn } from './spawnServed'
import { followServedWorktrees, SERVE_WORKTREES_EVENT, servedWorktreeList, type ServedWorktrees } from './worktreesServed'
import { createSavedLayoutsService, SERVE_SAVED_LAYOUTS_EVENT, type ServedSavedLayouts } from './savedLayoutsServed'
import { hereFrom } from './servedPaths'
import { createBoardsService, SERVE_BOARDS_EVENT, type ServedBoards } from './boardsServed'
import { createMapsService, SERVE_MAPS_EVENT, type ServedMaps } from './mapsServed'
import { createArtifactsService, SERVE_ARTIFACTS_EVENT, type ServedArtifacts } from './artifactsServed'
import { createSearchService, type ServedSearch } from './searchServed'
import { createVoiceLogService, type ServedVoiceLog } from './voiceLogServed'
import { createWallpapersService, type ServedWallpapers } from './wallpapersServed'
import { createBrowserSignInsService, type ServedBrowserSignIns } from './browserSignInsServed'
import { createGrantsService, type ServedGrants } from './grantsServed'

/** The event a screen gets when the questions waiting in its workspace change. */
export const SERVE_QUESTIONS_EVENT = 'serve:questions'

/** The event a screen gets when its folder's chat list changed on the server, by any
 *  path (Always-On Server Fixes REQ-001 AC6, §7.1); the joining app reads the list again. */
export const SERVE_CHATS_EVENT = 'serve:chats'
/** A terminal was placed in a panel of the screen's folder; its one argument is
 *  the panel id (Always-On Server Fixes REQ-022). An older server sends none. */
export const SERVE_TERMINAL_PLACED_EVENT = 'serve:terminalPlaced'

/** E2E only: the events of the browser-pictures trial (REQ-024 AC4, Test Plan
 *  T-M-23.2.08), passed through untouched to the joining app's trial hook. */
export const SERVE_TRIAL_EVENT = 'serve:trial'

/** E2E only: a measurement harness's handler for the `trial` service; it may send
 *  this screen `SERVE_TRIAL_EVENT` events through `emit`. */
export type ServeTrialHandler = (method: string, args: unknown[], emit: (event: ServeEvent) => void) => Promise<unknown>

/** What a service call answers. */
export type ServeAnswer =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; code?: string; messageRef?: unknown } }

/** The chat driver: the app's `codingManager`. */
export interface ServedChatDriver {
  isAttachedChatBusy(panelId: string): boolean
  create(opts: WorkerCodingCreateOptions, receiver: ChatReceiver): Promise<void>
  callerForPanel(panelId: string): { workspaceId: string } | undefined
  recordPersonMessage?(panelId: string, kind: 'prompt' | 'steer', text: string, images?: readonly unknown[]): void
  recordPersonAbort?(panelId: string): void
  prompt(panelId: string, text: string, images?: never[]): Promise<void>
  steer(panelId: string, text: string, images?: never[], messageId?: string): Promise<void>
  stop(panelId: string, cause?: 'close'): Promise<unknown>
  dispose(panelId: string, options?: { stopCodingAgents?: boolean; cause?: 'view-closed' | 'process-replacement' | 'cleanup' }): Promise<void>
  setModel(panelId: string, model: never): Promise<void>
  setThinkingLevel(panelId: string, level: never): Promise<void>
  compact(panelId: string, customInstructions?: string): Promise<unknown>
  setAutoCompaction(panelId: string, enabled: boolean): Promise<void>
  abortRetry(panelId: string): Promise<void>
  getState(panelId: string): Promise<unknown>
  getSessionStats(panelId: string): Promise<unknown>
  getCommands(panelId: string, passive?: boolean): Promise<unknown>
  getForkMessages(panelId: string, passive?: boolean): Promise<unknown>
  fork(panelId: string, entryId: string): Promise<unknown>
  /** Remove the chat's history after an entry; asked by `receiver`, which shows the chat. */
  truncateHistory(panelId: string, entryId: string, revision: string, receiver: ChatReceiver): Promise<unknown>
  /** The chat moved to another panel on the screen `receiver`. */
  setHostPanel(panelId: string, physicalPanelId: string, receiver: ChatReceiver): Promise<boolean>
  listModels(panelId?: string): Promise<unknown>
  uiResponse(panelId: string, response: CodingExtensionUIResponse, answeredBy?: string): void
}

/** The questions the agent asks: the app's interrupt store. */
export interface ServedQuestions {
  listAllPending(): Interrupt[]
  get(id: string): Interrupt | undefined
  resolve(id: string, resolution: InterruptResolution, detail?: { answer?: Interrupt['answer']; answeredBy?: string }): unknown
  subscribe(callback: (record: Interrupt) => void): () => void
}

/** The server's model servers (customModels.ts, remoteModels.ts). */
export interface ServedModels {
  list(): Promise<CustomOpenAIProvider[]>
  save(cfg: CustomOpenAIProvider): Promise<void>
  remove(providerId: string): Promise<void>
  /** Look an address up from this computer: what the server reaches. */
  lookup(baseUrl: string, apiKey?: string): Promise<unknown>
}

/** The server's sign-ins (authManager.ts). */
export interface ServedSignIns {
  status(): Promise<AuthProviderStatus[]>
  /** Whether the server's sign-in for a provider works now (a joined chat's composer, REQ-012). */
  verify?(providerId: string): Promise<ProviderVerification>
  /** Sign the server in; the sign-in page is never opened here (the screen opens it). */
  startOAuth(providerId: string, receiver: ChatReceiver): Promise<void>
  answerPrompt(promptId: string, value: string | null): void
  cancelOAuth(providerId: string): void
  /** Store a key the person chose to copy from the screen's computer (REQ-012 AC4). */
  saveApiKey(providerId: string, key: string): Promise<void>
  /** Check a key typed at a screen as Connections does, and store it here only
   *  when it passes (or the person saves it anyway) (REQ-012 AC7). */
  saveCheckedApiKey?(providerId: string, key: string, skipCheck: boolean): Promise<KeySaveResult>
}

/** The server's coding-agent runs (workspaceModel/codingAgentRuns.ts), in this app's workspace ids. */
export interface ServedCodingAgents {
  /** The runs of a workspace now. */
  runs(workspaceId: string): Promise<Array<{ run: CodingAgentRun; status?: CodingAgentRunStatus }>>
  /** Told of every run's change until the returned stop. */
  subscribe(listener: (workspaceId: string, run: CodingAgentRun, status?: CodingAgentRunStatus) => void): () => void
  /** A window's own coding-agent call (a run card's choice, or a `cate.codingAgent.*` method). */
  call(workspaceId: string, ownerPanelId: string, name: string, args: Record<string, unknown>): Promise<unknown>
}

export interface ServedDeps {
  capture?: typeof servedCapture
  loadChatReads?(root: string, id: string): Promise<unknown>
  diagnostics?(root: string, recheck: boolean): Promise<unknown>
  loadTimeline?(root: string, id: string): Promise<unknown>
  onTimelineChanged?(listener: (root: string, id: string) => void): () => void
  chats: ServedChatDriver
  codingAgents?: ServedCodingAgents
  /** The workspace here for a joined folder (opened by the join). */
  workspaceFor(folder: string): Promise<{ id: string; rootPath: string }>
  questions?: () => ServedQuestions
  toolContainsCredential?: (toolId: string, edit: Record<string, unknown>) => Promise<boolean>
  models?: ServedModels
  signIns?: ServedSignIns
  /** Told when the server's sign-ins change, so the screen's pickers refresh. */
  onSignInsChanged?(listener: () => void): () => void
  /** Told when the server's model servers change (a save from any screen or its own
   *  Settings), so the screen's chats ask for their model list again (REQ-006 AC4). */
  onModelsChanged?(listener: () => void): () => void
  log?: { warn(message: string, ...args: unknown[]): void }
  /** A screen started or wrote to a chat in `rootPath`: this app's windows read the chat list again. */
  chatsChanged?(rootPath: string): void
  /** Told whenever a folder's chat list is saved here, by any path (its windows, a screen,
   *  the agent, a worker; a move, a rename, a close, a model change), with the folder's
   *  root; each screen of that folder gets `SERVE_CHATS_EVENT` (REQ-001 AC6). */
  onChatsChanged?(listener: (rootPath: string) => void): () => void
  /** Told when a chat's session starts running in `rootPath` here (`codingManager.subscribeChatStarts`).
   *  Each screen of that folder gets `SERVE_CHATS_EVENT` too, so a panel that asked whether the
   *  chat runs before it started asks again and attaches (Always-On Server Fixes REQ-001 AC1). */
  onChatStarted?(listener: (rootPath: string) => void): () => void
  /** A screen wrote `rootPath`'s chat list through the back end, past this app's store:
   *  this app's windows read it again and `onChatsChanged` is told (REQ-001 AC6). */
  chatListWritten?(rootPath: string): void
  /** E2E only: the trial harness's handler, if one is installed (none in a real app). */
  trial?(): ServeTrialHandler | undefined
  /** The server app's layout model (REQ-019); none: no `layout` service. */
  layout?: LayoutModel
  /** A screen shows `rootPath`: the model holds its layout live from now on. */
  /** Hold the folder's layout live; on the first hold, the snapshot that took it. */
  holdLayoutLive?(rootPath: string): Promise<LayoutSnapshot> | undefined | void
  /** A window of the server app shows `rootPath` now (none: a screen gives the model its first layout). */
  windowShowsFolder?(rootPath: string): boolean
  /** Who is in control of each workspace (REQ-020, REQ-021); none: every screen changes it. */
  control?: WorkspaceControl
  /** The workspace's browser pages, run here and shown on screens as pictures
   *  (REQ-023, REQ-024); none: no `browser` service. */
  browsers?: ServedBrowsers
  /** The server's app settings (REQ-026); none: no `settings` service. */
  settings?: ServedSettings
  /** "Do you trust this folder", answered once, here (REQ-026 AC5): this app's own
   *  trusted list, keyed as its own window keys it (the folder's path here). None:
   *  no `trust` service. */
  trust?: ServedTrust
  /** The server's saved layouts, one list for every screen (REQ-022 AC1, Parked 27 A);
   *  none: no `savedLayouts` service. */
  savedLayouts?: ServedSavedLayouts
  /** The person's name and colour, the server's (Q-23); none: no `identity` service. */
  identity?: ServedIdentity
  /** The Extensions and External tools lists, read only (Parked 30 B); none: no `lists` service. */
  lists?: ServedLists
  /** The agent overview of the screen's workspace, read only (REQ-006; GAP-055); none: no `overview` service. */
  overview?: ServedOverview
  /** The server's own extensions, served and run here for a screen's panels (REQ-030); none: no `extensions` service. */
  extensions?: ServedExtensions
  /** The web search keys: status, set and clear, never a key back (Q-3); none: no `keys` service. */
  keys?: ServedKeys
  /** The server's Spawn workers (REQ-026 AC5): a screen's dialog starts the server's workers; none: no `spawn` service. */
  spawn?: ServedSpawn
  /** The workspace's boards, kept here (Remote Works Like Local REQ-001); none: no `boards` service. */
  boards?: ServedBoards
  /** The workspace's maps, kept here (Remote Works Like Local REQ-002); none: no `maps` service. */
  maps?: ServedMaps
  /** The workspace's artifacts, kept here (Remote Works Like Local REQ-003); none: no `artifacts` service. */
  artifacts?: ServedArtifacts
  /** What a screen's search needs of this app's registries (Remote Works Like Local REQ-004); none: no `search` service. */
  search?: ServedSearch
  /** The workspace's voice log, kept here (Remote Works Like Local REQ-005); none: no `voiceLog` service. */
  voiceLog?: ServedVoiceLog
  /** The canvas wallpaper images, kept here (Remote Works Like Local REQ-037); none: no `wallpapers` service. */
  wallpapers?: ServedWallpapers
  /** The browser's saved website sign-ins, kept here (REQ-038); none: no `browserSignIns` service. */
  browserSignIns?: ServedBrowserSignIns
  /** The file access given to the agent, kept here (REQ-040); none: no `grants` service. */
  grants?: ServedGrants
  /** The workspace's worktree list, sent to the screen (REQ-007 AC2, GAP-039); none: not sent. */
  worktrees?: ServedWorktrees
  /** The workspace's running terminals: each placed in a panel of the screen's
   *  folder is told to it, so a panel there with none (a screen that rejoined
   *  before the server restored it) follows it (Always-On Server Fixes REQ-022);
   *  none: not told. */
  terminals?: { onPlaced(listener: (id: string, place: { folder: string; panelId: string }) => void): () => void }
}

/** The server app's trusted folders, for the `trust` service. */
export interface ServedTrust {
  isTrusted(rootPath: string): boolean
  /** The person trusted the folder from a screen: saved here, as from this app's own window. */
  trust(rootPath: string): void | Promise<void>
}

/** How long a screen not in control waits for a chat it shows to start elsewhere. */
const CHAT_START_WAIT_MS = 2_000
const CHAT_START_POLL_MS = 100

/** The chats a screen may ask for by name: those of its own workspace. */
const PANEL_METHODS = new Set([
  'prompt', 'steer', 'stop', 'dispose', 'setModel', 'setThinkingLevel', 'compact', 'setAutoCompaction',
  'abortRetry', 'getState', 'getSessionStats', 'getCommands', 'getForkMessages', 'fork', 'listModels', 'uiResponse',
  'truncateHistory', 'setHostPanel',
])

/** Questions a screen can answer: the ones a chat asked (others are answered at the server). */
const SCREEN_ANSWERABLE = new Set<Interrupt['source']>(['ask_user', 'extension-dialog'])

class ServeRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function failed(error: unknown): ServeAnswer {
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  const messageRef = refOf(error)
  return { ok: false, error: { message, ...(typeof code === 'string' ? { code } : {}), ...(messageRef ? { messageRef } : {}) } }
}


export function createScreenServices(screen: JoinedScreen & { requestedFolder?: string }, deps: ServedDeps): ScreenServices {
  const listeners = new Set<(event: ServeEvent) => void>()
  let released = false
  const screenFolder = screen.requestedFolder ?? screen.folder
  const emit = (event: ServeEvent) => {
    if (released) return
    for (const listener of listeners) {
      try { listener(event) } catch (error) { deps.log?.warn('[join] a screen event failed: %O', error) }
    }
  }

  /** The screen as a chat's receiver: gets the chat's events as a window does,
   *  and is gone (not a window) when the screen leaves. */
  const receiver: ChatReceiver = {
    // Negative, so it never matches a window of this app.
    id: -screen.slot,
    screen: true,
    isDestroyed: () => released,
    send: (channel: string, ...args: unknown[]) => emit({ channel, args }),
  }

  let workspace: Promise<{ id: string; rootPath: string }> | null = null
  const here = () => (workspace ??= deps.workspaceFor(screen.folder).catch(error => { workspace = null; throw error }))

  // Control (REQ-020): joining takes it (rule 1); leaving hands it on (rule 3, in release).
  const control = deps.control
  control?.joined(screen.folder, screen.screenId, screen.name)
  /** Whether this screen's changes go through now (rule 4). */
  const mayChange = () => !control || control.allows(screen.folder, screen.screenId)
  const refuseUnlessInControl = () => {
    if (!mayChange()) throw new ServeRefusal('not-in-control', englishT('main:serve.notInControl'))
  }
  // Browser panels: run here, this screen gets pictures and sends input (REQ-023, REQ-024).
  const browsers = deps.browsers?.forScreen({ screenId: screen.screenId, folder: screen.folder }, emit, mayChange) ?? null
  // The server's settings: any screen may change its S settings, in control or not (Q-28).
  const settings = deps.settings ? createSettingsService(deps.settings) : null
  let unsubscribeSettings: (() => void) | null = null
  let unsubscribeCapture: (() => void) | undefined
  const watchSettings = () => {
    if (unsubscribeSettings || !settings) return
    unsubscribeSettings = settings.subscribe(() => emit({ channel: SERVE_SETTINGS_EVENT, args: [] }))
  }

  // The server's saved layouts: one list, any screen may change it (REQ-022 AC1).
  const savedLayouts = deps.savedLayouts ? createSavedLayoutsService(deps.savedLayouts) : null
  let unsubscribeSavedLayouts: (() => void) | null = null
  const watchSavedLayouts = () => {
    if (unsubscribeSavedLayouts || !savedLayouts) return
    unsubscribeSavedLayouts = savedLayouts.subscribe(() => emit({ channel: SERVE_SAVED_LAYOUTS_EVENT, args: [] }))
  }

  // The person's name and colour: the server's, any screen may change them (Q-23).
  const identity = deps.identity ? createIdentityService(deps.identity) : null
  const lists = deps.lists ? createListsService(deps.lists) : null
  const overview = deps.overview ? createOverviewService({ overview: deps.overview, here }) : null
  let unsubscribeOverview: (() => void) | null = null
  const watchOverview = () => {
    if (unsubscribeOverview || !overview) return
    unsubscribeOverview = overview.subscribe(snapshot => emit({ channel: SERVE_OVERVIEW_EVENT, args: [snapshot] }))
  }
  // The server's extensions: its install, its proxy, its programs; this screen's panels hold them (REQ-030).
  const extensions = deps.extensions
    ? createExtensionsService({ screenId: screen.screenId, here, mayChange, emit, extensions: deps.extensions, ...(deps.log ? { log: deps.log } : {}) })
    : null
  // Boards, maps and artifacts: done here, with this app's stores, locks and history (Remote Works Like Local INV-04).
  const boards = deps.boards ? createBoardsService({ boards: deps.boards, here, mayChange, screenFolder }) : null
  const maps = deps.maps ? createMapsService({ maps: deps.maps, here, mayChange, screenFolder }) : null
  const artifacts = deps.artifacts ? createArtifactsService({ artifacts: deps.artifacts, here, mayChange, screenFolder }) : null
  const search = deps.search ? createSearchService({ search: deps.search, here }) : null
  const voiceLog = deps.voiceLog ? createVoiceLogService({ voiceLog: deps.voiceLog, here }) : null
  // Settings items that are the server's (REQ-037, REQ-038, REQ-040): a change that acts on the
  // workspace or the agent comes from the screen in control only.
  const wallpapers = deps.wallpapers ? createWallpapersService({ wallpapers: deps.wallpapers, mayChange }) : null
  const browserSignIns = deps.browserSignIns ? createBrowserSignInsService({
    signIns: deps.browserSignIns,
    mayChange,
    page(panelId) {
      const page = deps.browsers?.pageOf(screen.folder, panelId)
      return page && !page.closed && typeof page.contentsId === 'number' ? { contentsId: page.contentsId, url: page.state().url } : null
    },
  }) : null
  const grants = deps.grants ? createGrantsService({ grants: deps.grants, here, mayChange }) : null
  const itemWatches: Array<() => void> = []
  let watchingItems = false
  const watchItems = () => {
    if (watchingItems) return
    watchingItems = true
    if (boards) itemWatches.push(boards.subscribe(state => emit({ channel: SERVE_BOARDS_EVENT, args: [state] })))
    if (maps) itemWatches.push(maps.subscribe(state => emit({ channel: SERVE_MAPS_EVENT, args: [state] })))
    if (artifacts) itemWatches.push(artifacts.subscribe(change => emit({ channel: SERVE_ARTIFACTS_EVENT, args: [change] })))
  }
  // The web search keys: the server's, any screen may set or clear one (Q-3, Q-28).
  const keys = deps.keys ? createKeysService(deps.keys) : null
  // The Spawn workers dialog: the server's roles and models, its workers, from the screen in control (REQ-026 AC5).
  const spawn = deps.spawn ? createScreenSpawnService({ spawn: deps.spawn, here, mayChange }) : null
  let unsubscribeKeys: (() => void) | null = null
  const watchKeys = () => {
    if (unsubscribeKeys || !keys) return
    unsubscribeKeys = keys.subscribe(() => emit({ channel: AUTH_CHANGED, args: [] }))
  }
  let unsubscribeIdentity: (() => void) | null = null
  const watchIdentity = () => {
    if (unsubscribeIdentity || !identity) return
    unsubscribeIdentity = identity.subscribe(() => emit({ channel: SERVE_IDENTITY_EVENT, args: [] }))
  }

  /** Only the screen's own folder: a screen names no path, so it can't trust another (REQ-026 AC5). */
  async function trustService(trust: ServedTrust, method: string): Promise<boolean> {
    const { rootPath } = await here()
    if (method === 'get') return trust.isTrusted(rootPath)
    if (method === 'trust') { await trust.trust(rootPath); return true }
    throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `trust.${method}` }))
  }

  async function ownChat(panelId: unknown): Promise<string> {
    if (typeof panelId !== 'string' || !panelId) throw new ServeRefusal('bad-args', englishT('agent:codingRequests.conversationUnavailable'))
    const { id } = await here()
    const caller = deps.chats.callerForPanel(panelId)
    if (caller && caller.workspaceId !== id) throw new ServeRefusal('not-found', englishT('agent:codingRequests.conversationUnavailable'))
    return panelId
  }

  /** The chat of `panelId` runs here now, or within about 2 s (started by the screen in control). */
  async function chatRunsSoon(panelId: unknown): Promise<boolean> {
    if (typeof panelId !== 'string' || !panelId) return false
    for (let waited = 0; ; waited += CHAT_START_POLL_MS) {
      if (deps.chats.callerForPanel(panelId)) return true
      if (waited >= CHAT_START_WAIT_MS) return false
      await new Promise(resolve => setTimeout(resolve, CHAT_START_POLL_MS))
    }
  }

  async function chat(method: string, args: unknown[]): Promise<unknown> {
    if (method === 'diagnostics') return deps.diagnostics?.((await here()).rootPath, args[0] === true && mayChange())
    if (method === 'reads' && typeof args[0] === 'string') return deps.loadChatReads?.((await here()).rootPath, args[0]) ?? []
    if (method === 'timeline' && typeof args[0] === 'string') return deps.loadTimeline?.((await here()).rootPath,args[0])
    if (method === 'create') {
      const given = (args[0] ?? {}) as WorkerCodingCreateOptions & { serverLabel?: unknown }
      // A screen not in control starts no new chat (REQ-020 AC2); it still shows the
      // chats that run (one just started elsewhere may reach this screen first).
      if (!mayChange() && !given.sessionFile && !await chatRunsSoon(given.panelId)) {
        return { ok: false, error: englishT('main:serve.notInControl'), code: 'not-in-control' }
      }
      const ws = await here()
      const callerActorId = typeof given.callerActorId === 'string' && !given.callerActorId.startsWith('human:') ? given.callerActorId : undefined
      const options: WorkerCodingCreateOptions = {
        ...given,
        workspaceId: ws.id,
        cwd: hereFrom(screenFolder, ws.rootPath, given.cwd) ?? ws.rootPath,
        workspaceRoot: ws.rootPath,
        ...(given.sessionFile ? { sessionFile: hereFrom(screenFolder, ws.rootPath, given.sessionFile) } : {}),
        callerActorId,
        ...(typeof given.serverLabel === 'string' && given.serverLabel ? { serverLabel: given.serverLabel } : { serverLabel: undefined }),
        // What only a worker started here may carry.
        systemPrompt: undefined,
        allowedTools: undefined,
        actorMetadata: undefined,
        askerSaved: undefined,
      }
      try {
        await deps.chats.create(options, receiver)
        // The screen saved the chat in the folder's chat list; this app's windows list it too (REQ-006 AC4).
        deps.chatsChanged?.(ws.rootPath)
        return { ok: true }
      } catch (error) {
        const answer = failed(error)
        return answer.ok ? { ok: true } : { ok: false, error: answer.error.message, ...(answer.error.code ? { code: answer.error.code } : {}), ...(answer.error.messageRef ? { messageRef: answer.error.messageRef } : {}) }
      }
    }
    if (method === 'quickAct' || method === 'quickContinue' || method === 'quickOpenNew' || method === 'quickList' || method === 'quickOpen' || method === 'quickClose' || method === 'quickBusy') {
      refuseUnlessInControl()
      const ws = await here()
      const { servedQuickChat } = await import('../../agent/main/attachedChats')
      return servedQuickChat(deps.chats, ws.id, ws.rootPath, method, String(args[0]), args[1])
    }
    if (method === 'archive' || method === 'restore') {
      refuseUnlessInControl()
      const ws = await here()
      const { changeChatArchive } = await import('../chatArchive')
      return changeChatArchive(deps.chats, ws.id, ws.rootPath, String(args[0]), method, args[1] === true)
    }
    if (!PANEL_METHODS.has(method)) throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    if (method === 'listModels' && args[0] === undefined) return deps.chats.listModels()
    const panelId = await ownChat(args[0])
    const rest = args.slice(1)
    switch (method) {
      case 'prompt': {
        refuseUnlessInControl()
        const text = String(rest[0] ?? '')
        const images = rest[1] as never[] | undefined
        deps.chats.recordPersonMessage?.(panelId, 'prompt', text, images)
        await deps.chats.prompt(panelId, text, images)
        deps.chatsChanged?.((await here()).rootPath)
        return null
      }
      case 'steer': {
        refuseUnlessInControl()
        const text = String(rest[0] ?? '')
        const images = rest[1] as never[] | undefined
        deps.chats.recordPersonMessage?.(panelId, 'steer', text, images)
        return deps.chats.steer(panelId, text, images, rest[2] as string | undefined)
      }
      case 'stop':
        deps.chats.recordPersonAbort?.(panelId)
        return rest[0] === 'close' ? deps.chats.stop(panelId, 'close') : deps.chats.stop(panelId)
      case 'dispose': {
        const given = (rest[0] ?? {}) as { stopCodingAgents?: unknown; cause?: unknown }
        const cause = given.cause === 'process-replacement' || given.cause === 'cleanup' || given.cause === 'view-closed' ? given.cause : undefined
        return deps.chats.dispose(panelId, { stopCodingAgents: given.stopCodingAgents === true, ...(cause ? { cause } : {}) })
      }
      case 'setModel': return deps.chats.setModel(panelId, rest[0] as never)
      case 'setThinkingLevel': return deps.chats.setThinkingLevel(panelId, rest[0] as never)
      case 'compact': return deps.chats.compact(panelId, typeof rest[0] === 'string' ? rest[0] : undefined)
      case 'setAutoCompaction': return deps.chats.setAutoCompaction(panelId, rest[0] === true)
      case 'abortRetry': return deps.chats.abortRetry(panelId)
      case 'getState': return deps.chats.getState(panelId)
      case 'getSessionStats': return deps.chats.getSessionStats(panelId)
      case 'getCommands': return deps.chats.getCommands(panelId, rest[0] === true)
      case 'getForkMessages': return deps.chats.getForkMessages(panelId, rest[0] === true)
      case 'fork': return deps.chats.fork(panelId, String(rest[0] ?? ''))
      case 'truncateHistory': return deps.chats.truncateHistory(panelId, String(rest[0] ?? ''), String(rest[1] ?? ''), receiver)
      case 'setHostPanel': return typeof rest[0] === 'string' && rest[0] ? deps.chats.setHostPanel(panelId, rest[0], receiver) : false
      case 'listModels': return deps.chats.listModels(panelId)
      case 'uiResponse': {
        deps.chats.uiResponse(panelId, rest[0] as CodingExtensionUIResponse, `screen:${screen.screenId}`)
        return null
      }
    }
    return null
  }

  async function waitingHere(): Promise<Interrupt[]> {
    const store = deps.questions?.()
    if (!store) return []
    const { id } = await here()
    return store.listAllPending().filter(record => record.workspaceId === id)
  }

  async function questions(method: string, args: unknown[]): Promise<unknown> {
    if (method === 'list') return waitingHere()
    if (method !== 'respond') throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    const store = deps.questions?.()
    const response = (args[0] ?? {}) as { id?: unknown; resolution?: unknown; answer?: unknown }
    const record = store && typeof response.id === 'string' ? store.get(response.id) : undefined
    const { id } = await here()
    if (!store || !record || record.state !== 'pending' || record.workspaceId !== id) {
      throw new ServeRefusal('not-pending', englishT('context:interrupts.errors.notPending'))
    }
    const resolution = response.resolution
    const approval = record.source === 'external-tool' && 'toolApproval' in record.payload ? record.payload.toolApproval : undefined
    if ((!approval && !SCREEN_ANSWERABLE.has(record.source)) || (resolution !== 'accept' && resolution !== 'decline' && resolution !== 'cancel')
      || !record.affordances[resolution]) {
      throw new ServeRefusal('unavailable', englishT('context:interrupts.errors.unavailable'))
    }
    let answer = response.answer as Interrupt['answer']
    if (approval) {
      if (resolution !== 'accept') {
        if (answer !== undefined) throw new ServeRefusal('invalid-input', englishT('context:interruptRequests.answerRequiresAccept'))
      } else {
        const choice = answer?.toolApproval
        validateToolApproval(approval, choice)
        for (const edit of [choice.args, ...(choice.items?.map(item => item.args) ?? [])]) {
          if (edit && await deps.toolContainsCredential?.(approval.toolId, edit)) {
            throw new ServeRefusal('invalid-input', englishT('externalTools:agent.invalidArgs'))
          }
        }
        const current = store.get(record.id)
        if (!current || current.state !== 'pending' || !('toolApproval' in current.payload)) {
          throw new ServeRefusal('not-pending', englishT('context:interrupts.errors.notPending'))
        }
        validateToolApproval(current.payload.toolApproval, choice)
        answer = { toolApproval: choice }
      }
    }
    store.resolve(record.id, resolution, { answer, answeredBy: `screen:${screen.screenId}` })
    return null
  }

  async function models(method: string, args: unknown[]): Promise<unknown> {
    const served = deps.models
    if (!served) throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    switch (method) {
      // Keys stay on the server: the screen sees each model server without its key.
      case 'list': return (await served.list()).map(provider => ({ ...provider, apiKey: '' }))
      case 'lookup': {
        const request = (args[0] ?? {}) as { baseUrl?: unknown; apiKey?: unknown; providerId?: unknown; explicit?: unknown }
        const baseUrl = request.baseUrl
        if (typeof baseUrl !== 'string') throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
        // No key typed: the server's saved key goes to its saved address, and to an edited address
        // only on the person's own act, never to one still being typed (Voice Models Decision 9, GAP-035).
        const saved = typeof request.providerId === 'string' && !request.apiKey
          ? (await served.list()).find(provider => provider.id === request.providerId && (request.explicit === true || sameOpenAIAddress(provider.baseUrl, baseUrl)))
          : undefined
        return served.lookup(baseUrl, (typeof request.apiKey === 'string' && request.apiKey) || saved?.apiKey)
      }
      case 'save': {
        const cfg = args[0] as CustomOpenAIProvider
        const previous = (await served.list()).find(provider => provider.id === cfg?.id)
        await served.save({ ...cfg, apiKey: cfg?.apiKey || previous?.apiKey || '' })
        return null
      }
      case 'remove': return served.remove(String(args[0] ?? ''))
    }
    throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
  }

  async function auth(method: string, args: unknown[]): Promise<unknown> {
    const served = deps.signIns
    if (!served) throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    switch (method) {
      case 'status': return served.status()
      case 'verify': {
        if (!served.verify) break
        return served.verify(String(args[0] ?? ''))
      }
      case 'startOAuth': return served.startOAuth(String(args[0] ?? ''), receiver)
      case 'answerPrompt': return served.answerPrompt(String(args[0] ?? ''), typeof args[1] === 'string' ? args[1] : null)
      case 'cancelOAuth': return served.cancelOAuth(String(args[0] ?? ''))
      case 'saveApiKey': {
        const [providerId, key] = args
        if (typeof providerId !== 'string' || typeof key !== 'string' || !key) throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
        return served.saveApiKey(providerId, key)
      }
      case 'saveCheckedApiKey': {
        const [providerId, key, skipCheck] = args
        if (!served.saveCheckedApiKey || typeof providerId !== 'string' || typeof key !== 'string' || !key) throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
        return served.saveCheckedApiKey(providerId, key, skipCheck === true)
      }
    }
    throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
  }

  async function codingAgent(method: string, args: unknown[]): Promise<unknown> {
    const served = deps.codingAgents
    if (!served || method !== 'call') throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    const [ownerPanelId, name, given] = args
    if (typeof ownerPanelId !== 'string' || typeof name !== 'string') throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
    const { id } = await here()
    return served.call(id, ownerPanelId, name, given && typeof given === 'object' ? given as Record<string, unknown> : {})
  }

  async function layout(method: string, args: unknown[]): Promise<unknown> {
    const model = deps.layout
    if (!model || (method !== 'snapshot' && method !== 'apply')) throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    const { rootPath } = await here()
    const held = deps.holdLayoutLive?.(rootPath)
    if (method === 'snapshot') {
      // This ask made the folder live: a repair that first hold made is this ask's (REQ-016).
      const first = held ? await held.catch(() => null) : null
      const taken = await model.snapshot(rootPath)
      const snap = first?.repaired && !taken.repaired ? { ...taken, repaired: true as const } : taken
      // Nothing saved and no window here shows the folder (a server with no
      // window, or one showing another folder): nobody else will give the model
      // a layout, so this screen does (REQ-019).
      if (!snap.layout && !deps.windowShowsFolder?.(rootPath)) return { ...snap, seedHere: true }
      return snap
    }
    const [intents, viewId, onlyIfEmpty, by, baseSeq] = args
    if (baseSeq != null && (typeof baseSeq !== 'number' || !Number.isSafeInteger(baseSeq))) return null
    if (!Array.isArray(intents) || !intents.every(isLayoutIntent) || typeof viewId !== 'string') throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
    // A screen's first layout (nothing saved yet) is taken only if empty; any other change only from
    // the screen in control, or once as the handover of a screen whose control another just took.
    if (onlyIfEmpty !== true && !(by === 'handover' && control?.handOver(screen.folder, screen.screenId))) refuseUnlessInControl()
    return model.apply(rootPath, intents, `screen:${screen.screenId}:${viewId}`, { onlyIfEmpty: onlyIfEmpty === true, baseSeq: typeof baseSeq === 'number' ? baseSeq : undefined })
  }

  /** Control of this screen's workspace: what it shows, Take control (REQ-020),
   *  and `away`: the screen's window on it closed, its app still running (REQ-021).
   *  `unsaved`: one of the screen's windows has unsaved edits in exactly these editor
   *  panels; `unsavedElsewhere`: the other screens with unsaved edits in these
   *  (Always-On Server Fixes REQ-017, GAP-039). */
  async function controlService(method: string, args: unknown[] = []): Promise<unknown> {
    const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null)
    if (control && method === 'unsaved') {
      const [reporter, panelIds] = args
      const given = ids(panelIds)
      if (typeof reporter !== 'string' || !given) throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
      control.reportUnsaved(screen.folder, screen.screenId, reporter, given)
      return null
    }
    if (control && method === 'unsavedElsewhere') {
      const given = ids(args[0])
      if (!given) throw new ServeRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method }))
      return control.unsavedElsewhere(screen.folder, given, screen.screenId)
    }
    if (!control || (method !== 'get' && method !== 'take' && method !== 'away')) throw new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    if (method === 'take') control.take(screen.folder, screen.screenId)
    if (method === 'away') control.away(screen.folder, screen.screenId)
    return control.view(screen.folder, screen.screenId)
  }
  let unsubscribeControl: (() => void) | null = null
  const watchControl = () => {
    if (unsubscribeControl || !control) return
    const own = folderKey(screen.folder)
    unsubscribeControl = control.subscribe(folder => {
      if (folderKey(folder) === own) emit({ channel: CONTROL_CHANGED, args: [control.view(screen.folder, screen.screenId)] })
    })
  }

  // The screen sees every change of its workspace's layout, its own included (numbered).
  let unsubscribeLayout: (() => void) | null = null
  const watchLayout = () => {
    if (unsubscribeLayout || !deps.layout) return
    const model = deps.layout
    let folder: string | null = null
    void here().then(({ rootPath }) => { folder = folderKey(rootPath); deps.holdLayoutLive?.(rootPath) }).catch(() => {})
    unsubscribeLayout = model.subscribe(change => {
      if (folder && folderKey(change.folder) === folder) emit({ channel: LIVE_LAYOUT_CHANGED, args: [{ seq: change.seq, intents: change.intents, origin: change.origin }] })
    })
  }

  // The screen shows a copy of each coding-agent run of its workspace, as a window does.
  let unsubscribeRuns: (() => void) | null = null
  const watchRuns = () => {
    if (unsubscribeRuns || !deps.codingAgents) return
    unsubscribeRuns = deps.codingAgents.subscribe((workspaceId, run, status) => {
      void here().then(({ id }) => { if (id === workspaceId) emit({ channel: CODING_AGENT_RUN_CHANGED, args: [run, status] }) })
        .catch(error => deps.log?.warn('[join] could not send a coding agent\'s run to a screen: %O', error))
    })
  }

  // The screen keeps the workspace's worktree list, the server's ids (a run card finds its run's worktree by it).
  let unsubscribeWorktrees: (() => void) | null = null
  const watchWorktrees = (onEvent: (event: ServeEvent) => void) => {
    const worktrees = deps.worktrees
    if (!worktrees) return
    if (!unsubscribeWorktrees) {
      unsubscribeWorktrees = followServedWorktrees(here().then(({ rootPath }) => rootPath), worktrees,
        list => emit({ channel: SERVE_WORKTREES_EVENT, args: [list] }), deps.log)
      return
    }
    // A later subscriber gets the list now too.
    void here().then(({ rootPath }) => worktrees.list(rootPath)).then(list => {
      if (listeners.has(onEvent)) onEvent({ channel: SERVE_WORKTREES_EVENT, args: [servedWorktreeList(list)] })
    }).catch(error => deps.log?.warn('[join] could not send the worktrees to a screen: %O', error))
  }

  // A terminal placed in a panel of the screen's folder, by any path (the server
  // window restoring its session, the agent, a screen): the screen is told.
  let unsubscribeTerminals: (() => void) | null = null
  const watchTerminals = () => {
    if (unsubscribeTerminals || !deps.terminals) return
    const own = folderKey(screen.folder)
    unsubscribeTerminals = deps.terminals.onPlaced((_id, place) => {
      if (folderKey(place.folder) === own) emit({ channel: SERVE_TERMINAL_PLACED_EVENT, args: [place.panelId] })
    })
  }

  // The screen sees the questions of its workspace as they change.
  let unsubscribeQuestions: (() => void) | null = null
  const unsubscribeSignIns = deps.onSignInsChanged?.(() => emit({ channel: AUTH_CHANGED, args: [] })) ?? null
  const unsubscribeModels = deps.onModelsChanged?.(() => emit({ channel: AUTH_CHANGED, args: [] })) ?? null
  // Every change of this screen's folder's chat list, however it was made (REQ-001 AC6).
  const tellChats = (rootPath: string) => {
    void here().then(mine => { if (folderKey(mine.rootPath) === folderKey(rootPath)) emit({ channel: SERVE_CHATS_EVENT, args: [] }) })
      .catch(error => deps.log?.warn('[join] could not tell a screen its chat list changed: %O', error))
  }
  const unsubscribeTimeline = deps.onTimelineChanged?.((root,id) => {
    void here().then(mine => {
      if (folderKey(root) === folderKey(mine.rootPath)) emit({ channel:PROJECT_TIMELINE_CHANGED, args:[id] })
    }).catch(() => {})
  })
  const unsubscribeChats = deps.onChatsChanged?.(tellChats) ?? null
  // A chat that starts running after the screen saw it listed (REQ-001 AC1).
  const unsubscribeStarts = deps.onChatStarted?.(tellChats) ?? null
  const watchQuestions = () => {
    if (unsubscribeQuestions || !deps.questions) return
    const store = deps.questions()
    unsubscribeQuestions = store.subscribe(() => {
      void waitingHere().then(list => emit({ channel: SERVE_QUESTIONS_EVENT, args: [list] }))
        .catch(error => deps.log?.warn('[join] could not list the questions for a screen: %O', error))
    })
  }

  return {
    ...(deps.layout ? { layout: true } : {}),
    ...(deps.settings ? { settings: true } : {}),
    ...(deps.capture ? { capture: true } : {}),
    ...(deps.trust ? { trust: true } : {}),
    ...(deps.savedLayouts ? { savedLayouts: true } : {}),
    ...(deps.identity ? { identity: true } : {}),
    ...(deps.lists ? { lists: true } : {}),
    ...(deps.overview ? { overview: true } : {}),
    ...(deps.overview?.skills && serveFeatureAdvertised(SERVE_OVERVIEW_SKILLS_FEATURE) ? { overviewSkills: true } : {}),
    ...(deps.wallpapers && serveFeatureAdvertised(SERVE_WALLPAPERS_FEATURE) ? { wallpapers: true } : {}),
    ...(deps.browserSignIns && serveFeatureAdvertised(SERVE_BROWSER_SIGN_INS_FEATURE) ? { browserSignIns: true } : {}),
    ...(deps.grants && serveFeatureAdvertised(SERVE_GRANTS_FEATURE) ? { grants: true } : {}),
    ...(deps.extensions && serveExtensionsAdvertised() ? { extensions: true } : {}),
    ...(extensions?.servesApprovals() && serveExtensionApprovalsAdvertised() ? { extensionApprovals: true } : {}),
    ...(deps.keys ? { keys: true } : {}),
    ...(deps.spawn ? { spawn: true } : {}),
    ...(deps.boards && serveFeatureAdvertised(SERVE_BOARDS_FEATURE) ? { boards: true } : {}),
    ...(deps.maps && serveFeatureAdvertised(SERVE_MAPS_FEATURE) ? { maps: true } : {}),
    ...(deps.artifacts && serveFeatureAdvertised(SERVE_ARTIFACTS_FEATURE) ? { artifacts: true } : {}),
    ...(deps.search && serveFeatureAdvertised(SERVE_SEARCH_FEATURE) ? { search: true } : {}),
    ...(deps.voiceLog && serveFeatureAdvertised(SERVE_VOICE_LOG_FEATURE) ? { voiceLog: true } : {}),
    mayChange,
    ...(deps.chatListWritten ? {
      chatListWritten() {
        void here().then(({ rootPath }) => deps.chatListWritten?.(rootPath))
          .catch(error => deps.log?.warn('[join] could not tell the folder its chat list changed: %O', error))
      },
    } : {}),
    async call(service, method, args) {
      if (released) return failed(new ServeRefusal('gone', englishT('main:serve.joinFailed')))
      try {
        const work = service === 'chat' ? chat(method, args)
          : service === 'questions' ? questions(method, args)
          : service === 'models' ? models(method, args)
          : service === 'auth' ? auth(method, args)
          : service === 'codingAgent' ? codingAgent(method, args)
          : service === 'layout' ? layout(method, args)
          : service === 'control' ? controlService(method, Array.isArray(args) ? args : [])
          : service === 'browser' && browsers ? browsers.call(method, args)
          : service === 'settings' && settings ? settings.call(method, args)
          : service === 'capture' && deps.capture ? here().then(workspace => deps.capture!.call(method, args, workspace.id))
          : service === 'trust' && deps.trust ? trustService(deps.trust, method)
          : service === 'savedLayouts' && savedLayouts ? savedLayouts.call(method, args)
          : service === 'identity' && identity ? identity.call(method, args)
          : service === 'lists' && lists ? lists.call(method, args)
          : service === 'overview' && overview ? overview.call(method, args)
          : service === 'extensions' && extensions ? extensions.call(method, args)
          : service === 'keys' && keys ? keys.call(method, args)
          : service === 'spawn' && spawn ? spawn.call(method, args)
          : service === 'boards' && boards ? boards.call(method, args)
          : service === 'maps' && maps ? maps.call(method, args)
          : service === 'artifacts' && artifacts ? artifacts.call(method, args)
          : service === 'search' && search ? search.call(method, args)
          : service === 'voiceLog' && voiceLog ? voiceLog.call(method, args)
          : service === 'wallpapers' && wallpapers ? wallpapers.call(method, args)
          : service === 'browserSignIns' && browserSignIns ? browserSignIns.call(method, args)
          : service === 'grants' && grants ? grants.call(method, args)
          : service === 'trial' && deps.trial?.() ? deps.trial()!(method, args, emit)
          : Promise.reject(new ServeRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `${service}.${method}` })))
        return { ok: true, value: (await work) ?? null } satisfies ServeAnswer
      } catch (error) {
        return failed(error)
      }
    },
    async subscribe(onEvent) {
      listeners.add(onEvent)
      if (!unsubscribeCapture) unsubscribeCapture = deps.capture?.subscribe(() => emit({ channel: SERVE_CAPTURE_EVENT, args: [] }))
      try { watchQuestions() } catch (error) { deps.log?.warn('[join] could not watch the questions for a screen: %O', error) }
      try { watchLayout() } catch (error) { deps.log?.warn('[join] could not follow the layout for a screen: %O', error) }
      try { watchControl() } catch (error) { deps.log?.warn('[join] could not follow control for a screen: %O', error) }
      try { watchSettings() } catch (error) { deps.log?.warn('[join] could not follow the settings for a screen: %O', error) }
      try { watchKeys() } catch (error) { deps.log?.warn('[join] could not follow the search keys for a screen: %O', error) }
      try { watchIdentity() } catch (error) { deps.log?.warn('[join] could not follow the name and colour for a screen: %O', error) }
      try { watchOverview() } catch (error) { deps.log?.warn('[join] could not follow the agent overview for a screen: %O', error) }
      try { watchSavedLayouts() } catch (error) { deps.log?.warn('[join] could not follow the saved layouts for a screen: %O', error) }
      try { watchWorktrees(onEvent) } catch (error) { deps.log?.warn('[join] could not follow the worktrees for a screen: %O', error) }
      try { watchTerminals() } catch (error) { deps.log?.warn('[join] could not follow the terminals for a screen: %O', error) }
      try { watchItems() } catch (error) { deps.log?.warn('[join] could not follow the boards, maps and artifacts for a screen: %O', error) }
      // Who is in control now (a screen that just joined, or joined again, holds it: rule 1).
      if (control) onEvent({ channel: CONTROL_CHANGED, args: [control.view(screen.folder, screen.screenId)] })
      // What waits for the person now, so a screen that joins later sees it (REQ-006 AC3).
      void waitingHere().then(list => { if (listeners.has(onEvent)) onEvent({ channel: SERVE_QUESTIONS_EVENT, args: [list] }) }).catch(() => {})
      // The coding agents already running (or done) in the workspace: their copies too.
      if (deps.codingAgents) {
        try { watchRuns() } catch (error) { deps.log?.warn('[join] could not follow the coding agents for a screen: %O', error) }
        const runs = deps.codingAgents
        void here().then(({ id }) => runs.runs(id)).then(list => {
          for (const { run, status } of list) if (listeners.has(onEvent)) onEvent({ channel: CODING_AGENT_RUN_CHANGED, args: [run, status] })
        }).catch(error => deps.log?.warn('[join] could not list the coding agents for a screen: %O', error))
      }
      return () => { listeners.delete(onEvent) }
    },
    release() {
      released = true
      listeners.clear()
      unsubscribeQuestions?.()
      unsubscribeQuestions = null
      unsubscribeRuns?.()
      unsubscribeRuns = null
      unsubscribeLayout?.()
      unsubscribeLayout = null
      unsubscribeControl?.()
      unsubscribeControl = null
      unsubscribeCapture?.()
      unsubscribeCapture = undefined
      unsubscribeSettings?.()
      unsubscribeSettings = null
      unsubscribeSavedLayouts?.()
      unsubscribeSavedLayouts = null
      unsubscribeIdentity?.()
      unsubscribeIdentity = null
      unsubscribeOverview?.()
      unsubscribeOverview = null
      unsubscribeWorktrees?.()
      unsubscribeWorktrees = null
      unsubscribeTerminals?.()
      unsubscribeTerminals = null
      for (const stop of itemWatches.splice(0)) stop()
      // Its pictures stop; the pages go on (REQ-023 AC1).
      browsers?.release()
      // Its extension panels go; a program another screen or the window shows runs on (REQ-030 AC5).
      extensions?.release()
      // Rule 3: control passes on when this screen goes.
      control?.left(screen.screenId)
      unsubscribeSignIns?.()
      unsubscribeModels?.()
      unsubscribeTimeline?.()
      unsubscribeChats?.()
      unsubscribeStarts?.()
    },
  }
}

/** True for a chat event channel (tests). */
export function isChatEvent(event: ServeEvent): boolean {
  return event.channel === CODING_EVENT
}
