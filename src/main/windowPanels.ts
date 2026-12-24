// =============================================================================
// windowPanels — the cross-window panel discovery union (main process).
//
// Every window reports its own panels over WINDOW_PANELS_REPORT (a lightweight,
// event-driven list — see windowPanelSync in the renderer). This module keeps the
// latest report per window in ONE map, flattens them into a single shadow list
// (WindowPanelInfo[]), and broadcasts it to every window over WINDOW_PANELS_CHANGED
// whenever it changes. Each window projects the broadcast into windowPanelStore
// and excludes its own panels by id, so what's left is the panels that live in
// OTHER windows (surfaced by the overview + command palette).
//
// This is deliberately decoupled from the dock session-persistence sync
// (windowRegistry's setDockWindowState): it persists heavy state on its own
// cadence and no longer drives discovery, so the union never lags behind a 5s
// persistence tick.
//
// The dependency is one-directional: this module reads windowRegistry's public
// getters and subscribes to onWindowClosed; windowRegistry never imports it.
// =============================================================================

import type { WindowPanelInfo, WindowPanelReport } from '../shared/types'
import { WINDOW_PANELS_CHANGED, REVEAL_PANEL_IN_WINDOW, CLOSE_PANEL_IN_WINDOW, RELOAD_PANEL_IN_WINDOW } from '../shared/ipc-channels'
import { broadcastToAll, focusWindow, getWindow, getWindowType, onWindowClosed, sendToWindow } from './windowRegistry'
import { forgetPanelCloser, notePanelCloser } from './journal/panelClosers'

/** The latest panel report from each window, keyed by Electron window id. */
const windowPanels = new Map<number, WindowPanelInfo[]>()
const windowPanelListeners = new Set<() => void>()
const windowPanelRemovedListeners = new Set<(panel: WindowPanelInfo) => void>()
const transferringPanels = new Map<string, WindowPanelInfo>()
const windowReportListeners = new Set<(windowId: number, panelIds: ReadonlySet<string>) => void>()

/** Observe each window's own report as it arrives: the panels that window has
 *  now. A report lists every panel of the window, so anything of that window's
 *  a listener holds for a panel not in it is left over (phase 23 REQ-015 AC4). */
export function subscribeWindowReport(listener: (windowId: number, panelIds: ReadonlySet<string>) => void): () => void {
  windowReportListeners.add(listener)
  return () => windowReportListeners.delete(listener)
}

function removalKey(panel: Pick<WindowPanelInfo, 'workspaceId' | 'panelId'>): string {
  return `${panel.workspaceId}\0${panel.panelId}`
}

function emitPanelRemoved(panel: WindowPanelInfo): void {
  for (const listener of windowPanelRemovedListeners) listener(panel)
}

/** Mark a new-window handoff before the source renderer removes its row. The
 * destination's first report ends the handoff without any timing assumption. */
export function beginWindowPanelTransfer(panelId: string): boolean {
  const panel = getWindowPanels().find((candidate) => candidate.panelId === panelId)
  if (!panel) return false
  transferringPanels.set(removalKey(panel), panel)
  return true
}

/** Abort a handoff whose destination window closed before reporting the panel. */
export function abortWindowPanelTransfer(panelId: string): void {
  const entry = [...transferringPanels.entries()].find(([, panel]) => panel.panelId === panelId)
  if (!entry) return
  const [key, panel] = entry
  transferringPanels.delete(key)
  const stillOpen = [...windowPanels.values()].some((panels) =>
    panels.some((candidate) => removalKey(candidate) === key))
  if (!stillOpen) emitPanelRemoved(panel)
}

function finishWindowPanelTransfer(panel: WindowPanelInfo): void {
  const key = removalKey(panel)
  const source = transferringPanels.get(key)
  // A debounced source report can arrive after begin but before source removal.
  // Only a different window can acknowledge receiving the transferred panel.
  if (source && panel.ownerWindowId !== source.ownerWindowId) transferringPanels.delete(key)
}

function notifyRemovedPanels(previous: WindowPanelInfo[], next: WindowPanelInfo[]): void {
  const retained = new Set(next.map((panel) => panel.panelId))
  for (const panel of previous) {
    if (retained.has(panel.panelId)) continue
    // A detach/reattach transfers the same panel between reports. Once the
    // destination has advertised it, removing the source row is a move rather
    // than panel destruction and must not release process-local ownership.
    const stillOpenElsewhere = [...windowPanels.values()].some((panels) =>
      panels.some((candidate) => candidate.panelId === panel.panelId))
    if (stillOpenElsewhere) continue
    if (transferringPanels.has(removalKey(panel))) continue
    emitPanelRemoved(panel)
  }
}

/** Store a window's reported panels (stamped with its owner id + type) and
 *  rebroadcast the union. Ignored if the window isn't tracked (e.g. a late
 *  report from a window that has since closed). The window's panels in
 *  `unloadedWorkspaceIds` (listed there, not loaded yet: after a reload) stay as
 *  last reported, so they aren't read as closed. */
export function setWindowPanels(windowId: number, report: WindowPanelReport[], unloadedWorkspaceIds: readonly string[] = []): void {
  const ownerWindowType = getWindowType(windowId)
  if (!ownerWindowType) return
  const previous = windowPanels.get(windowId) ?? []
  const reported = report.map((p) => ({
      panelId: p.panelId,
      type: p.type,
      title: p.title || p.type,
      workspaceId: p.workspaceId,
      name: p.name,
      workerIdentity: p.workerIdentity,
      hostedActorIds: p.hostedActorIds,
      hostedChatCount: p.hostedChatCount,
      sourceEditorPanelId: p.sourceEditorPanelId,
      owner: p.owner,
      creatorActorId: p.creatorActorId,
      browserJar: p.browserJar,
      boardId: p.boardId,
      mapId: p.mapId,
      artifactId: p.artifactId,
      extensionId: p.extensionId,
      extensionItemId: p.extensionItemId,
      ...(p.extensionRecordId ? { extensionRecordId: p.extensionRecordId } : {}),
      filePath: p.filePath,
      url: p.url,
      focused: p.focused,
      ownerWindowId: windowId,
      ownerWindowType,
      parentCanvasId: p.parentCanvasId,
      dockZone: p.dockZone,
      goal: p.goal,
      reportedAt: p.reportedAt,
      worktreeId: p.worktreeId,
      agentState: p.agentState,
      agentName: p.agentName,
      hasPorts: p.hasPorts,
      canReload: p.canReload,
      codingAgentRunId: p.codingAgentRunId,
      codingAgentOwnerPanelId: p.codingAgentOwnerPanelId,
      codingAgentStatus: p.codingAgentStatus,
    }))
  const reportedIds = new Set(reported.map(panel => panel.panelId))
  const next = [
    ...reported,
    ...previous.filter(panel => unloadedWorkspaceIds.includes(panel.workspaceId) && !reportedIds.has(panel.panelId)),
  ]
  windowPanels.set(windowId, next)
  for (const panel of next) finishWindowPanelTransfer(panel)
  notifyRemovedPanels(previous, next)
  const ids = new Set(next.map(panel => panel.panelId))
  for (const listener of windowReportListeners) {
    try { listener(windowId, ids) } catch { /* one listener's failure doesn't stop the others */ }
  }
  broadcastWindowPanels()
}

/** Add or refresh one panel immediately, before the owning renderer's normal
 * debounced full report arrives. Used for API-created browsers so the returned
 * panel id can be routed by an immediate follow-up command. The next full
 * report remains authoritative and replaces this provisional row. */
export function upsertWindowPanel(windowId: number, panel: WindowPanelReport): void {
  const ownerWindowType = getWindowType(windowId)
  if (!ownerWindowType) return
  const panels = windowPanels.get(windowId) ?? []
  const next = {
    panelId: panel.panelId,
    type: panel.type,
    title: panel.title || panel.type,
    workspaceId: panel.workspaceId,
    name: panel.name,
    workerIdentity: panel.workerIdentity,
    hostedActorIds: panel.hostedActorIds,
    hostedChatCount: panel.hostedChatCount,
    sourceEditorPanelId: panel.sourceEditorPanelId,
    owner: panel.owner,
    creatorActorId: panel.creatorActorId,
    browserJar: panel.browserJar,
    boardId: panel.boardId,
    mapId: panel.mapId,
    artifactId: panel.artifactId,
    extensionId: panel.extensionId,
    extensionItemId: panel.extensionItemId,
    ...(panel.extensionRecordId ? { extensionRecordId: panel.extensionRecordId } : {}),
    filePath: panel.filePath,
    url: panel.url,
    focused: panel.focused,
    ownerWindowId: windowId,
    ownerWindowType,
    parentCanvasId: panel.parentCanvasId,
    dockZone: panel.dockZone,
    goal: panel.goal,
    reportedAt: panel.reportedAt,
    worktreeId: panel.worktreeId,
    agentState: panel.agentState,
    agentName: panel.agentName,
    hasPorts: panel.hasPorts,
    canReload: panel.canReload,
    codingAgentRunId: panel.codingAgentRunId,
    codingAgentOwnerPanelId: panel.codingAgentOwnerPanelId,
    codingAgentStatus: panel.codingAgentStatus,
  }
  finishWindowPanelTransfer(next)
  const index = panels.findIndex((candidate) => candidate.panelId === panel.panelId)
  windowPanels.set(windowId, index < 0
    ? [...panels, next]
    : panels.map((candidate, candidateIndex) => candidateIndex === index ? next : candidate))
  broadcastWindowPanels()
}

/** Drop one panel from the union immediately, before the owning renderer's next
 * debounced report confirms the removal. The close-side mirror of
 * upsertWindowPanel: without it, a close-then-list caller sees the stale row
 * merged back in from here for the report interval and reads it as "still
 * open". The next full report remains authoritative either way. */
export function removeWindowPanel(panelId: string): void {
  for (const [windowId, panels] of windowPanels.entries()) {
    const next = panels.filter((p) => p.panelId !== panelId)
    if (next.length === panels.length) continue
    windowPanels.set(windowId, next)
    notifyRemovedPanels(panels, next)
    broadcastWindowPanels()
    return
  }
}

/**
 * The union of panels across ALL live windows (main + detached), as a shadow
 * list every window can read to discover panels it doesn't host. Each entry
 * carries its owning window (so it can be focused + asked to reveal the panel)
 * and, for canvas children, the parent canvas. A receiving window filters out
 * its own panels by id. (The getWindow guard drops any entry whose window died
 * without a clean close.)
 */
export function getWindowPanels(): WindowPanelInfo[] {
  const result: WindowPanelInfo[] = []
  for (const [windowId, panels] of windowPanels.entries()) {
    if (!getWindow(windowId)) continue
    result.push(...panels)
  }
  return result
}

/** Observe real changes to the cross-window union. Mission waits use this same
 * event-driven registry instead of polling renderer windows. */
export function subscribeWindowPanels(listener: () => void): () => void {
  windowPanelListeners.add(listener)
  return () => windowPanelListeners.delete(listener)
}

/** Observe panels leaving the cross-window union, including renderer closes and
 * whole-window teardown. */
export function subscribeWindowPanelRemoved(listener: (panel: WindowPanelInfo) => void): () => void {
  windowPanelRemovedListeners.add(listener)
  return () => windowPanelRemovedListeners.delete(listener)
}

// The union is rebroadcast on every window report, so guard on a cheap signature
// to push only on real changes.
let lastWindowPanelSignature = ''

/** Recompute the window-panel union and broadcast it to all windows, but only
 *  when it actually changed since the last broadcast. */
export function broadcastWindowPanels(): void {
  const panels = getWindowPanels()
  const signature = panels
    .map((p) => `${p.ownerWindowId}:${p.panelId}:${p.type}:${p.title}:${p.workspaceId}:${p.filePath ?? ''}:${p.url ?? ''}:${p.focused ? 1 : 0}:${p.parentCanvasId ?? ''}:${p.dockZone ?? ''}:${p.goal ?? ''}:${p.worktreeId ?? ''}:${p.agentState ?? ''}:${p.agentName ?? ''}:${p.hasPorts ? 1 : 0}:${p.canReload ? 1 : 0}:${p.codingAgentRunId ?? ''}:${p.codingAgentOwnerPanelId ?? ''}:${p.codingAgentStatus ?? ''}`)
    .map((signature, i) => `${signature}:${panels[i].name ?? ''}:${JSON.stringify(panels[i].workerIdentity ?? null)}:${JSON.stringify(panels[i].hostedActorIds ?? null)}:${panels[i].hostedChatCount ?? ''}:${panels[i].sourceEditorPanelId ?? ''}`)
    .sort()
    .join('|')
  if (signature === lastWindowPanelSignature) return
  lastWindowPanelSignature = signature
  broadcastToAll(WINDOW_PANELS_CHANGED, panels)
  for (const listener of windowPanelListeners) listener()
}

/** Focus the window that owns `panelId` and ask it to reveal the panel within
 *  itself. Works for any window type. Returns false if no live window owns it. */
export function revealWindowPanel(panelId: string, chatId?: string, target?: import('../shared/panelRevealTarget').PanelRevealTarget): boolean {
  const owner = getWindowPanels().find((p) => p.panelId === panelId)
  if (!owner) return false
  const win = getWindow(owner.ownerWindowId)
  if (!win) return false
  focusWindow(win)
  if (target !== undefined) sendToWindow(owner.ownerWindowId, REVEAL_PANEL_IN_WINDOW, panelId, chatId, target)
  else if (chatId !== undefined) sendToWindow(owner.ownerWindowId, REVEAL_PANEL_IN_WINDOW, panelId, chatId)
  else sendToWindow(owner.ownerWindowId, REVEAL_PANEL_IN_WINDOW, panelId)
  return true
}

/** Focus the window that owns `panelId` and ask it to act on the panel. Focused
 *  first so any confirmation there is visible. False if no live window owns it. */
function sendToPanelOwner(panelId: string, channel: string): boolean {
  const owner = getWindowPanels().find((p) => p.panelId === panelId)
  if (!owner) return false
  const win = getWindow(owner.ownerWindowId)
  if (!win) return false
  focusWindow(win)
  sendToWindow(owner.ownerWindowId, channel, panelId)
  return true
}

/** Ask the window that owns `panelId` to close the panel (behind its own
 *  dirty/running confirmation gates). */
export function closeWindowPanel(panelId: string): boolean {
  return sendToPanelOwner(panelId, CLOSE_PANEL_IN_WINDOW)
}

/** Ask the window that owns `panelId` to reload the panel (behind its own
 *  questions about unsaved work). */
export function reloadWindowPanel(panelId: string): boolean {
  return sendToPanelOwner(panelId, RELOAD_PANEL_IN_WINDOW)
}

// A closing window drops its panels from the union; rebroadcast so the remaining
// windows update. (onWindowClosed fires before the registry deletes its entries,
// but the union is keyed off this module's own map, which we clear here.)
onWindowClosed((windowId) => {
  const panels = windowPanels.get(windowId)
  // Panels that close with their window are CoOperate's closes in the journal; a panel that
  // lives on in another window keeps no note.
  for (const panel of panels ?? []) notePanelCloser(panel.panelId, { by: 'app' })
  if (windowPanels.delete(windowId)) {
    if (panels) notifyRemovedPanels(panels, [])
    broadcastWindowPanels()
  }
  for (const panel of panels ?? []) forgetPanelCloser(panel.panelId)
})
