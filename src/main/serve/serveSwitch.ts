// =============================================================================
// The server switch: "Let other computers connect to this one through
// {{appName}}" (Always-On Server REQ-029; Build Spec C-11a). On by default.
//
// It is this computer's own setting (side D): kept in this app's settings.json,
// read here in main with or without a window, and never sent to or changed from
// a joined screen (AC8). Each decision reads it live: the join refusal
// (joinServer.ts), the keep-awake rule (keepAwake.ts), the set-up mark
// (serveState.ts), the sleep offer, the second quit (menu, quit confirm). A
// change is pushed to the listeners here (store.ts's settings side effect), so
// joined screens are let go and the hold released at once (AC6, AC7).
//
// Nothing here is platform-specific (AC9): the same on macOS and Linux.
// =============================================================================

/** The settings key (AppSettings). */
export const SERVE_SWITCH_SETTING = 'acceptConnections' as const

type Listener = (on: boolean) => void

let read: () => unknown = () => true
const listeners = new Set<Listener>()

/** Install how the switch is read (index.ts: the settings file; tests). */
export function setServeSwitchReader(reader: () => unknown): void {
  read = reader
}

/** True while other computers may connect. A missing or malformed value is on (AC1). */
export function servingAllowed(): boolean {
  try { return read() !== false } catch { return true }
}

/** The switch changed (or may have): tell every listener its value now. */
export function serveSwitchChanged(): void {
  const on = servingAllowed()
  for (const listener of listeners) {
    try { listener(on) } catch { /* a listener's failure doesn't stop the others */ }
  }
}

/** Called with the switch's value after every change. Returns the unsubscribe. */
export function onServeSwitchChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Tests only. */
export function resetServeSwitchForTests(): void {
  read = () => true
  listeners.clear()
}

/**
 * A copy started by a joining app while the switch is off (AC5): it still listens,
 * so the joining app gets the serving-off refusal instead of "not running", then it
 * quits. It quits after the first refusal (a short wait lets the frame go out), or
 * after `idleMs` when no one comes, so it never stays running with no window.
 */
export function quitAfterRefusingWhileOff(opts: {
  quit: () => void
  idleMs?: number
  flushMs?: number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
}): { refused(): void } {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  let done = false
  const quit = () => {
    if (done) return
    done = true
    opts.quit()
  }
  setTimer(quit, opts.idleMs ?? 90_000).unref?.()
  return {
    refused() { setTimer(quit, opts.flushMs ?? 500).unref?.() },
  }
}
