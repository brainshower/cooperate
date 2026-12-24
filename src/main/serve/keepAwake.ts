// =============================================================================
// Keep the machine awake while it serves (Always-On Server REQ-010; Spec §7.7,
// INV-08; Research OQ-13 option 1).
//
// "Serving" (Matt, 2026-12-08): the app runs on a computer set up as a server
// (serveState.ts: first join, start by Connect or keep-running mode; kept),
// window or not, joined or not, idle included (AC5); or, on any computer, agent
// work or terminals run in it: a chat answering or a terminal with a foreground
// process (AC6). A computer that only joins others sleeps by its own setting.
// The rule is re-read whenever the serve state changes and every few seconds
// (work starts and ends without telling), and the hold is released at the
// default quit. It is `prevent-app-suspension`, so
// the machine doesn't sleep while the display still may (AC3); never the display
// type. Electron's power API is the route on a Mac (an IOKit assertion) and on
// Linux (a logind / screensaver inhibit), the same call on both (AC4, INV-09).
// A crash or a full quit ends the process, and with it the hold (INV-08).
// =============================================================================

import { powerSaveBlocker } from 'electron'
import log from '../logger'

/** The one blocker type ever used: the system stays awake, the display may sleep. */
export const KEEP_AWAKE_TYPE = 'prevent-app-suspension' as const

/** The part of Electron's `powerSaveBlocker` this uses (injected in tests). */
export interface PowerSaveBlocker {
  start(type: typeof KEEP_AWAKE_TYPE): number
  stop(id: number): void
  isStarted(id: number): boolean
}

export interface KeepAwake {
  /** Start holding (once; a second call keeps the same hold). */
  hold(): void
  /** Release the hold at once. */
  release(): void
  /** True while the hold is in place. */
  holding(): boolean
}

export function createKeepAwake(blocker: PowerSaveBlocker): KeepAwake {
  let id: number | null = null
  const holding = () => id !== null && blocker.isStarted(id)
  return {
    hold() {
      if (holding()) return
      id = blocker.start(KEEP_AWAKE_TYPE)
      log.info('[keep awake] holding the machine awake (display may sleep)')
    },
    release() {
      if (id === null) return
      if (blocker.isStarted(id)) blocker.stop(id)
      id = null
      log.info('[keep awake] released')
    },
    holding,
  }
}

/** What decides the hold. `servingOn`: "Let other computers connect" (REQ-029);
 *  absent counts as on. */
export interface KeepAwakeState {
  setUpAsServer: boolean
  workRunning: boolean
  servingOn?: boolean
}

/** Whether to hold the machine awake now (AC2, AC5, AC6). With the server
 *  switch off nothing is held, whatever runs (AC7, Matt, 2026-12-08). */
export function shouldHoldAwake(state: KeepAwakeState): boolean {
  if (state.servingOn === false) return false
  return state.setUpAsServer || state.workRunning
}

export interface KeepAwakeRule {
  /** Read the state again and hold or release. */
  sync(): void
  /** Stop following the state (the default quit releases the hold itself). */
  stop(): void
}

/** Hold `keepAwake` exactly while `read()` says the app serves. */
export function keepAwakeWhileServing(
  keepAwake: KeepAwake,
  read: () => KeepAwakeState,
  opts: { onChange?: (listener: () => void) => () => void; pollMs?: number } = {},
): KeepAwakeRule {
  let stopped = false
  const sync = () => {
    if (stopped) return
    let hold = false
    try { hold = shouldHoldAwake(read()) } catch { hold = false }
    if (hold) keepAwake.hold()
    else if (keepAwake.holding()) keepAwake.release()
  }
  const unsubscribe = opts.onChange?.(sync) ?? (() => {})
  const timer = setInterval(sync, opts.pollMs ?? 5_000)
  timer.unref?.()
  sync()
  return {
    sync,
    stop() {
      stopped = true
      clearInterval(timer)
      unsubscribe()
    },
  }
}

let shared: KeepAwake | null = null

/** The app's hold, over Electron's `powerSaveBlocker`. */
export function appKeepAwake(): KeepAwake {
  shared ??= createKeepAwake(powerSaveBlocker)
  return shared
}

let appRule: KeepAwakeRule | null = null

/** The app's rule over its hold (index.ts, once at ready). */
export function installAppKeepAwake(
  read: () => KeepAwakeState,
  onChange: (listener: () => void) => () => void,
): void {
  appRule?.stop()
  appRule = keepAwakeWhileServing(appKeepAwake(), read, { onChange })
}

/** Read the state again now (the server switch changed, REQ-010 AC7). */
export function syncAppKeepAwake(): void {
  appRule?.sync()
}

/** The default quit: stop following the state and release at once (AC2). */
export function releaseAppKeepAwake(): void {
  appRule?.stop()
  appRule = null
  appKeepAwake().release()
}
