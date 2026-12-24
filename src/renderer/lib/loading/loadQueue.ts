// What this window loads, and when. What is on screen loads at once and is only counted here. The rest waits its
// turn and runs one piece at a time: first the windows that are open but not in view, then the content of hidden
// canvases and tabs, which also waits while the user works. No window starts waiting work while another is loading.
import { useEffect } from 'react'
import log from '../logger'
import type { WindowLoading } from '../../../shared/windowLoading'

/** How long nothing may be loading before waiting work starts. */
export const QUIET_MS = 200
/** A load that takes longer no longer holds up what waits. */
export const LOAD_HOLD_MS = 8_000
/** How long the user has to be still before hidden content loads. */
export const STILL_MS = 1_500

export type WaitingTier = 'open' | 'hidden'
interface Waiting { tier: WaitingTier; run: () => void | Promise<unknown> }

let waiting: Waiting[] = []
let loads = new Set<object>()
let lastLoadEnded = -Infinity
let lastInput = -Infinity
let running = false
let others: WindowLoading = 'quiet'
let timer: ReturnType<typeof setTimeout> | undefined
let reported: WindowLoading = 'quiet'
let reporter: ((state: WindowLoading) => void) | undefined

const now = () => performance.now()

/** Something is loading. Returns the call that says it ended, whether or not it worked. */
export function trackLoad(): () => void {
  const load = {}
  loads.add(load)
  const end = () => {
    clearTimeout(limit)
    if (!loads.delete(load)) return
    lastLoadEnded = now()
    advance()
  }
  const limit = setTimeout(end, LOAD_HOLD_MS)
  report()
  return end
}

/** Count a panel's content as loading while `loading` is true. */
export function useTrackedLoad(loading: boolean): void {
  useEffect(() => loading ? trackLoad() : undefined, [loading])
}

/** Run `run` when its turn comes. Returns the call that takes it out of the queue again. */
export function whenItsTurn(tier: WaitingTier, run: Waiting['run']): () => void {
  const entry = { tier, run }
  waiting.push(entry)
  lastLoadEnded = Math.max(lastLoadEnded, now())
  advance()
  return () => { waiting = waiting.filter(candidate => candidate !== entry) }
}

/** The user did something in this window. */
export function noteInput(): void {
  lastInput = now()
  if (reported === 'quiet') advance()
}

/** What the app's other windows are doing. */
export function setOtherWindows(state: WindowLoading): void {
  others = state
  advance()
}

/** Tell main what this window is doing, each time that changes. */
export function onLoadingChange(tell: (state: WindowLoading) => void): void {
  reporter = tell
  tell(reported)
}

function report(): void {
  const state: WindowLoading = loads.size || running ? 'loading' : now() - lastInput < STILL_MS ? 'working' : 'quiet'
  if (state === reported) return
  reported = state
  reporter?.(state)
}

/** How long until work of this tier may start; null until something else says so. */
function delayFor(tier: WaitingTier): number | null {
  if (running || loads.size || others === 'loading') return null
  const quiet = lastLoadEnded + QUIET_MS - now()
  if (tier === 'open') return Math.max(0, quiet)
  return others === 'working' ? null : Math.max(0, quiet, lastInput + STILL_MS - now())
}

function advance(): void {
  report()
  clearTimeout(timer)
  timer = undefined
  const next = waiting.find(entry => entry.tier === 'open') ?? waiting[0]
  const still = lastInput + STILL_MS - now()
  const delay = next ? delayFor(next.tier) : null
  if (next && delay !== null && delay <= 0) { void start(next); return }
  const wait = Math.min(delay ?? Infinity, reported === 'working' && still > 0 ? still : Infinity)
  if (wait !== Infinity) timer = setTimeout(advance, Math.max(1, wait))
}

async function start(entry: Waiting): Promise<void> {
  waiting = waiting.filter(candidate => candidate !== entry)
  running = true
  report()
  try { await entry.run() } catch (error) { log.warn('[load] waiting work failed: %O', error) }
  running = false
  lastLoadEnded = now()
  advance()
}

/** Test-only. */
export function __resetLoadQueueForTest(): void {
  clearTimeout(timer)
  waiting = []; loads = new Set(); lastLoadEnded = -Infinity; lastInput = -Infinity; running = false
  others = 'quiet'; timer = undefined; reported = 'quiet'; reporter = undefined
}
