// =============================================================================
// Window Registry — tracks all BrowserWindows for multi-window IPC routing
// =============================================================================

import { BrowserWindow } from 'electron'
import type { CanvasLayoutSnapshot, CateWindowType, DockStateSnapshot, DockWindowSyncState, PanelState } from '../shared/types'
import { PERF_ENABLED, countIpc } from './perf/perfMonitor'
import { traceWorkspaceWindow } from './workspaceWindowTrace'

/** Cheap approximate byte size of IPC args — only computed under CATE_PERF=1. */
function ipcPayloadBytes(args: unknown[]): number {
  let n = 0
  for (const a of args) {
    if (typeof a === 'string') n += a.length
    else if (a == null) continue
    else { try { n += JSON.stringify(a).length } catch { /* circular/unserialisable */ } }
  }
  return n
}

/** All tracked windows keyed by their Electron window ID. */
const windows = new Map<number, BrowserWindow>()

/** Window type for each tracked window. */
const windowTypes = new Map<number, CateWindowType>()

/** Dock window state — synced from renderer for session persistence. */
const dockWindowState = new Map<number, DockWindowSyncState>()

/** Workspace a window was opened for — the SINGLE source of truth, owned by
 *  main. Set once at creation (registerWindow) and NEVER refreshed from
 *  renderer sync payloads (DockWindowSyncState cannot carry a workspaceId). */
const windowWorkspaceId = new Map<number, string>()
// Main windows have at most one workspace. Multiple explicit views can share it.
const mainMembership = new Map<number, string>()
const visibleTabs = new Map<number, string[]>()

export function workspaceViews(id: string): number[] {
  return [...mainMembership].filter(([, workspace]) => workspace === id).map(([win]) => win)
}

export function mainWorkspaceOf(windowId: number): string | undefined {
  return mainMembership.get(windowId)
}

export function reportVisibleTabs(windowId: number, ids: string[]): void {
  visibleTabs.set(windowId, ids)
}

export function visibleInView(windowId: number): string[] {
  return visibleTabs.get(windowId) ?? []
}

export function releaseWorkspaceView(windowId: number): void {
  mainMembership.delete(windowId)
  visibleTabs.delete(windowId)
}
const initialSessionWindows = new Set<number>()

export function mainWorkspaceOwner(workspaceId: string): number | undefined {
  return workspaceViews(workspaceId).at(-1)
}

const workspaceClaimedHandlers = new Set<(workspaceId: string, windowId: number) => void>()

/** Told each time a main window takes a workspace it didn't have (the history and
 *  sessions, Remote Works Like Local REQ-024, REQ-025): it is in use here. */
export function onMainWorkspaceClaimed(handler: (workspaceId: string, windowId: number) => void): () => void {
  workspaceClaimedHandlers.add(handler)
  return () => { workspaceClaimedHandlers.delete(handler) }
}

/** A claim succeeds for the current owner or the first window to claim it. */
export function claimMainWorkspace(workspaceId: string, windowId: number, sibling = false): boolean {
  const existing = mainWorkspaceOf(windowId)
  if (existing) return existing === workspaceId
  const owner = mainWorkspaceOwner(workspaceId)
  if (owner !== undefined && !sibling) return false
  if (getWindowType(windowId) !== 'main' || !getWindow(windowId)) return false
  mainMembership.set(windowId, workspaceId)
  if (owner === undefined) {
    traceWorkspaceWindow('ownership-claimed', { windowId, workspaceId })
    for (const handler of workspaceClaimedHandlers) {
      try { handler(workspaceId, windowId) } catch { /* a subscriber's failure must not block the claim */ }
    }
  }
  return true
}

/** A workspace a main window has in its list but hasn't shown yet (restored
 *  unselected): which window holds it until one takes it. The sessions keep it
 *  in that window (Remote Works Like Local REQ-025). */
const mainWorkspaceHolders = new Map<string, number>()

export function holdMainWorkspace(workspaceId: string, windowId: number): void {
  mainWorkspaceHolders.set(workspaceId, windowId)
}

export function mainWorkspaceHolder(workspaceId: string): number | undefined {
  return workspaceViews(workspaceId).at(-1) ?? mainWorkspaceHolders.get(workspaceId)
}

export function releaseMainWorkspace(workspaceId: string): void {
  const windowId = mainWorkspaceOwner(workspaceId)
  for (const id of workspaceViews(workspaceId)) releaseWorkspaceView(id)
  mainWorkspaceHolders.delete(workspaceId)
  if (windowId !== undefined) traceWorkspaceWindow('ownership-released', { windowId, workspaceId })
}

export function takeInitialSession(windowId: number): boolean {
  return initialSessionWindows.delete(windowId)
}

export function getMainWindowForWorkspace(workspaceId: string | undefined): BrowserWindow | undefined {
  const owner = workspaceId === undefined ? undefined : mainWorkspaceOwner(workspaceId)
  return owner === undefined ? getActiveMainWindow() : getWindow(owner)
}

/** The id of the most recently focused main window — the default target for
 *  app-level actions (e.g. panel creation) routed from a detached window. */
let lastFocusedMainWindowId: number | null = null

/** The id of the most recently focused window of EITHER type (main or dock).
 *  A context capture reads from the window that received the key, and
 *  `cate context --live` reads from this window (Requirements REQ-009 AC2). */
let lastFocusedWindowId: number | null = null

// Subscribers notified when any registered window closes. Lets lower-level
// owners (e.g. the terminal transfer layer) react to a window going away
// without windowRegistry importing them — keeps the dependency one-directional.
const windowClosedHandlers = new Set<(windowId: number) => void>()

/** Register a callback invoked with the window id when a window closes. */
export function onWindowClosed(handler: (windowId: number) => void): void {
  windowClosedHandlers.add(handler)
}

const windowRegisteredHandlers = new Set<(win: BrowserWindow, type: CateWindowType) => void>()
const mainWindowFocusedHandlers = new Set<(windowId: number) => void>()

/** Register a callback invoked when any window is registered. */
export function onWindowRegistered(handler: (win: BrowserWindow, type: CateWindowType) => void): void {
  windowRegisteredHandlers.add(handler)
}

/** Register a callback invoked when a main window gains focus. */
export function onMainWindowFocused(handler: (windowId: number) => void): void {
  mainWindowFocusedHandlers.add(handler)
}

/** A window that acts for another: the Navigator acts for the main window that
 *  draws it, so messages for it (menu actions, shortcuts) go to that window. */
const windowOwner = new Map<number, number>()

export function setWindowOwner(windowId: number, ownerId: number | null): void {
  if (ownerId === null) windowOwner.delete(windowId)
  else windowOwner.set(windowId, ownerId)
}

/** The renderer window behind an owned window, or the window itself. */
export function windowForRenderer(win: BrowserWindow): BrowserWindow | undefined {
  if (win.isDestroyed()) return undefined
  return getWindow(windowOwner.get(win.id) ?? win.id)
}

/** Resolve a Navigator explicitly requested by its owning renderer. */
export function windowForPopup(win: BrowserWindow, navigator = false): BrowserWindow {
  if (navigator) {
    for (const [id, ownerId] of windowOwner) {
      if (ownerId !== win.id) continue
      const owned = windows.get(id)
      if (owned && !owned.isDestroyed() && windowTypes.get(id) === 'navigator') return owned
    }
  }
  return win
}

/**
 * Register a BrowserWindow. Automatically unregisters on close.
 */
export function registerWindow(win: BrowserWindow, type: CateWindowType = 'main', workspaceId?: string): void {
  const windowId = win.id
  if (type === 'main' && !getActiveMainWindow()) initialSessionWindows.add(win.id)
  windows.set(win.id, win)
  windowTypes.set(win.id, type)
  if (workspaceId) windowWorkspaceId.set(win.id, workspaceId)
  // Newest main window becomes the default target until another is focused.
  if (type === 'main') {
    lastFocusedMainWindowId = win.id
    traceWorkspaceWindow('window-opened', { windowId })
  }
  if (lastFocusedWindowId == null) lastFocusedWindowId = win.id
  win.on('focus', () => {
    lastFocusedWindowId = win.id
    if (windowTypes.get(win.id) !== 'main') return
    const workspace = mainWorkspaceOf(win.id)
    if (workspace) {
      mainMembership.delete(win.id)
      mainMembership.set(win.id, workspace)
    }
    lastFocusedMainWindowId = win.id
    for (const handler of mainWindowFocusedHandlers) {
      try { handler(win.id) } catch { /* a subscriber throwing must not block focus tracking */ }
    }
  })
  win.on('closed', () => {
    if (type === 'main') traceWorkspaceWindow('window-closed', { windowId })
    // Notify subscribers BEFORE dropping registry entries, so they can still
    // read this window's associations (owner/workspace) during teardown.
    for (const handler of windowClosedHandlers) {
      try { handler(win.id) } catch { /* a subscriber throwing must not block cleanup */ }
    }
    windows.delete(win.id)
    windowTypes.delete(win.id)
    windowOwner.delete(win.id)
    dockWindowState.delete(win.id)
    windowWorkspaceId.delete(win.id)
    initialSessionWindows.delete(win.id)
    releaseWorkspaceView(win.id)
    for (const [workspaceId, holder] of mainWorkspaceHolders) {
      if (holder === win.id) mainWorkspaceHolders.delete(workspaceId)
    }
    if (lastFocusedMainWindowId === win.id) lastFocusedMainWindowId = null
    if (lastFocusedWindowId === win.id) lastFocusedWindowId = null
    // The windowClosedHandlers above include windowPanels, which drops this
    // window from the cross-window union and rebroadcasts it.
  })
  for (const handler of windowRegisteredHandlers) {
    try { handler(win, type) } catch { /* a subscriber throwing must not block registration */ }
  }
}

/**
 * The main window that should receive app-level actions routed from a detached
 * window — the last-focused one, falling back to any live main window.
 */
export function getActiveMainWindow(): BrowserWindow | undefined {
  if (lastFocusedMainWindowId != null) {
    const win = windows.get(lastFocusedMainWindowId)
    if (win && !win.isDestroyed()) return win
  }
  for (const [id, type] of windowTypes.entries()) {
    if (type !== 'main') continue
    const win = windows.get(id)
    if (win && !win.isDestroyed()) return win
  }
  return undefined
}

/**
 * The most recently focused window of either type, falling back to the active
 * main window when that window is gone (REQ-009 AC2, REQ-030 AC2).
 */
export function getLastFocusedWindow(): BrowserWindow | undefined {
  if (lastFocusedWindowId != null) {
    const win = windows.get(lastFocusedWindowId)
    if (win && !win.isDestroyed()) return win
  }
  return getActiveMainWindow()
}

/**
 * The workspace a window belongs to. Known at creation for dock windows;
 * refreshed by the latest synced dock state.
 */
export function getWindowWorkspaceId(windowId: number): string | undefined {
  return windowWorkspaceId.get(windowId)
}

/**
 * Destroy every detached (dock) window belonging to a workspace. Used when the
 * workspace is closed or reloaded: a live reload intentionally discards their
 * state, so we destroy() rather than close() (no save / re-integration).
 */
export function closeWindowsForWorkspace(workspaceId: string): void {
  for (const [id, type] of windowTypes.entries()) {
    if (type !== 'dock') continue
    if (windowWorkspaceId.get(id) !== workspaceId) continue
    const win = windows.get(id)
    if (!win || win.isDestroyed()) continue
    win.destroy()
  }
}

/**
 * Get the window type for a given window ID.
 */
export function getWindowType(id: number): CateWindowType | undefined {
  return windowTypes.get(id)
}

/**
 * Get a window by its Electron window ID.
 */
export function getWindow(id: number): BrowserWindow | undefined {
  const win = windows.get(id)
  if (win && !win.isDestroyed()) return win
  return undefined
}

/** Snapshot of every live application window tracked by the registry. */
export function listWindows(): BrowserWindow[] {
  return [...windows.values()].filter((win) => !win.isDestroyed())
}

/** The focused application window, excluding unregistered helper windows. */
export function getFocusedWindow(): BrowserWindow | undefined {
  return listWindows().find((win) => win.isFocused())
}

export function isAnyWindowFocused(): boolean {
  return getFocusedWindow() != null
}

/** Window ids of all live dock windows (used for the pre-quit flush sync). */
export function listDockWindowIds(): number[] {
  const ids: number[] = []
  for (const [id, type] of windowTypes.entries()) {
    if (type !== 'dock') continue
    const win = windows.get(id)
    if (!win || win.isDestroyed()) continue
    ids.push(id)
  }
  return ids
}

/** Un-minimize (if needed) and bring a single window to the foreground.
 *  The shared "make this window the active one" idiom used wherever the app
 *  surfaces an existing window (open-path, notification click). */
export function focusWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  win.focus()

  // macOS lets a backgrounded app raise itself on focus(); Windows and Linux do
  // not — their foreground-lock / focus-stealing prevention often leaves focus()
  // only flashing the taskbar. Briefly toggling always-on-top forces the window
  // to the front, then releases it so it isn't actually pinned. (A notification
  // click grants the app the foreground rights this relies on.) Preserve an
  // existing always-on-top state if the window already had one.
  if (process.platform !== 'darwin') {
    const alreadyPinned = win.isAlwaysOnTop()
    win.setAlwaysOnTop(true)
    win.focus()
    if (!alreadyPinned) win.setAlwaysOnTop(false)
  }
}

/**
 * Send an IPC message to a specific window by ID. No-op if window is gone.
 */
export function sendToWindow(windowId: number, channel: string, ...args: unknown[]): void {
  const win = windows.get(windowOwner.get(windowId) ?? windowId)
  if (win && !win.isDestroyed()) {
    if (PERF_ENABLED) countIpc(channel, ipcPayloadBytes(args))
    win.webContents.send(channel, ...args)
  }
}

/**
 * Broadcast an IPC message to ALL tracked windows.
 */
export function broadcastToAll(channel: string, ...args: unknown[]): void {
  if (PERF_ENABLED) countIpc(channel, ipcPayloadBytes(args))
  for (const win of windows.values()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, ...args)
    }
  }
}

/**
 * Broadcast an IPC message to all windows EXCEPT the specified one.
 */
export function broadcastToAllExcept(excludeId: number, channel: string, ...args: unknown[]): void {
  for (const [id, win] of windows.entries()) {
    if (id !== excludeId && !win.isDestroyed()) {
      win.webContents.send(channel, ...args)
    }
  }
}

/**
 * Resolve the BrowserWindow that owns an IPC event's sender.
 * Returns undefined if the window is destroyed or not found.
 */
export function windowFromEvent(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | undefined {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win && !win.isDestroyed()) return win
  return undefined
}

// =============================================================================
// Dock window state management
// =============================================================================

/**
 * Store dock window state (synced periodically from renderer).
 */
export function setDockWindowState(
  windowId: number,
  state: DockWindowSyncState,
): void {
  dockWindowState.set(windowId, state)
}

/** A dock window's persisted state plus its live window id and bounds. */
interface DockWindowListEntry {
  windowId: number
  dockState: DockStateSnapshot
  panels: Record<string, PanelState>
  bounds: { x: number; y: number; width: number; height: number }
  workspaceId: string
  terminalCwds?: Record<string, string>
  canvasStates: Record<string, CanvasLayoutSnapshot>
}

/**
 * List all dock windows with their state and bounds.
 */
export function listDockWindows(): Array<DockWindowListEntry> {
  const result: Array<DockWindowListEntry> = []
  for (const [id, type] of windowTypes.entries()) {
    if (type !== 'dock') continue
    const win = windows.get(id)
    if (!win || win.isDestroyed()) continue
    const state = dockWindowState.get(id)
    if (!state) continue
    const bounds = win.getBounds()
    result.push({
      windowId: id,
      ...state,
      workspaceId: windowWorkspaceId.get(id) ?? '',
      bounds,
    })
  }
  return result
}

// The cross-window panel discovery union (flatten/broadcast/reveal) lives in
// ./windowPanels — windows report their panels to it directly (WINDOW_PANELS_REPORT)
// and it subscribes to onWindowClosed here, keeping this module free of it. The
// dock state above is now purely for session persistence.
