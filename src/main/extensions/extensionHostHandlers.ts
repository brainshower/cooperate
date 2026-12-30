import { voiceSelection } from '../voice/voiceSelection'
import { agentCommandForwarded } from '../workspaceModel/agentDrawing'
import { toolProposals } from '../externalTools/setupRuntime'
import { toolEvents } from '../externalTools/toolEvents'
import { createAgentTools, dispatchExternalTools } from '../externalTools/agentTools'
import { externalToolHost } from '../externalTools/toolHost'
import { t, type AppKey, englishT } from '../../shared/i18n'
import { agentBrowserTarget } from '../../shared/browserRunsOn'
import { cliText } from '../../shared/i18n/cliText'
import { resolveTabId } from '../../shared/browserTabIds'
import { notePanelLinkClick } from '../ipc/clickedFiles'
import { cooperateLinkTarget } from '../../shared/cooperateLinks'
import { DEFAULT_BROWSER_JAR } from '../../shared/browserPartition'
import { markPanelClose, clearPanelClose } from '../agents/panelCloseAttribution'
import { forgetPanelCloser, noteCallerClose } from '../journal/panelClosers'
import { CATE_PANEL_CLOSE_VALIDATE } from '../../shared/ipc-channels'
import { resolveLocator } from '../runtime/runtimeManager'
import type { WorkspaceSearchOptions } from '../../shared/workspaceSearch'
import { TOOL_MANIFEST, toolForHostMethod } from '../../shared/toolManifest'
import { mergedPeers } from '../interrupts/dedup'
import { pauseStore, pauseBlocksMethod } from '../agents/pauseStore'
import { createResourceRecording } from '../agents/agentResourceRecording'
import { actorCapabilityStore } from '../actorCapabilityStore'
import { teamStore } from '../agents/teamStore'
import { dispatchLockMethod } from '../locks/lockHost'
// =============================================================================
// Extension IPC handlers — both halves of the extension system's main surface:
//
//   1. Extension management (renderer <-> main): list/enable/disable/sideload/
//      proxy-url, registered against the EXTENSION_* channels.
//   2. The cateHost reverse API (webview guest <-> main): CATE_HOST_INVOKE and
//      the subscribe/unsubscribe handlers, plus the forward-reply handler that
//      completes a request forwarded to the owning renderer.
//
// Dispatch policy for cate.* methods:
//   - Handled in main: version, workspace.get, theme.get, ui.notify, storage.*
//   - Forwarded to the owning renderer (they touch renderer state):
//     editor.openFile, canvas.createPanel, panel.setTitle, panel.list,
//     panel.focus
//   - cate.browser.*: forwarded to the OWNER window of the target browser panel
//     (args.panelId), or the active main window when unaddressed.
//   - cate.terminal.*: same owner-window routing for terminal panels;
//     first-party (CLI) callers only, with read and type/press each gated by
//     their box in the permission grid (Global Settings → Terminal agents).
//   - Anything else: { error: 'unsupported', method }
//
// Every invoke validates the extension is enabled before serving, EXCEPT
// first-party (terminal/agent) callers, which are trusted and bypass that gate.
// =============================================================================

import { ipcMain, app, dialog, BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import path from 'path'
import log from '../logger'
import { whileRestoring } from '../windows/windowRestored'
import { pageLoads, timedPageCall } from '../loadTimesLog'
import { loadProgress, pageTally } from './joinedLoadProgress'
import {
  cliPermissionCellByKey,
  cliPermissionDenied,
  cliPermissionForRequest,
  type CliPermissionKey,
} from '../../shared/cliPermissions'
import {
  EXTENSION_LIST,
  EXTENSION_SERVED_VIEWS,
  EXTENSION_PROXY_URL,
  EXTENSION_LOAD_PROGRESS,
  EXTENSION_PANEL_CLOSED,
  EXTENSION_SERVER_RESTART,
  CATE_HOST_INVOKE,
  CATE_HOST_SUBSCRIBE,
  CATE_HOST_UNSUBSCRIBE,
  CATE_HOST_EVENT,
  CATE_HOST_FORWARD,
  CATE_HOST_FORWARD_REPLY,
  CONTROL_NUDGE,
  OFFER_PANEL_ACTION,
  APPLY_PANEL_ACTION,
} from '../../shared/ipc-channels'
import { extensionManager } from './ExtensionManager'
import { getProxyUrlFor, guestOnJoinedRoute, guestOwnsPanel, identityForGuestUrl } from './proxyServer'
import { extensionsPathOf } from '../serve/joinedExtensionsPath'
import { closeJoinedPanel, closeJoinedPanelsOf, consentOnServer, invokeOnServer, joinedPanelName, openJoinedPanel, restartJoinedExtension, servedViewsFor, subscribeOnServer, unsubscribeJoinedGuest } from '../serve/joinedExtensions'
import { ANSWER_HERE_METHODS } from '../serve/extensionsServed'
import { isScreenshotPanelId } from '../../shared/extensionCommands'
import { isPanelTopic, subscribePanel, unsubscribePanel } from './panelEvents'
import { extensionServerManager, reloadWindowPanels } from './ExtensionServerManager'
import { codingManager } from '../../agent/main/codingManager'
import { attachedChatForSession } from '../../agent/main/attachedChats'
import { getExtensionStorage } from './storage'
import type { ShownOnScreen } from '../extensionData/extensionDataService'
import { getWorkspaceInfo } from '../workspaceManager'
import { focusWindow, getActiveMainWindow, getFocusedWindow, getLastFocusedWindow, getWindow, getWindowType, listWindows } from '../windowRegistry'
import { getLastCapture } from '../context/lastCapture'
import { contextKeyLabels } from '../../shared/shortcutPlatform'
import {
  getWindowPanels,
  removeWindowPanel,
  revealWindowPanel,
  subscribeWindowPanelRemoved,
  upsertWindowPanel,
} from '../windowPanels'
import { parseLocator, formatLocator, isRuntimeLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { isPresentationPath, PPTX_USE_PDF_MESSAGE } from '../../shared/presentationFiles'
import { getAllSettings, getSetting } from '../settingsFile'
import { runSearch } from '../search/searchService'
import { resolveActiveTheme } from '../themeBootCache'
import { showOsNotification } from '../ipc/notifications'
import { actorStore } from '../actorStore'
import { toActorTriple, type ActorAttribution } from '../../shared/types'
import { actorOperations } from '../actorOperations'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { actorWouldSeePanel, wouldSee } from '../panelVisibility'
import { getInterruptStore, resolveInterruptPanel } from '../interrupts/ipcInterrupts'
import {
  hasPanelAccessProof,
  panelAccessForInvoke,
  panelGateError,
  resolvePanelAccess,
  visiblePanelMatches,
  type PanelGateError,
} from './panelAccess'
import type { Actor, PanelType, WindowPanelInfo } from '../../shared/types'
import { MEDIA_OPENING_METHODS, mediaKindForPath } from '../../shared/media/mediaTypes'
import { parseMediaTime, type MediaTimeInput } from '../../shared/media/time'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'
import { BRAND } from '../../shared/brand'

/** Bumped when the cateHost API surface changes incompatibly. Guests use
 *  `cate.version` for feature detection.
 *
 *  v6 adds consolidated browser inspection and unconditional background
 *  browser creation for the reduced terminal CLI.
 *
 *  v5 makes the browser surface agent-complete: locators (find, and locator
 *  targets on every acting verb), per-panel tabs, back/forward/current
 *  (restored — an agent that can only navigate by URL cannot follow a flow it
 *  did not construct), dblclick/hover/check/uncheck/select/drag/scroll and raw
 *  coordinate mouse input, evaluate, text/attrs/state/assets, guest console
 *  history, JS-dialog policy, cross-origin frame evaluation, viewport
 *  emulation, downloads, clipboard, and full-page/element screenshots.
 *
 *  v7 adds the recursive coding-agent CLI lifecycle: list/create/send/wait,
 *  inspect/review/apply/keep/discard/stop.
 *
 *  v4 added generation-scoped browser refs, native fill/click actions,
 *  conditional waits, and action snapshots. v3 removed browser.list and
 *  editor.active (cate.panel.list is the single PANEL enumeration surface —
 *  browser panels carry `url`, the focused entry answers "what is the user
 *  looking at") and agent.run (compose open -> send -> dispose). */
const CATE_API_VERSION = 9

/** v9 adds `cate.context.get` (Context Service): the last hotkey capture held
 *  in main, or `{ live: true }` for a read from the most recently focused
 *  window of either type. No scope required. */

const FORWARD_TIMEOUT_MS = 10_000
const CODING_AGENT_WAIT_FORWARD_TIMEOUT_MS = 65_000
/** Video Support: a media call may open a panel and wait for a long remote
 *  recording's metadata, so it gets longer than an ordinary forward. */
const MEDIA_FORWARD_TIMEOUT_MS = 30_000
/** A page search or read may wait `PAGE_LOAD_WAIT_MS` for a loading page and then extract it,
 *  so it gets more than an ordinary forward (review 2026-12-16, part 2). */
const BROWSER_PAGE_FORWARD_TIMEOUT_MS = 25_000

export function forwardTimeoutMs(method: string): number {
  if (method === 'cate.codingAgent.wait' || method === 'cate.ask.wait') return CODING_AGENT_WAIT_FORWARD_TIMEOUT_MS
  if (method.startsWith('cate.media.')) return MEDIA_FORWARD_TIMEOUT_MS
  if (method === 'cate.browser.search' || method === 'cate.browser.readCommand') return BROWSER_PAGE_FORWARD_TIMEOUT_MS
  return FORWARD_TIMEOUT_MS
}

/** Stable errors for CLI permission cells (Global Settings → Terminal agents) that are off. Each
 *  tells the caller how to get the feature enabled, not just that it is denied.
 *  Derived from the matrix so the copy has one home. */
// Functions, not strings: nothing is resolved from the resources at module load.
const deniedFor = (key: CliPermissionKey) => (): string => cliPermissionDenied(cliPermissionCellByKey(key))
export const TERMINAL_INPUT_DISABLED = deniedFor('cliTerminalInputEnabled')
export const TERMINAL_READ_DISABLED = deniedFor('cliTerminalReadEnabled')
export const BROWSER_READ_DISABLED = deniedFor('cliBrowserReadEnabled')
export const BROWSER_CONTROL_DISABLED = deniedFor('cliBrowserControlEnabled')

interface InvokePayload {
  extensionId: string
  workspaceId: string
  panelId: string
  method: string
  args: unknown
  actor?: ActorAttribution
}

type InvokeResult = unknown | { error: string; method?: string }

/** Scope a cate.* invoke runs under, decoupled from any IPC event. `forward`
 *  delivers a state-mutating method to a renderer that owns the relevant state
 *  (the guest's sender for IPC; a best-effort workspace window for CATE_API). */
export interface InvokeScope {
  extensionId: string
  workspaceId: string
  panelId: string | undefined
  /** Renderer that owns a reverse-endpoint caller when no panel identifies the
   *  destination. Internal context only; never accepted from the wire. */
  ownerWebContents?: WebContents
  forward: (payload: InvokePayload) => Promise<InvokeResult>
  /** Who is calling. First-party (terminal/agent via the CLI/reverse endpoint)
   *  callers are trusted: they skip the extension-enabled gate and the browser
   *  consent prompt. Undefined is treated as 'extension'. */
  caller?: 'extension' | 'first-party' | 'terminal' | 'cate-agent'
  /** Stable actor id resolved from the caller's session binding. */
  actorId?: string
  /** Binding key used for caller-relative actor operations. */
  actorSessionKey?: string
  terminalToolCaller?: { panelId: string; actor: ActorAttribution; alive: () => boolean }
  onToolApproval?: () => void
  onSourceWait?: (file: string) => void
  toolSignal?: AbortSignal
  /** Scopes the caller was granted. For first-party callers this is supplied by
   *  the env-manager instead of a manifest; when absent the extension manifest's
   *  `cateApi` is used. */
  grantedScopes?: string[]
  /** Runtime-absolute cwd of an embedded supervisor session. */
  originCwd?: string
  /** CATE_CLI_SESSION_ID of the calling CLI session — the scope the search
   *  query counter is kept in (REQ-015). Absent for guest/IPC callers. */
  clientId?: string
  /** Actor's current target resolved by the reverse endpoint's target store. */
  currentTargetId?: string
  /** Reverse-endpoint claim lookup used by the shared panel gate. Guest
   *  webviews have no actor and therefore never reach this callback. */
  checkPanelClaim?: (panelId: string, actor: Actor) => PanelGateError | null
  /** Internal renderer projection after the claim store has already changed.
   *  Never derived from a wire payload. */
  internalPanelOwnerUpdate?: true
  /** The user clicked the deferred action in the renderer that offered it. */
  userApprovedPanelAction?: true
  /** A joined screen's panel, answered on this server (Always-On Server REQ-030): set only by
   *  `invokeForScreen`, never from the wire. `shown` is what its layout record shows. */
  screen?: { screenId: string; shown?: ShownOnScreen; needsConsent?: ConsentCapability }
}

// ---------------------------------------------------------------------------
// Guest subscription registry — maps a subscribing webContents to its
// (extensionId, panelId) so storage.change events reach only that guest.
// ---------------------------------------------------------------------------

interface Subscription {
  wc: WebContents
  extensionId: string
  workspaceId: string
  panelId: string
  topic: string
  dispose: () => void
}

const subscriptions = new Set<Subscription>()

function disposeSubscriptionsFor(wc: WebContents): void {
  for (const sub of [...subscriptions]) {
    if (sub.wc === wc) {
      try { sub.dispose() } catch { /* noop */ }
      subscriptions.delete(sub)
    }
  }
}

// ---------------------------------------------------------------------------
// Forward request/response — completes a CATE_HOST_FORWARD sent to a renderer.
// ---------------------------------------------------------------------------

const pendingForwards = new Map<
  string,
  { resolve: (r: InvokeResult) => void; timer: ReturnType<typeof setTimeout>; ownerId?: number; validateClose?: (panelIds: string[]) => Promise<{ ok: boolean; error?: string }> }
>()

/**
 * With no window of the app open, the agent's screen commands act on the
 * workspace itself (Always-On Server REQ-007, workspaceModel/windowless.ts);
 * anything else keeps its answer `fallback`.
 */
function noWindowOpen(): boolean {
  try { return !getActiveMainWindow() && listWindows().length === 0 } catch { return false /* a registry without windows */ }
}

/** A window's answer that says the command wasn't done. */
function failedAnswer(result: unknown): boolean {
  return !!result && typeof result === 'object' && ('error' in result || ('ok' in result && result.ok === false) || ('closed' in result && result.closed === false))
}

/** A call naming a panel no window reports, with no window open: the gates need the saved panels first. */
function addressesSavedPanel(method: string, args: unknown): boolean {
  if (!/^cate\.(panel|terminal|browser)\.|^cate\.show$/.test(method)) return false
  const a = args && typeof args === 'object' ? args as { panelId?: unknown; id?: unknown } : {}
  const target = typeof a.panelId === 'string' ? a.panelId : typeof a.id === 'string' ? a.id : undefined
  return target !== undefined && noWindowOpen() && !getWindowPanels().some(panel => panel.panelId === target)
}

/** `panelId` and, for a canvas, every panel on it (the windows' reports), which its close closes too. */
function panelAndContents(workspaceId: string, panelId: string): string[] {
  const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId)
  const found = new Set([panelId])
  for (let grew = true; grew;) {
    grew = false
    for (const panel of panels) {
      if (panel.parentCanvasId && found.has(panel.parentCanvasId) && !found.has(panel.panelId)) { found.add(panel.panelId); grew = true }
    }
  }
  return [...found]
}

async function answerWithNobodyThere(payload: InvokePayload, fallback: string): Promise<InvokeResult> {
  const { answerWithoutWindow } = await import('../workspaceModel/windowless')
  const answered = await answerWithoutWindow(payload.workspaceId, payload.method, payload.args, payload.actor ? { actorId: payload.actor.id } : {})
  return answered !== undefined ? answered : { error: fallback, method: payload.method }
}

export function forwardToOwner(
  owner: WebContents,
  payload: InvokePayload,
  validateClose?: (panelIds: string[]) => Promise<{ ok: boolean; error?: string }>,
): Promise<InvokeResult> {
  // The window closed (the app kept running with none): the workspace answers.
  if (owner.isDestroyed?.()) return answerWithNobodyThere(payload, 'no-owner')
  // A window just made can't answer until it has restored the session.
  const restoring = whileRestoring(owner.id)
  if (restoring) return restoring.then(() => forwardToOwner(owner, payload, validateClose))
  // What the window draws for this command is the agent's (Always-On Server REQ-020 AC4).
  const drawn = agentCommandForwarded(owner.id)
  return new Promise<InvokeResult>((settle) => {
    const resolve = (result: InvokeResult) => { drawn(); settle(result) }
    const requestId = randomUUID()
    const timer = setTimeout(() => {
      pendingForwards.delete(requestId)
      resolve({ error: 'timeout', method: payload.method })
    }, forwardTimeoutMs(payload.method))
    pendingForwards.set(requestId, { resolve, timer, ownerId: owner.id, validateClose })
    try {
      owner.send(CATE_HOST_FORWARD, {
        requestId,
        workspaceId: payload.workspaceId,
        panelId: payload.panelId,
        extensionId: payload.extensionId,
        method: payload.method,
        args: validateClose ? { ...(payload.args as Record<string, unknown>), validateClose: true } : payload.args,
        ...(payload.actor ? { actor: payload.actor } : {}),
      })
    } catch (err) {
      clearTimeout(timer)
      pendingForwards.delete(requestId)
      resolve({ error: 'no-owner', method: payload.method })
      log.warn('[extensions] forward send failed: %O', err)
    }
  })
}

const panelActions = new Map<string, {
  ownerId: number; panelId?: string; kind: 'reveal' | 'update'; run: (panelId: string) => Promise<boolean>; running?: boolean
}>()

/** Ask the focused window to check its current interaction state. */
export async function offerFocusedPanelAction(
  workspaceId: string, kind: 'reveal' | 'update', run: (panelId: string) => Promise<boolean>, extensionId?: string, itemId?: string,
): Promise<string | null> {
  const focused = getFocusedWindow()
  if (!focused) return null
  const type = getWindowType(focused.id)
  if (type === 'navigator' || type === 'pdf-pages') return null
  return offerPanelActionToWindow(focused.webContents, workspaceId, kind, run, extensionId, undefined, itemId)
}

export async function offerPanelActionToWindow(
  owner: WebContents | undefined, workspaceId: string, kind: 'reveal' | 'update', run: (panelId: string) => Promise<boolean>,
  extensionId?: string, panelId?: string, itemId?: string,
): Promise<string | null> {
  if (!owner || owner.isDestroyed()) return null
  const token = randomUUID()
  const entry: NonNullable<ReturnType<typeof panelActions.get>> = { ownerId: owner.id, kind, run }
  panelActions.set(token, entry)
  const reply = await forwardToOwner(owner, {
    extensionId: extensionId ?? '', workspaceId, panelId: '', method: OFFER_PANEL_ACTION, args: { token, kind, panelId, itemId },
  }) as { panelId?: string } | null
  if (!reply?.panelId) {
    panelActions.delete(token)
    return null
  }
  entry.panelId = reply.panelId
  for (const [id, pending] of panelActions) {
    if (id !== token && pending.ownerId === owner.id && pending.panelId === entry.panelId && pending.kind === kind) panelActions.delete(id)
  }
  return entry.panelId
}

async function deferAgentReveal(scope: InvokeScope, args: unknown, actor?: Actor): Promise<boolean> {
  if (scope.userApprovedPanelAction || (scope.caller !== 'cate-agent' && actor?.kind !== 'agent')) return false
  return !!await offerFocusedPanelAction(scope.workspaceId, 'reveal', async () => {
    const result = await dispatchCateInvoke({ ...scope, userApprovedPanelAction: true }, 'cate.show', args) as { ok?: boolean; panelShown?: boolean } | null
    return result?.ok === true && result.panelShown !== false
  })
}

/**
 * Forward a state-mutating cate.* method to the active main window's renderer
 * (where useCateHostActionResponder is mounted). Shared by both entry points
 * that have no direct owner sender: the CATE_HOST_INVOKE guest path (the guest's
 * WebContents doesn't host the responder) and the CATE_API reverse path (the
 * extension server has no sender at all). Best-effort — there's no authoritative
 * workspace→window map for main windows.
 */
export function forwardToActiveWindow(payload: InvokePayload): Promise<InvokeResult> {
  const win = getActiveMainWindow()
  if (!win || win.isDestroyed()) return answerWithNobodyThere(payload, 'no-host-window')
  return forwardToOwner(win.webContents, payload)
}

/**
 * Forward to the most recently focused window of EITHER type (main or dock),
 * for `cate context --live` (REQ-030 AC2): a capture describes the window the
 * user was last in, which may be a dock window. Falls back to the active main
 * window when that record is gone.
 */
export function forwardToLastFocusedWindow(payload: InvokePayload): Promise<InvokeResult> {
  const win = getLastFocusedWindow()
  if (!win || win.isDestroyed()) {
    return Promise.resolve({ error: 'no-host-window', method: payload.method })
  }
  return forwardToOwner(win.webContents, payload)
}

/**
 * Resolve the webContents that should receive a cate.browser.* / cate.terminal.*
 * method: the window that OWNS the addressed panel (of the required type), or
 * the active main window when the caller doesn't address a specific panel.
 * Unlike the state-mutating forwards above, these methods must reach the exact
 * window hosting that panel's webview/xterm, not just any active window.
 */
function resolvePanelTargetWindow(
  panelId: string | undefined,
  type: 'browser' | 'terminal' | 'document',
): { wc: WebContents; ownerWindowId: number } | { error: string } {
  if (panelId) {
    const info = getWindowPanels().find((p) => p.panelId === panelId)
    if (!info || info.type !== type) return { error: `no-such-${type}` }
    const win = getWindow(info.ownerWindowId)
    if (!win || win.isDestroyed()) return { error: 'no-host-window' }
    return { wc: win.webContents, ownerWindowId: info.ownerWindowId }
  }
  return { error: 'no-target' }
}

/** Stop every live worker owned by a mission before its durable chat is
 * deleted. Main keeps every run (workspaceModel/codingAgentRuns.ts), so this
 * reaches workers in any window and with none. This is an internal lifecycle
 * command, not part of the public cate.codingAgent surface. */
export async function stopCodingAgentsForMission(
  workspaceId: string,
  ownerPanelId: string,
): Promise<void> {
  const { codingAgents } = await import('../workspaceModel/windowless')
  const result = await codingAgents.answer(workspaceId, ownerPanelId, 'stopAll', {})
  if (!result.ok) log.warn('[coding-agent] mission cleanup failed owner=%s: %s', ownerPanelId, result.error)
}

// ---------------------------------------------------------------------------
// Method dispatch
// ---------------------------------------------------------------------------

/** A panel's own context methods (Extensions REQ-021.4 – .5); they need no scope. */
const EXTENSION_PANEL_METHODS = ['cate.panel.attach', 'cate.panel.context', 'cate.panel.ready', 'cate.panel.revealRecordResult']

const FORWARDED_METHODS = new Set([
  'editor.openFile',
  'canvas.createPanel',
])

function unsupported(method: string): InvokeResult {
  return { error: 'unsupported', method }
}

// ---------------------------------------------------------------------------
// Manifest scope enforcement — every cate.* method (except always-allowed
// feature-detection / panel-identity ones) requires a declared `cateApi` scope.
// Scopes are namespaced (e.g. `editor.write`); declaring the bare namespace
// (`editor`) satisfies any method under it.
// ---------------------------------------------------------------------------

/** Maps a cate.* method to the scope it requires, or null when always allowed
 *  (version / panel identity). Returns undefined for unknown methods. */
export function requiredScopeFor(method: string): string | null | undefined {
  switch (method) {
    case 'cate.tools.list':
    case 'cate.tools.describe':
      return 'external-tools.read'
    case 'cate.tools.call':
    case 'cate.tools.callMany':
    case 'cate.tools.propose':
      return 'external-tools.control'
    case 'cate.version':
      return null
    // A link the user clicked in a panel: opened as the user would open it,
    // never with the extension's own scopes (the preload only sends it during a
    // click). Only panels may call it: openPanelLink refuses every other caller.
    case 'cate.links.open':
      return null
    // Context Service (REQ-029 AC6, §7.5): no scope in this phase; the
    // "Let terminal agents control CoOperate" switch (Global Settings → Terminal
    // agents) still gates CLI callers.
    case 'cate.context.get':
      return null
    case 'cate.show':
      return 'panel'
    case 'cate.workspace.get':
    case 'cate.workspace.search':
    case 'cate.workspace.read':
    case 'cate.workspace.status':
    case 'cate.workspace.outline':
    case 'cate.workspace.chatSearch':
      return 'workspace.read'
    case 'cate.theme.get':
      return 'theme'
    case 'cate.ui.notify':
      // `ui.notify` is the scope an agent-built extension declares (Extensions §7.4); the bare `ui` still grants it.
      return 'ui.notify'
    case 'cate.notify':
      return 'ui'
    case 'cate.ask.create':
    case 'cate.ask.wait':
      return 'coding-agent'
    case 'cate.codingAgent.create':
    case 'cate.codingAgent.list':
    case 'cate.codingAgent.send':
    case 'cate.codingAgent.wait':
    case 'cate.codingAgent.inspect':
    case 'cate.codingAgent.review':
    case 'cate.codingAgent.apply':
    case 'cate.codingAgent.keep':
    case 'cate.codingAgent.discard':
    case 'cate.codingAgent.stop':
    case 'cate.actor.whoami':
    case 'cate.actor.list':
    case 'cate.actor.capabilities':
    case 'cate.actor.status':
    case 'cate.actor.history':
    case 'cate.actor.name':
    case 'cate.actor.rename':
    case 'cate.agent.overview':
    case 'cate.agent.setGoal':
    case 'cate.agent.spawn':
    case 'cate.agent.spawnMany':
    case 'cate.agent.wait':
    case 'cate.agent.return':
    case 'cate.agent.terminate':
      return 'coding-agent'
    case 'cate.editor.openFile':
      return 'editor.write'
    // Unlike the self-identity panel.* methods below, these read or steer OTHER
    // panels — they need an explicit `panel` grant.
    case 'cate.panel.list':
    case 'cate.panel.focus':
    case 'cate.panel.close':
    case 'cate.panel.target.current':
    case 'cate.panel.target.set':
    case 'cate.panel.target.clear':
    case 'cate.panel.requestClaim':
    case 'cate.panel.claim':
    case 'cate.panel.release':
    case 'cate.panel.claims':
    case 'cate.panel.rename':
    case 'cate.panel.find':
    case 'cate.panel.history':
    case 'cate.panel.messages':
    case 'cate.panel.updateOwner':
      return 'panel'
    default:
      // A panel controlling its own identity (id / title / badge) needs no scope.
      if (method.startsWith('cate.panel.')) return null
      if (method.startsWith('cate.storage.')) return 'storage'
      if (method.startsWith('cate.canvas.')) return 'canvas'
      if (method.startsWith('cate.lock.')) return 'coding-agent'
      if (method.startsWith('cate.artifact.')) return 'coding-agent'
      // Extensions: an agent needs the coding-agent scope; a panel acts as the
      // user on its own items and on what its manifest declares, so it needs no
      // scope here (the data layer decides, REQ-021). See authorizeCateInvoke.
      if (method.startsWith('cate.data.') || method.startsWith('cate.extension.')) return 'coding-agent'
      if (toolForHostMethod(method)) return toolForHostMethod(method)!.permissions.scope
      if (method.startsWith('cate.agent.')) return 'agent'
      if (method.startsWith('cate.editor.')) return 'editor.read'
      if (method.startsWith('cate.browser.')) return 'browser'
      if (method.startsWith('cate.terminal.')) return 'terminal'
      if (method.startsWith('cate.search.')) return 'search'
      if (method.startsWith('cate.media.')) return 'media'
      // PPTX Presentations REQ-004: reading decks is `pptx`; writing a deck or PDF is `pptx.write`.
      if (method === 'cate.pptx.run' || method === 'cate.pptx.pdf') return 'pptx.write'
      if (method.startsWith('cate.pptx.')) return 'pptx'
      // REQ-016: reloading a document panel reads, like the other panel-reading methods.
      if (method === 'cate.document.reload') return 'editor.read'
      return undefined
  }
}

/** True when the manifest's declared scopes grant `required`. A declared scope
 *  matches the required one exactly OR is its bare namespace prefix (e.g. the
 *  scope `editor` grants `editor.write`). */
function scopeGranted(declared: string[] | undefined, required: string): boolean {
  if (!declared || declared.length === 0) return false
  const namespace = required.includes('.') ? required.slice(0, required.indexOf('.')) : required
  return declared.some((s) => s === required || s === namespace)
}

// Extensions granted a powerful capability this app session, keyed by
// capability. In-memory + host-owned so an extension can't grant itself;
// re-asked on next launch (a deliberate re-confirm rather than a persisted
// grant). First-party callers are trusted and never reach the prompt.
const consentGranted = new Map<ConsentCapability, Set<string>>()

type ConsentCapability = 'agent' | 'browser'

/** Per-capability prompt copy — the only thing that differs between capabilities.
 *  Keys, resolved when the prompt opens; `message` takes the extension's
 *  display name as `{{name}}`. */
const CONSENT_PROMPTS = {
  agent: {
    title: 'main:extensionConsent.agent.title',
    message: 'main:extensionConsent.agent.message',
    detail: 'main:extensionConsent.agent.detail',
  },
  browser: {
    title: 'main:extensionConsent.browser.title',
    message: 'main:extensionConsent.browser.message',
    detail: 'main:extensionConsent.browser.detail',
  },
} as const satisfies Record<ConsentCapability, { title: AppKey; message: AppKey; detail: AppKey }>

/** The active main window the agent run is attached to, or undefined if none. */
function requireHostWindow(): ReturnType<typeof getActiveMainWindow> {
  const win = getActiveMainWindow()
  return win && !win.isDestroyed() ? win : undefined
}

/** Map an codingManager rejection to an InvokeResult error. Known lifecycle codes
 *  pass through as-is; anything else is the agent's own failure reason (e.g. an
 *  unsupported-model or auth message from pi), surfaced so the extension can show
 *  it instead of a useless generic code. */
function agentError(err: unknown, method: string): InvokeResult {
  const message = err instanceof Error ? err.message : String(err)
  if (message === 'agent-busy') return { error: 'agent-busy', method }
  if (message === 'no-session') return { error: 'no-session', method }
  return { error: message || 'agent-failed', method }
}

/**
 * Bound a guest-supplied `cate.agent.open({ resume })` handle to the caller's own
 * workspace so an extension can't resume/read another workspace's (or an arbitrary
 * host file's) pi conversation.
 *
 * The `resume` handle IS pi's session-jsonl path — the value `open` returned to
 * this extension for this workspace — and pi (via codingManager) consumes it as a
 * full `--session <path>` argument, so we can't accept a bare id here (codingManager
 * doesn't resolve one; that would need an off-limits codingManager change). Instead
 * we canonicalize the path and require it to live inside this workspace's
 * `<cwd>/.cooperate/agent/` dir — the ONLY place pi writes session jsonl for this
 * workspace (see agentDir.ts hostCodingDir/hostSessionsDir). Anything absolute-but-
 * outside, traversing (`..`), or NUL-bearing is rejected.
 *
 * Invariant relied on: every session file a legitimate `open` hands back is an
 * absolute path under `<cwd>/.cooperate/agent/`, and pi never writes this
 * workspace's sessions elsewhere. Residual gap: the cate-agent dir is shared by ALL
 * extensions in a workspace (session files are keyed by cwd, not extensionId), so
 * this stops cross-WORKSPACE / arbitrary-file reads but not one consented
 * extension resuming another extension's session within the SAME workspace. Fully
 * closing that would require per-extension session keying inside codingManager
 * (out of scope for this file) and remains advisable.
 *
 * Returns the canonicalized path when valid, or null to reject.
 */
function boundedResumePath(resume: string, runtimeId: string, cwd: string): string | null {
  if (resume.includes('\0')) return null
  // Session paths live on the host that runs pi: native separators for the local
  // runtime, POSIX for a remote host. Match hostCodingDir's flavor choice.
  const p = runtimeId === LOCAL_RUNTIME_ID ? path : path.posix
  if (!p.isAbsolute(resume)) return null
  const normalized = p.normalize(resume)
  const root = p.join(cwd, PROJECT_DIR, AGENT_DIR)
  if (normalized !== root && !normalized.startsWith(root + p.sep)) return null
  return normalized
}

/** Ask the user (once per app session) whether `extensionId` may use
 *  `capability`. Returns true if already granted or the user allows. */
async function ensureConsent(extensionId: string, capability: ConsentCapability, scope?: InvokeScope): Promise<boolean> {
  let granted = consentGranted.get(capability)
  if (!granted) consentGranted.set(capability, (granted = new Set()))
  if (granted.has(extensionId)) return true
  // A joined screen's panel (REQ-030, Build Spec C-19 row 11): the prompt belongs on that screen,
  // not in a dialog here where nobody may be. The call answers `{ needsConsent }`
  // (invokeForScreen); the screen asks, and `extensions.consent` keeps a grant here.
  if (scope?.screen) {
    scope.screen.needsConsent = capability
    return false
  }
  const name = extensionManager.getManifest(extensionId)?.name ?? extensionId
  if (await askConsent(name, capability, getActiveMainWindow())) {
    granted.add(extensionId)
    return true
  }
  return false
}

/** A screen's person allowed `capability` for a server extension: kept here for this app's
 *  session, as its own window's answer is, so neither asks again (REQ-030). */
export function keepScreenConsent(extensionId: string, capability: string): void {
  if (capability !== 'agent' && capability !== 'browser') return
  let granted = consentGranted.get(capability)
  if (!granted) consentGranted.set(capability, (granted = new Set()))
  granted.add(extensionId)
}

/** The consent dialog (shipped copy): true when the person allows. */
async function askConsent(name: string, capability: ConsentCapability, win: BrowserWindow | null | undefined): Promise<boolean> {
  const prompt = CONSENT_PROMPTS[capability]
  const opts = {
    type: 'question' as const,
    buttons: [t('main:extensionConsent.buttons.allow'), t('main:extensionConsent.buttons.deny')],
    defaultId: 0,
    cancelId: 1,
    title: t(prompt.title),
    message: t(prompt.message, { name }),
    detail: t(prompt.detail),
  }
  const { response } =
    win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return response === 0
}

/** Run the shared enablement, scope, and first-party permission gates without
 * dispatching. Endpoint-local methods use this before touching their state. */
export function authorizeCateInvoke(
  scope: InvokeScope,
  method: string,
  args: unknown,
): InvokeResult | null {
  const { extensionId, panelId } = scope
  const pauseActor = scope.actorSessionKey ? actorStore.actorForSession(scope.actorSessionKey) : undefined
  if (pauseActor && scope.internalPanelOwnerUpdate !== true && pauseStore.isPaused(pauseActor.id, scope.workspaceId) && pauseBlocksMethod(method, args)) {
    return { ok: false, code: 'paused', message: englishT('extensions:api.teamPaused') }
  }
  const trustedCaller = scope.caller === 'first-party'
    || scope.caller === 'terminal'
    || scope.caller === 'cate-agent'

  if (method === 'cate.panel.updateOwner' && scope.internalPanelOwnerUpdate !== true) {
    return panelGateError('bad-args', englishT('extensions:api.ownerManagedByClaims'))
  }

  // Security: only enabled, known extensions may call the host. First-party
  // terminals and the embedded Cate Agent are trusted and skip this gate.
  if (!trustedCaller && (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId))) {
    return { error: 'not-enabled', method }
  }

  // Coding-agent orchestration is available to first-party terminal callers
  // and the embedded Cate Agent. Third-party extensions cannot opt into it by
  // self-declaring the scope.
  if (method.startsWith('cate.codingAgent.') && !trustedCaller) {
    return { error: 'first-party-only', method }
  }
  if (method.startsWith('cate.actor.') && !trustedCaller) {
    return { error: 'first-party-only', method }
  }

  // Search spends the user's API key per query, and only first-party callers go
  // through the terminal-agent permission gate unless they are Pi-native.
  // An extension reaching it by self-declaring a `search` scope would bypass the
  // Search cell entirely, so the surface is first-party only.
  if (method.startsWith('cate.search.') && !trustedCaller) {
    return { error: 'first-party-only', method }
  }
  if (method === 'cate.tools.propose' && scope.caller !== 'cate-agent') return unsupported(method)
  if (method.startsWith('cate.tools.') && scope.caller !== 'cate-agent' && scope.caller !== 'terminal') return unsupported(method)
  if (method === 'cate.show' && !trustedCaller) return { error: 'first-party-only', method }

  // The terminal/agent endpoint must never move the user's window, panel focus,
  // or canvas camera. Extensions retain panel.focus behind their panel scope.
  if (trustedCaller && method === 'cate.panel.focus') {
    return unsupported(method)
  }

  // Security: enforce the caller's declared scopes. First-party callers carry
  // their own `grantedScopes`; extensions use their manifest's `cateApi`.
  // version + the panel.* self-control methods are always allowed; an unknown
  // method is rejected as unsupported before any scope check so callers get the
  // clearer error.
  const required = requiredScopeFor(method)
  if (required === undefined) return unsupported(method)
  const declared = scope.grantedScopes ?? extensionManager.getManifest(extensionId)?.cateApi
  const panelDataCall = !trustedCaller && (method.startsWith('cate.data.') || ['cate.extension.open', 'cate.extension.call', 'cate.extension.askToFix', 'cate.extension.describeActions'].includes(method))
  if (required !== null && !panelDataCall && !scopeGranted(declared, required)) {
    return { error: 'scope-denied', method }
  }
  if (method.startsWith('cate.terminal.') && !trustedCaller) {
    return { error: 'terminal-first-party-only', method }
  }
  // panel.setTitle is scope-free only for a panel changing its own identity.
  // Addressing another panel (the CLI's --panel form) requires the panel scope.
  if (method === 'cate.panel.setTitle') {
    const target = (args as { panelId?: unknown } | null)?.panelId
    if (typeof target === 'string' && target !== panelId && !scopeGranted(declared, 'panel')) {
      return { error: 'scope-denied', method }
    }
  }

  // Terminal agents keep the command permissions; embedded Pi always has full access.
  const usesCliPermissions = trustedCaller && scope.caller !== 'cate-agent'
  if (usesCliPermissions) {
    if (getSetting('cliEnabled') !== true) {
      if (method.startsWith('cate.lock.') || method.startsWith('cate.artifact.') || method.startsWith('cate.data.') || method.startsWith('cate.extension.') || toolForHostMethod(method)) return { ok: false, code: 'disabled', message: cliText('app.disabled') }
      return {
        // The CLI reads the `code: ` prefix of this value, so it is fixed English.
        error: cliText('app.disabledError'),
        method,
      }
    }
    const cell = cliPermissionForRequest(method === 'cate.show' ? 'cate.panel.focus' : method, args)
    if (cell && getSetting(cell.key) !== true) {
      if (method.startsWith('cate.lock.') || method.startsWith('cate.artifact.') || method.startsWith('cate.data.') || method.startsWith('cate.extension.') || toolForHostMethod(method)) return { ok: false, code: 'disabled', message: cliPermissionDenied(cell) }
      return { error: cliPermissionDenied(cell), method }
    }
  }

  return null
}

/**
 * Scope-based cate.* dispatch core, shared by the IPC handler (guest webview)
 * and the CATE_API reverse endpoint (extension server). The scope carries the
 * caller identity + a `forward` for state-mutating methods, so this never
 * touches an IPC event directly.
 */
const agentExternalTools = createAgentTools(externalToolHost, getInterruptStore, undefined, undefined, toolEvents.record)

export async function dispatchCateInvoke(scope: InvokeScope, method: string, args: unknown): Promise<InvokeResult> {
  // With no window open, the gates below read the workspace's saved panels (REQ-007).
  if (addressesSavedPanel(method, args)) await (await import('../workspaceModel/windowless')).primeWithoutWindow(scope.workspaceId)
  const denied = authorizeCateInvoke(scope, method, args)
  if (denied) return denied
  if (method.startsWith('cate.browser.')) {
    // Which browser the command means (Always-On Server REQ-025 AC3): the server's
    // unless it names another; only the server's runs in this sub-phase.
    if (agentBrowserTarget(args as { browser?: unknown } | null) !== 'server') {
      return { ok: false, code: 'browser-not-available', message: englishT('extensions:api.deviceBrowserUnavailable') }
    }
    if (args && typeof args === 'object' && 'browser' in args) {
      const { browser: _server, ...rest } = args as Record<string, unknown>
      args = rest
    }
  }
  const actor = scope.actorSessionKey ? actorStore.actorForSession(scope.actorSessionKey) : scope.actorId ? actorStore.getActor(scope.actorId) : undefined
  const recording = createResourceRecording(actor, scope.workspaceId, method, args)
  let result: InvokeResult | undefined
  try { result = await dispatchAuthorizedCateInvoke(scope, method, args, recording); return result }
  finally { recording.finish(result === undefined ? { ok: false } : result) }
}
/** What a panel being rendered for `extension screenshot` may ask the host besides its own data,
 *  context and `extension.open` (which are answered from the copy it is rendered against). */
const SCREENSHOT_READS = ['cate.version', 'cate.theme.get', 'cate.storage.get', 'cate.storage.keys', 'cate.storage.panel.get']
/** What such a panel may call with no effect: nothing it does is saved, and nothing shows for the user. */
const SCREENSHOT_NO_EFFECT = ['cate.storage.set', 'cate.storage.delete', 'cate.storage.panel.set', 'cate.ui.notify', 'cate.notify']

/** The answer to a call from a panel being rendered for a screenshot when the call must not run
 *  (Extensions REQ-026.3, .4); null when it runs as usual. */
function screenshotAnswer(scope: InvokeScope, method: string): InvokeResult | null {
  const trusted = scope.caller === 'first-party' || scope.caller === 'terminal' || scope.caller === 'cate-agent'
  if (trusted || !isScreenshotPanelId(scope.panelId)) return null
  if (method.startsWith('cate.data.') || method.startsWith('cate.extension.') || EXTENSION_PANEL_METHODS.includes(method) || SCREENSHOT_READS.includes(method)) return null
  if (SCREENSHOT_NO_EFFECT.includes(method)) return { ok: true }
  return { error: 'not-in-screenshot', method }
}

/** An extension panel's row of `cate.panel.list` says which extension it is and which item it shows
 *  (Extensions REQ-054): `item` is `{ id, name, kind }`, or null when the panel shows none or its
 *  item was deleted. Rows of other panels are left as they are. */
async function addExtensionPanelItems(workspaceId: string, rows: Array<Record<string, unknown>>): Promise<void> {
  const reported = new Map(getWindowPanels().filter(panel => panel.workspaceId === workspaceId).map(panel => [panel.panelId, panel]))
  let service: typeof import('../extensionData/extensionDataService') | undefined
  for (const row of rows) {
    if (row.type !== 'extension') continue
    const panel = typeof row.panelId === 'string' ? reported.get(row.panelId) : undefined
    // A panel the window has not reported yet carries both on its own row.
    const { extensionItemId: ownItem, ...rest } = row
    const itemId = typeof ownItem === 'string' ? ownItem : panel?.extensionItemId
    let item: { id: string; name: string; kind: string } | null = null
    if (itemId) {
      try { item = await (service ??= await import('../extensionData/extensionDataService')).panelListItem(workspaceId, itemId) }
      catch (error) { log.warn('[extensions] could not read the item of panel %s: %O', row.panelId, error) }
    }
    for (const key of Object.keys(row)) delete row[key]
    Object.assign(row, rest, { extensionId: typeof rest.extensionId === 'string' ? rest.extensionId : panel?.extensionId ?? null, item })
  }
}

/** `cate.ui.notify`: an OS notification through the shared path (GC-reference guard + dock bounce),
 *  under the person's master notifications toggle: an extension can't notify when it is off.
 *  Clicking it brings the panel (or the calling window) into view. */
function notifyFromExtension(note: { extensionId: string; panelId: string | undefined; owner?: BrowserWindow | null; title: string; args: unknown }): InvokeResult {
  const { extensionId, panelId, owner } = note
  const a = (note.args ?? {}) as { message?: string; level?: string }
  const message = typeof a.message === 'string' ? a.message : ''
  if (message && getSetting('notificationsEnabled')) {
    try {
      showOsNotification({
        title: note.title,
        body: message,
        onClick: () => {
          if (panelId) revealWindowPanel(panelId)
          else if (owner && !owner.isDestroyed()) focusWindow(owner)
        },
      })
    } catch { /* best effort */ }
  }
  log.info('[extensions] %s notify (%s): %s', extensionId, a.level ?? 'info', message)
  return { ok: true }
}

/** The answer codes of `cate.links.open` (Panel Links REQ-006). Missing
 *  targets, whatever said so, are `not-found`; anything else that went wrong
 *  is `not-opened`, with its message. */
const LINK_CODES = new Set(['no-user-action', 'panel-only', 'bad-link', 'not-found', 'no-workspace'])
const LINK_NOT_FOUND = new Set(['target-not-found', 'no-such-item', 'no-such-record', 'no-such-extension'])

/** One answer shape for the panel, from whichever part opened the link: the
 *  window's reply, its `{ error }` forms, or an item's refusal. */
function linkAnswer(result: unknown): InvokeResult {
  const answer = result && typeof result === 'object' ? result as Record<string, unknown> : {}
  const code = typeof answer.code === 'string' ? answer.code : typeof answer.error === 'string' ? answer.error : undefined
  if (code !== undefined || answer.ok === false) {
    const known = code === undefined ? 'not-opened' : LINK_NOT_FOUND.has(code) ? 'not-found' : LINK_CODES.has(code) ? code : 'not-opened'
    return { ok: false, code: known, ...(typeof answer.message === 'string' ? { message: answer.message } : {}) }
  }
  return { ok: true, ...(typeof answer.panelId === 'string' ? { panelId: answer.panelId } : {}) }
}

/** A link the user clicked in an extension panel (`cate.links.open`), opened as
 *  the user's own click would open it, not with the extension's scopes (Panel
 *  Links requirements). Only an extension panel may call it: agents and
 *  terminals have their own commands, which keep the user's focus protection,
 *  and a panel rendered for a screenshot has no user to click. An extension
 *  record is shown here, as the panel's own `extension.open` would open it but
 *  brought into view; everything else goes to the panel's window: a board, map
 *  or artifact through its `cate.show`, and a web link or a path through
 *  `cate.links.open` (the window puts in the home folder of the workspace's
 *  computer for `~`). */
async function openPanelLink(scope: InvokeScope, args: unknown): Promise<InvokeResult> {
  if ((scope.caller ?? 'extension') !== 'extension' || !scope.panelId) return { ok: false, code: 'panel-only' }
  if (isScreenshotPanelId(scope.panelId)) return { ok: false, code: 'no-user-action' }
  const href = args && typeof args === 'object' ? (args as { href?: unknown }).href : undefined
  const target = cooperateLinkTarget(href)
  if (target.kind === 'none') return { ok: false, code: 'bad-link' }
  const panelId = scope.panelId
  const toWindow = (method: string, input: Record<string, unknown>) => scope.forward({
    extensionId: scope.extensionId, workspaceId: scope.workspaceId, panelId, method, args: input })
  try {
    if (target.kind === 'show' && target.show.kind === 'extension') {
      const items = await import('../extensionData/extensionDataService')
      // A joined workspace's record is the server's: resolved there, opened here (REQ-030).
      const joined = await items.openJoinedRecordLink({ workspaceId: scope.workspaceId, extensionId: scope.extensionId, panelId }, target.show.id, target.show.itemId)
      if (joined !== undefined) return linkAnswer(joined)
      return linkAnswer(await items.runExtensionHostOperation({ workspaceId: scope.workspaceId, caller: 'extension', extensionId: scope.extensionId, panelId },
        'open', { target: target.show.id, ...(target.show.itemId ? { record: target.show.itemId } : {}), show: true }))
    }
    if (target.kind === 'show' && target.show.kind === 'chat') return linkAnswer(await toWindow('cate.links.open', { href }))
    if (target.kind === 'show') return linkAnswer(await toWindow('cate.show', { ...target.show }))
    // A path may lead outside the workspace: the window may allow that one file for this click.
    if (target.kind === 'path') notePanelLinkClick(scope.workspaceId)
    return linkAnswer(await toWindow('cate.links.open', { href: target.kind === 'path' ? target.href : target.url }))
  } catch (error) {
    log.warn('[extensions] a panel link could not be opened: %O', error)
    return { ok: false, code: 'not-opened', message: error instanceof Error ? error.message : String(error) }
  }
}

interface ShownMediaState { time?: number; timeLabel?: string; duration?: number; playing?: boolean }

/** Video Support REQ-030: show a video or audio file, at a time when one is given.
 *  The player opens (or is reused) through cate.media.open, so a panel it creates
 *  is the caller's; a playing player is paused at the time; then the panel is
 *  brought into view like any other. */
async function showMediaFile(scope: InvokeScope, filePath: string, at: MediaTimeInput | undefined): Promise<InvokeResult> {
  const opened = await dispatchCateInvoke(scope, 'cate.media.open', { path: filePath, ...(at !== undefined ? { at } : {}) }) as
    { ok?: boolean; error?: unknown; panelId?: unknown; clamped?: boolean; state?: ShownMediaState } | null
  if (!opened || typeof opened !== 'object') return { ok: false, code: 'media-not-ready', message: englishT('extensions:api.playerUnavailable') }
  if (opened.ok === false || opened.error) return opened as InvokeResult
  const panelId = typeof opened.panelId === 'string' ? opened.panelId : ''
  let state = opened.state ?? {}
  if (at !== undefined && state.playing && panelId) {
    const paused = await dispatchCateInvoke(scope, 'cate.media.control', { panelId, action: 'pause' }) as { state?: ShownMediaState } | null
    if (paused && typeof paused === 'object' && paused.state) state = paused.state
  }
  const displayed = panelId ? await dispatchCateInvoke(scope, 'cate.show', { kind: 'panel', id: panelId }) as { panelShown?: boolean } : undefined
  const shown = displayed?.panelShown === true
  const wanted = at === undefined ? null : opened.clamped && typeof state.duration === 'number' ? state.duration : parseMediaTime(at)
  const reached = wanted === null || (typeof state.time === 'number' && Math.abs(state.time - wanted) < 0.5)
  return {
    ok: shown, panelId: panelId || null, panelShown: shown, targetShown: shown && reached,
    ...(typeof state.time === 'number' ? { time: state.time } : {}),
    ...(state.timeLabel ? { timeLabel: state.timeLabel } : {}),
    ...(opened.clamped ? { clamped: true, note: englishT('extensions:api.clampedPlayback') } : {}),
    ...(!reached ? { note: englishT('extensions:api.seekFailed') } : {}),
  }
}

async function dispatchAuthorizedCateInvoke(scope: InvokeScope, method: string, args: unknown, recording: ReturnType<typeof createResourceRecording>): Promise<InvokeResult> {
  // Before the screenshot gate: the link call answers a screenshot panel itself.
  if (method === 'cate.links.open') return openPanelLink(scope, args)
  const rendered = screenshotAnswer(scope, method)
  if (rendered) return rendered
  const callerActor = (scope.actorSessionKey
    ? actorStore.actorForSession(scope.actorSessionKey)
    : undefined) ?? (scope.actorId ? actorStore.getActor(scope.actorId) : undefined)
  const actorPayload = callerActor ? { actor: toActorTriple(callerActor) } : {}
  const createsWindow = ['cate.canvas.createPanel', 'cate.editor.openFile', 'cate.terminal.spawn'].includes(method)
    || (method === 'cate.browser.open' && typeof (args as { panelId?: unknown } | null)?.panelId !== 'string')
  const quickSource = (createsWindow || method === 'cate.panel.requestClaim') && scope.caller === 'cate-agent' && scope.panelId && callerActor
    && scope.actorSessionKey === cateAgentEndpointKey(scope.workspaceId, scope.panelId)
    ? attachedChatForSession(scope.workspaceId, scope.panelId)?.attachedToPanelId : undefined
  const sourceOwner = quickSource && getWindowPanels().find(panel => panel.workspaceId === scope.workspaceId && panel.panelId === quickSource)
  const ownerWindow = sourceOwner ? getWindow(sourceOwner.ownerWindowId) : undefined
  const quickWindow = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : undefined
  if (createsWindow && quickSource && typeof (args as { placementGroupId?: unknown } | null)?.placementGroupId !== 'string') {
    args = { ...(args as Record<string, unknown> | null), placementGroupId: quickSource }
  }
  if (method === 'cate.show') {
    const input = args && typeof args === 'object' ? args as Record<string, unknown> : {}
    const kind = input.kind
    const id = input.id
    if (typeof id !== 'string' || !id.trim() || !['panel', 'board', 'map', 'extension', 'file', 'artifact', 'terminal', 'browser'].includes(String(kind)))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.showTargetRequired') }
    if (input.itemId !== undefined && (typeof input.itemId !== 'string' || !input.itemId))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.itemIdInvalid') }
    if (input.line !== undefined && (!Number.isInteger(input.line) || (input.line as number) < 1))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.lineInvalid') }
    if (input.page !== undefined && (!Number.isInteger(input.page) || (input.page as number) < 1))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.pageInvalid') }
    if (input.page !== undefined && (kind !== 'file' || !/\.pdf$/i.test(id)))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.pageRequiresPdf') }
    if (input.page !== undefined && input.line !== undefined)
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.lineOrPage') }
    if (input.line !== undefined && kind !== 'file') return { ok: false, code: 'bad-args', message: englishT('extensions:api.lineRequiresFile') }
    if (input.at !== undefined && kind !== 'file') return { ok: false, code: 'bad-args', message: englishT('extensions:api.timeRequiresMedia') }
    if (input.itemId !== undefined && (kind === 'file' || kind === 'artifact'))
      return { ok: false, code: 'bad-args', message: englishT('extensions:api.itemIdUnsupported') }
    if (noWindowOpen() && (kind === 'panel' || kind === 'terminal' || kind === 'browser')) {
      // Nobody at a screen: the panel stays where it is, and the answer says so (REQ-007 AC5).
      const { answerWithoutWindow } = await import('../workspaceModel/windowless')
      const answered = await answerWithoutWindow(scope.workspaceId, method, input, callerActor ? { actorId: callerActor.id } : {})
      if (answered !== undefined) return answered
    }
    if (kind === 'extension') {
      const items = await import('../extensionData/extensionDataService')
      const result = await items.runExtensionHostOperation({ workspaceId: scope.workspaceId, caller: scope.caller as 'first-party' | 'terminal' | 'cate-agent',
        ...(callerActor ? { actor: callerActor } : {}), ...(scope.panelId ? { panelId: scope.panelId } : {}),
        ...(scope.userApprovedPanelAction ? { userApprovedPanelAction: true } : {}) }, 'open',
      { target: id, ...(input.itemId ? { record: input.itemId } : {}), show: true }) as Record<string, unknown>
      if (result.ok === false || result.error) return result as InvokeResult
      const panelShown = result.focused === true
      return { ...result, panelShown, targetShown: input.itemId ? result.recordShown === true : panelShown }
    }
    const deferReveal = () => deferAgentReveal(scope, args, callerActor)
    const pendingReveal = { ok: true, deferred: true, panelShown: false, targetShown: false }
    if (kind === 'panel' || kind === 'terminal' || kind === 'browser') {
      const matches = visiblePanelMatches(scope.workspaceId, callerActor, id)
      if (matches.length !== 1) return { ok: false, code: matches.length ? 'ambiguous-panel' : 'no-such-panel', message: englishT('extensions:api.panelAmbiguous') }
      const targetPanel = getWindowPanels().find(panel => panel.workspaceId === scope.workspaceId && panel.panelId === matches[0])
      if (kind === 'browser' && targetPanel?.type !== 'browser') return { ok: false, code: 'not-browser', message: englishT('extensions:api.panelMustBeBrowser') }
      if (kind === 'terminal') {
        if (targetPanel?.type !== 'terminal') return { ok: false, code: 'not-terminal', message: englishT('extensions:api.panelMustBeTerminal') }
        const denied = authorizeCateInvoke(scope, 'cate.terminal.read', { panelId: matches[0] })
        if (denied) return denied
        const access = resolvePanelAccess({ workspaceId: scope.workspaceId, actor: callerActor, checkClaim: scope.checkPanelClaim }, matches[0], 'read')
        if (!access.ok) return access.error
      }
      const win = targetPanel ? getWindow(targetPanel.ownerWindowId) : undefined
      if (!win || win.isDestroyed()) return { ok: false, code: 'no-host-window' }
      if (await deferReveal()) return pendingReveal
      if (kind === 'browser' && typeof input.itemId === 'string') {
        for (const command of ['scrollintoview', 'highlight']) {
          const result = await dispatchCateInvoke(scope, 'cate.browser.command', { panelId: matches[0], command: [command, input.itemId] }) as Record<string, unknown>
          if (result && typeof result === 'object' && (result.ok === false || result.error)) return result as InvokeResult
        }
      }
      focusWindow(win)
      const shown = await forwardToOwner(win.webContents, { extensionId: scope.extensionId, workspaceId: scope.workspaceId, panelId: scope.panelId ?? '', method,
        args: { kind, id: matches[0], panelId: matches[0], ...(input.itemId ? { itemId: input.itemId } : {}) }, ...actorPayload })
      return shown && typeof shown === 'object' ? { ...shown, target: { kind, id: matches[0] } } : shown
    }
    if (kind === 'file') {
      // Video Support REQ-030: a video or audio file opens in its player, and `at`
      // brings it to that time, paused.
      const media = mediaKindForPath(parseLocator(id).path)
      if (input.at !== undefined && !media) return { ok: false, code: 'bad-args', message: englishT('extensions:api.timeRequiresMedia') }
      if (input.at !== undefined && parseMediaTime(input.at) === null) return { ok: false, code: 'bad-args', message: englishT('extensions:api.timeFormat') }
      if (media && input.line !== undefined) return { ok: false, code: 'bad-args', message: englishT('extensions:api.mediaDoesNotTakeLine') }
      // PPTX Presentations REQ-014: the agent never opens a deck in an app (that would lock it); it shows a PDF instead.
      if (isPresentationPath(parseLocator(id).path)) return { ok: false, code: 'pptx/use-pdf', message: PPTX_USE_PDF_MESSAGE }
      if (await deferReveal()) return pendingReveal
      if (media) return showMediaFile(scope, id, input.at as MediaTimeInput | undefined)
      if (noWindowOpen()) {
        // Nobody at a screen: the file opens in the workspace, and the answer says so (REQ-007 AC5).
        const opened = await dispatchCateInvoke(scope, 'cate.editor.openFile', { path: id, ...(input.line ? { line: input.line } : {}), ...(input.page ? { page: input.page } : {}) }) as Record<string, unknown>
        if (opened.ok === false || opened.error) return opened as InvokeResult
        return { ok: true, panelId: typeof opened.panelId === 'string' ? opened.panelId : null, panelShown: false, targetShown: false, note: englishT('extensions:api.nobodyAtScreen') }
      }
      const opened = await dispatchCateInvoke(scope, 'cate.editor.openFile', { path: id, ...(input.line ? { line: input.line } : {}), ...(input.page ? { page: input.page } : {}) }) as Record<string, unknown>
      if (opened.ok === false || opened.error) return opened as InvokeResult
      const targetPanelId = typeof opened.panelId === 'string' ? opened.panelId : ''
      const displayed = targetPanelId ? await dispatchCateInvoke(scope, 'cate.show', { kind: 'panel', id: targetPanelId }) as { panelShown?: boolean } : undefined
      const shown = displayed?.panelShown === true
      return { ok: shown, panelId: targetPanelId || null, panelShown: shown, targetShown: shown && input.line === undefined && input.page === undefined,
        ...(input.line !== undefined ? { note: englishT('extensions:api.lineNotConfirmed') } : {}),
        ...(input.page !== undefined ? { note: englishT('extensions:api.pageNotConfirmed') } : {}) }
    }
    if (kind === 'artifact') {
      const listed = await dispatchCateInvoke(scope, 'cate.artifact.list', {}) as { ok?: boolean; error?: unknown; artifacts?: Array<{ id: string }> }
      if (listed.ok === false || listed.error) return listed as InvokeResult
      if (!listed.artifacts?.some(artifact => artifact.id === id)) return { ok: false, code: 'not-found', message: englishT('extensions:api.artifactMissing') }
      const targetPanel = getWindowPanels().find(panel => panel.workspaceId === scope.workspaceId && panel.type === 'artifact' && panel.artifactId === id)
      const win = targetPanel ? getWindow(targetPanel.ownerWindowId) : getActiveMainWindow()
      if (!win || win.isDestroyed()) return { ok: false, code: 'no-host-window' }
      if (await deferReveal()) return pendingReveal
      focusWindow(win)
      const shown = await forwardToOwner(win.webContents, { extensionId: scope.extensionId, workspaceId: scope.workspaceId, panelId: scope.panelId ?? '', method,
        args: { kind, id }, ...actorPayload })
      return shown
    }
    if (kind !== 'board' && kind !== 'map') return { ok: false, code: 'bad-args', message: englishT('extensions:api.targetKindUnsupported') }
    const readMethod = kind === 'board' ? 'cate.board.show' : 'cate.map.show'
    const read = await dispatchCateInvoke(scope, readMethod, { [kind]: id }) as Record<string, unknown>
    if (read.ok === false || read.error) return read as InvokeResult
    const resource = read[kind] as { id?: unknown } | undefined
    if (typeof resource?.id !== 'string') return { ok: false, code: 'not-found', message: englishT('extensions:api.itemMissing') }
    const targetPanel = getWindowPanels().find(panel => panel.workspaceId === scope.workspaceId && (kind === 'board' ? panel.boardId : panel.mapId) === resource.id)
    const win = targetPanel ? getWindow(targetPanel.ownerWindowId) : getActiveMainWindow()
    if (!win || win.isDestroyed()) return { ok: false, code: 'no-host-window' }
    if (await deferReveal()) return pendingReveal
    focusWindow(win)
    const shown = await forwardToOwner(win.webContents, { extensionId: scope.extensionId, workspaceId: scope.workspaceId, panelId: scope.panelId ?? '', method,
      args: { kind, id: resource.id, ...(input.itemId ? { itemId: input.itemId } : {}), ...(targetPanel ? { panelId: targetPanel.panelId } : {}) }, ...actorPayload })
    return shown && typeof shown === 'object'
      ? { ...shown, target: { kind, id: resource.id, ...(input.itemId ? { itemId: input.itemId } : {}) } }
      : shown
  }
  if (method === 'cate.panel.close') {
    const target = (args as { panelId?: unknown } | null)?.panelId
    if (typeof target === 'string' && visiblePanelMatches(scope.workspaceId, callerActor, target).length > 1) {
      return panelGateError('ambiguous-panel', englishT('extensions:api.ambiguousVisiblePanel', { name: String(target) }))
    }
  }
  if (['cate.agent.overview', 'cate.agent.setGoal', 'cate.agent.spawn', 'cate.agent.spawnMany', 'cate.agent.wait', 'cate.agent.return', 'cate.agent.terminate'].includes(method)) {
    const { dispatchTeamMethod } = await import('../agents/teamApi')
    return dispatchTeamMethod(scope, method, args)
  }
  if (method.startsWith('cate.artifact.')) {
    const { runArtifactHostOperation } = await import('../artifacts/artifactService')
    // The built-in agent is a chat; a terminal agent using the CLI is not (REQ-011.3).
    const chat = scope.caller === 'cate-agent'
    const originPanelId = (scope.panelId && codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId) || scope.panelId
    return runArtifactHostOperation(scope.workspaceId, { actorId: callerActor?.id ?? null, chat },
      method.slice('cate.artifact.'.length), args, { ...(originPanelId ? { originPanelId } : {}),
        ...(recording.enabled ? { recordAccess: (value: { id: string; name: string }) => recording.startSurface('artifact', value) } : {}) }) as Promise<InvokeResult>
  }
  // Extensions (stage 3): the data commands, the agent's extension commands, and a panel's own context.
  if (method.startsWith('cate.data.') || method.startsWith('cate.extension.') || EXTENSION_PANEL_METHODS.includes(method)) {
    const items = await import('../extensionData/extensionDataService')
    const trusted = scope.caller === 'first-party' || scope.caller === 'terminal' || scope.caller === 'cate-agent'
    const originPanelId = (scope.panelId && codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId) || scope.panelId
    const chatSession = scope.caller === 'cate-agent' && scope.panelId && callerActor
      && scope.actorSessionKey === cateAgentEndpointKey(scope.workspaceId, scope.panelId) ? scope.panelId : undefined
    const host: import('../extensionData/extensionDataService').ExtensionHostCaller = {
      workspaceId: scope.workspaceId, caller: trusted ? scope.caller as 'first-party' | 'terminal' | 'cate-agent' : 'extension',
      ...(callerActor ? { actor: callerActor } : {}), ...(trusted ? {} : { extensionId: scope.extensionId }), ...(originPanelId ? { panelId: originPanelId } : {}),
      ...(trusted && scope.originCwd ? { originCwd: scope.originCwd } : {}),
      ...(scope.onSourceWait && { onSourceWait: scope.onSourceWait }),
      ...(scope.userApprovedPanelAction ? { userApprovedPanelAction: true } : {}),
      ...(scope.screen?.shown ? { shownOnScreen: scope.screen.shown } : {}),
      ...(scope.caller === 'cate-agent' && { selectedItem: voiceSelection(scope.workspaceId, scope.actorSessionKey)?.item }),
      ...(chatSession && { attachedItem: (id: string) => {
        const panelId = attachedChatForSession(scope.workspaceId, chatSession)?.attachedToPanelId
        return !!panelId && getWindowPanels().some(panel => panel.workspaceId === scope.workspaceId
          && panel.panelId === panelId && panel.type === 'extension' && panel.extensionItemId === id)
      } }),
    }
    if (method.startsWith('cate.data.')) return items.runDataHostOperation(host, method.slice('cate.data.'.length), args, recording.enabled ? value => recording.startSurface('instance', value) : undefined) as Promise<InvokeResult>
    if (method.startsWith('cate.extension.')) {
      const result = await items.runExtensionHostOperation(host, method.slice('cate.extension.'.length), args) as InvokeResult
      if (recording.enabled && method === 'cate.extension.open' && result && typeof result === 'object') {
        const item = (result as { item?: { id?: unknown; name?: unknown } }).item
        if (typeof item?.id === 'string' && typeof item.name === 'string') recording.startSurface('instance', { id: item.id, name: item.name })
      }
      return result
    }
    if (trusted) return unsupported(method)
    return items.runPanelHostOperation(host, method, args && typeof args === 'object' ? args as Record<string, unknown> : {}) as Promise<InvokeResult>
  }
  if (method.startsWith(`${TOOL_MANIFEST.map.hostNamespace}.`)) {
    if (!callerActor || !scope.actorSessionKey) return { ok: false, code: 'no-actor', message: englishT('extensions:api.mapNeedsIdentity', { command: String(BRAND.pinned.cliCommand), commandAlias: String(BRAND.pinned.cliCommand) }) }
    const [{ runMapOperation }, { voiceActors }] = await Promise.all([import('../maps/mapService'), import('../voice/voiceActors')])
    // Voice REQ-020 c10: a voice conversation's agent acts with the human's map access.
    const humanAccess = callerActor.kind === 'agent' && voiceActors.has(callerActor.id)
    return runMapOperation(scope.workspaceId, { actor: callerActor, sessionKey: scope.actorSessionKey, ...(humanAccess ? { humanAccess: true } : {}) },
      method.slice(TOOL_MANIFEST.map.hostNamespace.length + 1) as import('../../shared/maps').MapOperation, args as never, { originPanelId: (scope.panelId && codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId) || scope.panelId, ...(recording.enabled ? { recordAccess: (value: { id: string; name: string }) => recording.startSurface('map', value) } : {}) })
  }
  if (method.startsWith(`${TOOL_MANIFEST.board.hostNamespace}.`)) {
    if (!callerActor || !scope.actorSessionKey) return { ok: false, code: 'no-actor', message: englishT('extensions:api.boardNeedsIdentity', { command: String(BRAND.pinned.cliCommand), commandAlias: String(BRAND.pinned.cliCommand) }) }
    const { runBoardOperation } = await import('../boards/boardService')
    const operation = method.slice(TOOL_MANIFEST.board.hostNamespace.length + 1) as import('../../shared/boards').BoardOperation
    const selectedBoard = scope.caller === 'cate-agent' ? voiceSelection(scope.workspaceId, scope.actorSessionKey)?.board : undefined
    const caller = { actor: callerActor, sessionKey: scope.actorSessionKey, ...(selectedBoard && { selectedBoard }) }
    const originPanelId = (scope.panelId && codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId) || scope.panelId
    if ((operation as string) === 'todo') {
      const { resolveWorkspaceTodoBoard } = await import('../boards/todoBoardRuntime')
      return resolveWorkspaceTodoBoard(scope.workspaceId, caller, { create: (args as { create?: unknown } | null)?.create !== false, originPanelId })
    }
    // Phase 12.2 R6: the boards and maps the prompt lists each turn.
    if ((operation as string) === 'resources') {
      const { agentResourceList } = await import('../agents/workerResourcesRuntime')
      return agentResourceList(scope.workspaceId, caller)
    }
    return recording.enabled
      ? runBoardOperation(scope.workspaceId, caller, operation, args as never, { recordAccess: value => recording.startSurface('board', value), originPanelId })
      : runBoardOperation(scope.workspaceId, caller, operation, args as never, { originPanelId })
  }

  if (method.startsWith('cate.lock.')) {
    return dispatchLockMethod(scope.workspaceId, callerActor && scope.actorSessionKey ? {
      actorId: callerActor.id, sessionKey: scope.actorSessionKey,
      displayName: callerActor.displayName, kind: callerActor.kind,
    } : undefined, method, args)
  }


  // Scope/enablement authorization is a separate axis and intentionally runs
  // first. For an authorized panel target, REQ-038's three gates then run in
  // their normative order: visibility -> action kind -> claim. A matching proof
  // means the reverse ingress already ran this exact resolver before dispatch.
  const panelAccess = panelAccessForInvoke(method, args, scope.workspaceId, callerActor)
  if (panelAccess && !hasPanelAccessProof(scope, panelAccess)) {
    const access = resolvePanelAccess({
      workspaceId: scope.workspaceId,
      actor: callerActor,
      checkClaim: scope.checkPanelClaim,
    }, panelAccess.panelId, panelAccess.action)
    if (!access.ok) return access.error
  }
  if (panelAccess && !['cate.panel.close', 'cate.panel.messages', 'cate.panel.requestClaim'].includes(method)
    && !method.startsWith('cate.browser.') && !method.startsWith('cate.terminal.')) recording.startPanel(panelAccess.panelId)

  const { extensionId, workspaceId, panelId } = scope
  const trustedCaller = scope.caller === 'first-party'
    || scope.caller === 'terminal'
    || scope.caller === 'cate-agent'

  if (method === 'cate.panel.messages') {
    const targetId = panelAccess?.panelId ?? ''
    const target = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === targetId)
    if (!target || target.type !== 'cateAgent') return { ok: false, code: 'unsupported-panel-type', message: englishT('extensions:api.nativePiRequired') }
    recording.startPanel(targetId)
    try {
      const { getPanelMessages } = await import('../agents/panelMessages')
      return await getPanelMessages(workspaceId, targetId, args)
    } catch (error) {
      const failure = error as { code?: string; chats?: unknown }
      return { ok: false, code: failure.code ?? 'transcript-unavailable', message: error instanceof Error ? error.message : String(error),
        ...(failure.chats ? { chats: failure.chats } : {}) }
    }
  }

  if (method === 'cate.panel.requestClaim') {
    if (!callerActor || !scope.actorSessionKey) return { ok: false, code: 'no-actor', message: englishT('extensions:api.actorIdentityRequired') }
    const input = (args ?? {}) as { panelId?: unknown; narrative?: unknown }
    const panel = typeof input.panelId === 'string' ? resolveInterruptPanel(workspaceId, toActorTriple(callerActor), input.panelId) : undefined
    if (!panel) return { ok: false, code: 'no-such-panel', message: englishT('extensions:api.panelMissing') }
    try {
      const { getTakeOver } = await import('../agents/takeOver')
      const asker = panel.type === 'terminal' && scope.caller === 'cate-agent' && scope.panelId
        ? quickSource ?? codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId ?? scope.panelId : scope.panelId
      return (await getTakeOver()).requestClaim({ actor: callerActor, workspaceId, sessionKey: scope.actorSessionKey, panelId: asker }, panel.panelId, input.narrative as string)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (typeof code !== 'string') throw error
      return { ok: false, code, message: error instanceof Error ? error.message : String(error) }
    }
  }

  if (method === 'cate.tools.propose') {
    if (!callerActor) return { error: 'no-actor', method }
    const input = args as { proposal?: unknown; callId?: unknown } | undefined
    if (typeof input?.callId !== 'string' || !input.callId) return { error: 'INVALID_ARGS', method }
    try {
      return await toolProposals.propose({ actorId: callerActor.id, workspaceId, callRef: input.callId, signal: scope.toolSignal }, input.proposal)
    } catch {
      return { error: 'INVALID_ARGS', method }
    }
  }

  if (method.startsWith('cate.tools.')) {
    const terminal = scope.caller === 'terminal' ? scope.terminalToolCaller : undefined
    const embedded = scope.caller === 'cate-agent' && callerActor && scope.panelId
      ? { actor: toActorTriple(callerActor), panelId: scope.panelId,
          surfaceId: codingManager.callerForPanel?.(scope.panelId)?.physicalPanelId }
      : undefined
    const caller = terminal ?? embedded
    if (!caller) return { error: 'no-actor', method }
    return dispatchExternalTools(agentExternalTools, {
      ...caller, workspaceId: scope.workspaceId, callerKind: terminal ? 'terminal' : 'agent',
      onApproval: scope.onToolApproval, signal: scope.toolSignal,
    }, method, args)
  }

  if (method === 'cate.ask.create') {
    if (!callerActor) {
      return {
        ok: false,
        code: 'no-actor',
        message: cliText('app.askNeedsIdentity'),
      }
    }
    const input = (args ?? {}) as Record<string, unknown>
    if (Object.prototype.hasOwnProperty.call(input, 'tier')) {
      log.warn('[interrupts] ignored caller-supplied tier for cate.ask.create')
    }
    const reason = input.reason === undefined ? 'disambiguate-input' : input.reason
    if (!['authorize', 'disambiguate-goal', 'disambiguate-input', 'acquire'].includes(String(reason))) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.reasonUnknown') }
    }
    if (!Array.isArray(input.questions) || input.questions.length !== 1) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.oneQuestion') }
    }
    const question = input.questions[0] as Record<string, unknown>
    if (!question || typeof question !== 'object' || typeof question.text !== 'string' || !question.text) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.oneQuestion') }
    }
    if (question.choices !== undefined && (!Array.isArray(question.choices)
      || question.choices.length > 20 || question.choices.some(choice => typeof choice !== 'string'))) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.invalidChoices') }
    }
    const hasTimeout = input.timeoutSeconds !== undefined
    const hasDisposition = input.onTimeout !== undefined
    if (hasTimeout !== hasDisposition || (hasTimeout && (typeof input.timeoutSeconds !== 'number'
      || !Number.isFinite(input.timeoutSeconds) || input.timeoutSeconds <= 0
      || !['proceed', 'abandon', 'escalate'].includes(String(input.onTimeout))))) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.invalidTimeout') }
    }
    if ((input.narrative !== undefined && typeof input.narrative !== 'string') || (input.cardId !== undefined && typeof input.cardId !== 'string')) return { ok: false, code: 'bad-args', message: englishT('extensions:api.invalidNarrativeOrCard') }
    let surfaceId: string | undefined
    if (input.panelId !== undefined || reason === 'acquire') {
      if (typeof input.panelId !== 'string') return { ok: false, code: 'usage', message: englishT('extensions:api.panelMissingLowercase') }
      let target = resolveInterruptPanel(workspaceId, toActorTriple(callerActor), input.panelId, reason === 'acquire')
      if (!target) {
        // Same fresh-panel race as list/focus/close: a panel the active renderer
        // already shows (and `cate panel list` already returns) may not have
        // reached main's union through the debounced report yet. Read the
        // renderer's live rows, record the one match provisionally and resolve
        // again; the next full report replaces the provisional row.
        const local = await scope.forward({ extensionId, workspaceId, panelId: panelId ?? '', method: 'cate.panel.list', args: {} })
        const win = getActiveMainWindow()
        if (Array.isArray(local) && win && !win.isDestroyed()) {
          const known = new Set(getWindowPanels().map(panel => panel.panelId))
          const rows = (local as Array<Record<string, unknown>>).filter(row => typeof row.panelId === 'string' && typeof row.type === 'string' && !known.has(row.panelId))
          for (const row of rows) {
            upsertWindowPanel(win.id, {
              panelId: row.panelId as string, type: row.type as PanelType, workspaceId,
              title: typeof row.title === 'string' ? row.title : row.type as string,
              ...(typeof row.name === 'string' ? { name: row.name } : {}),
              ...(typeof row.owner === 'string' ? { owner: row.owner } : {}),
              ...(typeof row.creatorActorId === 'string' ? { creatorActorId: row.creatorActorId } : {}),
              ...(row.browserJar === 'authenticated' || row.browserJar === 'research' ? { browserJar: row.browserJar } : {}),
              ...(typeof row.url === 'string' ? { url: row.url } : {}),
              ...(typeof row.filePath === 'string' ? { filePath: row.filePath } : {}),
              focused: row.focused === true,
            })
          }
          target = resolveInterruptPanel(workspaceId, toActorTriple(callerActor), input.panelId, reason === 'acquire')
        }
      }
      if (!target) return { ok: false, code: 'usage', message: englishT('extensions:api.panelMissingLowercase') }
      surfaceId = target.panelId
    }
    try {
      const record = getInterruptStore().create({
        actor: toActorTriple(callerActor),
        ...(typeof input.narrative === 'string' ? { narrative: input.narrative } : {}),
        ...(typeof input.cardId === 'string' ? { sourceCard: input.cardId } : {}),
        workspaceId,
        source: 'cate-ask',
        payload: {
          questions: [{
            text: question.text,
            ...(Array.isArray(question.choices) ? { choices: [...question.choices] as string[] } : {}),
            ...(question.multi === true ? { multi: true } : {}),
          }],
        },
        reason: reason as 'authorize' | 'disambiguate-goal' | 'disambiguate-input' | 'acquire',
        reversibility: input.irreversible === true ? 'irreversible' : 'reversible',
        ...(surfaceId ? { surfaceId } : {}),
        ...(panelId ? { askerPanelId: panelId } : {}),
        ...(hasTimeout ? {
          timeoutMs: (input.timeoutSeconds as number) * 1_000,
          onTimeout: input.onTimeout as 'proceed' | 'abandon' | 'escalate',
        } : {}),
      })
      if (record.sourceCard) {
        const { flushBoardInterrupts } = await import('../interrupts/ipcInterrupts')
        await flushBoardInterrupts()
      }
      return { id: record.id }
    } catch (error) {
      if (reason === 'acquire' && !(error as { code?: string }).code) return { ok: false, code: 'usage', message: englishT('extensions:api.panelMissingLowercase') }
      return { ok: false, code: (error as { code?: string }).code ?? 'usage', message: error instanceof Error ? error.message : String(error) }
    }
  }

  if (method === 'cate.ask.wait') {
    const input = (args ?? {}) as { id?: unknown; timeoutSeconds?: unknown }
    if (typeof input.id !== 'string') return { ok: false, code: 'usage', message: englishT('extensions:api.idRequired') }
    const timeoutSeconds = input.timeoutSeconds === undefined ? 60 : input.timeoutSeconds
    if (typeof timeoutSeconds !== 'number' || !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.timeoutPositive') }
    }
    if (timeoutSeconds > 60) return { ok: false, code: 'usage', message: englishT('extensions:api.timeoutLimit') }
    const authority = getInterruptStore()
    const visible = () => {
      const record = authority.get(input.id as string)
      return record && callerActor && record.actor.id === callerActor.id && record.workspaceId === workspaceId
        ? record
        : undefined
    }
    const result = (record: NonNullable<ReturnType<typeof visible>>) => ({
      pending: false as const,
      resolution: record.resolution,
      ...(mergedPeers(record, authority.list()).length ? { mergedWith: mergedPeers(record, authority.list()).map(peer => peer.id) } : {}),
      ...(record.answer ? { answer: record.answer } : {}),
      ...(record.resolution === 'timeout' && record.onTimeout ? { disposition: record.onTimeout } : {}),
    })
    const current = visible()
    if (!current) return { error: englishT('extensions:api.notFound') }
    if (current.state !== 'pending') return result(current)
    return new Promise(resolve => {
      let settled = false
      const finish = (value: InvokeResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unsubscribe()
        resolve(value)
      }
      const unsubscribe = authority.subscribe((record, event) => {
        if (event === 'resolved' && record.id === input.id) {
          const resolved = visible()
          if (resolved) finish(result(resolved))
        }
      })
      const timer = setTimeout(() => finish({ pending: true }), timeoutSeconds * 1_000)
      timer.unref?.()
      const afterSubscribe = visible()
      if (!afterSubscribe) finish({ error: englishT('extensions:api.notFound') })
      else if (afterSubscribe.state !== 'pending') finish(result(afterSubscribe))
    })
  }

  if (method === 'cate.notify') {
    if (!callerActor) {
      return {
        ok: false,
        code: 'no-actor',
        message: cliText('app.askNeedsIdentity'),
      }
    }
    const input = (args ?? {}) as { message?: unknown }
    if (typeof input.message !== 'string' || !input.message) {
      return { ok: false, code: 'usage', message: englishT('extensions:api.messageRequired') }
    }
    const record = getInterruptStore().create({
      actor: toActorTriple(callerActor),
      workspaceId,
      source: 'notify',
      reason: 'inform',
      payload: { message: input.message },
      ...(panelId ? { askerPanelId: panelId } : {}),
    })
    if (!record.suppressed && getSetting('notificationsEnabled') === true && (scope.caller === 'cate-agent' || getSetting('cliNotifyEnabled') === true)) {
      try { showOsNotification({ title: callerActor.displayName, body: input.message }) } catch { /* best effort */ }
    }
    return { ok: true, id: record.id }
  }

  if (method.startsWith('cate.actor.')) {
    const sessionKey = scope.actorSessionKey
    if (!sessionKey) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
    const actorArgs = (args ?? {}) as { actorId?: unknown; displayName?: unknown }
    try {
      switch (method) {
        case 'cate.actor.whoami':
          return actorStore.whoami(sessionKey)
        case 'cate.actor.list': {
          const caller = actorStore.actorForSession(sessionKey)
            ?? actorStore.listActiveActors().find((actor) => actor.id === scope.actorId)
          if (!caller) return actorStore.listActiveActors()
          const options = (args ?? {}) as { tree?: boolean; all?: boolean }
          const visible = options.all
            ? actorStore.listActors().filter(actor => actor.id === caller.id || actorCapabilityStore.hasCapability(caller.id, 'observe', actor.id)).map(actor => actor.id === caller.id ? { ...actor, isSelf: true as const } : actor)
            : actorOperations.listActors(caller)
          if (!options.tree) return visible
          const byId = new Map(visible.map(actor => [actor.id, actor]))
          if (!options.all) {
            for (const actor of [...visible]) {
              let parentId = actor.parentActorId
              const seen = new Set<string>()
              while (parentId && !seen.has(parentId)) {
                seen.add(parentId)
                const parent = actorStore.getActor(parentId)
                if (!parent || (parent.id !== caller.id && !actorCapabilityStore.hasCapability(caller.id, 'observe', parent.id))) break
                if (!byId.has(parent.id)) { visible.push(parent); byId.set(parent.id, parent) }
                parentId = parent.parentActorId
              }
            }
          }
          const visited = new Set<string>()
          const tree: Array<Actor & { treeDepth: number }> = []
          const visit = (actor: Actor, depth: number) => {
            if (visited.has(actor.id)) return
            visited.add(actor.id)
            tree.push({ ...actor, treeDepth: depth })
            for (const child of visible) if (child.parentActorId === actor.id) visit(child, depth + 1)
          }
          for (const actor of visible) if (!actor.parentActorId || !byId.has(actor.parentActorId)) visit(actor, 0)
          for (const actor of visible) if (!visited.has(actor.id)) visit(actor, 0)
          return tree
        }
        case 'cate.actor.capabilities': {
          const caller = actorStore.actorForSession(sessionKey)
          if (!caller) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          const requestedActor = typeof actorArgs.actorId === 'string'
            ? actorStore.getActor(actorArgs.actorId)
            : undefined
          if (typeof actorArgs.actorId === 'string' && !requestedActor) {
            return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          }
          return actorOperations.listCapabilities(caller, requestedActor ?? caller)
        }
        case 'cate.actor.status': {
          const caller = actorStore.actorForSession(sessionKey)
          if (!caller) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          const requestedActor = typeof actorArgs.actorId === 'string'
            ? actorStore.getActor(actorArgs.actorId)
            : undefined
          if (!requestedActor) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          const visibleTarget = scope.currentTargetId && wouldSee(caller.id, scope.currentTargetId)
            ? scope.currentTargetId
            : undefined
          return { ...actorOperations.status(caller, requestedActor, workspaceId, visibleTarget), parentActorId: requestedActor.parentActorId ?? null, workers: teamStore.childrenOf(requestedActor.id).filter(actor => !actor.endedAt).length }
        }
        case 'cate.actor.history': {
          const caller = actorStore.actorForSession(sessionKey)
          if (!caller) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          const requestedActor = typeof actorArgs.actorId === 'string'
            ? actorStore.getActor(actorArgs.actorId)
            : undefined
          if (!requestedActor) return { ok: false, code: 'no-such-actor', message: englishT('extensions:api.actorMissing') }
          return actorOperations.actorHistory(caller, requestedActor, workspaceId)
        }
        case 'cate.actor.name':
          if (typeof actorArgs.displayName !== 'string') return { ok: false, code: 'bad-args', message: englishT('extensions:api.displayNameRequired') }
          if (actorStore.actorForSession(sessionKey)?.kind === 'human') {
            return {
              ok: false,
              code: 'human-settings-only',
              message: cliText('app.renameHumanInSettings'),
            }
          }
          return actorStore.renameSelf(sessionKey, actorArgs.displayName)
        case 'cate.actor.rename':
          if (typeof actorArgs.actorId !== 'string' || typeof actorArgs.displayName !== 'string') {
            return { ok: false, code: 'bad-args', message: englishT('extensions:api.actorAndDisplayNameRequired') }
          }
          return actorStore.renameAsHuman(sessionKey, actorArgs.actorId, actorArgs.displayName)
        default:
          return unsupported(method)
      }
    } catch (error) {
      const actorError = error as { code?: unknown; message?: unknown }
      return {
        ok: false,
        code: typeof actorError.code === 'string' ? actorError.code : 'actor-operation-failed',
        message: typeof actorError.message === 'string' ? actorError.message : englishT('extensions:api.actorFailed'),
      }
    }
  }

  if (method.startsWith('cate.codingAgent.')) {
    const name = method.slice('cate.codingAgent.'.length)
    let operationCaller: Actor | undefined
    if (name === 'create' || name === 'stop') {
      operationCaller = (scope.actorSessionKey
        ? actorStore.actorForSession(scope.actorSessionKey)
        : undefined) ?? (scope.actorId ? actorStore.getActor(scope.actorId) : undefined)
      if (!operationCaller) {
        return { ok: false, code: 'no-actor-binding', message: englishT('extensions:api.actorMissing') }
      }
      if (name === 'create') {
        try {
          actorOperations.requireSpawn(operationCaller)
        } catch (error) {
          const gateError = error as { code?: unknown; message?: unknown }
          return {
            ok: false,
            code: typeof gateError.code === 'string' ? gateError.code : 'actor-operation-failed',
            message: typeof gateError.message === 'string' ? gateError.message : englishT('extensions:api.actorFailed'),
          }
        }
      }
    }
    const routedArgs: Record<string, unknown> = {
      ...((args ?? {}) as Record<string, unknown>),
      _cateOriginCwd: scope.originCwd,
      ...(name === 'create' && scope.actorId ? { creatorActorId: scope.actorId } : {}),
    }
    const ownerPanelId = panelId ?? ''
    // Every run is kept by main, with or without a window (Always-On Server REQ-007 AC3).
    const { codingAgents } = await import('../workspaceModel/windowless')
    await codingAgents.load(workspaceId)
    if (name === 'stop') {
      const workerPanelId = typeof routedArgs.runId === 'string' ? codingAgents.panelOfRun(workspaceId, ownerPanelId, routedArgs.runId) : undefined
      const workerActor = workerPanelId
        ? actorStore.actorForSession(cateAgentEndpointKey(workspaceId, workerPanelId))
        : undefined
      if (!operationCaller || !workerActor) {
        return { error: 'coding-agent-not-found', method }
      }
      try {
        actorOperations.requireTerminate(operationCaller, workerActor)
      } catch (error) {
        const gateError = error as { code?: unknown; message?: unknown }
        return {
          ok: false,
          code: typeof gateError.code === 'string' ? gateError.code : 'actor-operation-failed',
          message: typeof gateError.message === 'string' ? gateError.message : englishT('extensions:api.actorFailed'),
        }
      }
    }
    // A window open draws a new run's terminal; with none, main starts it.
    const createInWindow = async (createArgs: Record<string, unknown>) => {
      const drawn = await scope.forward({ extensionId, workspaceId, panelId: ownerPanelId, method, args: createArgs })
      const error = drawn && typeof drawn === 'object' && 'error' in drawn ? String((drawn as { error: unknown }).error) : undefined
      if (error === 'no-host-window' || error === 'no-owner') return null
      if (error !== undefined) return { ok: false as const, error }
      return { ok: true as const, result: drawn }
    }
    const outcome = await codingAgents.answer(workspaceId, ownerPanelId, name, routedArgs, {
      actorId: scope.actorId,
      ...(name === 'create' ? { createInWindow } : {}),
    })
    return outcome.ok ? outcome.result as InvokeResult : { error: outcome.error, method }
  }

  // Storage (handled in main, backed by storage.ts). Routed by prefix — mirrors
  // requiredScopeFor's storage.* branch — so dispatchStorage's switch is the sole
  // enumeration of the six storage methods.
  if (method.startsWith('cate.storage.')) {
    return await dispatchStorage(method, panelId ?? '', args, extensionId, workspaceId)
  }

  // Browser control routes to the OWNER window of an addressed panel. The one
  // unaddressed compatibility path is browser.open for a caller with no actor;
  // an explicit newPanel request is also unaddressed because it creates rather
  // than selects a panel. Actor-bound requests for existing panels are resolved
  // strictly in the reverse endpoint before they reach this layer (REQ-028).
  if (method.startsWith('cate.browser.')) {
    const a = (args ?? {}) as {
      panelId?: string
      newPanel?: boolean
      newTab?: boolean
      tabId?: string
      creatorActorId?: string
      name?: string
    }
    const requestedPanelId = typeof a.panelId === 'string' ? a.panelId : undefined
    const active = !requestedPanelId && method === 'cate.browser.open'
      && (!scope.actorId || a.newPanel === true)
      ? quickWindow ?? getActiveMainWindow()
      : undefined
    const target = active && !active.isDestroyed()
      ? { wc: active.webContents, ownerWindowId: active.id }
      : resolvePanelTargetWindow(requestedPanelId, 'browser')
    if ('error' in target && noWindowOpen() && (trustedCaller || await ensureConsent(extensionId, 'browser', scope))) {
      // Nobody at a screen: a page is placed in the workspace and loads when a screen shows it (REQ-007).
      const { answerWithoutWindow } = await import('../workspaceModel/windowless')
      const answered = await answerWithoutWindow(workspaceId, method, { ...a, creatorActorId: callerActor?.id ?? a.creatorActorId }, callerActor ? { actorId: callerActor.id } : {})
      // A page the workspace doesn't have keeps the usual answer.
      if (answered !== undefined && !(answered && typeof answered === 'object' && (answered as { error?: unknown }).error === 'browser-not-found')) return answered
    }
    if ('error' in target) return { error: target.error, method }
    // Two flavors of the same gate: extensions get a one-time-per-session
    // consent prompt (mirroring agent); the first-party CLI was already checked
    // against its Browser read/control cells above, so it needs no prompt.
    if (!trustedCaller && !(await ensureConsent(extensionId, 'browser', scope))) {
      return { error: 'consent-denied', method }
    }
    const forwardBrowser = (name: string, input: unknown) => forwardToOwner(target.wc, {
      extensionId, workspaceId, panelId: panelId ?? '', method: name, args: input, ...actorPayload,
    })
    const selecting = method === 'cate.browser.tabSelect' || method === 'cate.browser.tabClose'
    let browserArgs = args
    if (method === 'cate.browser.tabs' || selecting) {
      if (selecting && (typeof a.tabId !== 'string' || !a.tabId)) return { error: 'tabId-required', method }
      const stack = await forwardBrowser('cate.browser.tabs', { panelId: requestedPanelId })
      if (!stack || typeof stack !== 'object' || !('tabs' in stack) || !Array.isArray(stack.tabs)) return stack
      const context = { workspaceId, actor: callerActor, checkClaim: scope.checkPanelClaim }
      const tabs = (stack.tabs as Array<{ id: string }>).filter(tab => resolvePanelAccess(context, tab.id, 'read').ok)
      if (!selecting) {
        if (requestedPanelId) recording.startPanel(requestedPanelId)
        return { ...stack, tabs }
      }
      const resolved = resolveTabId(tabs, a.tabId!)
      if ('error' in resolved) return { error: resolved.error, method }
      const access = resolvePanelAccess(context, resolved.tabId, 'write')
      if (!access.ok) return access.error
      recording.startPanel(resolved.tabId)
      browserArgs = { ...a, tabId: resolved.tabId, exactTabId: true }
    }
    const opensTab = method === 'cate.browser.tabNew' || (method === 'cate.browser.open' && a.newTab === true && a.newPanel !== true)
    if (opensTab) browserArgs = { ...a, creatorActorId: callerActor?.id }
    if (requestedPanelId && !selecting) recording.startPanel(requestedPanelId)
    const result = await forwardBrowser(method, browserArgs)
    if ((opensTab || (method === 'cate.browser.open' && !a.panelId)) && result && typeof result === 'object') {
      const opened = result as { panelId?: unknown; url?: unknown }
      if (typeof opened.panelId === 'string') {
        const source = opensTab ? getWindowPanels().find(panel => panel.panelId === requestedPanelId && panel.workspaceId === workspaceId) : undefined
        upsertWindowPanel(target.ownerWindowId, {
          panelId: opened.panelId,
          type: 'browser',
          title: typeof opened.url === 'string' ? opened.url : t('common:defaults.panelTitle.browser'),
          workspaceId,
          url: typeof opened.url === 'string' ? opened.url : '',
          focused: false,
          creatorActorId: opensTab ? callerActor?.id : typeof a.creatorActorId === 'string' ? a.creatorActorId : undefined,
          browserJar: opensTab ? source?.browserJar ?? DEFAULT_BROWSER_JAR : 'research',
          name: !opensTab && typeof a.name === 'string' ? a.name : undefined,
        })
      }
    }
    return result
  }

  // Terminal control: route to the OWNER window of the addressed terminal panel
  // (args.panelId), or the active main window when unaddressed (`read` resolves
  // the focused terminal renderer-side). Both halves are permission cells
  // (Global Settings → Terminal agents), checked above: Read (on by default —
  // scrollback may hold printed secrets) and Control (OFF by default — keystrokes
  // into a live shell).
  if (method.startsWith('cate.terminal.')) {
    const isSpawn = method === 'cate.terminal.spawn'
    if (isSpawn) {
      if (!callerActor) return { ok: false, code: 'no-actor-binding', message: cliText('app.terminalSpawnNeedsIdentity') }
      if (!actorCapabilityStore.hasCapability(callerActor.id, 'spawn')) {
        return { ok: false, code: 'capability-missing', message: cliText('app.terminalSpawnNeedsGrant') }
      }
    }
    const creatorActorId = isSpawn ? callerActor?.id : undefined
    const a = (args ?? {}) as {
      panelId?: string
      name?: string
    }
    const requestedPanelId = typeof a.panelId === 'string' ? a.panelId : undefined
    const active = !requestedPanelId && isSpawn
      ? quickWindow ?? getActiveMainWindow()
      : undefined
    const target = active && !active.isDestroyed()
      ? { wc: active.webContents, ownerWindowId: active.id }
      : resolvePanelTargetWindow(requestedPanelId, 'terminal')
    if ('error' in target && noWindowOpen()) {
      // Nobody at a screen: the terminal starts in the server app and is kept with
      // the workspace; reads and keys go to it there (REQ-007, REQ-008).
      const { answerWithoutWindow } = await import('../workspaceModel/windowless')
      const answered = await answerWithoutWindow(workspaceId, method, creatorActorId ? { ...a, creatorActorId } : args, callerActor ? { actorId: callerActor.id } : {})
      // A terminal the workspace doesn't have keeps the usual answer.
      if (answered !== undefined && !(answered && typeof answered === 'object' && (answered as { error?: unknown }).error === 'terminal-not-found')) {
        if (requestedPanelId) recording.startPanel(requestedPanelId)
        return answered
      }
    }
    if ('error' in target) return { error: target.error, method }
    if (requestedPanelId) recording.startPanel(requestedPanelId)
    const result = await forwardToOwner(target.wc, {
      extensionId, workspaceId, panelId: panelId ?? '', method,
      args: creatorActorId ? { ...a, creatorActorId } : args, ...actorPayload,
    })
    if (isSpawn && result && typeof result === 'object') {
      const spawned = result as { panelId?: unknown }
      if (typeof spawned.panelId === 'string') {
        upsertWindowPanel(target.ownerWindowId, {
          panelId: spawned.panelId,
          type: 'terminal',
          title: englishT('extensions:api.terminalLabel'),
          workspaceId,
          focused: false,
          creatorActorId,
          name: typeof a.name === 'string' ? a.name : undefined,
        })
      }
    }
    return result
  }

  // PPTX Presentations REQ-004: decks are read, edited, drawn and printed in main.
  // Any other cate.pptx.* name falls through to the standard unknown-method error.
  if (method === 'cate.pptx.outline' || method === 'cate.pptx.run' || method === 'cate.pptx.render' || method === 'cate.pptx.pdf') {
    const { runPptxMethod } = await import('../pptx/pptxHost')
    return runPptxMethod(method, args, { workspaceId, actorId: scope.actorId ?? null, caller: scope.caller ?? '',
      invoke: (m, a) => dispatchCateInvoke(scope, m, a) as Promise<Record<string, unknown>>,
      forwardToMain: async (m, a) => { const win = getActiveMainWindow(); return win && !win.isDestroyed() ? forwardToOwner(win.webContents, { extensionId, workspaceId, panelId: panelId ?? '', method: m, args: a, ...actorPayload }) : { error: 'no-host-window' } } }) as Promise<InvokeResult>
  }
  // REQ-016: reload every document panel showing a file, in whichever window holds it.
  if (method === 'cate.document.reload') {
    const { reloadDocumentPanels } = await import('../pptx/pptxHost')
    return reloadDocumentPanels(workspaceId, args, (wc, forwardedArgs) => forwardToOwner(wc, { extensionId, workspaceId, panelId: panelId ?? '', method, args: forwardedArgs, ...actorPayload })) as Promise<InvokeResult>
  }
  // Media (Video Support REQ-017, Spec §7.3): a call that names a panel goes to
  // the window that owns it; a path-only call goes to the active window, which
  // reuses an open panel or opens one. A path open in another window comes
  // back as a redirect and is re-sent to that window.
  if (method.startsWith('cate.media.')) {
    const a = (args ?? {}) as Record<string, unknown>
    const requestedPanelId = typeof a.panelId === 'string' && a.panelId ? a.panelId : undefined
    const active = requestedPanelId ? undefined : getActiveMainWindow()
    const target = active && !active.isDestroyed()
      ? { wc: active.webContents, ownerWindowId: active.id }
      : requestedPanelId ? resolvePanelTargetWindow(requestedPanelId, 'document') : { error: 'no-host-window' }
    if ('error' in target) return { error: target.error === 'no-such-document' ? 'not-media-panel' : target.error, method }
    // open, control and playRange may open a panel for a path (REQ-017 AC4);
    // the panel they open is the caller's.
    const opens = MEDIA_OPENING_METHODS.has(method)
    // A frame goes to the calling chat's folder (REQ-023 AC2): the renderer maps the actor to its chat.
    const forwardedArgs = opens && scope.actorId ? { ...a, creatorActorId: scope.actorId }
      : method === 'cate.media.frame' && scope.actorId ? { ...a, callerActorId: scope.actorId }
      : a
    let result = await forwardToOwner(target.wc, { extensionId, workspaceId, panelId: panelId ?? '', method, args: forwardedArgs, ...actorPayload })
    if (result && typeof result === 'object' && 'redirectPanelId' in result && typeof result.redirectPanelId === 'string') {
      const owner = resolvePanelTargetWindow(result.redirectPanelId, 'document')
      // The panel closed since the window reported it: let this window use or open its own.
      result = 'error' in owner
        ? await forwardToOwner(target.wc, { extensionId, workspaceId, panelId: panelId ?? '', method, args: { ...forwardedArgs, noRedirect: true }, ...actorPayload })
        : await forwardToOwner(owner.wc, { extensionId, workspaceId, panelId: panelId ?? '', method, args: { ...forwardedArgs, panelId: result.redirectPanelId }, ...actorPayload })
    }
    if (opens && result && typeof result === 'object' && (result as { created?: unknown }).created === true) {
      const opened = result as { panelId?: unknown; state?: { path?: unknown } }
      if (typeof opened.panelId === 'string' && typeof opened.state?.path === 'string' && !getWindowPanels().some(p => p.panelId === opened.panelId)) {
        upsertWindowPanel(target.ownerWindowId, {
          panelId: opened.panelId, type: 'document',
          title: path.basename(parseLocator(opened.state.path).path),
          filePath: opened.state.path, workspaceId, focused: false,
          ...(scope.actorId ? { creatorActorId: scope.actorId } : {}),
        })
      }
    }
    return result
  }

  switch (method) {
    case 'cate.version':
      return CATE_API_VERSION

    case 'cate.context.get': {
      // Context Service (REQ-029, REQ-030). The default answers from the held
      // last capture without touching a renderer; `--live` runs the capture
      // pipeline in the last-focused window and never replaces the held one.
      const input = (args ?? {}) as { live?: unknown }
      const raw = getSetting('customShortcuts')
      const keys = { darwin: contextKeyLabels(raw, 'darwin'), linux: contextKeyLabels(raw, 'linux'), win32: contextKeyLabels(raw, 'win32') }
      if (input.live !== true) {
        return { capture: getLastCapture()?.envelope ?? null, live: false, keys }
      }
      // A joined screen's panel (REQ-030, GAP-065): a live capture would be of this app's last
      // focused window, not the screen's. Refused (fail closed); the held capture above answers.
      if (scope.screen) return unsupported(method)
      const result = await forwardToLastFocusedWindow({ extensionId, workspaceId, panelId: panelId ?? '', method, args: { live: true } })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) return result
      return { capture: result, live: true, keys }
    }

    case 'cate.workspace.get': {
      const info = getWorkspaceInfo(workspaceId)
      if (!info) return { rootPath: null, branch: null, worktree: null }
      const { path: rootPath } = parseLocator(info.rootPath)
      // branch/worktree are optional in Phase 1; left null (renderer/git owns them).
      return { rootPath: rootPath || null, branch: null, worktree: null }
    }

    case 'cate.workspace.chatSearch': {
      // Whether this workspace lets agents search its past chats (Pi's guide).
      const info = getWorkspaceInfo(workspaceId)
      if (!info) return { error: 'no-workspace', method }
      const { getWorkspaceConfig } = await import('../workspaceConfigStore')
      return { enabled: getWorkspaceConfig(info.rootPath).chats.agentSearch }
    }
    case 'cate.workspace.search':
    case 'cate.workspace.read':
    case 'cate.workspace.status':
    case 'cate.workspace.outline': {
      const info = getWorkspaceInfo(workspaceId)
      if (!info) return { error: 'no-workspace', method }
      try {
        const { runtime, path: root, runtimeId } = resolveLocator(info.rootPath)
        const a = (args ?? {}) as WorkspaceSearchOptions & { path?: string; section?: string }
        const access = { scopeId: workspaceId }
        const locator = (file: string) => formatLocator({ runtimeId, path: file })
        // A voice agent acts for the person, so it searches as they do.
        const apiSearchCaller = async (): Promise<import('../search/boardMapSearchScope').SearchCaller> => {
          const { voiceActors } = await import('../voice/voiceActors')
          const humanAccess = callerActor?.kind === 'agent' && voiceActors.has(callerActor.id)
          return { kind: 'api', ...(callerActor ? { actor: callerActor } : {}), ...(humanAccess ? { humanAccess } : {}) }
        }
        const encodeStatus = (status: { failures: { path: string; reason: string }[] }) => ({ ...status, failures: status.failures.map(failure => ({ ...failure, path: locator(failure.path) })) })
        if (method === 'cate.workspace.search') {
          if (!runtime.file.workspaceSearch) throw new Error(englishT('extensions:api.searchUnavailable'))
          // Board and map folders and chats come from the main process, never
          // the caller: an agent gets every board and map except private ones
          // it cannot read, and the chats the workspace lets agents search.
          const [{ boardMapSearchScope, enrichBoardMapHits }, { chatSearchScope }, { searchKindOptions }, { artifactSearchScope, stripArtifactHits }, { extensionSearchScope, enrichExtensionHits }] = await Promise.all([import('../search/boardMapSearchScope'), import('../search/chatSearchScope'), import('../ipc/workspaceSearch'), import('../search/artifactSearchScope'), import('../search/extensionSearchScope')])
          const { itemFolders: _ignored, chats: _chats, artifacts: _artifacts, kinds: _kinds, extensions: _extensions, includeArchived: _archived, ...options } = a
          const caller = await apiSearchCaller()
          const kindOptions = searchKindOptions(a as unknown as Record<string, unknown>)
          // Extension items come from the item registry, as boards and maps come from theirs (Extensions REQ-053.5).
          const [boardMapFolders, extensionFolders, chats, artifacts] = await Promise.all([boardMapSearchScope(workspaceId, caller), extensionSearchScope(workspaceId, caller, kindOptions), chatSearchScope(workspaceId, caller, undefined, kindOptions.includeArchived), artifactSearchScope(workspaceId)])
          const itemFolders = [...boardMapFolders, ...extensionFolders]
          // Artifacts are found by label, for every caller alike (Artifacts REQ-027.6): a hit carries the id and the label, no path.
          const result = await enrichExtensionHits(stripArtifactHits(enrichBoardMapHits(await runtime.file.workspaceSearch(root, { ...options, ...kindOptions, itemFolders, chats, artifacts }, access))))
          return { ...result, hits: result.hits.map(hit => hit.artifact ? hit : ({ ...hit, path: locator(hit.path) })), stats: encodeStatus(result.stats) }
        }
        if (method === 'cate.workspace.status') {
          if (!runtime.file.workspaceStatus) throw new Error(englishT('extensions:api.statusUnavailable'))
          return encodeStatus(await runtime.file.workspaceStatus(root, access))
        }
        if (typeof a.path !== 'string' || !a.path) throw new Error(englishT('extensions:api.pathRequired'))
        const target = parseLocator(a.path)
        if (isRuntimeLocator(a.path) && target.runtimeId !== runtimeId) throw new Error(englishT('extensions:api.otherRuntime'))
        const hostPath = runtimeId === LOCAL_RUNTIME_ID ? path : path.posix
        const file = hostPath.resolve(root, target.path)
        if (runtimeId === LOCAL_RUNTIME_ID && hostPath.isAbsolute(target.path) && callerActor) {
          const { readExternalAttachment } = await import('../../agent/main/externalAttachments')
          const attached = await readExternalAttachment(callerActor.id, file, a.section)
          if (attached) {
            if (method === 'cate.workspace.read') return attached
            return { sections: attached.sections.map(({ section, label, kind }) => ({ section, label, kind })), metadata: { sourcePath: attached.sourcePath, format: attached.format } }
          }
        }
        const outside = (base: string) => {
          const relative = hostPath.relative(base, file)
          return !relative || relative === '..' || relative.startsWith(`..${hostPath.sep}`) || hostPath.isAbsolute(relative)
        }
        if (outside(root)) {
          // Search hits use canonical paths even when the selected root is an
          // alias. Resolve that root on its file host, with workspace scope.
          if (!hostPath.isAbsolute(target.path) || outside(await runtime.validatePathStrict(root, undefined, workspaceId))) throw new Error(englishT('extensions:api.pathOutsideWorkspace'))
        }
        const { chatIdOfPath, chatSearchScope } = await import('../search/chatSearchScope')
        const chatId = chatIdOfPath(file)
        if (chatId && method === 'cate.workspace.read') {
          // Read only a chat this caller could find.
          const visible = (await chatSearchScope(workspaceId, await apiSearchCaller())).some(chat => chat.id === chatId && !chat.hidden)
          if (!visible) throw new Error(englishT('extensions:api.chatUnavailable'))
        }
        if (method === 'cate.workspace.read') {
          if (!runtime.file.workspaceRead) throw new Error(englishT('extensions:api.readUnavailable'))
          if (a.section !== undefined && typeof a.section !== 'string') throw new Error(englishT('extensions:api.invalidSection'))
          const result = await runtime.file.workspaceRead(root, file, a.section, access)
          return { ...result, sourcePath: locator(result.sourcePath) }
        }
        if (!runtime.file.workspaceOutline) throw new Error(englishT('extensions:api.outlineUnavailable'))
        const result = await runtime.file.workspaceOutline(root, file, access)
        return { ...result, metadata: { ...result.metadata, sourcePath: locator(result.metadata.sourcePath) } }
      } catch (error) { return { error: error instanceof Error ? error.message : String(error), method } }
    }

    case 'cate.theme.get': {
      const theme = resolveActiveTheme(getAllSettings())
      return { id: theme.id, type: theme.type, app: theme.app, terminal: theme.terminal }
    }

    case 'cate.search.query': {
      // REQ-011: the request is issued here, in main — never from a browser
      // panel guest, which would put it in the user's browsing session.
      const a = (args ?? {}) as {
        query?: unknown; provider?: unknown; limit?: unknown; markdown?: unknown
      }
      const { getWorkspaceConfig } = await import('../workspaceConfigStore')
      const searchWorkspace = getWorkspaceInfo(workspaceId)?.rootPath
      const result = await runSearch({
        ...(searchWorkspace ? { disabledProviders: getWorkspaceConfig(searchWorkspace).externalTools.off } : {}),
        query: typeof a.query === 'string' ? a.query : '',
        ...(typeof a.provider === 'string' ? { provider: a.provider } : {}),
        ...(typeof a.limit === 'number' ? { limit: a.limit } : {}),
        ...(a.markdown === true ? { markdown: true } : {}),
        ...(scope.clientId ? { sessionId: scope.clientId } : {}),
      })
      // A taxonomy error travels as the CLI's in-band `error` string, in the
      // same `<code>: <what to do>` shape cliPermissionDenied uses, so an agent
      // gets a non-zero exit and an actionable message (REQ-016).
      if ('code' in result) return { error: `${result.code}: ${result.message}`, method }
      return result
    }

    case 'cate.ui.notify': {
      const scopedOwner = scope.ownerWebContents
        ? BrowserWindow.fromWebContents(scope.ownerWebContents)
        : undefined
      const owner = panelId
        ? undefined
        : scopedOwner && !scopedOwner.isDestroyed()
          ? scopedOwner
          : getActiveMainWindow()
      return notifyFromExtension({
        extensionId, panelId, owner, args,
        title: callerActor?.displayName ?? extensionManager.getManifest(extensionId)?.name ?? t('main:extensionNotification.fallbackTitle'),
      })
    }

    case 'cate.panel.list': {
      // Read the active renderer synchronously so a just-created panel is
      // visible before the 200ms cross-window discovery report lands, then add
      // panels owned by detached/other windows from main's authoritative union.
      const local = await scope.forward({ extensionId, workspaceId, panelId: panelId ?? '', method, args })
      if (!Array.isArray(local)) return local
      const rows = [...local] as Array<Record<string, unknown>>
      const seen = new Set(rows.map((row) => row.panelId).filter((id): id is string => typeof id === 'string'))
      for (const panel of getWindowPanels()) {
        if (panel.workspaceId !== workspaceId || seen.has(panel.panelId)) continue
        rows.push({
          panelId: panel.panelId,
          type: panel.type,
          title: panel.title,
          name: panel.name,
          ...(panel.type === 'terminal' ? { foregroundApp: panel.agentName ?? null } : {}),
          workerIdentity: panel.workerIdentity,
          owner: panel.owner ?? null,
          creatorActorId: panel.creatorActorId,
          browserJar: panel.browserJar,
          focused: panel.focused === true,
          ...(panel.filePath ? { filePath: panel.filePath } : {}),
          ...(panel.type === 'browser' ? { url: panel.url ?? '' } : {}),
        })
        seen.add(panel.panelId)
      }
      await addExtensionPanelItems(workspaceId, rows)
      const callerActor = (scope.actorSessionKey
        ? actorStore.actorForSession(scope.actorSessionKey)
        : undefined) ?? (scope.actorId ? actorStore.getActor(scope.actorId) : undefined)
      return rows.filter((row) => {
        const panel = getWindowPanels().find((candidate) =>
          candidate.workspaceId === workspaceId && candidate.panelId === row.panelId,
        ) ?? { ...row, workspaceId } as unknown as WindowPanelInfo
        return actorWouldSeePanel(callerActor, panel)
      })
    }

    case 'cate.panel.focus': {
      const a = (args ?? {}) as { panelId?: unknown }
      const targetPanelId = typeof a.panelId === 'string' ? a.panelId : ''
      if (!targetPanelId) return { error: 'bad-args', method }
      const owner = getWindowPanels().find((p) => p.panelId === targetPanelId && p.workspaceId === workspaceId)
      if (owner) {
        return revealWindowPanel(targetPanelId) ? { ok: true } : { error: 'panel-not-revealable', method }
      }
      // Fresh local panels can beat the debounced cross-window report.
      return scope.forward({ extensionId, workspaceId, panelId: panelId ?? '', method, args })
    }

    case 'cate.panel.setTitle':
    case 'cate.panel.rename':
    case 'cate.panel.updateOwner':
    case 'cate.panel.close': {
      const a = (args ?? {}) as { panelId?: unknown }
      const targetPanelId = method === 'cate.panel.close' && panelAccess?.panelId
        ? panelAccess.panelId : typeof a.panelId === 'string' && a.panelId ? a.panelId : panelId ?? ''
      if (!targetPanelId) return { error: 'bad-args', method }
      if (method === 'cate.panel.close' && callerActor?.kind === 'agent') {
        const { checkAgentPanelClose } = await import('../agents/panelClose')
        const closeDenied = await checkAgentPanelClose(workspaceId, callerActor, targetPanelId, scope.panelId, undefined, (args as { ifUnshared?: boolean })?.ifUnshared === true)
        if (closeDenied) return closeDenied
      }
      // A joined screen holds control (GAP-039): nobody may be at this app's
      // windows, so no question is asked there and no call waits on a person. A screen's unsaved
      // edits in the panel (or on a canvas it closes) keep it open, as with no window at all.
      if (method === 'cate.panel.close' && !scope.screen && !noWindowOpen()) {
        const { unattendedCloseHolders } = await import('../workspaceModel/appControl')
        const holding = unattendedCloseHolders(workspaceId, panelAndContents(workspaceId, targetPanelId))
        if (holding.length > 0) {
          const { screenList } = await import('../../shared/screenNames')
          return { ok: false, error: 'unsaved-elsewhere', code: 'unsaved-elsewhere', message: englishT('extensions:api.unsavedElsewhere', { screens: screenList(holding), count: holding.length }), panelId: targetPanelId }
        }
      }
      const routedArgs = { ...((args ?? {}) as Record<string, unknown>), panelId: targetPanelId }
      // A joined screen's panel (REQ-030): its title is the shared layout's, set there (invokeForScreen's
      // forward), never by this app's window that may show the same panel.
      if (scope.screen && method === 'cate.panel.setTitle') return scope.forward({ extensionId, workspaceId, panelId: panelId ?? '', method, args: routedArgs })
      const owner = getWindowPanels().find((p) => p.panelId === targetPanelId && p.workspaceId === workspaceId)
      const win = owner ? getWindow(owner.ownerWindowId) : undefined
      const validateClose = method === 'cate.panel.close' && callerActor?.kind === 'agent'
        ? async (panelIds: string[]) => {
            const { checkAgentPanelClose } = await import('../agents/panelClose')
            for (const id of new Set([targetPanelId, ...panelIds])) {
              const denied = await checkAgentPanelClose(workspaceId, callerActor, id, scope.panelId, undefined, (args as { ifUnshared?: boolean })?.ifUnshared === true)
              if (denied) return { ok: false, error: denied.code }
            }
            recording.startPanel(targetPanelId)
            return { ok: true }
          } : undefined
      // Agent cleanup requires a live owning renderer and an acknowledged close.
      if (validateClose && (!win || win.isDestroyed())) {
        // With no window at all the workspace closes it (REQ-007): the same checks run first.
        if (!noWindowOpen()) return { error: 'close-unavailable' }
        const checked = await validateClose([])
        if (!checked.ok) return { error: checked.error ?? 'close-unavailable' }
      }
      if (method === 'cate.panel.close') {
        markPanelClose(targetPanelId, callerActor?.kind === 'agent' ? callerActor.displayName : undefined)
        noteCallerClose(targetPanelId, callerActor)
      }
      try {
      const result = await (win && !win.isDestroyed()
        ? forwardToOwner(win.webContents, {
            extensionId,
            workspaceId,
            panelId: panelId ?? '',
            method,
            args: routedArgs,
          }, validateClose)
        // Same fresh-panel race as list/focus: try the active workspace renderer.
        : scope.forward({ extensionId, workspaceId, panelId: panelId ?? '', method, args: routedArgs }))
      // Evict a successfully closed panel from the cross-window union right
      // away — the owner's debounced report would otherwise keep serving the
      // stale row to panel.list, so a close-then-verify caller reads the panel
      // as still open (the eviction mirror of upsertWindowPanel on create).
      if (method === 'cate.panel.close' && !failedAnswer(result)) {
        removeWindowPanel(targetPanelId)
      }
      return result
      } finally {
        if (method === 'cate.panel.close') { clearPanelClose(targetPanelId); forgetPanelCloser(targetPanelId) }
      }
    }

    // --- Agent: drive a pi session through the bundled pi --------------------
    // pi owns all conversation state on its session jsonl; Cate only holds the
    // live client. `open` returns a handle (the jsonl path) the extension reuses
    // for `send` and can persist to `resume` later. There is no one-shot `run`
    // sugar — compose open -> send -> dispose.
    case 'cate.agent.open': {
      const a = (args ?? {}) as { resume?: unknown }
      const rawResume = typeof a.resume === 'string' && a.resume ? a.resume : undefined
      const info = getWorkspaceInfo(workspaceId)
      if (!info) return { error: 'no-workspace', method }
      // Security: a `resume` handle is forwarded to pi as a full session-file path,
      // so bound it to THIS workspace's cate-agent dir before it can reach the agent
      // (or prompt for consent) — reject cross-workspace / arbitrary-file handles.
      let resume: string | undefined
      if (rawResume !== undefined) {
        const { runtimeId, path: cwd } = parseLocator(info.rootPath)
        const bounded = boundedResumePath(rawResume, runtimeId, cwd)
        if (!bounded) return { error: 'invalid-resume', method }
        resume = bounded
      }
      const win = requireHostWindow()
      if (!win) return { error: 'no-host-window', method }
      if (!(await ensureConsent(extensionId, 'agent', scope))) return { error: 'consent-denied', method }
      try {
        return await codingManager.openForExtension({
          workspaceId, locator: info.rootPath, extensionId, sender: win.webContents, resume,
        })
      } catch (err) {
        return agentError(err, method)
      }
    }

    case 'cate.agent.send': {
      const a = (args ?? {}) as { sessionId?: unknown; prompt?: unknown }
      const sessionId = typeof a.sessionId === 'string' ? a.sessionId : ''
      const promptText = typeof a.prompt === 'string' ? a.prompt.trim() : ''
      if (!sessionId || !promptText) return { error: 'bad-args', method }
      try {
        return await codingManager.sendForExtension({ extensionId, sessionId, text: promptText })
      } catch (err) {
        return agentError(err, method)
      }
    }

    case 'cate.agent.dispose': {
      const a = (args ?? {}) as { sessionId?: unknown }
      const sessionId = typeof a.sessionId === 'string' ? a.sessionId : ''
      if (!sessionId) return { error: 'bad-args', method }
      await codingManager.disposeForExtension({ extensionId, sessionId })
      return { ok: true }
    }

    case 'cate.agent.cancel': {
      await codingManager.cancelForExtension(extensionId)
      return { ok: true }
    }

    default:
      // Forward state-mutating methods (strip the leading `cate.`) to the owner.
      if (FORWARDED_METHODS.has(method.replace(/^cate\./, ''))) {
        // A panel an agent creates or opens a file into records that agent as
        // its creator, so its header shows the agent's dot straight away. The
        // renderer applies it only to a NEW panel; a revealed one keeps its own.
        const forwardedArgs = (method === 'cate.canvas.createPanel' || method === 'cate.editor.openFile') && scope.actorId
          ? { ...((args ?? {}) as Record<string, unknown>), creatorActorId: scope.actorId }
          : args
        const payload = {
          extensionId, workspaceId, panelId: panelId ?? '', method, args: forwardedArgs,
        }
        let result = quickWindow
          ? await forwardToOwner(quickWindow.webContents, payload) : await scope.forward(payload)
        if (method === 'cate.editor.openFile' && result && typeof result === 'object' && 'redirectPanelId' in result) {
          const redirectPanelId = result.redirectPanelId
          const owner = getWindowPanels().find(p => p.workspaceId === workspaceId && p.panelId === redirectPanelId)
          const win = owner && getWindow(owner.ownerWindowId)
          if (!win || win.isDestroyed()) return { error: 'panel-not-in-window', method }
          result = await forwardToOwner(win.webContents, { extensionId, workspaceId, panelId: panelId ?? '', method, args: forwardedArgs })
        }
        // The renderer has the resolved locator and actual panel kind. Publish
        // them before recording finishes, ahead of its debounced full report.
        if (method === 'cate.editor.openFile' && result && typeof result === 'object') {
          const opened = result as { panelId?: unknown; filePath?: unknown; type?: unknown; created?: unknown }
          const win = quickWindow ?? getActiveMainWindow()
          if (typeof opened.panelId === 'string' && typeof opened.filePath === 'string'
            && (opened.type === 'editor' || opened.type === 'document') && win && !win.isDestroyed()) {
            const registered = getWindowPanels().some(p => p.panelId === opened.panelId && p.workspaceId === workspaceId)
            if (!registered) upsertWindowPanel(win.id, {
              panelId: opened.panelId, type: opened.type,
              title: path.basename(parseLocator(opened.filePath).path),
              filePath: opened.filePath, workspaceId, focused: false,
              ...(scope.actorId && opened.created === true ? { creatorActorId: scope.actorId } : {}),
            })
          }
        }
        // A create result is meant to be used immediately by the next CLI
        // command. The renderer's full panel report is debounced, so register a
        // provisional row now; otherwise `panel create browser` followed by
        // `browser open --panel <returned-id>` (and the terminal equivalent)
        // races the owner lookup and returns no-such-browser/terminal. The next
        // normal report replaces this row with the complete panel metadata.
        if (method === 'cate.canvas.createPanel' && result && typeof result === 'object') {
          const created = result as { panelId?: unknown }
          const a = (forwardedArgs ?? {}) as { type?: unknown; url?: unknown; creatorActorId?: unknown; name?: unknown }
          const win = quickWindow ?? getActiveMainWindow()
          if (
            typeof created.panelId === 'string' &&
            typeof a.type === 'string' &&
            win && !win.isDestroyed()
          ) {
            upsertWindowPanel(win.id, {
              panelId: created.panelId,
              type: a.type as PanelType,
              title: typeof a.url === 'string' ? a.url : a.type,
              workspaceId,
              ...(a.type === 'browser' && typeof a.url === 'string' ? { url: a.url } : {}),
              focused: false,
              creatorActorId: typeof a.creatorActorId === 'string' ? a.creatorActorId : undefined,
              // Named at once, so `panel close <name>` finds it before the next full report.
              ...(typeof a.name === 'string' && a.name ? { name: a.name } : {}),
            })
          }
        }
        return result
      }
      return unsupported(method)
  }
}

/** Who opened a panel is set from the verified caller, never taken from the wire: an
 *  extension's call is stripped of any `creatorActorId`, as the reverse endpoint strips its
 *  callers'. A panel's creator decides what an agent's clean finish may close. */
export function withoutWireCreator(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args) || !('creatorActorId' in args)) return args
  const { creatorActorId: _wire, ...rest } = args as Record<string, unknown>
  return rest
}

async function dispatchInvoke(
  payload: InvokePayload,
): Promise<InvokeResult> {
  return dispatchCateInvoke(
    {
      extensionId: payload.extensionId,
      workspaceId: payload.workspaceId,
      panelId: payload.panelId,
      // CATE_HOST_INVOKE arrives from the extension WEBVIEW guest, so
      // `event.sender` is the guest's WebContents — which does NOT host the
      // useCateHostActionResponder. Forward state-mutating methods to the active
      // main window's renderer instead (where the responder is mounted), mirroring
      // the CATE_API reverse path in extensionHostReverse.ts.
      forward: forwardToActiveWindow,
    },
    payload.method,
    withoutWireCreator(payload.args),
  )
}

/** A joined screen's panel call (Always-On Server REQ-030 AC4), on the server. extensionsServed.ts
 *  has already found the panel among the screen's own holds and checked control; here this app
 *  judges the call against its own list, the extension's manifest here and its own workspace. */
export interface ScreenInvokeCall {
  extensionId: string
  /** This app's workspace for the screen's folder; never the screen's word. */
  workspaceId: string
  screenId: string
  /** The panel's id in the workspace's layout (the hold key names the screen's hold of it). */
  panelId: string
  method: string
  args: unknown
  /** On the answer-here list: judged here, then answered by the screen itself. */
  answerHere: boolean
  shown?: ShownOnScreen
  /** A panel's title set through the workspace's shared layout (build step 6). None: refused. */
  setTitle?: (panelId: string, title: string) => Promise<boolean>
  /** The workspace's panels as its shared layout has them (GAP-065): `cate.panel.list` from a
   *  screen. None: refused. */
  listPanels?: () => Promise<Array<Record<string, unknown>>>
}

export async function invokeForScreen(call: ScreenInvokeCall): Promise<InvokeResult> {
  const scope: InvokeScope = {
    extensionId: call.extensionId,
    workspaceId: call.workspaceId,
    panelId: call.panelId,
    caller: 'extension',
    screen: { screenId: call.screenId, ...(call.shown ? { shown: call.shown } : {}) },
    // A window method acts on the screen's window, never on this app's: it is on the answer-here
    // list (judged here, done there) or it isn't offered to a screen's panel yet. A panel's title is
    // the shared layout's: set there, from the screen in control (judged before this).
    forward: async payload => {
      if (payload.method === 'cate.panel.setTitle' && call.setTitle) {
        const a = (payload.args ?? {}) as { panelId?: unknown; title?: unknown }
        const title = typeof a.title === 'string' ? a.title.trim() : ''
        if (!title) return { error: englishT('panels:hostPanelActions.titleRequired'), method: payload.method }
        const target = typeof a.panelId === 'string' && a.panelId ? a.panelId : call.panelId
        return await call.setTitle(target, title) ? { ok: true } : { error: 'panel-not-in-window', method: payload.method }
      }
      // The panels are the workspace's shared layout's, which every screen and window shows (REQ-019).
      if (payload.method === 'cate.panel.list' && call.listPanels) return await call.listPanels()
      return unsupported(payload.method)
    },
  }
  if (call.answerHere) return authorizeCateInvoke(scope, call.method, call.args) ?? { answerHere: true }
  const answer = await dispatchCateInvoke(scope, call.method, withoutWireCreator(call.args))
  // Refused for want of a consent nobody here gave: the screen asks its person (C-19 row 11).
  const needsConsent = scope.screen?.needsConsent
  if (needsConsent && (answer as { error?: unknown } | null)?.error === 'consent-denied') return { needsConsent, method: call.method }
  return answer
}

/** A joined screen's panel subscription (Always-On Server REQ-030 AC4), on the server.
 *  extensionsServed.ts has already found the panel among the screen's holds. Judged as a local
 *  guest's subscription is, against this app's list (no topic needs a scope), and followed with
 *  this app's workspace and the layout panel id: events go to the screen through `send`.
 *  `theme.change` is the screen's own theme: answered `answerHere`, and the screen follows it. */
export async function subscribeForScreen(sub: {
  extensionId: string
  workspaceId: string
  panelId: string
  topic: string
  send: (payload: unknown) => void
}): Promise<{ dispose(): void } | { error: string; topic?: string } | { answerHere: true }> {
  const { extensionId, workspaceId, panelId, topic, send } = sub
  if (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId)) return { error: 'not-enabled' }
  if (topic === 'theme.change') return { answerHere: true }
  if (isPanelTopic(topic)) {
    // A stand-in for the guest's WebContents, of this subscription only: its events go to the screen.
    let gone = false
    const sink = {
      isDestroyed: () => gone,
      send: (_channel: string, event: { payload?: unknown }) => { send(event?.payload) },
    }
    subscribePanel({ wc: sink, extensionId, workspaceId, panelId, topic, screen: true })
    return { dispose: () => { gone = true; unsubscribePanel(sink) } }
  }
  if (topic !== 'storage.change') return { error: 'unsupported', topic }
  const storage = await getExtensionStorage(extensionId, workspaceId)
  if (!storage) return { error: 'no-storage' }
  return { dispose: storage.onChange(() => send({})) }
}

/** A joined guest's call (REQ-030 AC4): the server answers it. A method it allowed from the
 *  answer-here list is done here, for this window; a refusal for not being in control nudges
 *  this window's control strip (Build Spec C-16). This computer's list is never consulted. */
async function answerJoinedGuest(guest: WebContents, payload: InvokePayload): Promise<InvokeResult> {
  const call = { extensionId: payload.extensionId, workspaceId: payload.workspaceId, panelId: payload.panelId, method: payload.method, args: payload.args }
  const host = guest.hostWebContents
  const ask = async (): Promise<unknown> => {
    const answered = pageTally(guest.id).called(payload.method)
    const given = await invokeOnServer(call)
    answered((given as { error?: unknown } | null | undefined)?.error !== 'unavailable')
    return given
  }
  let answer = await ask()
  const consentAsked = (value: unknown): string | null => {
    const asked = value && typeof value === 'object' ? (value as { needsConsent?: unknown }).needsConsent : undefined
    return typeof asked === 'string' ? asked : null
  }
  const capability = consentAsked(answer)
  if (capability) {
    // The server needs this screen's person to allow it: the shipped dialog, here; the answer is
    // kept on the server, then the call is made once more. A denial is kept nowhere, as on one
    // computer: the next call asks again.
    if (capability !== 'agent' && capability !== 'browser') return { error: 'consent-denied', method: payload.method }
    const name = joinedPanelName(payload.workspaceId, payload.panelId) ?? payload.extensionId
    const win = (host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null) ?? getActiveMainWindow()
    const allow = await askConsent(name, capability, win)
    const kept = await consentOnServer({ ...call, capability, allow })
    if (!allow || !kept) return { error: 'consent-denied', method: payload.method }
    answer = await ask()
    if (consentAsked(answer)) return { error: 'consent-denied', method: payload.method }
  }
  // Keyed on `error`: only the screen's control refusal sets it (an item's control refusal, from
  // the data layer, carries the same `code` and no `error`, and isn't about this screen).
  if (answer && typeof answer === 'object' && (answer as { error?: unknown }).error === 'not-in-control') {
    try { if (host && !host.isDestroyed()) host.send(CONTROL_NUDGE, { workspaceId: payload.workspaceId }) } catch { /* window gone */ }
    return answer
  }
  if (!answer || typeof answer !== 'object' || (answer as { answerHere?: unknown }).answerHere !== true) return answer
  // Allowed by the server; only a window-only method is done here.
  switch (ANSWER_HERE_METHODS.has(payload.method) ? payload.method : '') {
    case 'cate.panel.ready':
      return { ok: true }
    case 'cate.theme.get': {
      const theme = resolveActiveTheme(getAllSettings())
      return { id: theme.id, type: theme.type, app: theme.app, terminal: theme.terminal }
    }
    case 'cate.panel.focus':
      return host && !host.isDestroyed() ? forwardToOwner(host, payload) : forwardToActiveWindow(payload)
    case 'cate.links.open':
      // A link the person clicked opens on this screen, under the same rules as on one computer
      // (openPanelLink: a panel's own click only, the link's form, a path allowed for this click).
      return openPanelLink({
        extensionId: payload.extensionId, workspaceId: payload.workspaceId, panelId: payload.panelId, caller: 'extension',
        forward: forwarded => (host && !host.isDestroyed() ? forwardToOwner(host, forwarded) : forwardToActiveWindow(forwarded)),
      }, payload.args)
    case 'cate.ui.notify':
      // This computer's notification, under its toggle, named as the server names the extension.
      return notifyFromExtension({
        extensionId: payload.extensionId, panelId: payload.panelId, args: payload.args,
        title: joinedPanelName(payload.workspaceId, payload.panelId) ?? t('main:extensionNotification.fallbackTitle'),
      })
    default:
      return unsupported(payload.method)
  }
}

async function dispatchStorage(
  method: string,
  panelId: string,
  args: unknown,
  extensionId: string,
  workspaceId: string,
): Promise<InvokeResult> {
  const storage = await getExtensionStorage(extensionId, workspaceId)
  if (!storage) return { error: 'no-storage', method }
  const a = (args ?? {}) as { key?: string; value?: unknown }
  switch (method) {
    case 'cate.storage.get':
      return storage.get(String(a.key))
    case 'cate.storage.set':
      storage.set(String(a.key), a.value)
      return { ok: true }
    case 'cate.storage.delete':
      storage.delete(String(a.key))
      return { ok: true }
    case 'cate.storage.keys':
      return storage.keys()
    case 'cate.storage.panel.get':
      return storage.panelGet(panelId, String(a.key))
    case 'cate.storage.panel.set':
      storage.panelSet(panelId, String(a.key), a.value)
      return { ok: true }
    default:
      return unsupported(method)
  }
}

// ---------------------------------------------------------------------------
// Guest identity + per-webContents destroyed cleanup
// ---------------------------------------------------------------------------

/** Derive the AUTHORITATIVE (extensionId, workspaceId) for a calling guest from
 *  its proxy URL routeToken (the trusted source), and reject a payload that
 *  self-asserts a different identity. Shared by CATE_HOST_INVOKE and
 *  CATE_HOST_SUBSCRIBE so a guest can't spoof another extension's id via the
 *  query string its preload forwards. Returns the trusted identity, or an error
 *  CODE the caller wraps in its own result shape (invoke also attaches `method`). */
function authenticateGuest(
  event: { sender: WebContents },
  payload: { extensionId?: string; workspaceId?: string; panelId?: unknown } | null | undefined,
): { identity: { extensionId: string; workspaceId: string } } | { error: string } {
  const url = event.sender.getURL()
  const identity = identityForGuestUrl(url)
  if (!identity) return { error: 'unknown-guest' }
  if (payload?.extensionId !== identity.extensionId || payload?.workspaceId !== identity.workspaceId) {
    return { error: 'identity-mismatch' }
  }
  // The panel a guest says it is must be one its route was given to: which item's
  // changes and context it hears is read from that id (REQ-021.3, .4).
  if (payload.panelId !== undefined && payload.panelId !== '' && !guestOwnsPanel(url, payload.panelId)) return { error: 'identity-mismatch' }
  return { identity }
}

// Per-webContents 'destroyed' cleanups. A webContents may both back server
// panels (proxy-url path) AND hold subscriptions (subscribe path); when it goes
// away BOTH must tear down, but under a SINGLE 'destroyed' listener — a fresh
// listener per proxy-resolve or subscribe would stack across reuses and trip
// Node's MaxListenersExceededWarning. First sighting of a webContents hooks the
// listener; later ones compose their cleanup into the same set. The cleanups are
// wc-scoped and idempotent, so they run to the same effect however many times a
// path registered.
const destroyCleanups = new Map<number, Set<() => void>>()

function onceDestroyed(wc: WebContents, cleanup: () => void): void {
  // Already gone (it went while a handler waited): 'destroyed' won't fire again, so clean up now
  // (GAP-073).
  if (wc.isDestroyed()) {
    try { cleanup() } catch { /* noop */ }
    return
  }
  const existing = destroyCleanups.get(wc.id)
  if (existing) {
    existing.add(cleanup)
    return
  }
  const cleanups = new Set<() => void>([cleanup])
  destroyCleanups.set(wc.id, cleanups)
  const wcId = wc.id
  wc.once('destroyed', () => {
    destroyCleanups.delete(wcId)
    for (const fn of cleanups) {
      try { fn() } catch { /* noop */ }
    }
  })
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerExtensionHandlers(): void {
  // A program restarted after a crash, or given up on: this app's own windows' panels of it follow
  // (REQ-030 AC6, GAP-057); a joined screen's hear it through its extensions service.
  extensionServerManager.onChange(change => reloadWindowPanels(extensionServerManager, change))
  ipcMain.handle(APPLY_PANEL_ACTION, async (event, token: unknown, panelId: unknown) => {
    const entry = typeof token === 'string' ? panelActions.get(token) : undefined
    if (typeof token !== 'string' || typeof panelId !== 'string' || !entry || entry.ownerId !== event.sender.id ||
      entry.panelId !== panelId || entry.running) return false
    entry.running = true
    try {
      const applied = await entry.run(panelId)
      if (applied) panelActions.delete(token)
      return applied
    } finally {
      entry.running = false
    }
  })
  subscribeWindowPanelRemoved(({ panelId }) => {
    for (const [token, pending] of panelActions) if (pending.panelId === panelId) panelActions.delete(token)
  })
  ipcMain.handle(CATE_PANEL_CLOSE_VALIDATE, async (event, requestId: string, panelIds: string[]) => {
    const pending = pendingForwards.get(requestId)
    if (!pending?.validateClose || pending.ownerId !== event.sender.id || !Array.isArray(panelIds) || panelIds.some(id => typeof id !== 'string')) {
      return { ok: false, error: 'close-unavailable' }
    }
    return pending.validateClose(panelIds)
  })
  // Subscribe to host-connect events so enabled extensions are eagerly
  // provisioned onto each runtime (local + remote) as it comes online.
  extensionManager.init()

  // Prime the registry with what is installed. Best-effort; the list and proxy
  // handlers also tolerate an empty registry. Nothing is fetched: the catalog,
  // its sources, sideload folders and the enable switch are gone (REQ-048.3),
  // and an extension is installed only through `extension add` (INV-08).
  void extensionManager.refresh().catch((err) => log.warn('[extensions] initial refresh failed: %O', err))

  // --- Extension management ------------------------------------------------
  ipcMain.handle(EXTENSION_LIST, async () => {
    await extensionManager.refresh()
    return extensionManager.list()
  })

  // A joined workspace's extensions, its server's (REQ-030, Build Spec C-19); `local` elsewhere.
  ipcMain.handle(EXTENSION_SERVED_VIEWS, async (_event, args: { workspaceId?: unknown }) => (
    typeof args?.workspaceId === 'string' ? servedViewsFor(args.workspaceId) : { kind: 'local' }
  ))

  ipcMain.handle(EXTENSION_LOAD_PROGRESS, (_event, args: { pageId?: unknown }) => (
    typeof args?.pageId === 'number' ? loadProgress(args.pageId) : null
  ))

  // A window's opens still waiting for their hold, by window, panel and mount, each stamped with
  // its send order as it arrives (before any wait) (GAP-070). A close of that mount marks every
  // open of it still waiting as closed. Where the hold is taken (`joinPanel`, under the program's
  // lock) a closed open takes none, and an older open never takes the hold back from a newer
  // one, however the waits on the way reordered them.
  const openingMounts = new Map<string, Set<{ closed: boolean }>>()
  let openOrder = 0
  const openingKey = (senderId: number, args: { extensionId: string; workspaceId: string; panelId: string }, mountId: string) => (
    `${senderId}\0${args.extensionId}\0${args.workspaceId}\0${args.panelId}\0${mountId}`
  )

  ipcMain.handle(
    EXTENSION_PROXY_URL,
    async (event, args: { extensionId: string; workspaceId: string; panelId: string; mountId?: string }) => {
      const mountId = typeof args.mountId === 'string' ? args.mountId : undefined
      const opening = { closed: false, order: ++openOrder }
      const openKey = mountId !== undefined ? openingKey(event.sender.id, args, mountId) : null
      if (openKey !== null) {
        const waiting = openingMounts.get(openKey) ?? new Set()
        waiting.add(opening)
        openingMounts.set(openKey, waiting)
      }
      try {
        return await openPanel(event, args, opening)
      } finally {
        if (openKey !== null) {
          const waiting = openingMounts.get(openKey)
          waiting?.delete(opening)
          if (waiting?.size === 0) openingMounts.delete(openKey)
        }
      }
    },
  )

  async function openPanel(
    event: IpcMainInvokeEvent,
    args: { extensionId: string; workspaceId: string; panelId: string; mountId?: string },
    opening: { closed: boolean; order: number },
  ): Promise<unknown> {
    pageLoads.begin(args.panelId, args.extensionId)
    // A joined server's own extension (Always-On Server REQ-030): the server opens it; this
    // computer's list, files and programs aren't consulted. Other workspaces: today's path.
    const ownerId = event.sender.id
    const joinedAnswer = await openJoinedPanel({ extensionId: args.extensionId, workspaceId: args.workspaceId, panelId: args.panelId, ownerId, ...(typeof args.mountId === 'string' ? { mountId: args.mountId } : {}), whenJoined: () => onceDestroyed(event.sender, () => closeJoinedPanelsOf(ownerId)) })
    if (joinedAnswer !== undefined) {
      pageLoads.step(args.panelId, 'address')
      return joinedAnswer
    }
    // Tie a server-backed extension's lifetime to the owning window: when its
    // webContents is destroyed (window closed) leave every panel it owns so
    // the grace timer / server stop fires.
    const sender = event.sender
    const wcId = sender.id
    onceDestroyed(sender, () => extensionServerManager.disposeForWebContents(wcId))
    await extensionManager.refresh()
    // getProxyUrlFor joins+spawns for server-backed extensions; it may return
    // { error } for a failed spawn, which the panel renders.
    const answer = await getProxyUrlFor({
      extensionId: args.extensionId,
      workspaceId: args.workspaceId,
      panelId: args.panelId,
      sender,
      ...(typeof args.mountId === 'string' ? { mountId: args.mountId, order: opening.order } : {}),
      // A window gone while its open waited sends no close: it counts as closed, so no hold is
      // taken that nothing would let go (GAP-073).
      closed: () => opening.closed || sender.isDestroyed(),
    })
    pageLoads.step(args.panelId, 'address')
    return answer
  }

  // A server-backed panel unmounted (renderer reports it). Start the grace timer
  // so a quick reopen reuses the live server but a real close stops it. Only the
  // sender's own hold goes, and only for that mount of the panel (GAP-062): a late
  // close of an old mount, or a close from another window showing the same panel,
  // leaves the hold of a panel still on screen.
  ipcMain.on(
    EXTENSION_PANEL_CLOSED,
    (event, args: { extensionId: string; workspaceId: string; panelId: string; mountId?: string }) => {
      if (!args?.extensionId) return
      pageLoads.closed(args.panelId)
      const mountId = typeof args.mountId === 'string' ? args.mountId : undefined
      if (mountId !== undefined && event.sender) {
        for (const opening of openingMounts.get(openingKey(event.sender.id, args, mountId)) ?? []) opening.closed = true
      }
      // A joined panel: the same rule on this computer's record of it (GAP-068).
      if (closeJoinedPanel({ extensionId: args.extensionId, workspaceId: args.workspaceId, panelId: args.panelId, ownerId: event.sender.id, ...(mountId !== undefined ? { mountId } : {}) })) return
      extensionServerManager.leavePanel(args.extensionId, args.workspaceId, args.panelId, event.sender, mountId)
    },
  )

  // Manual restart of a crashed/errored server (resets the crash budget).
  ipcMain.handle(
    EXTENSION_SERVER_RESTART,
    async (_e, args: { extensionId: string; workspaceId: string }) => {
      if (!args?.extensionId) return { ok: false, error: 'bad-args' }
      const joined = await restartJoinedExtension(args)
      if (joined !== undefined) return joined
      return extensionServerManager.restart(args.extensionId, args.workspaceId)
    },
  )

  // --- cateHost reverse API (guest -> main) --------------------------------
  ipcMain.handle(CATE_HOST_INVOKE, async (event, payload: InvokePayload) => {
    if (!payload || typeof payload !== 'object') return { error: 'bad-payload' }
    // Security: derive the AUTHORITATIVE (extensionId, workspaceId) from the
    // calling guest's URL (the opaque proxy routeToken), NOT the self-asserted
    // payload — a malicious guest can spoof another extension's id in the query
    // string the preload reads. Reject if the guest isn't a known proxy route or
    // the payload disagrees with its true identity.
    const auth = authenticateGuest(event, payload)
    if ('error' in auth) return { error: auth.error, method: payload.method }
    // A joined server's extension: its calls are the server's to judge (REQ-030 AC4).
    if (guestOnJoinedRoute(event.sender.getURL())) {
      try {
        const answer = await timedPageCall(auth.identity.extensionId, String(payload.method), () => answerJoinedGuest(event.sender, { ...payload, ...auth.identity }))
        if (payload.method === 'cate.panel.ready') pageLoads.ready(payload.panelId)
        else pageLoads.step(payload.panelId, payload.method === 'cate.panel.attach' ? 'attached' : 'first answer')
        return answer
      } catch (err) {
        log.warn('[extensions] joined invoke %s failed: %O', payload.method, err)
        return { error: 'internal', method: payload.method }
      }
    }
    // An ordinary route of a workspace joined to a server app that serves its own extensions, or
    // whose hello isn't here now: never answered here, under this computer's manifest (GAP-061).
    if (extensionsPathOf(auth.identity.workspaceId) !== 'own') return { error: 'unavailable', method: payload.method }
    try {
      const answer = await timedPageCall(auth.identity.extensionId, String(payload.method), () => dispatchInvoke({ ...payload, ...auth.identity }))
      if (payload.method === 'cate.panel.ready') pageLoads.ready(payload.panelId)
      else pageLoads.step(payload.panelId, payload.method === 'cate.panel.attach' ? 'attached' : 'first answer')
      return answer
    } catch (err) {
      log.warn('[extensions] invoke %s failed: %O', payload.method, err)
      return { error: 'internal', method: payload.method }
    }
  })

  ipcMain.handle(
    CATE_HOST_SUBSCRIBE,
    async (event, payload: { extensionId: string; workspaceId: string; panelId: string; topic: string }) => {
      const { panelId, topic } = payload ?? ({} as typeof payload)
      // Security: like CATE_HOST_INVOKE, take the authoritative identity from the
      // guest's URL (not the self-asserted payload) so a guest can't subscribe to
      // another extension's change stream.
      const auth = authenticateGuest(event, payload)
      if ('error' in auth) return { error: auth.error }
      const { extensionId, workspaceId } = auth.identity
      // A joined server's extension: the server judges and follows the topic, and its events come
      // back to this guest (REQ-030 AC4). Never answered from this computer's list.
      if (guestOnJoinedRoute(event.sender.getURL())) {
        const wc = event.sender
        onceDestroyed(wc, () => unsubscribeJoinedGuest(wc))
        const answer = await subscribeOnServer({ extensionId, workspaceId, panelId, topic, wc })
        if (!answer || typeof answer !== 'object' || (answer as { answerHere?: unknown }).answerHere !== true) return answer
        // Allowed by the server, and followed here: the panel is painted in this computer's theme.
        if (topic !== 'theme.change') return { error: 'unsupported', topic }
        subscribePanel({ wc, extensionId, workspaceId, panelId, topic })
        onceDestroyed(wc, () => unsubscribePanel(wc))
        return { ok: true }
      }
      if (extensionsPathOf(workspaceId) !== 'own') return { error: 'unavailable' }
      if (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId)) {
        return { error: 'not-enabled' }
      }
      // Extensions (stage 3): data changes, record landing and context changes reach a panel by topic.
      if (isPanelTopic(topic)) {
        subscribePanel({ wc: event.sender, extensionId, workspaceId, panelId, topic })
        onceDestroyed(event.sender, () => unsubscribePanel(event.sender))
        return { ok: true }
      }
      // Phase 1 supports the storage.change topic, fed by the storage watcher.
      if (topic !== 'storage.change') return { error: 'unsupported', topic }
      const storage = await getExtensionStorage(extensionId, workspaceId)
      if (!storage) return { error: 'no-storage' }
      const wc = event.sender
      const dispose = storage.onChange(() => {
        try {
          wc.send(CATE_HOST_EVENT, { panelId, topic: 'storage.change', payload: {} })
        } catch { /* guest gone */ }
      })
      const sub: Subscription = { wc, extensionId, workspaceId, panelId, topic, dispose }
      subscriptions.add(sub)
      // Auto-clean when the guest webContents is destroyed. onceDestroyed hooks
      // the listener ONCE per webContents — a fresh listener per subscribe would
      // stack up across subscribe/unsubscribe cycles (unsubscribe removes the
      // Subscription, not this hook) and trip MaxListenersExceededWarning.
      onceDestroyed(wc, () => disposeSubscriptionsFor(wc))
      return { ok: true }
    },
  )

  ipcMain.handle(
    CATE_HOST_UNSUBSCRIBE,
    async (event, payload: { panelId?: string; topic?: string }) => {
      const wc = event.sender
      unsubscribePanel(wc, payload?.panelId, payload?.topic)
      unsubscribeJoinedGuest(wc, payload?.panelId, payload?.topic)
      for (const sub of [...subscriptions]) {
        if (sub.wc !== wc) continue
        if (payload?.panelId && sub.panelId !== payload.panelId) continue
        if (payload?.topic && sub.topic !== payload.topic) continue
        try { sub.dispose() } catch { /* noop */ }
        subscriptions.delete(sub)
      }
      return { ok: true }
    },
  )

  // --- Forward reply (renderer -> main) ------------------------------------
  ipcMain.on(
    CATE_HOST_FORWARD_REPLY,
    (_event, payload: { requestId: string; ok: boolean; result?: unknown; error?: string }) => {
      const pending = pendingForwards.get(payload?.requestId)
      if (!pending) return
      clearTimeout(pending.timer)
      pendingForwards.delete(payload.requestId)
      pending.resolve(payload.ok ? payload.result : { error: payload.error ?? 'forward-failed' })
    },
  )

  // Drop pending forwards / subscriptions on quit so timers don't keep the
  // event loop alive.
  app.on('will-quit', () => {
    for (const { timer } of pendingForwards.values()) clearTimeout(timer)
    pendingForwards.clear()
    for (const sub of subscriptions) { try { sub.dispose() } catch { /* noop */ } }
    subscriptions.clear()
  })
}
