// =============================================================================
// Serve state: what the server app is doing that decides whether it lives on
// with no window (Always-On Server REQ-009, REQ-002; Spec §7.7).
//
// - Keep-running mode: set by "Quit and Keep Server Running" and by a start
//   from Connect. A main window opened again (Dock, second launch, the menu-bar
//   item's Open) ends it (REQ-009 AC6, Matt, 2026-12-08): closing that window
//   then quits as usual, unless a screen is joined.
// - Set up as a server (REQ-010 AC5): from the first join, the first start by
//   Connect or the first keep-running mode on; recorded in the serve folder and
//   kept across restarts (the store is installed by index.ts). It decides
//   keeping awake (keepAwake.ts), never whether the app outlives its window.
// - Joined screens served: a count the join channel sets (step 5).
// - Running work: how many agent chats and terminals are busy, read through
//   hooks the bootstrap installs (the menu-bar item's work line).
//
// Imports nothing from the window or quit modules, so both can read it.
// =============================================================================
import type { ServerWorkItem } from '../../shared/types'
import { servingAllowed } from './serveSwitch'

export interface RunningWork {
  /** Agent chats answering or waiting for the person. */
  chats: number
  /** Terminals running a foreground process. */
  terminals: number
}

type Listener = () => void

let keepRunningMode = false
let servedScreens = 0

/** Where the set-up mark is kept (the serve folder; tests: memory). */
export interface SetUpMarkStore {
  load(): boolean
  save(): void
}
let setUpStore: SetUpMarkStore | null = null
let setUp = false
let workHook: () => RunningWork = () => ({ chats: 0, terminals: 0 })
const listeners = new Set<Listener>()

function changed(): void {
  for (const listener of listeners) {
    try { listener() } catch { /* a listener's failure doesn't stop the others */ }
  }
}

/** True after "Quit and Keep Server Running", until the default quit. */
export function inKeepRunningMode(): boolean {
  return keepRunningMode
}

export function enterKeepRunningMode(): void {
  if (keepRunningMode) return
  keepRunningMode = true
  markSetUpAsServer()
  changed()
}

/** A main window opened: keep-running mode ends (REQ-009 AC6). */
export function mainWindowOpened(): void {
  leaveKeepRunningMode()
}

/** Install where the set-up mark is kept, and read it (index.ts, once). */
export function setSetUpMarkStore(store: SetUpMarkStore | null): void {
  setUpStore = store
  try { setUp = store?.load() ?? false } catch { setUp = false }
}

/** True on a computer set up as a server (REQ-010 AC5). */
export function setUpAsServer(): boolean {
  return setUp
}

/** This computer is now set up as a server; kept for good. */
export function markSetUpAsServer(): void {
  if (setUp) return
  // Never while "Let other computers connect" is off (REQ-010 AC7, REQ-029 AC5).
  if (!servingAllowed()) return
  setUp = true
  try { setUpStore?.save() } catch { /* kept in memory for this run */ }
  changed()
}

/** The default quit ends keep-running mode. */
export function leaveKeepRunningMode(): void {
  if (!keepRunningMode) return
  keepRunningMode = false
  changed()
}

/** How many joined screens this app serves now. */
export function servedScreenCount(): number {
  return servedScreens
}

/** Set by the join channel whenever a joined screen arrives or leaves. */
export function setServedScreenCount(count: number): void {
  const next = Math.max(0, Math.floor(count))
  if (next === servedScreens) return
  servedScreens = next
  if (next > 0) markSetUpAsServer()
  changed()
}

/** True while the app must outlive its last window: it serves a joined screen,
 *  or it is in keep-running mode (REQ-009 AC5). Otherwise closing the last
 *  window quits, as today. */
export function keepAppWithoutWindows(): boolean {
  // With the switch off nothing can be joined: closing the last window quits (REQ-009 AC8).
  if (!servingAllowed()) return false
  return keepRunningMode || servedScreens > 0
}

/** Install how running work is counted (index.ts; tests). */
export function setRunningWorkHook(hook: () => RunningWork): void {
  workHook = hook
}

export function runningWork(): RunningWork {
  try { return workHook() } catch { return { chats: 0, terminals: 0 } }
}

/** Called after any change of mode or served screens. Returns the unsubscribe. */
export function onServeStateChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Tests only: back to a fresh app's state. */
export function resetServeStateForTests(): void {
  keepRunningMode = false
  servedScreens = 0
  setUp = false
  setUpStore = null
  workHook = () => ({ chats: 0, terminals: 0 })
  workListHook = () => []
  selfUpdateUnderway = false
  updateBlockedBy = null
  listeners.clear()
}

let workListHook: () => ServerWorkItem[] = () => []

/** One of this app's own quit gates that stopped an update's restart (REQ-005 AC7). */
export type UpdateBlockedGate = 'chat' | 'extension'
let selfUpdateUnderway = false
let updateBlockedBy: UpdateBlockedGate | null = null

/** An update asked for by a joining computer is starting its restart now. */
export function selfUpdateStarting(): void {
  selfUpdateUnderway = true
  updateBlockedBy = null
}

/** A quit gate held during that restart: kept so the next joining computer to ask
 *  is told why the update didn't happen. A gate on any other quit records nothing. */
export function selfUpdateBlocked(gate: UpdateBlockedGate): void {
  if (!selfUpdateUnderway) return
  selfUpdateUnderway = false
  updateBlockedBy = gate
}

/** The gate that stopped the last update's restart, or null. */
export function lastUpdateBlocked(): UpdateBlockedGate | null {
  return updateBlockedBy
}

/** Install how running work is listed for a joining app (index.ts; tests). */
export function setRunningWorkListHook(hook: () => ServerWorkItem[]): void {
  workListHook = hook
}

/** The chats and terminals running here, for a joining app's update choice
 *  (REQ-005 AC2): the same rule as the counts above. */
export function runningWorkList(): ServerWorkItem[] {
  try { return workListHook() } catch { return [] }
}

