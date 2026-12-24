// =============================================================================
// Open the main window: the one path a running copy takes when someone asks for
// it — a second launch (`second-instance`), a Dock click (`activate`), or the
// menu-bar item's Open while it runs with no window (Always-On Server REQ-002
// AC2, REQ-009 AC3).
//
// With a main window open, it is brought forward. With none, a new one is made;
// its renderer restores the saved session, so it shows everything the app holds.
// Under e2e nothing is shown or focused (windows stay off screen; reveal.ts).
// =============================================================================

import { app, type BrowserWindow } from 'electron'
import log from '../logger'
import { createWindow } from '../windows/windowFactory'
import { IS_E2E } from '../windows/reveal'
import { focusWindow, getActiveMainWindow, getWindowType, listWindows } from '../windowRegistry'
import { flushPendingOpenPaths, setMainWindowReady } from './openPath'

function existingMainWindow(): BrowserWindow | undefined {
  const active = getActiveMainWindow()
  if (active && !active.isDestroyed()) return active
  return listWindows().find(win => !win.isDestroyed() && getWindowType(win.id) === 'main')
}

/** Bring the main window forward, or make one when there is none. Returns it. */
export function openMainWindow(reason: string): BrowserWindow {
  const existing = existingMainWindow()
  if (existing) {
    log.info('[open] %s: main window %d brought forward', reason, existing.id)
    if (!IS_E2E) {
      focusWindow(existing)
      app.focus({ steal: true })
    }
    return existing
  }
  setMainWindowReady(false)
  const win = createWindow({ type: 'main' })
  log.info('[open] %s: main window %d created', reason, win.id)
  let readyHandled = false
  const markReady = (via: string): void => {
    if (readyHandled || win.isDestroyed()) return
    readyHandled = true
    log.info('Reopened main window ready via %s', via)
    setMainWindowReady(true)
    flushPendingOpenPaths()
  }
  win.once('ready-to-show', () => markReady('ready-to-show'))
  win.webContents.once('did-finish-load', () => markReady('did-finish-load'))
  if (!IS_E2E) app.focus({ steal: true })
  return win
}
