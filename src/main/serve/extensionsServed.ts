// =============================================================================
// The server's own extensions for a joined screen (Always-On Server REQ-030,
// Spec §7.9; run log "Plan: extension mirroring"): the `extensions` service.
// A panel on a screen is a window onto the server's extension: the server's
// install at the server's version, served by the server's extension proxy on a
// route of the screen's own, and, for an extension with a program, the program
// run here by this app's ExtensionServerManager on its local runtime, with its
// own reverse API endpoint and token.
//
//   - `views()`: the server's installed list, removed entries marked, each with the panel and
//     scopes its manifest declares. From the first `views` until the screen leaves, a change to
//     the list goes to it as SERVE_EXTENSIONS_EVENT `{ topic: 'views.changed' }` (build step 6).
//   - `open({ extensionId, panelId })`: `{ proxyPort, routePath, view }`, or
//     `{ missing }` / `{ removed }`, or the server's `{ error, messageRef? }`.
//   - `close({ extensionId, panelId })`: the screen's panel goes.
//   - `restart({ extensionId })`: Reload of a program that couldn't be started.
//   - a program here restarting after a crash (or a Reload), being given up on past the crash
//     budget, or its extension replaced: the screen hears SERVE_EXTENSIONS_EVENT
//     `{ topic: 'panels.reload', payload: { extensionId, panelIds } }` for the panels it holds of
//     it, and loads them again (GAP-057): onto the new program, or into the server's error.
//   - `invoke({ extensionId, panelId, method, args })`: the panel's own `cate.*` call
//     (build step 3), judged here: see "A screen's panel calls" below.
//   - `subscribe({ extensionId, panelId, topic })` / `unsubscribe`: the panel's events
//     (build step 4), judged as `invoke` is (list, hold), never gated on control: a
//     watching screen's panel stays live. Each event goes to the screen as
//     SERVE_EXTENSIONS_EVENT `{ panelId, topic, payload }`. One per (panel, topic); a
//     panel's go with its hold (close), all of the screen's with `release`.
//   - `consent({ extensionId, panelId, capability, allow })`: the answer the screen's
//     person gave to a consent prompt the server asked for (`{ needsConsent }`), kept
//     here as this app's own window's answer is (build step 4).
//   - `item({ itemId })`, `items({ extensionId? })`, `itemAction({ ...request })`: the frame's and
//     menus' items (build step 5), answered by this app's data service in the screen's workspace.
//     Reads are answered while watching; a change from a screen not in control gets
//     `not-in-control`. An action naming an extension needs it on this app's list (so one only
//     the screen's app has is refused); one naming a panel (refreshSources) keeps it only when this
//     screen holds it. Actions bound to a window or a computer's disk (a folder picker, a path
//     chosen there, showRecord) aren't offered (SCREEN_ITEM_ACTIONS). The workspace's
//     items-changed events go to the screen as SERVE_EXTENSIONS_EVENT `{ topic: 'items.changed',
//     payload }` (no panel), from its first item call or open until it leaves.
//   - `linkTarget({ extensionId, panelId, target, record? })`: a held panel's link to an extension
//     record, resolved here as the panel's extension; the screen opens it.
//   - `approvals()`: this app's install and replace requests of the screen's workspace, pending and
//     answered, as its cards read them (nothing private: no source, fingerprint or asker). Changes
//     come as `views.changed`, from the first `approvals` or `views` (Always-On Server Fixes REQ-003).
//   - `answer({ requestId, answer })`: Install or Not now on a request of the screen's workspace,
//     given here; a screen not in control gets `not-in-control` and nothing changes.
//   - an update's checked reload here (extensionDataService's `reloadUpdatePanels`) asks each screen
//     holding panels of the extension too: `panels.reload` with a `requestId` (`reloadScreenPanels`).
//     The screen's panels answer as a window's do, through `reloadReply({ requestId, panelId, status })`,
//     heard with `onScreenReloadReply`; a screen leaving is heard with `onScreenLeft` (Always-On
//     Server Fixes REQ-004).
//
// Holds: one per (screen, panel), `screen:<screenId>/<panelId>`, beside the
// server window's own panels. The program stops 30 s after the last hold
// anywhere; a screen leaving drops only its own holds (`release`).
//
// The workspace is always the screen's joined folder here (`here`): nothing the
// screen sends names one. Nothing that answers carries the program's port or
// token. Not in control (REQ-020) doesn't stop a panel opening: it is looked at.
//
// A screen's panel calls (`invoke`, REQ-030 AC4, AC9):
//   - the extension must be on this app's list (not removed): else `not-enabled`, so one the
//     joining app has and this one hasn't is never allowed (T-I-23.2.45);
//   - the panel must be one this screen holds for that extension (`screen:<screenId>/<panelId>`,
//     taken by its `open`): else `identity-mismatch`. The workspace is `here`; anything the
//     screen sends naming a workspace or another panel is ignored;
//   - a screen not in control gets `not-in-control` (extensions:api.notInControl) for a call
//     that changes something; reads and the panel's own loading calls are answered;
//   - the rest is this app's judgment (`invoke`: its list, the manifest's `cateApi` here).
//     A method on ANSWER_HERE_METHODS answers `{ answerHere: true }` once allowed, and the
//     screen does it itself.
//
// Plain node: the host is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import type { MessageRef } from '../../shared/i18n'
import { refOf } from '../../shared/i18n/messageError'
import type { ExtensionPanelReloadReply, ExtensionView, ServedApproval, ServedExtensionView, StoredApproval } from '../../shared/extensionData'
import type { ServeEvent } from '../runtime/types'

/** A screen panel's event, sent to that screen: `{ panelId, topic, payload }`. */
export const SERVE_EXTENSIONS_EVENT = 'serve:extensions'

/** The topic of the workspace's items-changed events on SERVE_EXTENSIONS_EVENT (no panel id). */
export const ITEMS_CHANGED_TOPIC = 'items.changed'

/** The topic on SERVE_EXTENSIONS_EVENT (no panel id) asking the screen to load panels of an extension
 *  again, `{ extensionId, panelIds }` (GAP-057): its program here restarted after a crash or a Reload,
 *  or was given up on (an `open` again answers the error), or the extension was replaced here. */
export const PANELS_RELOAD_TOPIC = 'panels.reload'

/** The topic on SERVE_EXTENSIONS_EVENT (no panel id) saying this app's extension list changed: the
 *  screen reads `views` again (build step 6). */
export const VIEWS_CHANGED_TOPIC = 'views.changed'

/** The user's item actions a screen may ask for: the ones that act on the workspace's data. Not
 *  offered: `pickFolder` (a dialog on this computer), `connectSource` / `acceptSourceSuggestion`
 *  (a path on the screen's computer) and `showRecord` (opens on this app's window). `keep` is
 *  offered with a folder relative to the workspace only, the one the screen's folder browser
 *  chose (REQ-036); a path of the screen's computer is refused. */
export const SCREEN_ITEM_ACTIONS: ReadonlySet<unknown> = new Set([
  'rename', 'archive', 'restore', 'delete', 'deleteInfo', 'new', 'single', 'openTarget', 'landOn', 'release', 'dismissPendingChanges', 'keep',
  'undoSourceChange', 'dismissInterruptedChanges', 'refreshSources', 'serverQuestionChoices', 'mcpChoices', 'connectMcpSource',
  'disconnectSource', 'switchToLookAlikeSheet', 'keepSheet',
])
/** Of those, the ones that change nothing (a screen not in control may make them). `landOn` only
 *  says which record the screen's own panel was opened at. */
const ITEM_READS: ReadonlySet<unknown> = new Set(['deleteInfo', 'openTarget', 'landOn', 'serverQuestionChoices', 'mcpChoices'])
const PATH_ACTIONS: ReadonlySet<unknown> = new Set(['pickFolder', 'connectSource', 'acceptSourceSuggestion'])

/** A folder named relative to the workspace: not absolute (any platform's form), not empty. */
export function isWorkspaceRelative(folder: unknown): folder is string {
  return typeof folder === 'string' && !!folder.trim() && !/^([A-Za-z]:[\\/]|[\\/]|[a-z][a-z0-9+.-]*:\/\/)/i.test(folder)
}

/** This app's data service, for a screen's items (extensionDataService's *ForScreen). */
export interface ServedItems {
  item(workspaceId: string, itemId: unknown): Promise<unknown>
  list(workspaceId: string, extensionId?: string): Promise<unknown[]>
  /** A judged user action, `workspaceId` already this app's. */
  action(request: Record<string, unknown> & { workspaceId: string }): Promise<unknown>
  linkTarget(workspaceId: string, extensionId: string, target: string, record?: string): Promise<unknown>
  /** The workspace's items-changed events. */
  onChanged(listener: (event: { workspaceId: string } & Record<string, unknown>) => void): () => void
}

/** The capabilities a panel's call may need the person's consent for (cateApiHandlers' ensureConsent). */
export const CONSENT_CAPABILITIES: ReadonlySet<string> = new Set(['agent', 'browser'])

/** What a screen learns of a server extension (shared with the screen's renderer). */
export type { ServedExtensionView }

export type ExtensionOpenAnswer =
  | { proxyPort: number; routePath: string; view: ServedExtensionView }
  | { missing: true; extensionId: string }
  | { removed: true; view: ServedExtensionView }
  | { error: string; messageRef?: MessageRef; view: ServedExtensionView }

/** A panel's holder of a program, as the server's ExtensionServerManager knows it. */
export interface ServedProgramHolds {
  joinPanel(extensionId: string, workspaceId: string, holdKey: string, owner: { screenId: string }, opts: { keepError: boolean }): Promise<unknown>
  leavePanel(extensionId: string, workspaceId: string, holdKey: string): void
  restart(extensionId: string, workspaceId: string): Promise<{ ok: boolean; error?: string; messageRef?: MessageRef }>
  disposeForScreen(screenId: string): void
  /** Each program's restart or give-up (ExtensionServerManager's ProgramChange). */
  onChange?(listener: (change: { extensionId: string; workspaceId: string; kind: string }) => void): () => void
}

/** The screen routes on the server's extension proxy. */
export interface ServedExtensionRoutes {
  /** `mayChange`: whether the screen's changes go through now; the proxy refuses its writes otherwise. */
  open(args: { extensionId: string; workspaceId: string; screenId: string; holdKey: string; mayChange?: () => boolean }): Promise<{ proxyPort: number; routePath: string }>
  close(args: { extensionId: string; workspaceId: string; screenId: string; holdKey: string }): void
  releaseScreen(screenId: string): void
}

export interface ServedExtensions {
  /** The server's installed list, removed entries included. */
  views(): Promise<ReadonlyArray<ExtensionView>>
  /** What the server's proxy checks before it serves the extension: null when it can be
   *  served; `missing` when this app doesn't know it; an error (e.g. its files are gone). */
  refusal(extensionId: string): Promise<null | { missing: true } | { error: string; messageRef?: MessageRef }>
  routes: ServedExtensionRoutes
  programs: ServedProgramHolds
  /** Judge and answer a screen panel's `cate.*` call here. None: every call is refused. */
  invoke?(call: ServedInvoke): Promise<unknown>
  /** Whether a call changes something (pauseBlocksMethod); none: every call is taken as one. */
  changesSomething?(method: string, args: unknown): boolean
  /** Follow a screen panel's topic here (cateApiHandlers' subscribeForScreen): a disposer, a
   *  refusal, or `answerHere` for a topic the screen follows itself. None: every topic is refused. */
  subscribe?(sub: ServedSubscription): Promise<{ dispose(): void } | { error: string; topic?: string } | { answerHere: true }>
  /** Keep a screen person's consent grant here, as this app's own window keeps one. */
  keepConsent?(extensionId: string, capability: string): void | Promise<void>
  /** The workspace's items. None: every item call is refused. */
  items?: ServedItems
  /** What the manifest declares that a screen's frame and menus need. */
  declared?(extensionId: string): { panel?: string; cateApi?: string[] } | undefined
  /** This app's extension list changed (an install, a replace, an edit, a removal). */
  onViewsChanged?(listener: () => void): () => void
  /** An extension of this app's list was replaced (new files): its open panels load them. */
  onReplaced?(listener: (extensionId: string) => void): () => void
  /** This app's install and replace requests, every workspace's (REQ-003). None with `answerApproval`
   *  none too: no served requests, as an older server. */
  approvals?(): ReadonlyArray<StoredApproval>
  /** Install or Not now, given here as this app's own card gives it. */
  answerApproval?(requestId: string, answer: 'install' | 'not-now'): Promise<unknown>
}

/** A screen panel's subscription as this app follows it. */
export interface ServedSubscription {
  extensionId: string
  workspaceId: string
  rootPath?: string
  screenId: string
  /** The panel's id in the workspace's layout. */
  panelId: string
  topic: string
  /** One event of the topic, to the screen. */
  send(payload: unknown): void
}

/** A screen panel's call as this app judges and answers it (cateApiHandlers' invokeForScreen). */
export interface ServedInvoke {
  extensionId: string
  workspaceId: string
  /** The workspace's folder here: the panel's layout record is read from it. */
  rootPath?: string
  screenId: string
  panelId: string
  method: string
  args: unknown
  answerHere: boolean
}

/**
 * Methods that act only on the window showing the panel. The server judges them like any
 * call (list, scope), then answers `{ answerHere: true }`, and the screen's app does them for
 * its own window. Kept minimal:
 *   - `cate.panel.ready`: the page finished loading (the screen's load-time record);
 *   - `cate.panel.focus`: which tab is in front is each screen's own (REQ-022);
 *   - `cate.theme.get`: the panel is painted in the screen's theme, as its theme sync is;
 *   - `cate.links.open`: a link the person clicked opens on the screen they clicked it on, under
 *     the same rules as on one computer (cateApiHandlers' openPanelLink);
 *   - `cate.ui.notify`: the notification shows on the screen whose panel sent it.
 * As window-only, they change nothing in the workspace, so control doesn't apply to them.
 */
export const ANSWER_HERE_METHODS: ReadonlySet<string> = new Set(['cate.panel.ready', 'cate.panel.focus', 'cate.theme.get', 'cate.links.open', 'cate.ui.notify'])

/** Calls a screen not in control may make that the change test would otherwise refuse: the
 *  panel's own loading and context, and reads named without a read verb. */
const READS_WHILE_WATCHING: ReadonlySet<string> = new Set([
  'cate.version', 'cate.panel.attach', 'cate.panel.context', 'cate.panel.revealRecordResult', 'cate.storage.keys',
])

/** The screens' extension services now, for an update's reload here (REQ-004 AC3). */
interface ScreenReloads {
  screenId: string
  /** Asks the screen to load its panels of `extensionId` again for `requestId`; the panel ids asked. */
  reload(extensionId: string, requestId: string): string[]
}
const screenReloads = new Set<ScreenReloads>()
const reloadReplies = new Set<(screenId: string, reply: ExtensionPanelReloadReply) => void>()
const screensLeft = new Set<(screenId: string) => void>()
/** A reload request a screen was sent, by request id: the panels it may answer for. */
const askedOfScreens = new Map<string, Map<string, Set<string>>>()

/** An update's checked reload: each screen holding panels of `extensionId` loads them again and
 *  answers for `requestId`. Returns who was asked, for which panels. */
export function reloadScreenPanels(extensionId: string, requestId: string): Array<{ screenId: string; panelIds: string[] }> {
  const asked: Array<{ screenId: string; panelIds: string[] }> = []
  for (const screen of screenReloads) {
    const panelIds = screen.reload(extensionId, requestId)
    if (panelIds.length) asked.push({ screenId: screen.screenId, panelIds })
  }
  if (asked.length) askedOfScreens.set(requestId, new Map(asked.map(({ screenId, panelIds }) => [screenId, new Set(panelIds)])))
  return asked
}
/** The reload `requestId` is over: later answers for it are dropped. */
export function forgetScreenReload(requestId: string): void { askedOfScreens.delete(requestId) }
/** A screen's panel answered a reload it was asked for. */
export function onScreenReloadReply(listener: (screenId: string, reply: ExtensionPanelReloadReply) => void): () => void {
  reloadReplies.add(listener)
  return () => { reloadReplies.delete(listener) }
}
/** A screen left: whatever it was asked can't be answered now. */
export function onScreenLeft(listener: (screenId: string) => void): () => void {
  screensLeft.add(listener)
  return () => { screensLeft.delete(listener) }
}
const RELOAD_STATUSES: ReadonlySet<unknown> = new Set(['accepted', 'address', 'navigating', 'ready', 'deferred', 'held', 'failed'])

export class ExtensionsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function servedView(view: ExtensionView, declared?: { panel?: string; cateApi?: string[] }): ServedExtensionView {
  return {
    id: view.id, name: view.name, icon: view.icon ?? null, version: view.version, state: view.state,
    removed: view.removed, whenToUse: view.whenToUse, serverBacked: view.serverBacked,
    itemKinds: view.itemKinds, recordKinds: view.recordKinds, origin: view.origin,
    ...(declared?.panel ? { panel: declared.panel } : {}),
    ...(declared?.cateApi ? { cateApi: [...declared.cateApi] } : {}),
    ...(view.updatePendingVersion !== undefined ? { updatePendingVersion: view.updatePendingVersion } : {}),
    ...(view.updateError ? { updateError: view.updateError } : {}),
    ...(view.howTo ? { howTo: view.howTo } : {}),
  }
}

/** A request as a screen's card reads it: where its code is, its fingerprint and who asked stay here. */
export function servedApproval(approval: StoredApproval): ServedApproval {
  const { source: _source, fingerprint: _fingerprint, chat: _chat, actorId: _actorId, workspaceId: _workspaceId, interruptId: _interruptId, ...shown } = approval
  return shown
}

function named(args: unknown[]): { extensionId: string; panelId: string } | null {
  const first = args[0] as { extensionId?: unknown; panelId?: unknown } | null | undefined
  if (!first || typeof first !== 'object') return null
  const { extensionId, panelId } = first
  if (typeof extensionId !== 'string' || !extensionId) return null
  return { extensionId, panelId: typeof panelId === 'string' ? panelId : '' }
}

function asError(error: unknown): { error: string; messageRef?: MessageRef } {
  const ref = refOf(error)
  const message = error instanceof Error ? error.message : String(error)
  return ref ? { error: message, messageRef: ref } : { error: message }
}

/** The extensions service of one screen. */
export function createExtensionsService(opts: {
  screenId: string
  /** The server's workspace for the screen's folder. */
  here: () => Promise<{ id: string; rootPath?: string }>
  /** Whether this screen's changes go through now (REQ-020); none: always. */
  mayChange?: () => boolean
  /** To the screen: its panels' events. */
  emit?: (event: ServeEvent) => void
  extensions: ServedExtensions
  log?: { warn(message: string, ...args: unknown[]): void }
}) {
  const { screenId, extensions } = opts
  let released = false
  /** This screen's panels, by hold key: what `close` and `release` let go. */
  const holds = new Map<string, { extensionId: string; workspaceId: string; program: boolean }>()
  const holdKeyFor = (panelId: string) => `screen:${screenId}/${panelId}`
  /** This screen's subscriptions, by hold key, then topic. */
  const subs = new Map<string, Map<string, () => void>>()

  const dropSubs = (holdKey: string, topic?: string) => {
    const topics = subs.get(holdKey)
    if (!topics) return
    for (const [name, dispose] of [...topics]) {
      if (topic && name !== topic) continue
      topics.delete(name)
      try { dispose() } catch (error) { opts.log?.warn('[join] could not drop a screen panel\'s subscription: %O', error) }
    }
    if (topics.size === 0) subs.delete(holdKey)
  }

  const letGo = (holdKey: string) => {
    dropSubs(holdKey)
    const hold = holds.get(holdKey)
    if (!hold) return
    holds.delete(holdKey)
    extensions.routes.close({ extensionId: hold.extensionId, workspaceId: hold.workspaceId, screenId, holdKey })
    if (hold.program) extensions.programs.leavePanel(hold.extensionId, hold.workspaceId, holdKey)
  }

  const viewOf = async (extensionId: string) => (await extensions.views()).find(view => view.id === extensionId)

  /** The workspace's items-changed events, to the screen: from its first item call or open until it leaves. */
  let itemsRelay: (() => void) | null = null
  const relayItems = (workspaceId: string) => {
    if (itemsRelay || released || !extensions.items) return
    itemsRelay = extensions.items.onChanged(event => {
      if (event.workspaceId !== workspaceId) return
      const { workspaceId: _here, ...payload } = event
      opts.emit?.({ channel: SERVE_EXTENSIONS_EVENT, args: [{ topic: ITEMS_CHANGED_TOPIC, payload }] })
    })
  }

  /** This app's list changes, to the screen: from its first `views` until it leaves. */
  let viewsRelay: (() => void) | null = null
  const relayViews = () => {
    if (viewsRelay || released || !extensions.onViewsChanged) return
    viewsRelay = extensions.onViewsChanged(() => {
      opts.emit?.({ channel: SERVE_EXTENSIONS_EVENT, args: [{ topic: VIEWS_CHANGED_TOPIC }] })
    })
  }
  /** The screen's panels of a program (or of an extension, any workspace) load again (GAP-057). */
  const reloadPanels = (extensionId: string, workspaceId?: string) => {
    if (released) return
    const prefix = `screen:${screenId}/`
    const panelIds = [...holds].filter(([, hold]) => hold.extensionId === extensionId && (workspaceId === undefined || hold.workspaceId === workspaceId))
      .map(([holdKey]) => holdKey.slice(prefix.length))
    if (panelIds.length) opts.emit?.({ channel: SERVE_EXTENSIONS_EVENT, args: [{ topic: PANELS_RELOAD_TOPIC, payload: { extensionId, panelIds } }] })
  }
  const followers: Array<() => void> = []
  // An update's checked reload here asks this screen's panels too, and counts their answers (REQ-004).
  const reloads: ScreenReloads = {
    screenId,
    reload(extensionId, requestId) {
      if (released) return []
      const prefix = `screen:${screenId}/`
      const panelIds = [...holds].filter(([, hold]) => hold.extensionId === extensionId).map(([holdKey]) => holdKey.slice(prefix.length))
      if (panelIds.length) opts.emit?.({ channel: SERVE_EXTENSIONS_EVENT, args: [{ topic: PANELS_RELOAD_TOPIC, payload: { extensionId, panelIds, requestId } }] })
      return panelIds
    },
  }
  screenReloads.add(reloads)

  /** A panel of this screen answered a reload it was asked for: counted as a window's answer is. */
  function reloadReply(args: unknown[]): null {
    const reply = args[0] as ExtensionPanelReloadReply | null | undefined
    if (!reply || typeof reply.requestId !== 'string' || typeof reply.panelId !== 'string' || !RELOAD_STATUSES.has(reply.status)) {
      throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.reloadReply' }))
    }
    // Only for a panel this screen was asked about, in a reload still going.
    if (!askedOfScreens.get(reply.requestId)?.get(screenId)?.has(reply.panelId)) return null
    const answer: ExtensionPanelReloadReply = reply.status === 'failed'
      ? { requestId: reply.requestId, panelId: reply.panelId, status: 'failed', error: typeof reply.error === 'string' && reply.error ? reply.error : englishT('extensions:dataRefusals.reloadTimedOut') }
      : { requestId: reply.requestId, panelId: reply.panelId, status: reply.status }
    for (const listener of reloadReplies) {
      try { listener(screenId, answer) } catch (error) { opts.log?.warn('[join] a screen\'s reload answer could not be counted: %O', error) }
    }
    return null
  }
  try {
    const stop = extensions.programs.onChange?.(change => reloadPanels(change.extensionId, change.workspaceId))
    if (stop) followers.push(stop)
    const stopReplaced = extensions.onReplaced?.(extensionId => reloadPanels(extensionId))
    if (stopReplaced) followers.push(stopReplaced)
  } catch (error) { opts.log?.warn('[join] could not follow this app\'s extension programs: %O', error) }

  const describe = (view: ExtensionView) => {
    let declared: { panel?: string; cateApi?: string[] } | undefined
    try { declared = extensions.declared?.(view.id) } catch { declared = undefined }
    return servedView(view, declared)
  }

  const itemRefusal = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ ok: false, code, ...extra, message })

  async function item(args: unknown[]): Promise<unknown> {
    const itemId = (args[0] as { itemId?: unknown } | null | undefined)?.itemId
    if (!extensions.items) return null
    const { id } = await opts.here()
    relayItems(id)
    return extensions.items.item(id, itemId)
  }

  async function items(args: unknown[]): Promise<unknown[]> {
    const extensionId = (args[0] as { extensionId?: unknown } | null | undefined)?.extensionId
    if (!extensions.items) return []
    const { id } = await opts.here()
    relayItems(id)
    // An extension this app hasn't (the screen's app may have it) has no items here.
    if (typeof extensionId === 'string' && !await viewOf(extensionId)) return []
    return extensions.items.list(id, typeof extensionId === 'string' ? extensionId : undefined)
  }

  async function itemAction(args: unknown[]): Promise<unknown> {
    const first = args[0] as Record<string, unknown> | null | undefined
    const action = first?.action
    if (!first || typeof first !== 'object' || typeof action !== 'string') {
      throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.itemAction' }))
    }
    if (!extensions.items) return itemRefusal('action-not-allowed', englishT('main:runtimeRpc.unknownMethod', { method: `extensions.itemAction ${action}` }))
    if (PATH_ACTIONS.has(action)) return itemRefusal('not-local', englishT('extensions:dataService.remoteFolderPicker'), { reason: 'remote-workspace' })
    if (action === 'keep' && !isWorkspaceRelative(first.destination)) return itemRefusal('not-local', englishT('extensions:dataService.remoteFolderPicker'), { reason: 'remote-workspace' })
    if (!SCREEN_ITEM_ACTIONS.has(action)) return itemRefusal('action-not-allowed', englishT('main:runtimeRpc.unknownMethod', { method: `extensions.itemAction ${action}` }))
    // An extension named must be this app's (not removed): one only the screen's app has is refused.
    if (first.extensionId !== undefined) {
      const found = typeof first.extensionId === 'string' ? await viewOf(first.extensionId) : undefined
      if (!found || found.removed) return itemRefusal('no-such-extension', englishT('extensions:dataService.extensionMissing', { extension: String(first.extensionId) }))
    }
    if (!ITEM_READS.has(action) && opts.mayChange && !opts.mayChange()) {
      return { ok: false, code: 'not-in-control', error: 'not-in-control', message: englishT('extensions:api.notInControl') }
    }
    const { id } = await opts.here()
    relayItems(id)
    const request: Record<string, unknown> & { workspaceId: string } = { ...first, workspaceId: id }
    // A panel named must be one this screen holds; else the action runs as from no panel.
    if (typeof request.panelId === 'string' && action !== 'landOn' && holds.get(holdKeyFor(request.panelId))?.workspaceId !== id) delete request.panelId
    delete request.originPanelId
    return extensions.items.action(request)
  }

  async function linkTarget(args: unknown[]): Promise<unknown> {
    const first = args[0] as { target?: unknown; record?: unknown } | null | undefined
    const asked = named(args)
    if (!asked || !asked.panelId || typeof first?.target !== 'string' || (first.record !== undefined && typeof first.record !== 'string')) {
      throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.linkTarget' }))
    }
    if (!extensions.items) return { error: 'not-enabled' }
    const held = await heldPanel(asked.extensionId, asked.panelId)
    if ('error' in held) return { error: held.error }
    return extensions.items.linkTarget(held.hold.workspaceId, asked.extensionId, first.target, first.record as string | undefined)
  }

  async function open(args: unknown[]): Promise<ExtensionOpenAnswer> {
    const asked = named(args)
    if (!asked || !asked.panelId) throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.open' }))
    const { extensionId, panelId } = asked
    const found = await viewOf(extensionId)
    if (!found) return { missing: true, extensionId }
    const view = describe(found)
    if (view.removed) return { removed: true, view }
    const refusal = await extensions.refusal(extensionId)
    // On the server's list but not servable by its proxy (its manager doesn't know it, or it has no
    // manifest): the server's error, as its own window shows it (C-19 row 6, GAP-056). `missing`
    // stays for an extension the list hasn't, which the screen shows as not on the server.
    if (refusal && 'missing' in refusal) return { error: englishT('panels:extension.notFound'), messageRef: { key: 'panels:extension.notFound' }, view }
    if (refusal) return { ...refusal, view }
    const { id: workspaceId } = await opts.here()
    if (released) throw new ExtensionsRefusal('gone', englishT('main:serve.joinFailed'))
    const holdKey = holdKeyFor(panelId)
    // The same panel opened again (a reload on the screen): one hold and the same route, as
    // before. Another extension under the same panel id lets go of the old one first.
    const before = holds.get(holdKey)
    if (before && (before.extensionId !== extensionId || before.workspaceId !== workspaceId)) letGo(holdKey)
    const route = await extensions.routes.open({ extensionId, workspaceId, screenId, holdKey, ...(opts.mayChange ? { mayChange: opts.mayChange } : {}) })
    holds.set(holdKey, { extensionId, workspaceId, program: view.serverBacked })
    relayItems(workspaceId)
    // Left while the route was made: its release already ran, so this hold goes now.
    if (released) { letGo(holdKey); throw new ExtensionsRefusal('gone', englishT('main:serve.joinFailed')) }
    if (view.serverBacked) {
      try {
        await extensions.programs.joinPanel(extensionId, workspaceId, holdKey, { screenId }, { keepError: true })
      } catch (error) {
        // The hold stays (Reload restarts the program it holds); the panel shows the server's error.
        if (released) extensions.programs.leavePanel(extensionId, workspaceId, holdKey)
        return { ...asError(error), view }
      }
      // Left while the program started: the hold may have landed after the release dropped the
      // screen's holds (the start waited for another panel's), so it goes now, by name.
      if (released) {
        extensions.programs.leavePanel(extensionId, workspaceId, holdKey)
        throw new ExtensionsRefusal('gone', englishT('main:serve.joinFailed'))
      }
    }
    return { proxyPort: route.proxyPort, routePath: route.routePath, view }
  }

  /** The screen's panel a call names, judged: on this app's list (an extension only the screen's
   *  app has is never allowed) and held by this screen for that extension. */
  async function heldPanel(extensionId: string, panelId: string): Promise<{ error: 'not-enabled' | 'identity-mismatch' } | { holdKey: string; hold: { extensionId: string; workspaceId: string } }> {
    const found = await viewOf(extensionId)
    if (!found || found.removed) return { error: 'not-enabled' }
    // Only a panel this screen opened, of this extension: the hold names the screen and panel.
    const holdKey = holdKeyFor(panelId)
    const hold = holds.get(holdKey)
    if (!hold || hold.extensionId !== extensionId) return { error: 'identity-mismatch' }
    return { holdKey, hold }
  }

  async function invoke(args: unknown[]): Promise<unknown> {
    const first = args[0] as { extensionId?: unknown; panelId?: unknown; method?: unknown; args?: unknown } | null | undefined
    const method = typeof first?.method === 'string' ? first.method : ''
    const asked = named(args)
    if (!asked || !asked.panelId || !method) throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.invoke' }))
    const { extensionId, panelId } = asked
    if (!extensions.invoke) return { error: 'not-enabled', method }
    const held = await heldPanel(extensionId, panelId)
    if ('error' in held) return { error: held.error, method }
    const { hold } = held
    const callArgs = first?.args
    const answerHere = ANSWER_HERE_METHODS.has(method)
    const changes = !answerHere && !READS_WHILE_WATCHING.has(method) && (extensions.changesSomething?.(method, callArgs) ?? true)
    if (changes && opts.mayChange && !opts.mayChange()) {
      return { ok: false, code: 'not-in-control', error: 'not-in-control', message: englishT('extensions:api.notInControl'), method }
    }
    const { rootPath } = await opts.here()
    return extensions.invoke({
      extensionId, workspaceId: hold.workspaceId, ...(rootPath ? { rootPath } : {}), screenId, panelId, method, args: callArgs, answerHere,
    })
  }

  async function subscribe(args: unknown[]): Promise<unknown> {
    const first = args[0] as { topic?: unknown } | null | undefined
    const topic = typeof first?.topic === 'string' ? first.topic : ''
    const asked = named(args)
    if (!asked || !asked.panelId || !topic) throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.subscribe' }))
    const { extensionId, panelId } = asked
    if (!extensions.subscribe) return { error: 'not-enabled' }
    // Judged as a call is; not on control: a watching screen's panel stays live (REQ-030 AC9).
    const held = await heldPanel(extensionId, panelId)
    if ('error' in held) return { error: held.error }
    const { holdKey, hold } = held
    const { rootPath } = await opts.here()
    const answer = await extensions.subscribe({
      extensionId, workspaceId: hold.workspaceId, ...(rootPath ? { rootPath } : {}), screenId, panelId, topic,
      send: payload => opts.emit?.({ channel: SERVE_EXTENSIONS_EVENT, args: [{ panelId, topic, payload }] }),
    })
    if (!('dispose' in answer)) return answer
    // The panel closed, or the screen left, while it was followed: nothing is kept.
    if (released || holds.get(holdKey)?.extensionId !== extensionId) {
      answer.dispose()
      return { error: 'identity-mismatch' }
    }
    // One per (panel, topic): a page that subscribes again (a reload) replaces its last one.
    dropSubs(holdKey, topic)
    const topics = subs.get(holdKey) ?? new Map<string, () => void>()
    topics.set(topic, () => answer.dispose())
    subs.set(holdKey, topics)
    return { ok: true }
  }

  async function consent(args: unknown[]): Promise<unknown> {
    const first = args[0] as { capability?: unknown; allow?: unknown } | null | undefined
    const capability = typeof first?.capability === 'string' ? first.capability : ''
    const asked = named(args)
    if (!asked || !asked.panelId || !CONSENT_CAPABILITIES.has(capability) || typeof first?.allow !== 'boolean') {
      throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.consent' }))
    }
    const held = await heldPanel(asked.extensionId, asked.panelId)
    if ('error' in held) return { error: held.error }
    // A grant is a change for everyone (the server's window and every screen): a screen not in
    // control can't make one (REQ-030 AC9, GAP-064). A denial changes nothing.
    if (first.allow && opts.mayChange && !opts.mayChange()) return notInControl()
    // A grant is kept here for the app's session, as this app's own window keeps one; a denial
    // is kept nowhere, as on one computer: the next call asks again.
    if (first.allow) await extensions.keepConsent?.(asked.extensionId, capability)
    return { ok: true }
  }

  /** Reload of a program that couldn't start (C-19 row 6): it stops and starts the program every
   *  screen and the server's window share, so it is judged as a change (REQ-030 AC9, DGAP-029 A,
   *  GAP-064): the extension must be on this app's list, held by a panel of this screen in this
   *  workspace, and the screen in control. */
  async function restart(args: unknown[]): Promise<unknown> {
    const asked = named(args)
    if (!asked) throw new ExtensionsRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'extensions.restart' }))
    const found = await viewOf(asked.extensionId)
    if (!found || found.removed) return { ok: false, error: 'not-enabled' }
    const { id: workspaceId } = await opts.here()
    const holdsIt = [...holds.values()].some(hold => hold.extensionId === asked.extensionId && hold.workspaceId === workspaceId)
    if (!holdsIt) return { ok: false, error: 'identity-mismatch' }
    if (opts.mayChange && !opts.mayChange()) return notInControl()
    return extensions.programs.restart(asked.extensionId, workspaceId)
  }

  const servesApprovals = () => !!extensions.approvals && !!extensions.answerApproval

  /** The workspace's requests, as its cards read them (REQ-003 AC1). */
  async function approvals(): Promise<ServedApproval[]> {
    relayViews()
    const { id } = await opts.here()
    return extensions.approvals!().filter(approval => approval.workspaceId === id).map(servedApproval)
  }

  /** Install or Not now from a screen's card (REQ-003 AC2, AC3): a request of its own workspace,
   *  from the screen in control. */
  async function answer(args: unknown[]): Promise<unknown> {
    const first = args[0] as { requestId?: unknown; answer?: unknown } | null | undefined
    const choice = first?.answer
    if (typeof first?.requestId !== 'string' || !first.requestId || (choice !== 'install' && choice !== 'not-now')) {
      throw new ExtensionsRefusal('bad-args', englishT('extensions:dataService.requestAndAnswerRequired'))
    }
    const { id } = await opts.here()
    const requestId = first.requestId
    // Another workspace's request is one this screen can't see: answered as gone.
    if (!extensions.approvals!().some(approval => approval.requestId === requestId && approval.workspaceId === id)) {
      return { ok: false, code: 'bad-args', message: englishT('extensions:installs.approvalGone') }
    }
    if (opts.mayChange && !opts.mayChange()) return notInControl()
    return extensions.answerApproval!(requestId, choice)
  }

  function notInControl(): { ok: false; code: 'not-in-control'; error: 'not-in-control'; message: string } {
    return { ok: false, code: 'not-in-control', error: 'not-in-control', message: englishT('extensions:api.notInControl') }
  }

  return {
    /** Whether `approvals` and `answer` are offered (`serve.extensionApprovals`). */
    servesApprovals,
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'views') {
        relayViews()
        return (await extensions.views()).map(describe)
      }
      if (method === 'open') return open(args)
      if (method === 'close') {
        const asked = named(args)
        if (asked?.panelId) letGo(holdKeyFor(asked.panelId))
        return null
      }
      if (method === 'invoke') return invoke(args)
      if (method === 'subscribe') return subscribe(args)
      if (method === 'unsubscribe') {
        const asked = named(args)
        const topic = (args[0] as { topic?: unknown } | null | undefined)?.topic
        if (asked?.panelId && holds.get(holdKeyFor(asked.panelId))?.extensionId === asked.extensionId) {
          dropSubs(holdKeyFor(asked.panelId), typeof topic === 'string' && topic ? topic : undefined)
        }
        return null
      }
      if (method === 'consent') return consent(args)
      if (method === 'item') return item(args)
      if (method === 'items') return items(args)
      if (method === 'itemAction') return itemAction(args)
      if (method === 'linkTarget') return linkTarget(args)
      if (method === 'restart') return restart(args)
      if (method === 'reloadReply') return reloadReply(args)
      if (method === 'approvals' && servesApprovals()) return approvals()
      if (method === 'answer' && servesApprovals()) return answer(args)
      throw new ExtensionsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `extensions.${method}` }))
    },
    /** The screen left: its panels and routes go; programs others hold run on (REQ-030 AC5). */
    release() {
      released = true
      screenReloads.delete(reloads)
      for (const listener of screensLeft) {
        try { listener(screenId) } catch (error) { opts.log?.warn('[join] a screen\'s leaving could not be counted in a reload: %O', error) }
      }
      for (const stop of followers.splice(0)) {
        try { stop() } catch (error) { opts.log?.warn('[join] could not stop following this app\'s extension programs: %O', error) }
      }
      for (const holdKey of [...subs.keys()]) dropSubs(holdKey)
      try { itemsRelay?.() } catch (error) { opts.log?.warn('[join] could not stop a screen\'s items relay: %O', error) }
      itemsRelay = null
      try { viewsRelay?.() } catch (error) { opts.log?.warn('[join] could not stop a screen\'s list relay: %O', error) }
      viewsRelay = null
      holds.clear()
      try { extensions.routes.releaseScreen(screenId) } catch (error) { opts.log?.warn('[join] could not drop a screen\'s extension routes: %O', error) }
      try { extensions.programs.disposeForScreen(screenId) } catch (error) { opts.log?.warn('[join] could not drop a screen\'s extension holds: %O', error) }
    },
  }
}
