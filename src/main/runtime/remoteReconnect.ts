// =============================================================================
// The remote reconnect schedule (phase 23 REQ-005, REQ-006; Remote Connection
// Requirements §7.1). Modelled on RuntimeManager.scheduleLocalReconnect: one
// timer per runtime id, waits that grow, reset on success. Unlike LOCAL it has
// no limit: it keeps trying for as long as the workspace is open, and stops only
// when trying again can't help (the retry classes below) or the workspace closes.
//
// Pure scheduling: the attempt itself (build a transport from the saved
// connection, probe, connect, never install) is injected by RuntimeManager.
// Attempts never prompt (INV-11): they run the same non-interactive connect a
// probe does.
// =============================================================================

import { refOf } from '../../shared/i18n/messageError'
import { JOIN_STOP_CODES } from '../serve/joinFailure'
import type { RuntimeId } from '../../shared/runtimeLocator'

/** The first waits after a drop, then RECONNECT_STEADY_MS for ever. */
export const RECONNECT_DELAYS_MS: readonly number[] = [2_000, 4_000, 8_000, 16_000, 32_000]
export const RECONNECT_STEADY_MS = 60_000

/** The wait before the next attempt, after `failures` failed attempts. */
export function reconnectDelay(failures: number): number {
  return RECONNECT_DELAYS_MS[failures] ?? RECONNECT_STEADY_MS
}

/** Failures that trying again can't fix (REQ-006 AC3, AC4): not set up, doesn't
 *  work with this computer, update needed (all raised as the manager's
 *  "server program unavailable"), sign-in refused, identity changed. A key file
 *  that is missing or unreadable is a sign-in that can't happen, so it stops too.
 *
 *  Remote Works Like Local: this computer's key refused there stops, and is
 *  never answered by asking for the password quietly (REQ-017 AC6, AC7): the
 *  person signs in again. An identity changed or not yet confirmed stops: under
 *  strict checking nothing connects past it (REQ-013, INV-02). A key that can't
 *  be unlocked here (no `safeStorage`) stops. "Not accepting connections" keeps
 *  trying: a server restarting refuses for a moment (REQ-014). */
const STOP_KEYS = new Set([
  'workspace:runtime.errors.notInstalled',
  'workspace:runtime.errors.ssh.authFailed',
  'workspace:runtime.errors.ssh.hostKey',
  'workspace:runtime.errors.sshKey.missing',
  'workspace:runtime.errors.sshKey.unreadable',
])
const STOP_CODES = new Set<string>([
  'ssh-auth-failed', 'ssh-host-key', 'ssh-host-unknown', 'ssh-key-missing', 'ssh-key-unreadable', 'putty-key', 'runtime-server-program-unavailable',
  'secure-storage-unavailable',
  // A joined server not running, not starting, outside the contract, or refusing
  // the folder (Always-On Server REQ-003, REQ-005): the card says what to do.
  ...JOIN_STOP_CODES,
])

export type RetryClass = 'keepTrying' | 'stop'

/** §7.1 retry classes. Network down, DNS, refused, timeout, the server program
 *  stopped, and anything not otherwise classified keep trying. */
export function retryClass(error: unknown): RetryClass {
  const key = refOf(error)?.key
  if (key && STOP_KEYS.has(key)) return 'stop'
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (typeof code === 'string' && STOP_CODES.has(code)) return 'stop'
  return 'keepTrying'
}

export type AttemptOutcome = 'connected' | 'retry' | 'stop'

/** What a window shows while reconnecting. */
export interface ReconnectState {
  droppedAt: number
  /** When the next attempt runs; absent while one runs. */
  nextAttemptAt?: number
  attempting: boolean
}

export interface ReconnectDeps {
  /** One attempt from the saved connection. */
  attempt(id: RuntimeId): Promise<AttemptOutcome>
  /** The schedule's state changed; `null` when it ended. */
  onChange(id: RuntimeId, state: ReconnectState | null): void
  now?(): number
  /** The wait before the next attempt after `failures` failed ones; `reconnectDelay` when absent. */
  delay?(failures: number): number
}

interface Entry {
  droppedAt: number
  failures: number
  timer: ReturnType<typeof setTimeout> | null
  nextAttemptAt?: number
  running: Promise<AttemptOutcome> | null
}

export class RemoteReconnectSchedule {
  private readonly entries = new Map<RuntimeId, Entry>()

  constructor(private readonly deps: ReconnectDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  isActive(id: RuntimeId): boolean {
    return this.entries.has(id)
  }

  activeIds(): RuntimeId[] {
    return [...this.entries.keys()]
  }

  /** The attempt running now, or null. */
  running(id: RuntimeId): Promise<AttemptOutcome> | null {
    return this.entries.get(id)?.running ?? null
  }

  state(id: RuntimeId): ReconnectState | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    return {
      droppedAt: entry.droppedAt,
      attempting: entry.running !== null,
      ...(entry.running === null && entry.nextAttemptAt !== undefined ? { nextAttemptAt: entry.nextAttemptAt } : {}),
    }
  }

  private publish(id: RuntimeId): void {
    this.deps.onChange(id, this.state(id))
  }

  /** Start trying (a drop, or a restored workspace that can't be reached yet).
   *  One schedule per runtime id: a second start is ignored. */
  start(id: RuntimeId, droppedAt: number = this.now()): void {
    if (this.entries.has(id)) return
    this.entries.set(id, { droppedAt, failures: 0, timer: null, running: null })
    this.arm(id)
  }

  private arm(id: RuntimeId): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    const delay = this.deps.delay?.(entry.failures) ?? reconnectDelay(entry.failures)
    entry.nextAttemptAt = this.now() + delay
    entry.timer = setTimeout(() => {
      entry.timer = null
      void this.run(id, () => this.deps.attempt(id))
    }, delay)
    if (entry.timer.unref) entry.timer.unref()
    this.publish(id)
  }

  /** Run `attempt` now in place of the scheduled one; the timer waits until it
   *  ends, then resumes (failure) or the schedule ends (connected, or stop). */
  private async run(id: RuntimeId, attempt: () => Promise<AttemptOutcome>): Promise<AttemptOutcome> {
    const entry = this.entries.get(id)
    if (!entry) return attempt()
    if (entry.running) return entry.running
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
    const running = attempt().catch((): AttemptOutcome => 'retry')
    entry.running = running
    this.publish(id)
    const outcome = await running
    if (this.entries.get(id) !== entry) return outcome // stopped meanwhile
    entry.running = null
    if (outcome === 'retry') {
      entry.failures++
      this.arm(id)
    } else {
      this.end(id)
    }
    return outcome
  }

  /** Reconnect now: an attempt at once, then the schedule resumes if it fails.
   *  While one is already running, waits for it instead of starting another. */
  reconnectNow(id: RuntimeId): Promise<AttemptOutcome> {
    return this.run(id, () => this.deps.attempt(id))
  }

  /** A connect the person started (Retry, Edit) while the schedule is active:
   *  it wins, and the schedule pauses until it ends (REQ-005 failure modes). An
   *  attempt already running is let finish first (one connect per id at a time),
   *  then the person's runs with the details they gave, whatever that one did. */
  async runManual(id: RuntimeId, attempt: () => Promise<AttemptOutcome>): Promise<AttemptOutcome> {
    for (let entry = this.entries.get(id); entry?.running; entry = this.entries.get(id)) {
      await entry.running
    }
    return this.run(id, attempt)
  }

  /** Resume from sleep or a network change: every waiting schedule tries now. */
  wakeAll(): void {
    for (const [id, entry] of this.entries) {
      if (!entry.running) void this.reconnectNow(id)
    }
  }

  private end(id: RuntimeId): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    this.entries.delete(id)
    this.deps.onChange(id, null)
  }

  /** Stop trying (workspace closed, a stop-class failure, Remove, Set up). */
  stop(id: RuntimeId): void {
    this.end(id)
  }

  stopAll(): void {
    for (const id of [...this.entries.keys()]) this.end(id)
  }
}
