// =============================================================================
// A window as a view of the workspace's live layout (Always-On Server REQ-019,
// REQ-022; Spec §7.3). For a workspace whose layout a model holds (a joined
// server app's, or this app's own for a folder a screen joined):
//   - what this window changes goes to the model as intents: the layout as the
//     stores show it now, compared with `base` (the layout as this window last
//     knew the model's), each time the session autosave runs;
//   - every numbered change made elsewhere is applied to the stores in place
//     (no reload, no prompt); this window's own changes come back as echoes
//     and only move `base` on;
//   - a missed number, or a reconnect, fetches the layout and applies what
//     changed since `base`.
// Zoom, view position, selection, focus and the dock zones' sizes stay this
// window's: no intent carries them (shared/layoutIntents.ts).
// =============================================================================

import { completeDock, applyCanvasTabs } from './canvasTabs'
import log from '../logger'
import { views, logSectionRefusal, type LiveView } from './liveLayoutState'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, peekCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { getNodeDockStore } from '../../panels/nodeDockRegistry'
import { clearActivePanelIfMatches } from '../activePanel'
import { teardownPanelFamily } from '../panels/panelLifecycle'
import { teardownPanelContent } from '../panels/panelTeardown'
import { ownEditorTitle, sharedEditorTitle } from '../editor/dirtyMark'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { isLocalLocator } from '../../../shared/runtimeLocator'
import { applyLayoutIntents, diffLayouts, keepFrontTabs, REPAIR_ORIGIN, type LayoutChangeEvent, type LayoutIntent, type LayoutSnapshotAnswer } from '../../../shared/layoutIntents'
import type { CanvasSnapshot, PanelState, ProjectWorkspaceFile, WindowDockState } from '../../../shared/types'
import { getWorkspaceCanvasPanelIds, captureCanvasPanel } from './canvasAccess'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'
import { deferredSnapshots, layoutRestores, onRestoresSettled, type RestoredWorkspaces } from './deferredRestore'
import { forgetMovedOut, movedOut } from './movedOutPanels'
import { useWindowPanelStore } from '../../stores/windowPanelStore'
import { setBeforeTakeControl, useControlStore, watchingOnly } from './workspaceControl'
import { buildWorkspaceFile, collectPanelIdsFromDockState, projectFilesToSnapshot } from './sessionSerialize'
import { CANVAS_WARNING_HOLD_MS, showTransientNotice } from '../../ui/transientNoticeStore'
import { noticeText } from '../../ui/noticeText'
import { t } from '../../../shared/i18n'

/** This window, as the origin of its changes. */
export const LIVE_VIEW_ID = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `view-${Math.random().toString(36).slice(2)}`

/** Workspaces asked about: no model holds their layout (or the answer is on its way). */
const notLive = new Map<string, 'off' | 'asking'>()
/** Views whose fetch came back while a restore was filling the stores: fetched again once it's done. */
const resyncWhenSettled = new Set<string>()
/** Workspaces told to ask (a change, or "ask again") while their ask was on its way:
 *  its answer may be from before that, so they ask again once it is in. */
const askAgain = new Set<string>()
/** Per workspace asking, the layout it showed when it asked (`since`): renewed when a
 *  restore ends while the ask is on its way, so what the restore brought is the
 *  stores' starting point, not this window's change (GAP-054). */
const askSince = new Map<string, { since: ProjectWorkspaceFile | null }>()

/** The layout of `workspaceId` as this window's stores show it now (null: nothing to show yet). */
export function layoutNow(workspaceId: string): ProjectWorkspaceFile | null {
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  if (!ws?.rootPath) return null
  const dockState = completeDock(ws)
  let canvases: Record<string, CanvasSnapshot> | undefined
  const placed = new Set<string>()
  for (const canvasId of getWorkspaceCanvasPanelIds(workspaceId)) {
    const snap = captureCanvasPanel(canvasId)
    for (const id of snap.panelIds) placed.add(id)
    ;(canvases ??= {})[canvasId] = { id: canvasId, canvasNodes: snap.nodes, sections: snap.sections, zoomLevel: snap.zoomLevel, viewportOffset: snap.viewportOffset }
  }
  if (dockState) for (const id of collectPanelIdsFromDockState(dockState.zones)) placed.add(id)
  let panels: Record<string, PanelState> | undefined
  for (const id of placed) {
    const panel = ws.panels[id]
    // An editor's unsaved mark is this screen's own (REQ-017, DGAP-017): never part of the layout.
    if (panel) (panels ??= {})[id] = { ...panel, title: sharedEditorTitle(panel, panel.title) }
  }
  const file = buildWorkspaceFile({
    workspaceId, workspaceName: ws.name, rootPath: ws.rootPath, dockState, panels, canvases,
    ...(ws.nameIsDefault !== undefined ? { workspaceNameIsDefault: ws.nameIsDefault } : {}),
  }, ws.rootPath, ws.color)
  return JSON.parse(JSON.stringify(file)) as ProjectWorkspaceFile
}

/** Not a time to compare: a restore is filling the stores, or the workspace hasn't been shown. */
function settling(workspaceId: string): boolean {
  return layoutRestores.running > 0 || deferredSnapshots.has(workspaceId)
}

/** Not a time to become a view: settling, or only listed in the sidebar with nothing built
 *  yet (a server window on another folder is no view of a joined one, and must not give the
 *  model an empty layout). A view that later has no panels (tabs only, last tab closed) stays one. */
function notShown(workspaceId: string): boolean {
  if (settling(workspaceId)) return true
  const panels = useAppStore.getState().getWorkspace(workspaceId)?.panels
  return !panels || Object.keys(panels).length === 0
}

/**
 * Send what each live workspace's window changed; ask about workspaces not
 * asked about yet. Synchronous up to the sends, so no change applied from
 * elsewhere can fall between reading the stores and moving `base`.
 */
export function flushLiveLayouts(): void {
  const send = window.electronAPI?.layoutApply
  if (!send) return
  for (const ws of useAppStore.getState().workspaces) {
    if (!ws.rootPath || settling(ws.id)) continue
    const view = views.get(ws.id)
    if (!view) {
      if (notShown(ws.id)) continue
      if (!notLive.has(ws.id)) void askLive(ws.id, ws.rootPath)
      continue
    }
    if (view.resyncing || view.seeding || view.rootPath !== ws.rootPath) continue
    // A screen not in control sends nothing of its own (REQ-020 AC2): main would
    // refuse it. The server's own window still sends the agent's work it draws,
    // tagged as the agent's (AC4; main checks it forwarded the window the command).
    const local = isLocalLocator(ws.rootPath)
    const by = local && view.first ? 'first' as const : local && drawingAgentWork(ws.id) ? 'agent' as const : 'person' as const
    view.first = false
    const watching = watchingOnly(ws.rootPath)
    // A joined screen holds its own changes back until it takes control.
    if (watching && by === 'person' && !local) continue
    const now = layoutNow(ws.id)
    if (!now) continue
    // What was handed over when control moved away waits for that answer, not for this send.
    const intents = diffLayouts(view.base, now).filter(intent => !heldHere(ws.id, intent) && !(watching && view.owed?.has(intentTarget(intent))))
    if (!watching) view.owed = undefined
    if (intents.length === 0) continue
    // Two panels can open before the first layout echo. Sending both against
    // the same revision makes the server reject and roll back the second.
    // Recompute the diff after the outstanding send instead of replaying it.
    const seq = view.seq
    const geometry = intents.some(i => 'canvasId' in i)
    // A watching server must keep agent work separate from local input,
    // which main rejects as a person's edit.
    const agent = by === 'agent'
    if (geometry && view.pendingGeometry?.seq === seq && view.pendingGeometry.agent === agent) {
      view.pendingGeometry.queued = true
      continue
    }
    const pending = geometry ? { seq, agent, queued: false } : undefined
    if (pending) view.pendingGeometry = pending
    if (by === 'agent') agentWorkSent(ws.id)
    const base = view.base
    send(ws.rootPath, intents, LIVE_VIEW_ID, false, by, seq)
      .then(answer => {
        if (answer === null && (by === 'person' || geometry)) refusedEdit(ws.id, view, intents, base, seq)
      })
      .catch((err: unknown) => log.warn('[layout] sending a change failed: %s', err))
      .finally(() => {
        if (!pending || view.pendingGeometry !== pending) return
        view.pendingGeometry = undefined
        if (pending.queued) scheduleLiveFlush()
      })
  }
}

function refusedEdit(workspaceId: string, view: LiveView, intents: LayoutIntent[], base: ProjectWorkspaceFile, baseSeq: number) {
  if (views.get(workspaceId) !== view) return
  const geometry = intents.some(i => 'canvasId' in i)
  const edit = intents.find(i => i.op === 'sections.set')
  if (edit) {
    const before = base.canvases?.[edit.canvasId]?.sections ?? []
    const section = edit.sections.find(s => !before.some(b => b.id === s.id && JSON.stringify(b.bounds) === JSON.stringify(s.bounds)))
    const state = peekCanvasStoreForPanel(edit.canvasId)?.getState()
    logSectionRefusal(workspaceId, edit.canvasId, {
      reason: 'server-refused', baseSeq, zoom: state?.zoomLevel, revision: state?.sharedRevision,
      sectionId: section?.id, original: before.find(b => b.id === section?.id)?.bounds, proposed: section?.bounds,
    })
  }
  // Preserve unrelated panel edits on a geometry conflict. A lost controller
  // must instead revert everything the controller check rejected.
  const rollback = geometry && !watchingOnly(view.rootPath)
    ? intents.filter(i => 'canvasId' in i ||
      (i.op === 'panel.put' && !view.base.panels?.[i.panelId]) || i.op === 'panel.remove')
    : intents
  takeBack(workspaceId, view, rollback)
  if (!geometry) return
  const lead = t('canvas:layoutConflict')
  showTransientNotice({ state: 'warning', lead, text: lead })
  void resync(workspaceId, view)
}

/** What an intent changes, to take back just that. */
function intentTarget(intent: LayoutIntent): string {
  switch (intent.op) {
    case 'panel.put': case 'panel.remove': return `panel:${intent.panelId}`
    case 'sections.set': return `sections:${intent.canvasId}`
    case 'node.put': return `node:${intent.canvasId}:${intent.node.id}`
    case 'node.remove': return `node:${intent.canvasId}:${intent.nodeId}`
    case 'canvas.put': case 'canvas.remove': return `canvas:${intent.canvasId}`
    default: return intent.op
  }
}

/** Main refused this window's change (another screen is in control, REQ-020 AC2):
 *  what it touched goes back to the model's, so it is never sent later as part of
 *  the agent's work. */
function takeBack(workspaceId: string, view: LiveView, refused: readonly LayoutIntent[]): void {
  if (views.get(workspaceId) !== view || view.resyncing || view.seeding) return
  const now = layoutNow(workspaceId)
  if (!now) return
  const touched = new Set(refused.map(intentTarget))
  applyToStores(workspaceId, diffLayouts(now, view.base).filter(i => touched.has(intentTarget(i)) && !view.owed?.has(intentTarget(i)) && (i.op !== 'meta.set' || i.name)), view.base, undefined, { rollback: true })
}

/**
 * Control just moved from this screen to another (REQ-020): what it changed while in
 * control and hadn't sent yet (the send waits for the session autosave), or sent and
 * not yet answered, goes now as a handover, which the model takes once from the
 * screen that lost control. Whatever the answer, it is kept here as this screen's
 * (an older server refuses the handover: it goes when this screen holds control again).
 */
function handOver(workspaceId: string): void {
  const send = window.electronAPI?.layoutApply
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  const view = views.get(workspaceId)
  if (!send || !ws?.rootPath || !view || view.resyncing || view.seeding || view.rootPath !== ws.rootPath || settling(workspaceId)) return
  const now = layoutNow(workspaceId)
  if (!now) return
  const intents = diffLayouts(view.base, now).filter(intent => !heldHere(workspaceId, intent))
  if (intents.length === 0) return
  view.owed = new Set([...(view.owed ?? []), ...intents.map(intentTarget)])
  send(ws.rootPath, intents, LIVE_VIEW_ID, false, 'handover', view.seq)
    .catch((err: unknown) => log.warn('[layout] handing over this screen\'s change failed: %s', err))
}

/** Per workspace, the agent's commands this window is drawing, and whether what it
 *  drew still waits for the next send (the send right after a command ends). */
const agentDrawing = new Map<string, { open: number; unsent: boolean; endedAt: number }>()
/** What a command drew is sent within 800 ms; nothing sent by then, it drew nothing. */
const AGENT_UNSENT_MS = 2_000

/** The agent's command (forwarded by main) is being drawn in `workspaceId`; call the
 *  returned end when it is done. What changes meanwhile, up to the next send after
 *  it ends, is sent as the agent's. */
export function drawAgentCommand(workspaceId: string): () => void {
  // What a person changed before the command goes first, as theirs.
  if (!drawingAgentWork(workspaceId)) runLiveFlush()
  const entry = agentDrawing.get(workspaceId) ?? { open: 0, unsent: false, endedAt: 0 }
  entry.open += 1
  agentDrawing.set(workspaceId, entry)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    entry.open = Math.max(0, entry.open - 1)
    entry.unsent = true
    entry.endedAt = Date.now()
    scheduleLiveFlush()
  }
}

/** An open main sent with no reply for the agent (`cooperate artifact open`, `board open`,
 *  `map open`, from a terminal or a chat): drawn as one of its commands, so the panel reaches the
 *  shared layout while a joined screen is in control (Always-On Server REQ-020 AC4; main took
 *  this window's next drawing as the agent's when it sent the open). */
export function drawAgentOpen<P extends { workspaceId: string }>(open: (payload: P) => unknown): (payload: P) => Promise<void> {
  return async payload => {
    const drawn = drawAgentCommand(payload.workspaceId)
    try { await open(payload) } finally { drawn() }
  }
}

function drawingAgentWork(workspaceId: string): boolean {
  const entry = agentDrawing.get(workspaceId)
  return !!entry && (entry.open > 0 || (entry.unsent && Date.now() - entry.endedAt <= AGENT_UNSENT_MS))
}

/** A send of `workspaceId` went: what the agent drew is in it. */
function agentWorkSent(workspaceId: string): void {
  const entry = agentDrawing.get(workspaceId)
  if (!entry) return
  entry.unsent = false
  if (entry.open === 0) agentDrawing.delete(workspaceId)
}

// A live layout's changes go to its model sooner than the session save: other
// screens show them within about a second.
const LIVE_DELAY = 150
const LIVE_MAX_WAIT = 800
let liveTimer: ReturnType<typeof setTimeout> | null = null
let liveMaxTimer: ReturnType<typeof setTimeout> | null = null

function runLiveFlush(): void {
  if (liveTimer) { clearTimeout(liveTimer); liveTimer = null }
  if (liveMaxTimer) { clearTimeout(liveMaxTimer); liveMaxTimer = null }
  flushLiveLayouts()
}

/** Not a timer that keeps a test process alive on its own (a no-op in the renderer). */
function unref<T>(timer: T): T {
  const handle = timer as unknown as { unref?: () => void }
  if (handle && typeof handle === 'object' && typeof handle.unref === 'function') handle.unref()
  return timer
}

/** Send what changed here shortly: about 150 ms after the last change, 800 ms at most. */
export function scheduleLiveFlush(): void {
  if (liveTimer) clearTimeout(liveTimer)
  liveTimer = unref(setTimeout(runLiveFlush, LIVE_DELAY))
  if (!liveMaxTimer) liveMaxTimer = unref(setTimeout(runLiveFlush, LIVE_MAX_WAIT))
}

const EMPTY_LAYOUT: ProjectWorkspaceFile = { version: 1, name: '', color: '' }

/** The panel is in one of this app's dock windows of the workspace. */
function inDockWindow(workspaceId: string, panelId: string): boolean {
  return useWindowPanelStore.getState().panels.some(p => p.ownerWindowType === 'dock' && p.workspaceId === workspaceId && p.panelId === panelId)
}

/**
 * A removal this window must not send (REQ-022 AC3: dock windows are the
 * screen's own; the panel stays in the layout): the panel is placed nowhere
 * here but this window still has its record (it is in a dock window on another
 * screen), or it is in one of this app's dock windows, or it just moved into one
 * that hasn't reported it yet. Once that dock window lets it go (closed there),
 * the removal goes.
 */
function heldHere(workspaceId: string, intent: LayoutIntent): boolean {
  const panelId = intent.op === 'panel.remove' ? intent.panelId : intent.op === 'canvas.remove' ? intent.canvasId : null
  if (!panelId) return false
  if (useAppStore.getState().getWorkspace(workspaceId)?.panels[panelId]) return true
  const moved = movedOut(workspaceId, panelId)
  if (inDockWindow(workspaceId, panelId)) {
    if (moved) moved.seen = true
    return true
  }
  if (moved && !moved.seen) return true
  if (moved) forgetMovedOut(workspaceId, panelId)
  return false
}

/** An addition the window doesn't have (not a change to something it shows). */
function onlyInModel(intent: LayoutIntent, now: ProjectWorkspaceFile): boolean {
  if (intent.op === 'panel.put') return !now.panels?.[intent.panelId]
  if (intent.op === 'sections.set') return !!intent.sections.length && !now.canvases?.[intent.canvasId]?.sections?.length
  if (intent.op === 'canvas.put') return !now.canvases?.[intent.canvasId]
  if (intent.op === 'node.put') return !now.canvases?.[intent.canvasId]?.canvasNodes?.[intent.node.id]
  return false
}

/** `since`: the layout this window showed when it first asked (an ask asked again keeps it;
 *  a restore that ends while it asks renews it):
 *  what it added after that is its own, made while asking, and isn't taken out. */
async function askLive(workspaceId: string, rootPath: string, since = layoutNow(workspaceId)): Promise<void> {
  const ask = window.electronAPI?.layoutSnapshot
  if (!ask) { notLive.set(workspaceId, 'off'); return }
  notLive.set(workspaceId, 'asking')
  askAgain.delete(workspaceId)
  const mine = { since }
  askSince.set(workspaceId, mine)
  try {
    await askOnce(workspaceId, rootPath, ask)
  } finally {
    if (askSince.get(workspaceId) === mine) askSince.delete(workspaceId)
    if (askAgain.delete(workspaceId)) afterOverlappedAsk(workspaceId, rootPath, mine.since)
  }
}

/** A removal of what this window added after `since` (a panel opened while it asked):
 *  not the server's change, so it stays here and goes to the model as this window's. */
function addedSince(intent: LayoutIntent, since: ProjectWorkspaceFile | null): boolean {
  if (!since) return false
  if (intent.op === 'panel.remove') return !since.panels?.[intent.panelId]
  if (intent.op === 'node.remove') return !since.canvases?.[intent.canvasId]?.canvasNodes?.[intent.nodeId]
  return false
}

/**
 * An ask overlapped a change or an "ask again": its answer may predate them (a
 * join not up yet: not live; a server window that hadn't given its layout yet:
 * nothing saved). Left so, the screen would never become a view and nothing it
 * changes would reach the model (GAP-052 in the always-on server's register). Not
 * a view yet: ask again. A view: fetch the layout again (a change it missed
 * leaves no gap a later number would show).
 */
function afterOverlappedAsk(workspaceId: string, rootPath: string, since: ProjectWorkspaceFile | null): void {
  const view = views.get(workspaceId)
  if (view) {
    if (view.rootPath === rootPath && !view.seeding) void resync(workspaceId, view)
    return
  }
  if (notLive.get(workspaceId) === 'asking') return
  notLive.delete(workspaceId)
  if (useAppStore.getState().getWorkspace(workspaceId)?.rootPath !== rootPath || notShown(workspaceId)) return
  void askLive(workspaceId, rootPath, since)
}

async function askOnce(workspaceId: string, rootPath: string, ask: (rootPath: string) => Promise<LayoutSnapshotAnswer>): Promise<void> {
  try {
    const answer = await ask(rootPath)
    // As renewed by a restore that ran while asking (`afterRestores`).
    const since = askSince.get(workspaceId)?.since ?? null
    if (!answer.live) { notLive.set(workspaceId, 'off'); return }
    // This ask made the server repair overlapping windows: say so, as its change does on
    // the screens already listening (that change may have come before this screen listened).
    if (answer.repaired) showTransientNotice({ state: 'warning', lead: t('canvas:overlapsRepaired'), text: t('canvas:overlapsRepaired'), holdMs: CANVAS_WARNING_HOLD_MS })
    const ws = useAppStore.getState().getWorkspace(workspaceId)
    if (!ws || ws.rootPath !== rootPath) { notLive.delete(workspaceId); return }
    // A restore started while asking: its stores aren't a layout yet; asked again when it ends.
    if (notShown(workspaceId)) { notLive.delete(workspaceId); return }
    const local = isLocalLocator(rootPath)
    if (!answer.layout && !local) {
      // Nothing saved yet and no server window shows the folder: this screen gives the model its layout.
      if (answer.seedHere) { await seedFromHere(workspaceId, rootPath, answer.seq); return }
      // Otherwise the server window gives it first; this screen waits for that change and asks again.
      notLive.set(workspaceId, 'off')
      return
    }
    const layout = answer.layout ?? EMPTY_LAYOUT
    const now = layoutNow(workspaceId)
    if (!now) { notLive.delete(workspaceId); return }
    // Still "asking" while the answer is applied: the stores' change it makes must
    // not start a second ask, whose answer would take this window's newer changes back.
    if (local) {
      // This app's own folder: the window was the layout's writer until now. What
      // only the model has (a screen's change made before this window asked) is
      // shown here too; the rest of the window's layout goes to the model as it is.
      applyToStores(workspaceId, diffLayouts(now, layout).filter(i => onlyInModel(i, now)), layout)
    } else {
      // A joined screen shows the server's: whatever differs is the server's change,
      // except what this window added while it asked (sent next, as its change). A
      // canvas the server doesn't have (a fresh join's own, pre-join canvas) goes
      // whole: what was put on it while asking goes with it, closed, never left as a
      // record no canvas shows (GAP-053).
      const intents = diffLayouts(now, layout)
      const onGoneCanvas = panelsOnCanvases(intents.filter(i => i.op === 'canvas.remove').map(i => (i as { canvasId: string }).canvasId))
      const closing = new Set<string>()
      const kept = intents.filter(i => {
        if (!addedSince(i, since)) return true
        if (i.op !== 'panel.remove' || !onGoneCanvas.has(i.panelId)) return false
        closing.add(i.panelId)
        return true
      })
      applyToStores(workspaceId, kept, layout, closing)
    }
    const view: LiveView = { rootPath, base: layout, seq: answer.seq, resyncing: false, missed: false, ...(local ? { first: true } : {}) }
    views.set(workspaceId, view)
    notLive.delete(workspaceId)
    // What this window changed while asking goes now, not at its next change.
    flushLiveLayouts()
    view.first = false
  } catch (err) {
    log.warn('[layout] asking for a live layout failed: %s', err)
    notLive.delete(workspaceId)
  }
}

/** Give the model this screen's whole layout, only while it has none (two first layouts never merge). */
async function seedFromHere(workspaceId: string, rootPath: string, seq: number): Promise<void> {
  const send = window.electronAPI?.layoutApply
  const now = layoutNow(workspaceId)
  if (!send || !now) { notLive.delete(workspaceId); return }
  notLive.delete(workspaceId)
  const view: LiveView = { rootPath, base: EMPTY_LAYOUT, seq, resyncing: false, missed: false, seeding: true }
  views.set(workspaceId, view)
  let given: number | null = null
  const intents = diffLayouts(EMPTY_LAYOUT, now)
  try {
    given = await send(rootPath, intents, LIVE_VIEW_ID, true, undefined, seq)
  } catch (err) {
    log.warn('[layout] giving the model this screen\'s layout failed: %s', err)
  }
  view.seeding = false
  if (views.get(workspaceId) !== view) return
  if (given === null) {
    // Something was saved meanwhile (or the send failed): show that instead.
    views.delete(workspaceId)
    void askLive(workspaceId, rootPath)
    return
  }
  // The model has it now (whether or not its echo came back yet: applying twice is once).
  view.base = applyLayoutIntents(view.base, intents)
  // What changed here while giving it goes now.
  flushLiveLayouts()
}

async function resync(workspaceId: string, view: LiveView): Promise<void> {
  const ask = window.electronAPI?.layoutSnapshot
  if (!ask || view.resyncing) { view.missed = true; return }
  view.resyncing = true
  view.missed = false
  try {
    const answer = await ask(view.rootPath)
    if (views.get(workspaceId) !== view) return
    if (!answer.live) { views.delete(workspaceId); notLive.set(workspaceId, 'off'); return }
    // A restore started while fetching: fetched again when it ends, not applied to half-built stores.
    if (settling(workspaceId)) { resyncWhenSettled.add(workspaceId); return }
    if (answer.layout) {
      // Only what the model changed since `base`: this window's unsent changes stay and go next.
      applyToStores(workspaceId, diffLayouts(view.base, answer.layout).filter(i => i.op !== 'meta.set' || i.name), answer.layout, undefined, { elsewhere: true })
      view.base = answer.layout
    }
    view.seq = answer.seq
    view.resyncing = false
    flushLiveLayouts()
  } catch (err) {
    log.warn('[layout] fetching the layout again failed: %s', err)
  } finally {
    view.resyncing = false
  }
  if (view.missed) void resync(workspaceId, view)
}

/** A numbered change from the model (or a reconnect). */
export function onLayoutChange(change: LayoutChangeEvent): void {
  const ws = useAppStore.getState().workspaces.find(w => w.rootPath === change.rootPath)
  if (!ws) return
  // The server moved overlapping windows apart: said here, as a local load says it.
  if (change.origin === REPAIR_ORIGIN) showTransientNotice({ state: 'warning', lead: t('canvas:overlapsRepaired'), text: t('canvas:overlapsRepaired'), holdMs: CANVAS_WARNING_HOLD_MS })
  const view = views.get(ws.id)
  if (!view) {
    // An ask on its way may answer from before this: it asks again once it is in.
    if (notLive.get(ws.id) === 'asking') { askAgain.add(ws.id); return }
    // A layout that just became live: ask (again) once the stores are settled.
    if (notLive.get(ws.id) === 'off') notLive.delete(ws.id)
    if (!notShown(ws.id) && !notLive.has(ws.id)) void askLive(ws.id, change.rootPath)
    return
  }
  if (view.resyncing) { view.missed = true; return }
  if (change.resync) { void resync(ws.id, view); return }
  if (change.seq <= view.seq) return
  if (change.seq !== view.seq + 1) { void resync(ws.id, view); return }
  view.seq = change.seq
  view.base = applyLayoutIntents(view.base, change.intents)
  if (change.origin.endsWith(`:${LIVE_VIEW_ID}`)) return
  applyToStores(ws.id, change.intents, view.base, undefined, { elsewhere: true })
}

/** The panels placed on these canvases in this window. */
function panelsOnCanvases(canvasIds: readonly string[]): Set<string> {
  const placed = new Set<string>()
  for (const canvasId of canvasIds) {
    if (!peekCanvasStoreForPanel(canvasId)) continue
    for (const id of captureCanvasPanel(canvasId).panelIds) placed.add(id)
  }
  return placed
}

/** Take a panel out of this window only: its terminal, chat and file go on elsewhere.
 *  `close`: a panel only this window ever had (the model never got it): closed, its
 *  terminal's shell ended. `discarded`: an editor with unsaved edits here is named in
 *  it (closed elsewhere, its edits here go with it). */
function removeHere(workspaceId: string, panelId: string, close = false, discarded?: string[]): void {
  const app = useAppStore.getState()
  const ws = app.getWorkspace(workspaceId)
  const panel = ws?.panels[panelId]
  if (!ws || !panel) return
  if (discarded && panel.type === 'editor' && panel.isDirty) discarded.push(sharedEditorTitle(panel, panel.title).trim())
  // A canvas goes alone: each panel it showed is removed by its own intent when
  // the model no longer has it (one it still has is shown elsewhere now).
  const children = panel.type === 'canvas' ? new Set<string>() : teardownPanelFamily(panelId, panel.type, close ? 'close' : 'transfer', ws.panels)
  if (panel.type === 'canvas') {
    teardownPanelContent(panelId, 'canvas', 'transfer')
    releaseCanvasStoreForPanel(panelId)
  }
  for (const id of [panelId, ...children]) {
    clearActivePanelIfMatches(id)
    app.removePanelRecord(workspaceId, id)
  }
}

/** The discarded-edits note holds this long: long enough to read that work was lost. */
export const DISCARDED_NOTE_HOLD_MS = 6_000

/** Editors closed on another screen while they had unsaved edits here: a note says
 *  their edits here were discarded, naming the screen in control (REQ-017, GAP-039).
 *  In a narrow window the file name gives way first, then the rest of the lead;
 *  what was lost always shows whole (DGAP-019). */
function noteDiscarded(rootPath: string, files: readonly string[]): void {
  if (files.length === 0) return
  const view = useControlStore.getState().views[rootPath]
  const screen = view && !view.inControl && view.holderName ? view.holderName : t('server:control.discarded.anotherScreen')
  const count = files.length
  const lead = t('server:control.discarded.lead', { count, fileName: files[0], screen })
  const what = t('server:control.discarded.what', { count })
  showTransientNotice({ state: 'warning', lead, what, text: noticeText(lead, what), holdMs: DISCARDED_NOTE_HOLD_MS, keepWhat: true, ...(count === 1 ? { leadName: files[0] } : {}) })
}

/**
 * Apply changes made elsewhere to this window's stores, in place. `after` is
 * the layout with them applied (where new panels' records are read from).
 * `elsewhere`: they are another screen's changes (not this window's own taken
 * back), so an editor they close with unsaved edits here is noted.
 */
export function applyToStores(workspaceId: string, intents: readonly LayoutIntent[], after: ProjectWorkspaceFile, closing?: ReadonlySet<string>, options: { elsewhere?: boolean; rollback?: boolean } = {}): void {
  if (intents.length === 0) return
  const discarded: string[] | undefined = options.elsewhere ? [] : undefined
  const app = useAppStore.getState()
  const ws = app.getWorkspace(workspaceId)
  if (!ws?.rootPath) return
  const records = projectFilesToSnapshot(after, null, ws.rootPath).panels ?? {}
  /** Per canvas, the node changes to apply on top of what this window shows. */
  const canvases = new Map<string, Array<Extract<LayoutIntent, { op: 'node.put' | 'node.remove' | 'canvas.put' | 'sections.set' }>>>()
  const onCanvas = (canvasId: string) => canvases.get(canvasId) ?? canvases.set(canvasId, []).get(canvasId)!
  for (const intent of intents) {
    switch (intent.op) {
      case 'panel.remove': removeHere(workspaceId, intent.panelId, closing?.has(intent.panelId), discarded); break
      case 'panel.put': {
        const record = records[intent.panelId]
        if (!record) break
        const existing = useAppStore.getState().getWorkspace(workspaceId)?.panels[intent.panelId]
        // A panel in one of this app's dock windows is that window's to show.
        if (!existing && inDockWindow(workspaceId, intent.panelId)) break
        if (!existing) {
          // A terminal opened elsewhere runs on the server: this window shows it, never starts one.
          if (record.type === 'terminal') terminalRegistry.setPendingRestore(intent.panelId)
          // Unsaved here is only what this screen's own editor marks (REQ-017, DGAP-017).
          app.addPanel(workspaceId, { ...record, title: sharedEditorTitle(record, record.title), isDirty: false })
        } else {
          // An editor keeps this screen's own unsaved mark, whatever another screen shows.
          if (record.type === 'editor' && (record.outlineOpen !== existing.outlineOpen || record.outlineWidth !== existing.outlineWidth)) {
            app.setEditorOutline(workspaceId, intent.panelId, { outlineOpen: record.outlineOpen, outlineWidth: record.outlineWidth })
          }
          const title = ownEditorTitle(existing, record.title)
          if (existing.title !== title) app.updatePanelTitle(workspaceId, intent.panelId, title)
          if (record.name !== undefined && existing.name !== record.name) app.updatePanelName(workspaceId, intent.panelId, record.name)
        }
        break
      }
      case 'sections.set': case 'canvas.put': case 'node.put': case 'node.remove': onCanvas(intent.canvasId).push(intent); break
      case 'canvas.remove': break
      case 'dock.set': {
        const dock = getOrCreateWorkspaceDockStore(workspaceId)
        const own = dock.getState().getSnapshot().zones
        const zones = {} as WindowDockState
        for (const key of Object.keys(own) as Array<keyof WindowDockState>) {
          // This screen's front tabs stay (a tab switch elsewhere isn't a change here).
          zones[key] = { ...own[key], visible: intent.zones[key]?.visible ?? own[key].visible, layout: keepFrontTabs(intent.zones[key]?.layout ?? null, own[key].layout) }
        }
        applyCanvasTabs(workspaceId, { zones }, useAppStore.getState().getWorkspace(workspaceId)?.closedCanvasIds ?? [])
        break
      }
      case 'meta.set':
        if (intent.name && intent.name !== ws.name) app.renameWorkspace(workspaceId, intent.name)
        if (intent.color !== ws.color) app.setWorkspaceColor(workspaceId, intent.color)
        break
    }
  }
  for (const [canvasId, changes] of canvases) {
    // A canvas this window has no panel for isn't shown here: no store is made for it.
    if (!useAppStore.getState().getWorkspace(workspaceId)?.panels[canvasId]) {
      log.warn('[layout] a change to canvas %s, which this window does not have, was left', canvasId)
      continue
    }
    const store = getOrCreateCanvasStoreForPanel(canvasId)
    // Only the nodes changed elsewhere: this window's other nodes (and its unsent moves) stay.
    const nodes = { ...store.getState().nodes }
    let sections = store.getState().sections
    const touched = new Set<string>()
    for (const change of changes) {
      if (change.op === 'sections.set') sections = change.sections
      if (change.op === 'node.put') {
        const shown = nodes[change.node.id]?.dockLayout
        nodes[change.node.id] = shown ? { ...change.node, dockLayout: keepFrontTabs(change.node.dockLayout, shown) ?? change.node.dockLayout } : change.node
        touched.add(change.node.id)
      }
      else if (change.op === 'node.remove') delete nodes[change.nodeId]
    }
    store.getState().applySharedNodes(nodes, sections, options.rollback)
    // A node already shown keeps its own tab store: its tabs follow too.
    for (const nodeId of touched) {
      const nodeDock = getNodeDockStore(canvasId, nodeId)
      const layout = nodes[nodeId]?.dockLayout
      if (!nodeDock || !layout) continue
      const zones = nodeDock.getState().getSnapshot().zones
      const kept = keepFrontTabs(layout, zones.center.layout)
      if (JSON.stringify(zones.center.layout) === JSON.stringify(kept)) continue
      nodeDock.getState().restoreSnapshot({ zones: { ...zones, center: { ...zones.center, layout: kept } } })
    }
  }
  if (discarded?.length) noteDiscarded(ws.rootPath, discarded)
}

/** Ask about each shown workspace not asked about yet, before its first change:
 *  a joined screen must show the server's layout before it sends anything. */
function askNewWorkspaces(): void {
  if (!window.electronAPI?.layoutSnapshot) return
  const workspaces = useAppStore.getState().workspaces
  // A workspace closed here: its view goes (nothing of it is sent).
  for (const id of views.keys()) if (!workspaces.some(ws => ws.id === id)) views.delete(id)
  for (const ws of workspaces) {
    if (!ws.rootPath || views.has(ws.id) || notLive.has(ws.id) || notShown(ws.id)) continue
    void askLive(ws.id, ws.rootPath)
  }
}

/** The last restore ended: ask about the workspaces it held back, and fetch again what came back during it. */
function afterRestores(restored: RestoredWorkspaces): void {
  // A restore that started and ended while an ask was on its way filled the stores:
  // that is what the window shows now, not what it added (GAP-054). Only the
  // workspaces it filled: another asking workspace's `since` stays, so a panel
  // opened there while asking is still this window's own (GAP-055).
  for (const [id, asking] of askSince) {
    if (notLive.get(id) === 'asking' && (restored === 'all' || restored.has(id))) asking.since = layoutNow(id)
  }
  askNewWorkspaces()
  for (const id of [...resyncWhenSettled]) {
    resyncWhenSettled.delete(id)
    const view = views.get(id)
    if (view && !settling(id)) void resync(id, view)
  }
}

/** The panels in this app's dock windows, as one comparable key. */
function dockWindowPanels(): string {
  return useWindowPanelStore.getState().panels
    .filter(p => p.ownerWindowType === 'dock').map(p => `${p.workspaceId}\u0000${p.panelId}`).sort().join('\n')
}

/** Once per window: follow the model's changes. */
export function installLiveLayout(): () => void {
  const stopChanges = window.electronAPI?.onLayoutChanged?.(onLayoutChange) ?? (() => {})
  const stopWorkspaces = useAppStore.subscribe(askNewWorkspaces)
  const stopRestores = onRestoresSettled(afterRestores)
  // A panel let go in a dock window of this app: its held removal can go now. Only
  // which panels are in dock windows counts here; the union's other changes (focus,
  // titles, agent states) are each screen's own or travel otherwise (REQ-022).
  let inDocks = dockWindowPanels()
  const stopDockPanels = useWindowPanelStore.subscribe(() => {
    const now = dockWindowPanels()
    if (now === inDocks) return
    inDocks = now
    scheduleLiveFlush()
  })
  const stopControl = followControl()
  askNewWorkspaces()
  return () => { stopChanges(); stopWorkspaces(); stopRestores(); stopDockPanels(); stopControl() }
}

/** Before this screen takes control: whatever it shows that the model doesn't
 *  (an input that slipped through while it watched) goes, so taking control
 *  never sends it as this screen's change. */
export function dropUnsentChanges(workspaceId: string): void {
  const view = views.get(workspaceId)
  // The server's own window sends the agent's work it is drawing: that isn't dropped.
  if (!view || view.resyncing || view.seeding || (isLocalLocator(view.rootPath) && drawingAgentWork(workspaceId))) return
  const now = layoutNow(workspaceId)
  if (!now) return
  // What it changed while it last held control stays: it goes as this screen's once it holds control.
  applyToStores(workspaceId, diffLayouts(now, view.base).filter(i => !view.owed?.has(intentTarget(i)) && (i.op !== 'meta.set' || i.name)), view.base)
}
setBeforeTakeControl(dropUnsentChanges)

/** The folders this screen watches (another screen holds control). */
function watchedFolders(views: Record<string, { inControl: boolean; holderName: string | null }>): Set<string> {
  return new Set(Object.entries(views).filter(([, view]) => !view.inControl && !!view.holderName).map(([rootPath]) => rootPath))
}

/** Control moving away from this screen hands over what it changed in control (`handOver`).
 *  Only a move it sees happen: a first answer or a reload that says it watches hands over nothing. */
function followControl(): () => void {
  let before = useControlStore.getState().views
  return useControlStore.subscribe(state => {
    const prior = before
    before = state.views
    if (state.views === prior) return
    const watchedBefore = watchedFolders(prior)
    for (const rootPath of watchedFolders(state.views)) {
      if (watchedBefore.has(rootPath) || !prior[rootPath]) continue
      for (const ws of useAppStore.getState().workspaces) if (ws.rootPath === rootPath) handOver(ws.id)
    }
  })
}

/** Tests: forget every view. */
export function resetLiveLayoutForTests(): void {
  if (liveTimer) { clearTimeout(liveTimer); liveTimer = null }
  if (liveMaxTimer) { clearTimeout(liveMaxTimer); liveMaxTimer = null }
  views.clear()
  notLive.clear()
  resyncWhenSettled.clear()
  askAgain.clear()
  askSince.clear()
  agentDrawing.clear()
}
