// =============================================================================
// Quit and Keep Server Running (Always-On Server REQ-009; Build Spec C-7, C-8).
//
// The second quit closes only the windows: the app, its back ends, terminals and
// agent work carry on, and the menu-bar item (serverTray.ts) shows it still runs.
// The default quit is unchanged (shutdown.ts).
//
// Closing windows normally IS quitting: the last main window's close is turned
// into app.quit() (windowFactory.ts) and `window-all-closed` quits. Both ask here
// first. While the app serves a joined screen or is in keep-running mode
// (serveState.ts), closing the last window saves the session and closes the
// windows instead, and `window-all-closed` keeps the app (REQ-009 AC5).
// =============================================================================

import { isPageHostWindow } from '../browser/pageHostWindow'
import { BrowserWindow } from 'electron'
import log from '../logger'
import { flushWindowSessions } from './flushWindowSessions'
import { sessionEnding } from './sessionEnding'
import { getWindowType, listDockWindowIds, listWindows } from '../windowRegistry'
import { enterKeepRunningMode } from '../serve/serveState'
import { servingAllowed } from '../serve/serveSwitch'
export type LastMainWindowClose =
  /** Let the window close (a committed quit, or the keep-running close itself). */
  | 'proceed'
  /** Today's behaviour: closing the last main window is quitting. */
  | 'quit'
  /** Save the session, then close every window; the app keeps running. */
  | 'keep-running'

/** What closing the last main window does. */
export function decideLastMainWindowClose(state: {
  quitCommitted: boolean
  closingToKeepRunning: boolean
  keepAppWithoutWindows: boolean
}): LastMainWindowClose {
  if (state.quitCommitted || state.closingToKeepRunning) return 'proceed'
  return state.keepAppWithoutWindows ? 'keep-running' : 'quit'
}

/** What `window-all-closed` does: keep the app while it serves or is in
 *  keep-running mode, quit otherwise (as today). */
export function decideAllWindowsClosed(state: { keepAppWithoutWindows: boolean }): 'keep' | 'quit' {
  return state.keepAppWithoutWindows ? 'keep' : 'quit'
}

/** Whether "Quit and Keep Server Running" is offered (the app menu item, the quit
 *  confirm's third button): only while "Let other computers connect" is on
 *  (REQ-009 AC8), and for the confirm only with a window open (Build Spec C-8). */
export function keepRunningOffered(state: { servingOn: boolean; windowsOpen?: boolean }): boolean {
  return state.servingOn && state.windowsOpen !== false
}

export interface KeepRunningSteps {
  /** Runs while the windows are still open (the sleep offer, REQ-011). */
  beforeWindowsClose(): Promise<void>
  /** Save the session so the reopened window shows everything (REQ-009 AC3). */
  saveSession(): Promise<void>
  /** Close every window. */
  closeWindows(): void
}

let closing = false

/** True from the moment the keep-running close starts until a window opens again
 *  or every window has closed: the close gate lets those windows go. */
export function closingToKeepRunning(): boolean {
  return closing
}

/** A window opened, or every window closed: the keep-running close is over. */
export function endKeepRunningClose(): void {
  closing = false
}

async function saveSessionBeforeClosing(): Promise<void> {
  sessionEnding('last-window')
  const mainIds = listWindows().filter(win => getWindowType(win.id) === 'main').map(win => win.id)
  await flushWindowSessions(mainIds, listDockWindowIds())
}

function closeEveryWindow(): void {
  // Main windows last: a main window's close also closes its dock windows.
  // The hidden page host stays: its pages go on with nobody there (Always-On Server REQ-023 AC4).
  const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() && !isPageHostWindow(win))
  const mainLast = [...windows.filter(win => getWindowType(win.id) !== 'main'), ...windows.filter(win => getWindowType(win.id) === 'main')]
  for (const win of mainLast) {
    try { win.close() } catch { /* already gone */ }
  }
}

const defaultSteps: KeepRunningSteps = {
  beforeWindowsClose: async () => {},
  saveSession: saveSessionBeforeClosing,
  closeWindows: closeEveryWindow,
}
let steps: KeepRunningSteps = defaultSteps

/** Replace some steps: the sleep offer installs `beforeWindowsClose`; tests all. */
export function setKeepRunningSteps(partial: Partial<KeepRunningSteps>): void {
  steps = { ...steps, ...partial }
}

/** Tests only. */
export function resetKeepRunningForTests(): void {
  steps = defaultSteps
  closing = false
}

/** Save the session and close every window; the app, back ends and work carry on. */
export async function closeWindowsKeepRunning(): Promise<void> {
  if (closing) return
  closing = true
  log.info('[keep running] closing every window; the app keeps running')
  try {
    await steps.saveSession()
  } catch (error) {
    log.warn('[keep running] session save failed: %O', error)
  }
  steps.closeWindows()
}

/** "Quit and Keep Server Running": the sleep offer first, if it is due (before
 *  the windows close, so the person is still there to answer), then keep-running
 *  mode and the windows close. It never shows the quit confirm: nothing stops. */
export async function quitKeepRunning(): Promise<void> {
  if (closing) return
  // Not offered while the switch is off (REQ-009 AC8): a stale menu click quits nothing.
  if (!servingAllowed()) return
  try {
    await steps.beforeWindowsClose()
  } catch (error) {
    log.warn('[keep running] the step before closing failed: %O', error)
  }
  enterKeepRunningMode()
  await closeWindowsKeepRunning()
}
