// =============================================================================
// A main window's renderer restores the saved session after its page loads.
// Until it has, it can't act on an agent's command: a command forwarded to it
// then is lost and times out. Forwards to a window still restoring wait for it
// (Always-On Server REQ-007: a command sent while the server's window opens).
// =============================================================================

import { ipcMain } from 'electron'
import { WINDOW_SESSION_RESTORED } from '../../shared/ipc-channels'

/** The longest a forward waits for a window to restore before sending anyway. */
export const RESTORE_WAIT_MS = 30_000

interface Waiting { done: Promise<void>; resolve: () => void }
const restoring = new Map<number, Waiting>()

/** A main window was made: its web contents restore the session before they can answer. */
export function expectRestore(contents: { id: number; once(event: 'destroyed', listener: () => void): unknown }): void {
  let resolve!: () => void
  const done = new Promise<void>(settle => { resolve = settle })
  restoring.set(contents.id, { done, resolve })
  contents.once('destroyed', () => restored(contents.id))
}

/** The window's renderer has restored its session (or gave up trying). */
export function restored(contentsId: number): void {
  const waiting = restoring.get(contentsId)
  if (!waiting) return
  restoring.delete(contentsId)
  waiting.resolve()
}

/** Resolves once the window has restored; at once for a window that isn't restoring.
 *  Undefined when there's nothing to wait for. */
export function whileRestoring(contentsId: number, limitMs = RESTORE_WAIT_MS): Promise<void> | undefined {
  const waiting = restoring.get(contentsId)
  if (!waiting) return undefined
  return new Promise<void>(resolve => {
    const timer = setTimeout(() => { restored(contentsId); resolve() }, limitMs)
    void waiting.done.then(() => { clearTimeout(timer); resolve() })
  })
}

export function registerWindowRestored(): void {
  ipcMain.handle(WINDOW_SESSION_RESTORED, event => { restored(event.sender.id) })
}
