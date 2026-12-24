// =============================================================================
// Bring a main window forward: the one way a workspace open in another window
// is gone to (the window switcher, and the chooser's "Open now" rows, Remote
// Works Like Local REQ-026 AC5). In a test copy no window may come on screen or
// take focus (reveal.ts), so the window is only recorded on main's E2E bridge
// (`__cateE2E.broughtForward`, window ids in order), where a test reads it.
// =============================================================================

import type { BrowserWindow } from 'electron'
import { focusWindow } from '../windowRegistry'
import { IS_E2E, revealWindow } from './reveal'

export function bringWindowForward(win: BrowserWindow): void {
  if (IS_E2E) {
    const bridge = ((globalThis as { __cateE2E?: Record<string, unknown> }).__cateE2E ??= {})
    const brought = Array.isArray(bridge.broughtForward) ? bridge.broughtForward as number[] : (bridge.broughtForward = [] as number[])
    brought.push(win.id)
    return
  }
  if (!win.isVisible() && !win.isMinimized()) revealWindow(win)
  focusWindow(win)
}
