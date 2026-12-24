// =============================================================================
// Liveness on the join channel (Always-On Server REQ-016, Spec §7.2
// "Liveness"): both sides ping every 15 s; after three pings in a row go
// unanswered the other side is gone, within 60 s of the last sign of it. Each
// side answers the other's ping with a pong at once.
//
//   { t: 'join-ping', n }   →   { t: 'join-pong', n }
//
// Anything heard from the other side counts as an answer (a pong stuck behind a
// long frame on a slow link must not mark a live screen gone). Nothing here
// stops work: being gone only closes the channel (INV-02).
//
// Pure: the clock is injected, so tests run it on fake time.
// =============================================================================

export const PING_INTERVAL_MS = 15_000
export const MISSED_PINGS_LIMIT = 3

export interface JoinPingFrame { t: 'join-ping'; n: number }
export interface JoinPongFrame { t: 'join-pong'; n: number }

export interface LivenessClock {
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const realClock: LivenessClock = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms)
    // A ping timer alone never keeps a process alive.
    if (typeof handle === 'object' && handle && 'unref' in handle) handle.unref()
    return handle
  },
  clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
}

export interface LivenessOptions {
  sendPing(frame: JoinPingFrame): void
  /** Called once, when the other side has missed `missLimit` pings in a row. */
  onGone(): void
  intervalMs?: number
  missLimit?: number
  clock?: LivenessClock
}

export interface Liveness {
  /** Anything arrived from the other side (a pong, or any other frame). */
  heard(): void
  stop(): void
}

export function startLiveness(opts: LivenessOptions): Liveness {
  const clock = opts.clock ?? realClock
  const missLimit = opts.missLimit ?? MISSED_PINGS_LIMIT
  let unanswered = 0
  let next = 0
  let stopped = false
  const handle = clock.setInterval(() => {
    if (stopped) return
    if (unanswered >= missLimit) {
      stop()
      opts.onGone()
      return
    }
    unanswered += 1
    try {
      opts.sendPing({ t: 'join-ping', n: ++next })
    } catch {
      // A write that fails is a ping that goes unanswered.
    }
  }, opts.intervalMs ?? PING_INTERVAL_MS)
  function stop(): void {
    if (stopped) return
    stopped = true
    clock.clearInterval(handle)
  }
  return {
    heard() { unanswered = 0 },
    stop,
  }
}

/** The answer to the other side's ping; null for any other frame. */
export function pongFor(frame: { t?: unknown; n?: unknown }): JoinPongFrame | null {
  if (frame.t !== 'join-ping' || !Number.isInteger(frame.n)) return null
  return { t: 'join-pong', n: frame.n as number }
}
