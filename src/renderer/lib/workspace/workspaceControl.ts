// =============================================================================
// Control on this screen (Always-On Server REQ-020, REQ-021; Build Spec C-16).
// What each workspace's control strip shows comes from main (this app's own
// control for a local folder screens joined, or the joined server's), kept here
// per workspace folder. While another screen is in control this screen only
// watches: input aimed at the workspace (a click, drag, key, paste or drop in
// the dock zones or a dock window) does nothing and the strip nudges for 2.5 s.
// Scrolling, pan and zoom are this screen's own and keep working; so does
// switching tabs (which tab is in front is each screen's, REQ-022); so do the
// strip and everything outside the workspace (sidebars, Settings). What starts
// outside the workspace but would change it (New chat, opening a file from the
// tree, a new panel from the menu or a shortcut) asks `refuseWhileWatching`
// first: it does nothing and nudges.
//
// Always-On Server Fixes (REQ-011 to REQ-016): losing control clears this
// screen's selection and keyboard focus; the keys of the actions that change
// nothing (shared/watchingShortcuts.ts) go through; a nudge is the strip's flash
// (`nudge.count` restarts it, `nudge.motion` is read from Reduce Motion at the
// refusal); a held key or a gesture nudges once.
// =============================================================================

import { create } from 'zustand'
import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { getActivePanelId, setActivePanel } from '../activePanel'
import { matchShortcutEvent } from '../../stores/shortcutStore'
import { detectShortcutPlatform, normaliseShortcutKey, type WorkspaceControlEvent, type WorkspaceControlView } from '../../../shared/types'
import { fixedMenuKeyOf, passesWhileWatching } from '../../../shared/watchingShortcuts'
import { setPanelAutofocusBlock } from '../editor/editorFocus'

export const NUDGE_MS = 2500
/** How long the wheel is quiet before the next wheel event over a browser panel is a
 *  new gesture, refused once (Fixes REQ-013 AC5, Spec §7.7): the joined screen's
 *  picture (BrowserPicture.tsx) and the server window's native page (webviewWatching.ts). */
export const WHEEL_GESTURE_GAP_MS = 300

interface ControlState {
  /** What this screen shows, per workspace folder (`rootPath`). */
  views: Record<string, WorkspaceControlView>
  /** The folder last nudged and when (one strip lights up at a time). `count` goes
   *  up on every refusal (the flash starts again); `motion` is how it shows. */
  nudge: { rootPath: string; at: number; count: number; motion: FlashMotion } | null
  set(rootPath: string, view: WorkspaceControlView): void
}

export const useControlStore = create<ControlState>(set => ({
  views: {},
  nudge: null,
  set: (rootPath, view) => set(state => ({ views: { ...state.views, [rootPath]: view } })),
}))

/** True when another screen is in control of the workspace at `rootPath`. */
export function watchingOnly(rootPath: string | undefined): boolean {
  if (!rootPath) return false
  const view = useControlStore.getState().views[rootPath]
  return !!view && !view.inControl && !!view.holderName
}

/** How the strip flashes: two pulses, or a steady highlight under Reduce Motion (REQ-016 AC3). */
export type FlashMotion = 'pulse' | 'steady'

/** The platform's reduced-motion preference, read at the refusal (every platform, Linux included). */
function flashMotion(): FlashMotion {
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'steady' : 'pulse' } catch { return 'pulse' }
}

let nudgeTimer: ReturnType<typeof setTimeout> | null = null
let nudgeCount = 0

/** A refused input: the strip flashes and says so for 2.5 s in all, from the
 *  latest refusal; a new one starts the flash and the time again. */
export function nudge(rootPath: string): void {
  nudgeCount += 1
  useControlStore.setState({ nudge: { rootPath, at: Date.now(), count: nudgeCount, motion: flashMotion() } })
  if (nudgeTimer) clearTimeout(nudgeTimer)
  nudgeTimer = setTimeout(() => { nudgeTimer = null; useControlStore.setState({ nudge: null }) }, NUDGE_MS)
}

/** Called before control is taken (liveLayout: this screen's unsent drift is dropped). */
// Kept on the (hoisted) function: liveLayout sets it while modules still load, in whatever order.
export function setBeforeTakeControl(hook: (workspaceId: string) => void): void { setBeforeTakeControl.hook = hook }
setBeforeTakeControl.hook = (_workspaceId: string): void => {}

/** Take control of `workspaceId` at once (rule 2: nobody is asked). */
export async function takeControl(workspaceId: string): Promise<void> {
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  const take = window.electronAPI?.controlTake
  if (!ws?.rootPath || !take) return
  try { setBeforeTakeControl.hook(workspaceId) } catch (error) { log.warn('[control] dropping this screen\'s unsent changes failed: %s', error) }
  try {
    const view = await take(ws.rootPath)
    useControlStore.getState().set(ws.rootPath, view)
    if (useControlStore.getState().nudge?.rootPath === ws.rootPath) useControlStore.setState({ nudge: null })
  } catch (error) {
    log.warn('[control] taking control failed: %s', error)
  }
}

const asked = new Set<string>()

function askNew(): void {
  const get = window.electronAPI?.controlGet
  if (!get) return
  for (const ws of useAppStore.getState().workspaces) {
    if (!ws.rootPath || asked.has(ws.rootPath)) continue
    const rootPath = ws.rootPath
    asked.add(rootPath)
    get(rootPath).then(view => useControlStore.getState().set(rootPath, view))
      .catch(error => { asked.delete(rootPath); log.warn('[control] asking about control failed: %s', error) })
  }
}

/** Where input changes the workspace: the main window's dock zones, or a dock window. */
const WORKSPACE_AREA = '.main-window-shell-root, .dock-window-root'
/** Inside the workspace area but not of it: the control strip, the window's own
 *  controls, and window chrome such as the floating Show sidebar toggles
 *  (`data-window-chrome`, REQ-012 AC6, GAP-019). The gate and the watching
 *  cursor rule (globals.css) both leave them alone. */
export const OUTSIDE_THE_WORKSPACE = '[data-control-strip], [data-window-controls], [data-window-chrome]'

/** Inputs refused while watching; the first of each gesture nudges. */
const NUDGING = new Set(['pointerdown', 'keydown', 'paste', 'drop', 'contextmenu'])
const BLOCKED = [...NUDGING, 'mousedown', 'mouseup', 'pointerup', 'click', 'dblclick', 'auxclick', 'keypress', 'beforeinput', 'dragstart', 'cut']

/** An input this screen may make while watching: its own view (pan with the right
 *  button), copying out, and the keys of the actions that change nothing (REQ-014). */
function ownView(event: Event): boolean {
  if (event instanceof MouseEvent && (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'pointerup' || event.type === 'mouseup') && event.button === 2) return true
  if (event instanceof KeyboardEvent) {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return true
    if ((event.metaKey || event.ctrlKey) && (event.key === 'c' || event.key === 'C')) return true
    if (event.type === 'keydown' && keyPassesWhileWatching(event)) return true
  }
  return false
}

/** Whether a key press is the binding of an action that changes nothing in the
 *  workspace (shared/watchingShortcuts.ts), as this screen resolves its shortcuts. */
export function keyPassesWhileWatching(event: KeyboardEvent): boolean {
  const action = matchShortcutEvent(event)
  if (action) return passesWhileWatching(action)
  const pressed = { key: normaliseShortcutKey(event.key, event.code, event), metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey }
  const fixed = fixedMenuKeyOf(pressed, detectShortcutPlatform())
  return !!fixed && passesWhileWatching(fixed)
}

/**
 * Losing control (REQ-011): nothing is selected on this screen and no panel has
 * keyboard focus. The canvases' selections and focused node go, the active panel
 * pointer goes (the focused header treatment), and focus leaves the workspace
 * area (an extension page is told it is watching and drops its own). Each dock
 * zone's front tab stays: that is this screen's own view. Drafts and unsaved
 * edits are untouched (REQ-017): nothing is saved or sent.
 */
export function clearSelectionOnLosingControl(rootPath: string): void {
  const workspace = useAppStore.getState().workspaces?.find(ws => ws.rootPath === rootPath)
  if (!workspace) return
  for (const [panelId, panel] of Object.entries(workspace.panels ?? {})) {
    if (panel?.type !== 'canvas') continue
    const store = peekCanvasStoreForPanel(panelId)
    if (store && store.getState().selection.length > 0) store.getState().clearSelection()
  }
  const active = getActivePanelId()
  if (active && workspace.panels?.[active]) setActivePanel(null)
  const focused = typeof document !== 'undefined' ? document.activeElement : null
  if (focused instanceof HTMLElement && focused.closest(WORKSPACE_AREA) && !focused.closest(OUTSIDE_THE_WORKSPACE)) focused.blur()
}

/** A tab (not its close button or rename field): clicking it only changes what this
 *  screen looks at (REQ-022), so the click goes through; its press, which starts a
 *  tab drag, is held back without a nudge, and nudges once it moves as a drag. */
const TAB = '[data-tab-panel-id], [data-window-title]'
/** How far a held tab press moves before it counts as a drag of the panel. */
const TAB_DRAG_PX = 4
const TAB_DRAG_EVENTS = ['pointermove', 'pointerup', 'pointercancel'] as const
function onTab(target: Element): boolean {
  return !!target.closest(TAB) && !target.closest('[data-tab-close], input, textarea')
}

/** Whether `event` aims at the workspace of this window while another screen is in control. */
export function refusedInput(event: Event, workspaceId: string | undefined): string | null {
  if (!workspaceId) return null
  const target = event.target as Element | null
  if (!target || typeof (target as Element).closest !== 'function') return null
  // The strip, the window's own controls (minimise, close) and its chrome are never the workspace.
  if (!target.closest(WORKSPACE_AREA) || target.closest(OUTSIDE_THE_WORKSPACE)) return null
  const rootPath = useAppStore.getState().getWorkspace(workspaceId)?.rootPath
  if (!rootPath || !watchingOnly(rootPath) || ownView(event)) return null
  return rootPath
}

/** Once per window: follow control, and refuse input while watching. `workspaceOf`
 *  gives the window's workspace (the selected one, or a dock window's own). */
let windowWorkspace: () => string | undefined = () => undefined

/** The workspace this window shows (the selected one, or a dock window's own). */
export function thisWindowWorkspaceId(): string | undefined {
  return windowWorkspace()
}

export function installWorkspaceControl(workspaceOf: () => string | undefined): () => void {
  windowWorkspace = workspaceOf
  // Watching, no panel takes keyboard focus by itself: the focus and navigate keys and
  // the palette's go-to-panel move the ring only (REQ-011 AC2, Matt's ruling, 2026-12-11).
  setPanelAutofocusBlock(() => watchingWorkspace(workspaceOf()))
  const stopChanges = window.electronAPI?.onControlChanged?.((event: WorkspaceControlEvent) => {
    if (event?.rootPath && event.view) useControlStore.getState().set(event.rootPath, event.view)
  }) ?? (() => {})
  // A change from an extension panel on this screen, refused by the server while watching (REQ-030 AC9).
  const stopNudges = window.electronAPI?.onControlNudge?.((event: { workspaceId?: string }) => {
    const rootPath = event?.workspaceId ? useAppStore.getState().getWorkspace(event.workspaceId)?.rootPath : undefined
    if (rootPath) nudge(rootPath)
  }) ?? (() => {})
  const stopWorkspaces = useAppStore.subscribe(askNew)
  askNew()
  // Losing control, however it is learnt (an event, the first answer, a reload while
  // watching), clears this screen's selection once (REQ-011 AC1, AC2).
  const watchingNow = (views: Record<string, WorkspaceControlView>) =>
    new Set(Object.entries(views).filter(([, view]) => !view.inControl && !!view.holderName).map(([rootPath]) => rootPath))
  let watchedBefore = watchingNow(useControlStore.getState().views)
  for (const rootPath of watchedBefore) clearSelectionOnLosingControl(rootPath)
  const stopWatching = useControlStore.subscribe(state => {
    const now = watchingNow(state.views)
    for (const rootPath of now) if (!watchedBefore.has(rootPath)) clearSelectionOnLosingControl(rootPath)
    watchedBefore = now
  })
  /** A held tab press: a click is view-only, but moving it is a drag of the panel. */
  let tabPress: { x: number; y: number } | null = null
  /** The held press moved as a drag and was refused: the click that ends it isn't a tab switch. */
  let dragRefused = false
  const gate = (event: Event) => {
    const rootPath = refusedInput(event, workspaceOf())
    if (!rootPath) return
    const tab = event instanceof MouseEvent && event.button === 0 && onTab(event.target as Element)
    if (event.type === 'pointerdown') dragRefused = false
    // Switching tabs is view-only navigation: the click goes through, unless its press
    // was already refused as a drag (the strip said nothing changed: DGAP-024).
    if (tab && event.type === 'click' && !dragRefused) return
    if (event.type === 'click') dragRefused = false
    if (tab && event.type === 'pointerdown') tabPress = { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY }
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    // One flash per gesture: a held key's repeats are refused quietly (REQ-012 AC2).
    if (NUDGING.has(event.type) && !tab && !(event instanceof KeyboardEvent && event.repeat)) nudge(rootPath)
  }
  // The press on a tab or a window's title held back above starts no drag; once it
  // moves as a drag would, it is the panel being moved, and that is refused aloud
  // (Design Gaps DGAP-014): the strip nudges, once per press.
  const tabDrag = (event: PointerEvent) => {
    if (!tabPress) return
    if (event.type !== 'pointermove' || (event.buttons & 1) === 0) { tabPress = null; return }
    if (Math.hypot(event.clientX - tabPress.x, event.clientY - tabPress.y) < TAB_DRAG_PX) return
    tabPress = null
    dragRefused = refuseWhileWatching(workspaceOf())
  }
  for (const type of BLOCKED) window.addEventListener(type, gate, true)
  for (const type of TAB_DRAG_EVENTS) window.addEventListener(type, tabDrag as EventListener, true)
  return () => {
    setPanelAutofocusBlock(() => false)
    stopChanges()
    stopNudges()
    stopWorkspaces()
    stopWatching()
    for (const type of BLOCKED) window.removeEventListener(type, gate, true)
    for (const type of TAB_DRAG_EVENTS) window.removeEventListener(type, tabDrag as EventListener, true)
  }
}

/** True when another screen is in control of the workspace `workspaceId`. */
export function watchingWorkspace(workspaceId: string | undefined): boolean {
  if (!workspaceId) return false
  return watchingOnly(useAppStore.getState().workspaces?.find(ws => ws.id === workspaceId)?.rootPath)
}

/**
 * An action that starts outside the workspace area but changes the workspace
 * (New chat, a file opened from the tree, a new panel from the menu or a
 * shortcut): while another screen is in control it does nothing, and the strip
 * nudges. True when refused.
 */
export function refuseWhileWatching(workspaceId: string | undefined): boolean {
  if (!workspaceId) return false
  const rootPath = useAppStore.getState().workspaces?.find(ws => ws.id === workspaceId)?.rootPath
  if (!rootPath || !watchingOnly(rootPath)) return false
  nudge(rootPath)
  return true
}

/** Tests: forget everything. */
export function resetWorkspaceControlForTests(): void {
  asked.clear()
  nudgeCount = 0
  if (nudgeTimer) { clearTimeout(nudgeTimer); nudgeTimer = null }
  useControlStore.setState({ views: {}, nudge: null })
}
