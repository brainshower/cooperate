// =============================================================================
// A joined server's own extensions, the joining app's side (Always-On Server
// REQ-030; run log "Plan: extension mirroring" §2.2, build step 2). With a
// workspace joined to a server app that offers `serve.extensions`, an extension
// panel here is a window onto the server's extension:
//
//   - showing it asks the server (`extensions.open`), and this computer's proxy
//     gets a route that passes every request and WebSocket through the join
//     channel's `tunnel.open` to the server's proxy (proxyServer.ts);
//   - closing it, or its window going, tells the server (`extensions.close`);
//   - Reload of a program that couldn't start asks the server to start it again
//     (`extensions.restart`), then opens the panels again;
//   - the join dropping drops the routes: the server already let the screen's
//     holds go, and a rejoin gives new tokens;
//   - the panel's own `cate.*` calls go to the server (`extensions.invoke`), which
//     judges them against its list and manifest; only the panel's extension and its
//     id travel, never this computer's workspace id;
//   - the panel's subscriptions go to the server too (`extensions.subscribe`), and its
//     events (SERVE_EXTENSIONS_EVENT) come back to the guest that subscribed, by
//     panel. They go with the panel's close, the guest's going and a drop or rejoin.
//   - the frame's and menus' items (EXTENSION_ITEM / ITEMS / ITEM_ACTION) go to the server
//     (`extensions.item` / `items` / `itemAction`, build step 5), answered by its data service
//     in its workspace; its items-changed events come back (`items.changed`) as this
//     workspace's EXTENSION_ITEMS_CHANGED. A server that doesn't answer refuses: nothing is
//     read from this computer's data;
//   - the server's program restarting, being given up on, or its extension replaced there
//     (`panels.reload`, GAP-057): each window here showing one of the named panels loads them
//     again (EXTENSION_PANEL_RELOAD, `follow`: no restart is asked for), onto the new program or
//     into the server's error;
//   - a panel's link to an extension record is resolved by the server (`extensions.linkTarget`)
//     and opened here;
//   - the renderer's identity of the workspace's extensions (names, icons, menus, the frame's
//     state) is the server's list (`extensions.views`, build step 6), read again on a join, a
//     rejoin, a drop and the server's `views.changed`. While the server can't be reached, it is
//     `unreachable`, never this computer's list.
//
// This computer's list, files, ExtensionServerManager and reverse API endpoint
// are never reached for such a panel. Any other workspace (local, a back end of
// its own, an older server app without the feature) takes today's path:
// `pathFor` answers null. A joined workspace whose server's hello isn't here now
// takes neither (GAP-061): its panel's open and Reload are refused until the
// hello is back (the rejoin's reset opens them again), and the proxy, the reverse
// API and provisioning refuse it too (joinedExtensionsPath.ts).
// =============================================================================

import { webContents, type WebContents } from 'electron'
import type { MessageRef } from '../../shared/i18n'
import { CATE_HOST_EVENT, CONTROL_NUDGE, EXTENSION_ITEMS_CHANGED, EXTENSION_PANEL_RELOAD, EXTENSION_SERVED_VIEWS_CHANGED } from '../../shared/ipc-channels'
import type { ExtensionPanelReloadReply, ExtensionPanelReloadRequest, ServedApproval, ServedExtensions, ServedExtensionView } from '../../shared/extensionData'
import { refOf } from '../../shared/i18n/messageError'
import { englishT, englishText } from '../../shared/i18n'
import { SERVE_EXTENSION_APPROVALS_FEATURE, SERVE_EXTENSIONS_FEATURE } from '../runtime/runtimeContract'
import { runtimes } from '../runtime/runtimeManager'
import { onJoinedNotInControl, registerJoinedRoute, releaseJoinedPanel, releaseJoinedRoutes } from '../extensions/proxyServer'
import { loadTally } from '../extensions/joinedLoadProgress'
import { broadcastToAll } from '../windowRegistry'
import { ITEMS_CHANGED_TOPIC, PANELS_RELOAD_TOPIC, SERVE_EXTENSIONS_EVENT, VIEWS_CHANGED_TOPIC, type ExtensionOpenAnswer } from './extensionsServed'
import { callServer, onServedEvent, type JoinedServe } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import { parseLocator } from '../../shared/runtimeLocator'
import { listWorkspaces, onWorkspaceRootSet } from '../workspaceManager'
import log from '../logger'

export type JoinedPanelAnswer = { url: string; preloadPath: string } | { error: string; messageRef?: MessageRef } | null

interface JoinedPanel {
  extensionId: string
  workspaceId: string
  panelId: string
  joined: JoinedServe
  /** The windows showing it, each with its current mount (the renderer's mount id: the last to
   *  open there). One record and one server hold per panel; it goes when the last window lets
   *  go. A close from an older mount, or from a window not showing it, changes nothing: a
   *  remount whose new mount opens before the old one's close lands keeps the panel (GAP-062's
   *  rule, on a joined screen). Empty for a panel opened without a window (it closes on any close). */
  holders: Map<number, string | undefined>
  /** `open` not answered yet: a close now is sent when the answer lands. */
  pending?: boolean
  /** The extension's name on the server (its consent prompt and notifications name it so). */
  name?: string
  /** What this record's open answers, once the server has: an earlier open it replaced while
   *  both waited answers the same for a window still showing it (two windows' opens at once). */
  outcome?: Promise<JoinedPanelAnswer>
  /** The record of the same extension this one replaced: kept again if this open fails while
   *  another window (or the restart's re-open) still shows the panel (GAP-071). */
  previous?: JoinedPanel
  /** The server's answer to this record's open, landed after a newer open replaced it: taken up
   *  if that newer open fails and this record is kept again. */
  lateAnswer?: ExtensionOpenAnswer
  /** This record's open failed. */
  failed?: boolean
}

/** The guest that follows a panel's topic. */
type Guest = Pick<WebContents, 'send' | 'isDestroyed'>

/** This computer's panels of joined servers' extensions, by `<workspaceId> <panelId>`. */
const panels = new Map<string, JoinedPanel>()
const keyOf = (workspaceId: string, panelId: string) => `${workspaceId} ${panelId}`
/** The guests following each joined panel's topics, by panel key, then topic. */
const guestSubs = new Map<string, Map<string, Guest>>()

/** The joined server serving `workspaceId`'s extensions, or null otherwise: today's path, or a
 *  server whose hello isn't here now ('unreachable'). Callers that would take today's path on
 *  null ask `panelRoute` instead, so a server that can't be asked fails closed (GAP-061). */
export function pathFor(workspaceId: string): JoinedServe | null {
  const joined = servedFeatureFor(workspaceId, SERVE_EXTENSIONS_FEATURE)
  return joined && joined !== 'unreachable' ? joined : null
}

/** Where `workspaceId`'s panels are opened: its server, `'unreachable'` while its hello isn't
 *  here (refused: never this computer's list, copy or programs), or null for today's path. */
function panelRoute(workspaceId: string): JoinedServe | 'unreachable' | null {
  return servedFeatureFor(workspaceId, SERVE_EXTENSIONS_FEATURE)
}

/** The refusal while a joined workspace's server can't be asked (GAP-061). */
function notReachableNow(): { error: string; messageRef: MessageRef } {
  return { error: englishT('main:serve.joinFailed'), messageRef: { key: 'main:serve.joinFailed' } }
}

function failure(error: unknown): { error: string; messageRef?: MessageRef } {
  const ref = refOf(error)
  const message = error instanceof Error ? error.message : String(error)
  return ref ? { error: message, messageRef: ref } : { error: message }
}

async function askOpen(panel: JoinedPanel): Promise<ExtensionOpenAnswer> {
  // Not timed: for an extension with a program, the answer waits for it to start.
  return await callServer(panel.joined, 'extensions', 'open', [{ extensionId: panel.extensionId, panelId: panel.panelId }]) as ExtensionOpenAnswer
}

/** Shows a panel of a joined server's extension: the address on this computer's proxy, the
 *  server's error, or null (not on the server, or removed there). `undefined` when the
 *  workspace isn't one: the caller takes today's path. `whenJoined` runs before the server
 *  is asked, so the window's going is heard while the answer waits (a program's start). */
export async function openJoinedPanel(args: {
  extensionId: string
  workspaceId: string
  panelId: string
  ownerId?: number
  /** The renderer's mount of the panel in that window. */
  mountId?: string
  whenJoined?: () => void
}): Promise<JoinedPanelAnswer | undefined> {
  const joined = panelRoute(args.workspaceId)
  if (!joined) return undefined
  // Its server's hello isn't here: nothing is asked of it or of this computer; the panel opens
  // again when the join is back (its reset).
  if (joined === 'unreachable') return notReachableNow()
  const { extensionId, workspaceId, panelId } = args
  const key = keyOf(workspaceId, panelId)
  const before = panels.get(key)
  if (before && before.extensionId !== extensionId) dropJoinedPanel(key, before)
  // The windows already showing it keep showing it; this window's mount is now the open's.
  const holders = new Map(before && before.extensionId === extensionId ? before.holders : [])
  if (args.ownerId !== undefined) holders.set(args.ownerId, args.mountId ?? holders.get(args.ownerId))
  // Kept from the start, so a close or the window going while `open` waits is seen.
  const panel: JoinedPanel = { extensionId, workspaceId, panelId, joined, pending: true, holders, name: before?.name }
  if (before && before.extensionId === extensionId) panel.previous = before
  panels.set(key, panel)
  args.whenJoined?.()
  panel.outcome = answerOpen(panel, args)
  return await panel.outcome
}

/** The newer record that replaced `panel` while its open waited, when it still shows the panel in
 *  the window (and mount) that asked: that open answers what the newer one does (GAP-068). */
function followedBy(panel: JoinedPanel, args: { ownerId?: number; mountId?: string }): JoinedPanel | null {
  const current = panels.get(keyOf(panel.workspaceId, panel.panelId))
  if (!current || current === panel || current.extensionId !== panel.extensionId || !current.outcome) return null
  if (args.ownerId === undefined || !current.holders.has(args.ownerId) || current.holders.get(args.ownerId) !== args.mountId) return null
  return current
}

async function answerOpen(panel: JoinedPanel, args: { ownerId?: number; mountId?: string }): Promise<JoinedPanelAnswer> {
  const { extensionId, workspaceId, panelId } = panel
  const key = keyOf(workspaceId, panelId)
  let answer: ExtensionOpenAnswer
  try {
    answer = await askOpen(panel)
  } catch (error) {
    log.warn('[joined extensions] the server could not open %s: %O', extensionId, error)
    panel.failed = true
    const current = panels.get(key)
    if (current === panel) failedOpen(key, panel, args)
    // Closed while it waited: its answer was to send the close, for the hold an earlier open took.
    else if (!(current && current.extensionId === extensionId) && heldBefore(panel)) sendClose(panel)
    const newer = followedBy(panel, args)
    if (newer) return await answerOfNewer(panel, newer, args)
    return failure(error)
  }
  const current = panels.get(key)
  if (current !== panel) {
    // Closed (or its window or join gone) while the server answered: the hold the server
    // took goes now, unless the same panel was opened again and the newer open holds it.
    const reopened = current && current.extensionId === extensionId
    if (!reopened && ('proxyPort' in answer || 'error' in answer)) sendClose(panel)
    // Kept, in case the newer open fails and this record holds the panel again (GAP-071).
    if (reopened) panel.lateAnswer = answer
    // Another window's open of it (or this window's again) replaced this record while both
    // waited: a window still showing it gets that open's answer, the one shared record's.
    const newer = followedBy(panel, args)
    if (newer) return await answerOfNewer(panel, newer, args)
    return null
  }
  return await settle(panel, answer)
}

/** A newer open's answer, for a window that still shows the panel. When that open failed and the
 *  record it replaced holds the panel again (GAP-071), that record's answer instead. */
async function answerOfNewer(panel: JoinedPanel, newer: JoinedPanel, args: { ownerId?: number; mountId?: string }): Promise<JoinedPanelAnswer> {
  const answer = await newer.outcome!
  const now = panels.get(keyOf(panel.workspaceId, panel.panelId))
  if (now && now !== newer && now.outcome && args.ownerId !== undefined && now.holders.has(args.ownerId) && now.holders.get(args.ownerId) === args.mountId) {
    return await now.outcome
  }
  return answer
}

/** The current record's open failed (GAP-071). Only the window that asked lets go (a restart's
 *  re-open asks for none). While another window still shows the panel, or the open was a
 *  restart's, the record it replaced holds the panel again: its route, subscriptions and the
 *  server's hold stay, and its windows' later closes let go as before. Otherwise the panel goes,
 *  and the server is told when an earlier open had answered (it holds the panel). */
function failedOpen(key: string, panel: JoinedPanel, args: { ownerId?: number; mountId?: string }): void {
  if (args.ownerId !== undefined && (args.mountId === undefined || panel.holders.get(args.ownerId) === args.mountId)) panel.holders.delete(args.ownerId)
  const previous = standingBefore(panel)
  panel.previous = undefined
  if (previous && (panel.holders.size > 0 || args.ownerId === undefined)) {
    previous.holders = panel.holders
    panels.set(key, previous)
    // Its own open answered after this one replaced it: that answer is taken up now.
    const late = previous.lateAnswer
    if (late) {
      previous.lateAnswer = undefined
      previous.outcome = settle(previous, late)
    }
    return
  }
  panels.delete(key)
  guestSubs.delete(key)
  releaseJoinedPanel(panel)
  if (heldBefore(panel, previous)) sendClose(panel)
}

/** The nearest record `panel` replaced whose open didn't fail. */
function standingBefore(panel: JoinedPanel): JoinedPanel | undefined {
  let previous = panel.previous
  while (previous?.failed) previous = previous.previous
  return previous
}

/** Whether an earlier open of the panel answered, so the server holds it. One still waiting sends
 *  the close itself when it lands (the panel is gone by then). */
function heldBefore(panel: JoinedPanel, previous = standingBefore(panel)): boolean {
  if (!previous) return false
  if (!previous.pending) return true
  const late = previous.lateAnswer
  return !!late && ('proxyPort' in late || 'error' in late)
}

/** The record's open answered while it is the panel's current record. */
async function settle(panel: JoinedPanel, answer: ExtensionOpenAnswer): Promise<JoinedPanelAnswer> {
  const { extensionId, workspaceId, panelId, joined } = panel
  const key = keyOf(workspaceId, panelId)
  panel.pending = false
  panel.previous = undefined
  if ('view' in answer && answer.view?.name) panel.name = answer.view.name
  if ('proxyPort' in answer) {
    return registerJoinedRoute({ extensionId, workspaceId, panelId, target: { runtimeId: joined.runtimeId, proxyPort: answer.proxyPort, routePath: answer.routePath } })
  }
  if ('error' in answer) {
    // The server keeps the hold, so Reload can start the program it holds; closing lets it go.
    releaseJoinedPanel({ extensionId, workspaceId, panelId })
    return answer.messageRef ? { error: answer.error, messageRef: answer.messageRef } : { error: answer.error }
  }
  // Not on the server's list, or removed there: nothing is held for it.
  panels.delete(key)
  releaseJoinedPanel({ extensionId, workspaceId, panelId })
  return null
}

function sendClose(panel: JoinedPanel): void {
  callServer(panel.joined, 'extensions', 'close', [{ extensionId: panel.extensionId, panelId: panel.panelId }])
    .catch(error => log.warn('[joined extensions] could not close %s on the server: %O', panel.extensionId, error))
}

/** A panel closed here. True when it was a joined server's (or its workspace is one): this
 *  computer's own programs are never asked. With `ownerId` (and `mountId`), only that window's
 *  current mount lets go: a close from an older mount or another window changes nothing (still
 *  true). When the last window lets go, the server is told and the route goes. */
export function closeJoinedPanel(args: { extensionId: string; workspaceId: string; panelId: string; ownerId?: number; mountId?: string }): boolean {
  const key = keyOf(args.workspaceId, args.panelId)
  const panel = panels.get(key)
  if (!panel || panel.extensionId !== args.extensionId) return panelRoute(args.workspaceId) !== null
  if (args.ownerId !== undefined && panel.holders.size > 0) {
    if (!panel.holders.has(args.ownerId)) return true
    const mount = panel.holders.get(args.ownerId)
    if (args.mountId !== undefined && mount !== undefined && mount !== args.mountId) return true
    panel.holders.delete(args.ownerId)
    if (panel.holders.size > 0) return true
  }
  dropJoinedPanel(key, panel)
  return true
}

/** The panel's record goes: its subscriptions, its route and the server's hold. */
function dropJoinedPanel(key: string, panel: JoinedPanel): void {
  panels.delete(key)
  // The server drops the panel's subscriptions with its hold.
  guestSubs.delete(key)
  releaseJoinedPanel(panel)
  // While `open` waits, its answer sends the close (a close sent now could land before the hold).
  if (!panel.pending) sendClose(panel)
}

/** The window `ownerId` went: each joined panel it showed lets go of it (and closes when no
 *  other window shows it). */
export function closeJoinedPanelsOf(ownerId: number): void {
  for (const [key, panel] of [...panels]) {
    if (!panel.holders.has(ownerId)) continue
    panel.holders.delete(ownerId)
    if (panel.holders.size === 0) dropJoinedPanel(key, panel)
  }
}

/** A Reload's answer here: refused with its text as a resource, so the screen shows it in its own
 *  language (`error` is that text's English, or the server's code `not-in-control`). */
export type JoinedRestartResult = { ok: boolean; error?: string; messageRef?: MessageRef }

/** Reload of a joined server's program: the server starts it again, then this computer's
 *  panels of it open again (new route target). `undefined` when the workspace isn't one. Every
 *  refusal carries a resource (DGAP-035): the server's own where it sent one, else ours; the
 *  server's or the channel's wording itself goes only to the log. */
export async function restartJoinedExtension(args: { extensionId: string; workspaceId: string }): Promise<JoinedRestartResult | undefined> {
  const joined = panelRoute(args.workspaceId)
  if (!joined) return undefined
  if (joined === 'unreachable') return { ok: false, ...notReachableNow() }
  let result: JoinedRestartResult
  try {
    result = await callServer(joined, 'extensions', 'restart', [{ extensionId: args.extensionId }]) as JoinedRestartResult
  } catch (error) {
    log.warn('[joined extensions] the server could not restart %s: %O', args.extensionId, error)
    const ref = refOf(error) ?? { key: 'main:serve.joinFailed' as const }
    return { ok: false, error: englishText(ref), messageRef: ref }
  }
  // Refused by the server: this screen isn't in control (REQ-030 AC9, DGAP-029 A). Its control
  // strip nudges; nothing is opened again. The code stays `error`, for the callers that read it.
  if (result?.error === 'not-in-control') {
    broadcastToAll(CONTROL_NUDGE, { workspaceId: args.workspaceId })
    return { ok: false, error: result.error, messageRef: { key: 'main:serve.notInControl' } }
  }
  if (!result?.ok) {
    if (result?.error) log.warn('[joined extensions] the server refused to restart %s: %s', args.extensionId, result.error)
    const ref = result?.messageRef ?? { key: 'extensions:serverProcess.startFailed' as const }
    return { ok: false, error: englishText(ref), messageRef: ref }
  }
  if (result?.ok) {
    const shown = [...panels.values()].filter(panel => panel.extensionId === args.extensionId && panel.workspaceId === args.workspaceId)
    // Opened again for the windows showing them (kept on the record), with no window of its own.
    await Promise.all(shown.map(({ extensionId, workspaceId, panelId }) => openJoinedPanel({ extensionId, workspaceId, panelId }).catch(() => undefined)))
  }
  return result
}

/** A joined panel's own `cate.*` call, answered by the server (REQ-030 AC4). The guest was
 *  authenticated on this computer's route; the server decides with its own list, manifest,
 *  workspace and its hold of this screen's panel. Never answered from this computer's list:
 *  with no panel here, or no answer from the server, the call is refused. */
export async function invokeOnServer(call: { extensionId: string; workspaceId: string; panelId: string; method: string; args: unknown }): Promise<unknown> {
  const { extensionId, workspaceId, panelId, method, args } = call
  const panel = panels.get(keyOf(workspaceId, panelId))
  if (!panel || panel.extensionId !== extensionId || panel.pending) return { error: 'not-enabled', method }
  const answered = loadTally(extensionId, workspaceId).called(method)
  try {
    const answer = await callServer(panel.joined, 'extensions', 'invoke', [{ extensionId, panelId, method, args }])
    answered(true)
    return answer
  } catch (error) {
    answered(false)
    log.warn('[joined extensions] the server could not answer %s for %s: %O', method, extensionId, error)
    return { error: 'unavailable', method }
  }
}

/** The screen's person answered the server's consent prompt for a joined panel: the server keeps
 *  a grant (REQ-030, C-19 row 11). True when the server took the answer. */
export async function consentOnServer(answer: { extensionId: string; workspaceId: string; panelId: string; capability: string; allow: boolean }): Promise<boolean> {
  const { extensionId, workspaceId, panelId, capability, allow } = answer
  const panel = panels.get(keyOf(workspaceId, panelId))
  if (!panel || panel.extensionId !== extensionId || panel.pending) return false
  try {
    const kept = await callServer(panel.joined, 'extensions', 'consent', [{ extensionId, panelId, capability, allow }])
    // A grant refused because this screen isn't in control (GAP-064): its control strip nudges.
    if (kept && typeof kept === 'object' && (kept as { error?: unknown }).error === 'not-in-control') broadcastToAll(CONTROL_NUDGE, { workspaceId })
    return !!kept && typeof kept === 'object' && (kept as { ok?: unknown }).ok === true
  } catch (error) {
    log.warn('[joined extensions] the server could not keep the consent for %s: %O', extensionId, error)
    return false
  }
}

/** A joined panel's subscription (REQ-030 AC4): the server judges and follows the topic, and its
 *  events come back to `wc`. Refused unasked for a panel not shown here. `{ answerHere }`: the
 *  server allowed a topic this computer follows itself. */
export async function subscribeOnServer(sub: { extensionId: string; workspaceId: string; panelId: string; topic: string; wc: Guest }): Promise<unknown> {
  const { extensionId, workspaceId, panelId, topic, wc } = sub
  const key = keyOf(workspaceId, panelId)
  const panel = panels.get(key)
  if (!panel || panel.extensionId !== extensionId || panel.pending) return { error: 'not-enabled' }
  // Kept before the server is asked: an event it sends as it subscribes finds the guest.
  const topics = guestSubs.get(key) ?? new Map<string, Guest>()
  topics.set(topic, wc)
  guestSubs.set(key, topics)
  const forget = () => {
    const now = guestSubs.get(key)
    if (now?.get(topic) === wc) now.delete(topic)
    if (now?.size === 0) guestSubs.delete(key)
  }
  let answer: unknown
  try {
    answer = await callServer(panel.joined, 'extensions', 'subscribe', [{ extensionId, panelId, topic }])
  } catch (error) {
    log.warn('[joined extensions] the server could not follow %s for %s: %O', topic, extensionId, error)
    forget()
    return { error: 'unavailable' }
  }
  if (!answer || typeof answer !== 'object' || (answer as { ok?: unknown }).ok !== true) forget()
  return answer
}

/** A guest stops following: one topic of one panel, one panel's, or all of its (it went).
 *  The server is told for each panel still shown here. */
export function unsubscribeJoinedGuest(wc: Guest, panelId?: string, topic?: string): void {
  for (const [key, topics] of [...guestSubs]) {
    const panel = panels.get(key)
    if (panelId && panel?.panelId !== panelId) continue
    for (const [name, guest] of [...topics]) {
      if (guest !== wc || (topic && name !== topic)) continue
      topics.delete(name)
      if (panel && !panel.pending) {
        callServer(panel.joined, 'extensions', 'unsubscribe', [{ extensionId: panel.extensionId, panelId: panel.panelId, topic: name }])
          .catch(error => log.warn('[joined extensions] could not stop following %s on the server: %O', name, error))
      }
    }
    if (topics.size === 0) guestSubs.delete(key)
  }
}

// ---------------------------------------------------------------------------
// Items (build step 5)
// ---------------------------------------------------------------------------

/** The server's refusal shape for an item call it couldn't answer (the data layer's DataRefusal). */
const unavailable = (error: unknown) => ({ ok: false, code: 'host-unavailable', message: error instanceof Error ? error.message : String(error) })

/** Where a joined workspace's items are: its server, `'unreachable'` while its hello isn't here
 *  (items fail closed: they are never read from this computer's data), or null for today's path
 *  (not joined to a server app, or one without the feature). As for panels (`panelRoute`): this
 *  computer's data service would read the server's files with this computer's list. */
function itemsRoute(workspaceId: string): JoinedServe | 'unreachable' | null {
  return panelRoute(workspaceId)
}
const notJoinedNow = () => new Error(englishT('main:serve.joinFailed'))

/** Whether `workspaceId`'s items are its server's (or would be, once its server is back). */
export function servesItems(workspaceId: string): boolean {
  return itemsRoute(workspaceId) !== null
}

/** An item of a joined workspace, from its server: `undefined` for today's path. A server that
 *  can't answer rejects, as an item that couldn't be read does. */
export async function itemOnServer(workspaceId: string, itemId: string): Promise<unknown> {
  const joined = itemsRoute(workspaceId)
  if (!joined) return undefined
  if (joined === 'unreachable') throw notJoinedNow()
  return (await callServer(joined, 'extensions', 'item', [{ itemId }])) ?? null
}

/** A joined workspace's items, from its server: `undefined` for today's path; none when it can't answer. */
export async function itemsOnServer(workspaceId: string, extensionId?: string): Promise<unknown[] | undefined> {
  const joined = itemsRoute(workspaceId)
  if (!joined) return undefined
  if (joined === 'unreachable') return []
  try {
    const answer = await callServer(joined, 'extensions', 'items', [extensionId ? { extensionId } : {}])
    return Array.isArray(answer) ? answer : []
  } catch (error) {
    log.warn('[joined extensions] the server could not list its items: %O', error)
    return []
  }
}

/** A user's item action in a joined workspace, judged and done by its server: `undefined` for
 *  today's path. Only the request travels, never this computer's workspace id. `nudge` runs when
 *  the server refused it because this screen isn't in control. */
export async function itemActionOnServer(request: { workspaceId: string } & Record<string, unknown>, nudge?: () => void): Promise<unknown> {
  const joined = itemsRoute(request.workspaceId)
  if (!joined) return undefined
  if (joined === 'unreachable') return unavailable(notJoinedNow())
  const { workspaceId: _here, ...asked } = request
  let answer: unknown
  try {
    answer = await callServer(joined, 'extensions', 'itemAction', [asked])
  } catch (error) {
    log.warn('[joined extensions] the server could not do %s: %O', String(request.action), error)
    return unavailable(error)
  }
  if (answer && typeof answer === 'object' && (answer as { error?: unknown }).error === 'not-in-control') nudge?.()
  return answer
}

/** A joined panel's link to an extension record, resolved by the server as the panel's extension
 *  (an `ExtensionOpenTarget` or a refusal). `undefined` for today's path. */
export async function linkTargetOnServer(link: { extensionId: string; workspaceId: string; panelId: string; target: string; record?: string }): Promise<unknown> {
  const joined = itemsRoute(link.workspaceId)
  if (!joined) return undefined
  if (joined === 'unreachable') return unavailable(notJoinedNow())
  const panel = panels.get(keyOf(link.workspaceId, link.panelId))
  if (!panel || panel.extensionId !== link.extensionId || panel.pending) return { ok: false, code: 'not-enabled', message: 'not-enabled' }
  try {
    return await callServer(joined, 'extensions', 'linkTarget', [{ extensionId: link.extensionId, panelId: link.panelId, target: link.target, ...(link.record ? { record: link.record } : {}) }])
  } catch (error) {
    log.warn('[joined extensions] the server could not find the link\'s target: %O', error)
    return unavailable(error)
  }
}

/** The server's items changed: each of this computer's workspaces it serves hears it as its own. */
function deliverItemsChanged(runtimeId: string, payload: unknown): void {
  if (!payload || typeof payload !== 'object') return
  for (const workspace of listWorkspaces()) {
    if (pathFor(workspace.id)?.runtimeId !== runtimeId) continue
    broadcastToAll(EXTENSION_ITEMS_CHANGED, { ...(payload as Record<string, unknown>), workspaceId: workspace.id })
  }
}

/** A busy link takes several seconds to answer while a workspace opens; its windows say they wait. */
const LIST_ANSWER_MS = 20_000

/** A joined workspace's extensions for its renderer (REQ-030, Build Spec C-19): the server's list,
 *  `unreachable` while it can't be asked (never this computer's list in its place), or `local` for
 *  today's path (a local workspace, a back end of its own, an older server). */
export async function servedViewsFor(workspaceId: string): Promise<ServedExtensions> {
  const route = servedFeatureFor(workspaceId, SERVE_EXTENSIONS_FEATURE)
  if (!route) return { kind: 'local' }
  if (route === 'unreachable') return { kind: 'unreachable' }
  try {
    // Timed: a channel that answers nothing is a server that can't be reached now.
    const views = await withinTime(callServer(route, 'extensions', 'views', []), LIST_ANSWER_MS)
    const listed = Array.isArray(views) ? views as ServedExtensionView[] : []
    // Its install requests too, when it serves them: the cards are the server's (REQ-003). An older
    // server has none, and its cards read as they did.
    const asks = approvalsRoute(workspaceId)
    if (!asks) return { kind: 'served', views: listed }
    const approvals = await withinTime(callServer(asks, 'extensions', 'approvals', []), LIST_ANSWER_MS)
    return { kind: 'served', views: listed, approvals: Array.isArray(approvals) ? approvals as ServedApproval[] : [] }
  } catch (error) {
    log.warn('[joined extensions] the server could not list its extensions: %O', error)
    return { kind: 'unreachable' }
  }
}

/** The joined server serving `workspaceId`'s install requests (`serve.extensionApprovals`), or null
 *  (not joined to one, an older server, or one that can't be asked now). */
function approvalsRoute(workspaceId: string): JoinedServe | null {
  const joined = servedFeatureFor(workspaceId, SERVE_EXTENSION_APPROVALS_FEATURE)
  return joined && joined !== 'unreachable' ? joined : null
}

/** Whether a joined workspace's install requests are its server's: `'unreachable'` while its hello
 *  isn't here (answered nowhere: never this computer's requests), or false for today's path. */
export function servesApprovals(workspaceId: string): boolean | 'unreachable' {
  const joined = servedFeatureFor(workspaceId, SERVE_EXTENSION_APPROVALS_FEATURE)
  if (joined === 'unreachable') return servedFeatureFor(workspaceId, SERVE_EXTENSIONS_FEATURE) ? 'unreachable' : false
  return !!joined
}

/** Install or Not now on a joined workspace's card: given by its server (REQ-003 AC2). `undefined`
 *  for today's path. A screen not in control is refused there; this screen's strip is nudged and
 *  the card shows nothing new (AC3). */
export async function answerOnServer(workspaceId: string, requestId: string, answer: 'install' | 'not-now'): Promise<unknown> {
  const serves = servesApprovals(workspaceId)
  if (!serves) return undefined
  const joined = approvalsRoute(workspaceId)
  if (serves === 'unreachable' || !joined) return unavailable(notJoinedNow())
  let reply: unknown
  try {
    reply = await callServer(joined, 'extensions', 'answer', [{ requestId, answer }])
  } catch (error) {
    log.warn('[joined extensions] the server could not answer an install request: %O', error)
    return unavailable(error)
  }
  if (reply && typeof reply === 'object' && (reply as { code?: unknown }).code === 'not-in-control') broadcastToAll(CONTROL_NUDGE, { workspaceId })
  return reply
}

/** The renderer reads the workspace's extensions again. `reset`: the join was dropped or made
 *  again, so its list is forgotten first and its panels open again with new routes. */
function viewsChanged(workspaceId: string, reset = false): void {
  broadcastToAll(EXTENSION_SERVED_VIEWS_CHANGED, reset ? { workspaceId, reset: true } : { workspaceId })
}

/** The join to `runtimeId` dropped or was made again: each of this computer's workspaces on it. */
function joinReset(runtimeId: string): void {
  for (const workspace of listWorkspaces()) {
    let on: string | undefined
    try { on = workspace.rootPath ? parseLocator(workspace.rootPath).runtimeId : undefined } catch { on = undefined }
    if (on === runtimeId) viewsChanged(workspace.id, true)
  }
}

/** The server's list changed: each of this computer's workspaces it serves reads it again. */
function deliverViewsChanged(runtimeId: string): void {
  for (const workspace of listWorkspaces()) {
    if (pathFor(workspace.id)?.runtimeId === runtimeId) viewsChanged(workspace.id)
  }
}

/** A joined server's update reload, by its request id: where this screen's panels' answers go (REQ-004). */
const serverReloads = new Map<string, { joined: JoinedServe; timer: ReturnType<typeof setTimeout> }>()
/** How long an update reload's answers are forwarded: past the server's own wait for a panel. */
const SERVER_RELOAD_FORWARD_MS = 120_000

/** A panel's answer to a joined server's update reload goes to that server; false when the request
 *  isn't one of a joined server's (this app's own reload takes it). */
export function forwardJoinedReloadReply(reply: ExtensionPanelReloadReply): boolean {
  const asked = serverReloads.get(reply.requestId)
  if (!asked) return false
  void callServer(asked.joined, 'extensions', 'reloadReply', [reply])
    .catch(error => log.warn('[joined extensions] a panel\'s reload answer did not reach the server: %O', error))
  return true
}

/** The server asks for panels of its extension to load again: each window here showing one does.
 *  With a `requestId`, it is the server's update reload: the panels answer it, and the server
 *  counts them as its own windows' (REQ-004 AC3). */
function reloadJoinedPanels(runtimeId: string, payload: unknown): void {
  const { extensionId, panelIds, requestId } = (payload ?? {}) as { extensionId?: unknown; panelIds?: unknown; requestId?: unknown }
  if (typeof extensionId !== 'string' || !Array.isArray(panelIds)) return
  const asked = typeof requestId === 'string' && requestId ? requestId : null
  if (asked) {
    const joined = [...panels.values()].find(panel => panel.joined.runtimeId === runtimeId)?.joined
    if (joined) {
      const before = serverReloads.get(asked)
      if (before) clearTimeout(before.timer)
      const timer = setTimeout(() => serverReloads.delete(asked), SERVER_RELOAD_FORWARD_MS)
      timer.unref?.()
      serverReloads.set(asked, { joined, timer })
    }
  }
  const byOwner = new Map<number, string[]>()
  for (const panel of panels.values()) {
    if (panel.joined.runtimeId !== runtimeId || panel.extensionId !== extensionId || !panelIds.includes(panel.panelId)) continue
    // A panel whose open still waits loads again too: its answer may predate the change.
    for (const ownerId of panel.holders.keys()) byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), panel.panelId])
  }
  const sent: string[] = []
  for (const [ownerId, ids] of byOwner) {
    const owner = webContents.fromId(ownerId)
    if (!owner || owner.isDestroyed()) continue
    const request: ExtensionPanelReloadRequest = asked && serverReloads.has(asked)
      ? { extensionId, requestId: asked, panelIds: ids, follow: true }
      : { extensionId, panelIds: ids, follow: true }
    try { owner.send(EXTENSION_PANEL_RELOAD, request) } catch { /* the window is going */ }
    sent.push(...ids)
  }
  // A panel the server asked about that no window here shows now: the server needn't wait for it.
  if (asked && serverReloads.has(asked)) {
    for (const panelId of panelIds) if (typeof panelId === 'string' && !sent.includes(panelId)) forwardJoinedReloadReply({ requestId: asked, panelId, status: 'deferred' })
  }
}

/** A joined server's event for one of this computer's panels: to the guest following that topic. */
export function deliverJoinedExtensionEvent(runtimeId: string, event: unknown): void {
  const { panelId, topic, payload } = (event ?? {}) as { panelId?: unknown; topic?: unknown; payload?: unknown }
  if (topic === ITEMS_CHANGED_TOPIC && panelId === undefined) { deliverItemsChanged(runtimeId, payload); return }
  if (topic === PANELS_RELOAD_TOPIC && panelId === undefined) { reloadJoinedPanels(runtimeId, payload); return }
  if (topic === VIEWS_CHANGED_TOPIC && panelId === undefined) { deliverViewsChanged(runtimeId); return }
  if (typeof panelId !== 'string' || typeof topic !== 'string') return
  for (const [key, panel] of panels) {
    if (panel.joined.runtimeId !== runtimeId || panel.panelId !== panelId) continue
    const guest = guestSubs.get(key)?.get(topic)
    if (!guest || guest.isDestroyed()) continue
    try { guest.send(CATE_HOST_EVENT, { panelId, topic, payload }) } catch { /* guest gone */ }
  }
}

/** The extension's name on the server, for a panel shown here (null when not known). */
export function joinedPanelName(workspaceId: string, panelId: string): string | null {
  return panels.get(keyOf(workspaceId, panelId))?.name ?? null
}

/** The join to `runtimeId` dropped or was made again: its panels' routes and subscriptions go
 *  (the server let the screen's holds go, and its subscriptions with them). */
export function forgetJoinedRuntime(runtimeId: string): void {
  for (const [key, panel] of [...panels]) {
    if (panel.joined.runtimeId !== runtimeId) continue
    panels.delete(key)
    guestSubs.delete(key)
  }
  releaseJoinedRoutes(runtimeId)
}

/** Whether a guest follows `topic` of a joined panel here (tests). */
export function joinedSubscriptionCount(): number {
  let count = 0
  for (const topics of guestSubs.values()) count += topics.size
  return count
}

/** Whether `panelId` of `workspaceId` is shown here as a joined server's extension (tests, handlers). */
export function isJoinedPanel(workspaceId: string, panelId: string): boolean {
  return panels.has(keyOf(workspaceId, panelId))
}

/** Once, at startup. */
export function installJoinedExtensions(): void {
  // The renderer reads the workspace's extensions again on each: a drop shows nothing of its
  // own (the connection card covers it), and a rejoin opens each panel again.
  runtimes.onDisconnected(id => { forgetJoinedRuntime(id); joinReset(id) })
  // A leave or a re-set-up tears the connection down without a disconnect event: a new
  // connection starts clean, so each panel's next open gets a new token.
  runtimes.onConnected(id => { forgetJoinedRuntime(id); joinReset(id) })
  onWorkspaceRootSet(workspaceId => viewsChanged(workspaceId))
  // A joined panel's page wrote while this screen watches, and the server's proxy refused it
  // (REQ-030 AC9): the workspace's control strip nudges (Build Spec C-16).
  onJoinedNotInControl(workspaceId => broadcastToAll(CONTROL_NUDGE, { workspaceId }))
  // The server's events for this computer's panels (their subscriptions).
  onServedEvent(SERVE_EXTENSIONS_EVENT, (runtimeId, event) => deliverJoinedExtensionEvent(runtimeId, event.args[0]))
}
