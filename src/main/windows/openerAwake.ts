// A window that draws into child windows (the Navigator, PDF page windows) runs
// their code, so it must keep its timers running while it is hidden behind
// other windows. Each open child holds its opener awake; the opener's
// background throttling comes back only when the last child closes.
import type { BrowserWindow } from 'electron'

const holds = new Map<number, number>()

/** Keep `opener` unthrottled until the returned release is called (once). */
export function holdOpenerAwake(opener: BrowserWindow): () => void {
  const id = opener.id
  holds.set(id, (holds.get(id) ?? 0) + 1)
  if (!opener.isDestroyed()) opener.webContents.setBackgroundThrottling(false)
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (holds.get(id) ?? 1) - 1
    if (left > 0) { holds.set(id, left); return }
    holds.delete(id)
    if (!opener.isDestroyed()) opener.webContents.setBackgroundThrottling(true)
  }
}
