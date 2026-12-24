// =============================================================================
// Switcher IPC (main side) — Phase 13 REQ-009.3.
//   renderer -> main   CANVAS_SWITCHER_STATE   switcher open/closed for this window
//   renderer -> main   CANVAS_CLAIM_KEYBOARD   focus the requesting host after a canvas action
// The flag is cleared when the sender is destroyed, so a closed window can
// never leave a guest hook forwarding keys to nobody.
// =============================================================================

import { ipcMain, type WebContents } from 'electron'
import { CANVAS_CLAIM_KEYBOARD, CANVAS_SWITCHER_STATE } from '../../shared/ipc-channels'
import { windowFromEvent } from '../windowRegistry'
import { setSwitcherOpen } from './switcherState'

const destroyHooked = new WeakSet<WebContents>()

export function registerSwitcherHandlers(): void {
  ipcMain.on(CANVAS_CLAIM_KEYBOARD, (event) => {
    if (!windowFromEvent(event)) return
    event.sender.focus()
  })
  ipcMain.on(CANVAS_SWITCHER_STATE, (event, open: unknown) => {
    if (!windowFromEvent(event)) return
    const sender = event.sender
    setSwitcherOpen(sender.id, open === true)
    if (destroyHooked.has(sender)) return
    destroyHooked.add(sender)
    sender.once('destroyed', () => setSwitcherOpen(sender.id, false))
    sender.on('render-process-gone', () => setSwitcherOpen(sender.id, false))
    sender.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame) setSwitcherOpen(sender.id, false)
    })
  })
}
