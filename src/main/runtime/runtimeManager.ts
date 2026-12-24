import { optimizationCaptureActive, recordJournalEvent } from '../journal/captureRuntime'
import { isRuntimeDaemonFailure, runtimeClockOffset, runtimeConnectFailureEvent, runtimeDropEvent, runtimeFailureEvent } from '../journal/runtimeEvents'
import type { JournalInput } from '../journal/envelope'
// =============================================================================
// RuntimeManager — registry + connection lifecycle. LOCAL and remote hosts
// come online through the SAME path: `connect(id, transport, opts)` registers a
// DeferredRuntime synchronously (so resolve() works and the window paints
// before the daemon is online) and drives a RuntimeTransport: bootstrap →
// launch → handshake → version-check → wrap in a RemoteRuntime. The LOCAL
// workspace is just `connect(LOCAL, localTransport, { install: true })`, kicked
// off at startup by `ensureLocalRuntime`. The only things that differ between
// local and remote are the `install` flag (local self-installs) and the
// auto-reconnect on a LOCAL drop — both expressed inside this one pipeline.
// `resolve` of an unknown id throws, which surfaces as a normal IPC error.
// =============================================================================

import log from '../logger'
import { LOCAL_RUNTIME_ID, parseLocator, type RuntimeId } from '../../shared/runtimeLocator'
import type { Runtime } from './types'
import type { HelloFrame } from '../../runtime/protocol'
import { RuntimeRpcClient, connectionClosed } from './rpcClient'
import { Methods } from '../../runtime/protocol'
import { describeError, runtimeDisposed, runtimeNotRegistered } from './runtimeErrors'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { englishText, type MessageRef, englishT } from '../../shared/i18n'
import { RemoteRuntime } from './RemoteRuntime'
import { DeferredRuntime } from './DeferredRuntime'
import { LocalSubprocessTransport } from './transports/localTransport'
import { endIdleSharedConnections } from './transports/sshTransport'
import { fileCallLine } from '../loadTimes'
import { countRuntimeAnswer } from '../journal/runtimeCounting'
import { workCounts } from '../journal/workCounters'
import { cleanupLocalRuntimes } from './localRuntimeCleanup'
import { pruneRuntimeCache } from './runtimeArtifacts'
import path from 'path'
import { REMOVE_FAILED_CODE, type RuntimeTransport, type RuntimeChannel } from './transports/transport'
import { RUNTIME_VERSION } from '../../runtime/version'
import type { NetworkBlock, RuntimePhase, RuntimeServerActionResult, RuntimeServerInfo, RuntimeStatusEvent } from '../../shared/types'
import { helloContractFit } from './runtimeContract'
import { RemoteReconnectSchedule, retryClass, type AttemptOutcome, type ReconnectState } from './remoteReconnect'
import type { ServerProgramProbe, SetupDecision } from './transports/serverProgramSetup'
import type { StartPolicy } from './transports/joinTransport'
import { JoinStateError, isNoAnswer, joinCardState } from '../serve/joinFailure'
import { signInNeededOf } from '../../shared/serverSignIn'

interface Connection {
  transport: RuntimeTransport
  channel: RuntimeChannel
  client: RuntimeRpcClient
  runtime: RemoteRuntime
  journalOffset?: Promise<number | null>
}

export class RuntimeManager {
  private readonly runtimes = new Map<RuntimeId, Runtime>()
  private readonly connections = new Map<RuntimeId, Connection>()
  private readonly grantedPaths = new Map<number, Set<string>>()

  /** Resolves once the owning runtime holds the grant (at once when it isn't connected yet: it gets it on connect). */
  forwardFileGrant(locator: string, windowId: number): Promise<void> {
    const { runtimeId, path } = parseLocator(locator)
    if (!path) return Promise.resolve()
    const paths = this.grantedPaths.get(windowId) ?? new Set<string>()
    paths.add(locator)
    this.grantedPaths.set(windowId, paths)
    const runtime = this.runtimes.get(runtimeId)
    if (runtime && !(runtime instanceof DeferredRuntime)) return runtime.grantFileAccess(path, windowId).catch(() => {})
    return Promise.resolve()
  }

  clearFileGrants(windowId: number): void {
    this.grantedPaths.delete(windowId)
    for (const runtime of this.runtimes.values()) {
      void runtime.clearFileGrantsForWindow(windowId).catch(() => {})
    }
  }

  private replayFileGrants(runtime: Runtime): void {
    for (const [windowId, paths] of this.grantedPaths) {
      for (const locator of paths) {
        const { runtimeId, path } = parseLocator(locator)
        if (runtimeId === runtime.id) void runtime.grantFileAccess(path, windowId).catch(() => {})
      }
    }
  }

  /** Dedupe concurrent connects to the same id (mirrors CodingManager.withLock). */
  private readonly connecting = new Map<RuntimeId, Promise<Runtime>>()
  private statusListener: ((id: RuntimeId, state: RuntimePhase, message?: string, messageRef?: MessageRef, event?: RuntimeStatusEvent) => void) | null = null
  /** Fired when a runtime reaches the fully-`connected` step (a live
   *  RemoteRuntime). Used to eagerly provision enabled extensions onto a newly
   *  reachable host. Separate from the single statusListener so it can have many
   *  subscribers without contending with the IPC status broadcast. */
  private readonly connectedListeners = new Set<(id: RuntimeId, runtime: Runtime) => void>()
  /** Fired when a runtime is REMOVED on transport close (a live drop — crash /
   *  network / daemon exit), for both remote and the LOCAL path. Mirrors
   *  connectedListeners so subscribers can release any per-runtime state that
   *  became stale (extension server sessions, reverse endpoints, provisioned
   *  caches) instead of stranding it against a dead handle. */
  private readonly disconnectedListeners = new Set<(id: RuntimeId) => void>()
  /** The opts the LOCAL daemon was launched with, kept so a crash can be
   *  re-provisioned + relaunched identically. Set by ensureLocalRuntime. */
  private localOpts: { root: string; env?: NodeJS.ProcessEnv; idleSuspend?: boolean } | null = null
  /** Pending LOCAL auto-reconnect timer — guards against stacking reconnects on
   *  a crash loop (one backoff in flight at a time). */
  private localReconnectTimer: ReturnType<typeof setTimeout> | null = null
  /** Consecutive failed LOCAL starts/crashes since the last successful connect.
   *  Drives the reconnect backoff, the force-reextract escalation, and the
   *  give-up cap so a permanently-broken daemon can't tight-loop forever. Reset
   *  to 0 once LOCAL connects. */
  private localRetryCount = 0
  /** Old local installs are cleaned once per app run (cleanUpOldLocalRuntimes). */
  private localCleanupDone = false
  /** Stop auto-retrying LOCAL after this many consecutive failures. A daemon that
   *  can never start (e.g. a corrupt runtime bundle) would otherwise loop forever;
   *  past the cap we leave `unreachable` so the UI's Retry is the way forward. */
  private static readonly LOCAL_MAX_RETRIES = 4
  /** Last status emitted for the LOCAL runtime, so a window that subscribes to
   *  RUNTIME_STATUS after the startup connect already finished can still seed
   *  its loading blocker. Defaults to `connecting` — ensureLocalRuntime runs at
   *  every app launch, so LOCAL is always coming up until proven otherwise. */
  private lastLocalStatus: { phase: RuntimePhase; message?: string } = { phase: 'connecting' }

  // ---- Remote status and reconnect (phase 23 REQ-002, REQ-005, REQ-006) ------
  /** The latest status of every remote runtime, so a window that starts late
   *  reads it (RUNTIME_STATUS_SNAPSHOT) instead of waiting for an event that
   *  already went by. */
  private readonly lastStatus = new Map<RuntimeId, RuntimeStatusEvent>()
  /** Rises by one per emitted status; lets a window order a snapshot entry
   *  against a live event. */
  private statusSeq = 0
  /** What main last saw of each remote runtime's server (Server section). */
  private readonly serverInfo = new Map<RuntimeId, RuntimeServerInfo>()
  /** Runtimes connected at least once this session: a later failure keeps trying. */
  private readonly everConnected = new Set<RuntimeId>()
  /** Runtimes whose first connect came from the Connect form and hasn't yet
   *  succeeded: a failure shows can't reach, with no automatic retry (REQ-006 AC5). */
  private readonly formFirst = new Set<RuntimeId>()
  /** Runtimes whose latest failed attempt got no answer at all: the card says the
   *  computer may be asleep or off, with the schedule's countdown (Always-On
   *  Server REQ-003 AC2). Cleared by any other outcome. */
  private readonly asleep = new Set<RuntimeId>()
  /** Runtimes whose latest failed attempt this computer's operating system
   *  clearly blocked from the home network (Always-On Server Fixes REQ-008):
   *  their can't-reach card says so. Cleared by any other outcome. */
  private readonly blocked = new Map<RuntimeId, NetworkBlock>()
  /** Runtimes being probed once after Remove: no automatic retry (REQ-007 AC5). */
  private readonly noAutoRetry = new Set<RuntimeId>()
  /** Runtimes whose workspace closed: nothing retries them, an attempt still
   *  running when it closed doesn't connect, and no status is kept for them
   *  (REQ-005 AC7). A later connect (the workspace opened again) clears it. */
  private readonly closed = new Set<RuntimeId>()
  /** Builds a transport from a remote runtime's SAVED connection, or null when no
   *  open workspace has it any more (closing a workspace ends its schedule). */
  private remoteTransportFactory: ((id: RuntimeId, opts?: { startPolicy?: StartPolicy }) => Promise<RuntimeTransport | null>) | null = null
  private readonly reconnect = new RemoteReconnectSchedule({
    attempt: (id) => this.scheduledAttempt(id),
    onChange: (id, state) => this.onReconnectChange(id, state),
  })
  /** While a joined server's "isn't running" card shows after a quit there, a
   *  look every SERVER_LOOK_MS for the server app serving again, which rejoins
   *  when it does. A look never starts the server app: only Start it there does
   *  (Always-On Server Fixes REQ-022; Matt, 2026-12-12). */
  private readonly look = new RemoteReconnectSchedule({
    attempt: (id) => this.lookAttempt(id),
    onChange: (id, state) => this.onLookChange(id, state),
    delay: () => SERVER_LOOK_MS,
  })
  /** Runtimes whose looks wait for a connect the person asked for (Start it
   *  there, Retry, Edit), with how many such connects run. */
  private readonly lookHeld = new Map<RuntimeId, number>()

  constructor() {
    // The LOCAL workspace runs as the runtime daemon subprocess. It's NOT
    // registered here — `ensureLocalRuntime` (called once at startup) provisions
    // and connects it, so resolve() works only once the daemon is online.
  }

  /**
   * Bring the local workspace online by handing a local-host transport to the same
   * `connect()` every remote host uses, with `install: true` so the bundled tarball
   * self-extracts on first run. Call once at startup before the first local op.
   *
   * connect() registers a DeferredRuntime SYNCHRONOUSLY (so resolve(LOCAL) and
   * the window paint don't wait for the ~10s first-run tarball extraction) and
   * connects the daemon in the BACKGROUND. Early IPC ops queue behind the
   * deferred's `ready`, which resolves to the real RemoteRuntime once connected.
   *
   * This runs at app launch, so it must NEVER throw (that would break the launch);
   * the connect runs fire-and-forget. If no local tarball/target is available, it
   * logs + emits `unreachable` and connects nothing. If the background connect
   * fails, connect() drops the deferred and this emits `unreachable`, so every
   * local op fails with a clear error until fixed.
   */
  ensureLocalRuntime(
    opts: { root: string; env?: NodeJS.ProcessEnv; idleSuspend?: boolean },
    { force = false }: { force?: boolean } = {},
  ): void {
    // Remember the launch opts so a crash can re-provision + relaunch identically
    // (see the LOCAL auto-reconnect in doConnect's onClose handler).
    this.localOpts = opts
    // LOCAL comes online through the SAME public connect() as every remote/WSL
    // host — connect() registers a DeferredRuntime synchronously (so resolve(
    // LOCAL) and first paint don't wait for the daemon) and dedupes concurrent /
    // in-flight connects. So a live or in-flight LOCAL needs nothing here; the
    // auto-reconnect path deletes the entry before calling, so a present
    // non-deferred entry means LOCAL is already live.
    if (this.connecting.has(LOCAL_RUNTIME_ID)) return
    const existing = this.runtimes.get(LOCAL_RUNTIME_ID)
    if (existing && !(existing instanceof DeferredRuntime)) return
    const hint = process.env.NODE_ENV === 'development' || !process.env.NODE_ENV
      ? englishT('main:runtimeManager.buildHint')
      : ''
    const transport = LocalSubprocessTransport.forLocalHost({
      root: opts.root,
      id: LOCAL_RUNTIME_ID,
      env: opts.env,
      idleSuspend: opts.idleSuspend,
    })
    if (!transport) {
      const msg = `No local runtime tarball/target available for this platform.${hint}`
      log.error('[runtime] %s', msg)
      this.emitStatus(LOCAL_RUNTIME_ID, 'unreachable', msg)
      return
    }

    // install:true — the local daemon self-installs (extracts the bundled tarball)
    // on first run; a remote host installs only on an explicit user action. That
    // flag is the ONLY thing distinguishing this from a remote connect. `force`
    // (set by the retry escalation) re-extracts the bundle, repairing a corrupt /
    // partial install. Fire-and-forget: connect() already registered the deferred
    // synchronously (so the window paints), so we just log the eventual outcome.
    // connect() drops the deferred on failure, so resolve(LOCAL) then fails clearly.
    void this.connect(LOCAL_RUNTIME_ID, transport, { install: true, force })
      .then(() => {
        log.info('[runtime] local workspace running on the daemon tarball')
        this.localRetryCount = 0 // a clean connect resets the retry budget
        void this.cleanUpOldLocalRuntimes(transport)
      })
      .catch((err) => {
        const detail = err instanceof Error ? err.message : String(err)
        log.error('[runtime] local daemon failed to start: %s', detail)
        // doConnect already emitted a step-specific status (unreachable/missing);
        // re-emit unreachable with the local-specific hint for the UI.
        this.emitStatus(LOCAL_RUNTIME_ID, 'unreachable', `Local runtime failed to start: ${detail}${hint}`)
        // A failed START (daemon died before the handshake) never armed the
        // onClose crash-reconnect — that only fires after a successful connect.
        // Schedule the retry here so a transient startup failure (or a corrupt
        // extract, repaired by the forced re-extract) recovers without a manual
        // Retry click. A permanently-broken bundle is bounded by LOCAL_MAX_RETRIES.
        this.scheduleLocalReconnect()
      })
  }

  /** Once per app run, after the local daemon is up: remove old local installs
   *  no running process uses, and cached tarballs of other versions (REQ-024).
   *  Never throws; failures are logged by the cleanup itself. */
  private async cleanUpOldLocalRuntimes(transport: LocalSubprocessTransport): Promise<void> {
    if (this.localCleanupDone) return
    this.localCleanupDone = true
    try {
      const installDir = await transport.installDir()
      if (installDir) {
        await cleanupLocalRuntimes(path.dirname(path.dirname(installDir)), installDir, { warn: (message, ...args) => log.warn(message, ...args) })
      }
      await pruneRuntimeCache(RUNTIME_VERSION)
    } catch (error) {
      log.warn('[runtime] cleanup of old local runtimes failed: %s', String(error))
    }
  }

  /**
   * Re-provision + relaunch the LOCAL daemon after a crash OR a failed start,
   * using the opts it was started with. Never stacks (one pending timer at a time;
   * the `connecting` map dedupes the connect once it fires) and emits `connecting`
   * so the UI reflects the in-flight retry. Three guards keep a permanently-broken
   * daemon from tight-looping forever:
   *   - exponential backoff (1s → 8s) scaled by the consecutive-failure count;
   *   - a forced re-extract from the 2nd retry on, to repair a corrupt/partial
   *     install (a genuinely broken bundle still fails, but a truncated extract
   *     recovers);
   *   - a hard cap (LOCAL_MAX_RETRIES); past it we stop and leave the last
   *     `unreachable` status, so the UI's Retry button is the way forward.
   * The retry count resets to 0 on any successful connect (see ensureLocalRuntime).
   */
  private scheduleLocalReconnect(): void {
    if (this.localReconnectTimer) return // a reconnect is already pending
    if (!this.localOpts) return // never came up; nothing to relaunch
    if (this.localRetryCount >= RuntimeManager.LOCAL_MAX_RETRIES) {
      log.error(
        '[runtime] local daemon failed %d consecutive times; stopping auto-retry (use Retry to try again)',
        this.localRetryCount,
      )
      return // leave the prior `unreachable` status in place
    }
    this.localRetryCount++
    // Re-extract from the 2nd attempt on — the first retry assumes a transient
    // failure (don't churn a healthy install), later ones suspect a bad extract.
    const force = this.localRetryCount >= 2
    const delay = Math.min(8000, 500 * 2 ** this.localRetryCount)
    this.emitStatus(
      LOCAL_RUNTIME_ID,
      'connecting',
      `Local runtime restarting (attempt ${this.localRetryCount}/${RuntimeManager.LOCAL_MAX_RETRIES})…`,
    )
    this.localReconnectTimer = setTimeout(() => {
      this.localReconnectTimer = null
      // ensureLocalRuntime short-circuits if LOCAL is already registered, never
      // throws, and re-emits its own status; localOpts is non-null here.
      void this.ensureLocalRuntime(this.localOpts!, { force })
    }, delay)
    if (this.localReconnectTimer.unref) this.localReconnectTimer.unref()
  }

  /**
   * Re-attempt the LOCAL connect on demand — the renderer's Retry path after the
   * startup connect (or a crash relaunch) failed and left every local op dying
   * with "No runtime registered". Reuses the opts from startup; a live
   * runtime or in-flight connect is reused, never duplicated. Resolves once
   * the connect settles, so the caller can re-run the op that failed.
   */
  async retryLocal(): Promise<{ ok: boolean; error?: string }> {
    if (this.isConnected(LOCAL_RUNTIME_ID)) return { ok: true }
    if (!this.localOpts) return { ok: false, error: englishT('main:runtimeManager.localNotInitialized') }
    this.ensureLocalRuntime(this.localOpts)
    // ensureLocalRuntime kicks connect() synchronously, so the attempt (this
    // one's, or an in-flight one it deduped onto) is observable here.
    const inFlight = this.connecting.get(LOCAL_RUNTIME_ID)
    if (!inFlight) {
      // No attempt could even start (no tarball/target for this platform);
      // ensureLocalRuntime already emitted `unreachable` with the reason.
      return { ok: false, error: this.lastLocalStatus.message ?? englishT('main:runtimeManager.localUnavailable') }
    }
    try {
      await inFlight
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /** Wire a status sink (the IPC layer broadcasts these to the renderer). The
   *  fifth argument is the whole status (seq, reconnect times, set-up details). */
  setStatusListener(fn: (id: RuntimeId, state: RuntimePhase, message?: string, messageRef?: MessageRef, event?: RuntimeStatusEvent) => void): void {
    this.statusListener = fn
  }

  /** How a scheduled reconnect builds its transport from the saved connection;
   *  a look asks for one that never starts the server app (`never`). */
  setRemoteTransportFactory(fn: (id: RuntimeId, opts?: { startPolicy?: StartPolicy }) => Promise<RuntimeTransport | null>): void {
    this.remoteTransportFactory = fn
  }

  /** The latest status of every remote runtime (REQ-002 AC5). */
  statusSnapshot(): RuntimeStatusEvent[] {
    return [...this.lastStatus.values()]
  }

  /** The latest status of one runtime, if any. */
  lastStatusOf(id: RuntimeId): RuntimeStatusEvent | undefined {
    return this.lastStatus.get(id)
  }

  /** A connect from the Connect form (first connect or Edit). Until the runtime
   *  has connected once this session, a failure to reach it shows can't reach
   *  and isn't retried automatically (REQ-006 AC5). */
  markFormConnect(id: RuntimeId): void {
    if (!this.everConnected.has(id)) this.formFirst.add(id)
  }

  /** Whether a failure to reach this runtime keeps trying on its own. */
  private autoRetryEligible(id: RuntimeId): boolean {
    if (id === LOCAL_RUNTIME_ID || this.noAutoRetry.has(id) || this.closed.has(id)) return false
    return this.everConnected.has(id) || !this.formFirst.has(id)
  }

  /** True while main is retrying this runtime on its own. */
  isReconnecting(id: RuntimeId): boolean {
    return this.reconnect.isActive(id)
  }

  /** Reconnect now (REQ-005 AC5, AC9): try at once; on failure the schedule
   *  resumes. `transport` is a connection the person just gave (Edit / Retry);
   *  without one the saved connection is used. */
  async reconnectNow(id: RuntimeId, transport?: RuntimeTransport): Promise<boolean> {
    let used = false
    const outcome = transport
      ? await this.reconnect.runManual(id, () => { used = true; return this.attemptWith(id, transport) })
      : await this.reconnect.reconnectNow(id)
    if (transport && !used) await transport.dispose().catch(() => {})
    return outcome === 'connected'
  }

  /** Stop retrying (the workspace closed). */
  cancelReconnect(id: RuntimeId): void {
    this.reconnect.stop(id)
    this.look.stop(id)
  }

  /** True while main looks every SERVER_LOOK_MS for a joined server quit there. */
  isLooking(id: RuntimeId): boolean {
    return this.look.isActive(id)
  }

  /** A connect the person asked for is about to run (Start it there, Retry,
   *  Edit): looking stops, and a look already running is let finish, so the
   *  person's connect is the one that runs (a look starts nothing, theirs may).
   *  The returned call ends the hold; looking starts again if the card is still
   *  the quit one. */
  async holdLooking(id: RuntimeId): Promise<() => void> {
    this.lookHeld.set(id, (this.lookHeld.get(id) ?? 0) + 1)
    const running = this.look.running(id)
    this.look.stop(id)
    if (running) await running.catch(() => 'retry')
    let ended = false
    return () => {
      if (ended) return
      ended = true
      const left = (this.lookHeld.get(id) ?? 1) - 1
      if (left > 0) { this.lookHeld.set(id, left); return }
      this.lookHeld.delete(id)
      const last = this.lastStatus.get(id)
      if (last?.phase === 'notRunning' && last.quit && !this.isConnected(id) && !this.connecting.has(id)) this.startLooking(id)
    }
  }

  /** Look for the server app every SERVER_LOOK_MS, unless that can't apply now. */
  private startLooking(id: RuntimeId): void {
    if (this.lookHeld.has(id) || !this.autoRetryEligible(id)) return
    this.look.start(id)
  }

  /** One look: the join only, from the saved connection; nothing is started. */
  private async lookAttempt(id: RuntimeId): Promise<AttemptOutcome> {
    if (this.isConnected(id)) return 'connected'
    // Another connect runs (the person's, or a reconnect): look again later.
    if (this.connecting.has(id)) return 'retry'
    let transport: RuntimeTransport | null
    try {
      transport = this.remoteTransportFactory ? await this.remoteTransportFactory(id, { startPolicy: 'never' }) : null
    } catch (err) {
      // The saved connection can't even be used: its own card, and no more looks.
      this.failUnreachable(id, err)
      return 'stop'
    }
    if (!transport) return 'stop' // the workspace closed
    if (this.connecting.has(id) || this.isConnected(id)) {
      await transport.dispose().catch(() => {})
      return this.isConnected(id) ? 'connected' : 'retry'
    }
    try {
      await this.connect(id, transport)
      return 'connected'
    } catch (err) {
      // Still not serving: the card stays and the next look is scheduled. Any
      // other failure has shown its own card (failUnreachable), and looking ends.
      return err instanceof JoinStateError && err.state.phase === 'notRunning' ? 'retry' : 'stop'
    }
  }

  /** The look's countdown on the quit card: when the next look runs, or that one
   *  runs now; nothing once looking ends. */
  private onLookChange(id: RuntimeId, state: ReconnectState | null): void {
    const last = this.lastStatus.get(id)
    if (last?.phase !== 'notRunning') return
    this.emitStatus(id, 'notRunning', last.message, last.messageRef, { quit: last.quit, ...lookFields(state) })
  }

  /** The workspace using this runtime closed (REQ-005 AC7): stop retrying, close
   *  its connection (so a later drop can't start a schedule), and forget its
   *  status, so a window reading the snapshot isn't shown a stale one. */
  async closeRemote(id: RuntimeId): Promise<void> {
    if (id === LOCAL_RUNTIME_ID) return
    this.closed.add(id)
    this.reconnect.stop(id)
    this.look.stop(id)
    this.lastStatus.delete(id)
    this.everConnected.delete(id)
    this.formFirst.delete(id)
    this.serverInfo.delete(id)
    this.asleep.delete(id)
    this.blocked.delete(id)
    await this.disposeConnection(id)
  }

  /** Re-send the status main holds for a runtime that isn't connected and has no
   *  connect running, without probing (REQ-002 AC3: a reload or a switch shows
   *  the state it had, never "connecting"). Returns it, or null when there is
   *  none to show (never asked, connected, or a connect is running). */
  reassertHeldStatus(id: RuntimeId): RuntimeStatusEvent | null {
    const last = this.lastStatus.get(id)
    if (!last || this.isConnected(id) || this.connecting.has(id)) return null
    if (!HELD_PHASES.has(last.phase)) return null
    if (last.phase === 'reconnecting' && !this.reconnect.isActive(id)) return null
    const event: RuntimeStatusEvent = { ...last, seq: ++this.statusSeq }
    // A may-be-asleep card whose schedule has ended, or a quit card no longer
    // looking, shows no countdown.
    if ((last.phase === 'unreachable' && !this.reconnect.isActive(id)) || (last.phase === 'notRunning' && !this.look.isActive(id))) {
      delete event.nextAttemptAt
      delete event.attempting
    }
    this.lastStatus.set(id, event)
    try { this.statusListener?.(id, event.phase, event.message, event.messageRef, event) } catch { /* listener must not break */ }
    return event
  }

  /** The Mac woke or the network came back: every waiting schedule tries now
   *  (REQ-005 AC6). */
  wakeReconnects(): void {
    this.reconnect.wakeAll()
  }

  /** Runtimes main is retrying on its own. */
  reconnectingIds(): RuntimeId[] {
    return this.reconnect.activeIds()
  }

  private onReconnectChange(id: RuntimeId, state: ReconnectState | null): void {
    // An ended schedule leaves the phase to whoever ended it (connected, a stop
    // card, or a closed workspace).
    if (!state) return
    const last = this.lastStatus.get(id)
    // After an attempt that got no answer, the schedule's countdown shows on the
    // may-be-asleep card instead of Reconnecting (Build Spec C-1).
    const phase: RuntimePhase = this.asleep.has(id) ? 'unreachable' : 'reconnecting'
    // The first no-answer after a drop moves Reconnecting to the asleep card: the
    // reason failUnreachable kept on Reconnecting is that attempt's, so it stays
    // (the asleep card's reason row from its first showing).
    const keep = last?.phase === phase || (phase === 'unreachable' && last?.phase === 'reconnecting')
    this.emitStatus(id, phase, keep ? last.message : undefined, keep ? last.messageRef : undefined, {
      droppedAt: state.droppedAt,
      attempting: state.attempting,
      ...(state.nextAttemptAt !== undefined ? { nextAttemptAt: state.nextAttemptAt } : {}),
      ...(phase === 'unreachable' ? { asleep: true } : {}),
    })
  }

  /** One scheduled attempt from the saved connection: a NEW transport each time,
   *  probe + connect, never install (REQ-005 AC2). */
  private async scheduledAttempt(id: RuntimeId): Promise<AttemptOutcome> {
    let transport: RuntimeTransport | null
    try {
      transport = this.remoteTransportFactory ? await this.remoteTransportFactory(id) : null
    } catch (err) {
      // The saved connection can't even be used (e.g. its key file is gone).
      this.failUnreachable(id, err)
      return retryClass(err) === 'stop' ? 'stop' : 'retry'
    }
    if (!transport) return 'stop' // the workspace closed
    return this.attemptWith(id, transport)
  }

  private async attemptWith(id: RuntimeId, transport: RuntimeTransport): Promise<AttemptOutcome> {
    // connect() would reuse a live or in-flight connection and never use this
    // transport; close it rather than leave its process running.
    if (this.connecting.has(id) || this.isConnected(id)) {
      await transport.dispose().catch(() => {})
      if (this.isConnected(id)) return 'connected'
    }
    try {
      await this.connect(id, transport)
      return 'connected'
    } catch (err) {
      return retryClass(err) === 'stop' ? 'stop' : 'retry'
    }
  }

  /** A failure to reach the server (or to start its program): keep trying when
   *  this runtime qualifies and the failure can pass (REQ-006), else can't reach. */
  private failUnreachable(id: RuntimeId, err: unknown, journal = true): void {
    if (journal) this.journalRuntimeFailure(id, ws => runtimeConnectFailureEvent(ws, err))
    // A joined server that isn't running, won't start, is outside the contract
    // or refused the folder: its own card, no automatic retry (Always-On Server
    // REQ-003, REQ-005 AC4). After a quit there, only the look for it serving
    // again, which starts nothing (Always-On Server Fixes REQ-022).
    if (err instanceof JoinStateError) {
      this.asleep.delete(id)
      this.blocked.delete(id)
      this.reconnect.stop(id)
      const { message, ref } = describeError(err)
      const state = err.state
      if (state.phase === 'updateNeeded') this.emitStatus(id, 'updateNeeded', message, ref, { updateNeeded: state.info })
      else if (state.phase === 'notRunning') {
        // A look that found nothing keeps its "looking" state until the next one is set.
        this.emitStatus(id, 'notRunning', message, ref, { quit: state.quit, ...lookFields(this.look.state(id)) })
        if (state.quit) this.startLooking(id)
        else this.look.stop(id)
      } else this.emitStatus(id, state.phase, message, ref)
      return
    }
    const noAnswer = isNoAnswer(err)
    if (noAnswer) this.asleep.add(id)
    else this.asleep.delete(id)
    // Judged by this computer's platform, the one making the connection (REQ-008 AC8).
    const card = joinCardState(err)
    const block = card.phase === 'unreachable' ? card.networkBlock : undefined
    if (block) this.blocked.set(id, block)
    else this.blocked.delete(id)
    if (this.autoRetryEligible(id) && retryClass(err) === 'keepTrying') {
      const { message, ref } = describeError(err)
      if (this.reconnect.isActive(id)) {
        // The running schedule publishes the next wait when this attempt returns;
        // keep the reason (the card's reason row, and logs).
        const last = this.lastStatus.get(id)
        if (last?.phase === 'reconnecting' || last?.phase === 'unreachable') {
          const { networkBlock: _was, ...kept } = last
          this.lastStatus.set(id, { ...kept, message, ...(ref ? { messageRef: ref } : {}), ...(block && last.phase === 'unreachable' ? { networkBlock: block } : {}) })
        }
      } else {
        this.reconnect.start(id)
      }
      return
    }
    this.reconnect.stop(id)
    const { message, ref } = describeError(err)
    // Its key refused, or its identity changed: the card offers Sign in again or
    // Clear the saved identity; nothing retries by itself (Remote Works Like Local REQ-030).
    const signIn = signInNeededOf(err)
    this.emitStatus(id, 'unreachable', message, ref, { ...(noAnswer ? { asleep: true } : {}), ...(signIn ? { signIn } : {}) })
  }

  /** A connect that couldn't even be attempted (the saved connection can't be
   *  used): the same rules as a failure to reach the server. */
  reportConnectFailure(id: RuntimeId, err: unknown): void {
    this.failUnreachable(id, err)
  }

  /** Subscribe to runtime `connected` events (live RemoteRuntime). Fires for
   *  LOCAL's real connect and every remote/WSL connect. Returns an unsubscribe. */
  onConnected(cb: (id: RuntimeId, runtime: Runtime) => void): () => void {
    this.connectedListeners.add(cb)
    return () => { this.connectedListeners.delete(cb) }
  }

  private emitConnected(id: RuntimeId, runtime: Runtime): void {
    for (const cb of this.connectedListeners) {
      try { cb(id, runtime) } catch { /* a subscriber must not break connect */ }
    }
  }

  /** Subscribe to runtime `disconnected` events (a live transport drop removed
   *  the runtime). Fires exactly once per drop, for LOCAL and remote alike.
   *  Returns an unsubscribe. */
  onDisconnected(cb: (id: RuntimeId) => void): () => void {
    this.disconnectedListeners.add(cb)
    return () => { this.disconnectedListeners.delete(cb) }
  }

  private emitDisconnected(id: RuntimeId): void {
    for (const cb of this.disconnectedListeners) {
      // A subscriber must never throw into the channel close handler (that runs
      // synchronously from the transport). Isolate + log each failure.
      try { cb(id) } catch (err) {
        log.warn('[runtime] onDisconnected subscriber for %s failed: %O', id, err)
      }
    }
  }

  /** `messageRef` is set when `message` is a first-party one: the window shows
   *  the ref, `message` stays its English for logs. */
  private emitStatus(
    id: RuntimeId,
    state: RuntimePhase,
    message?: string,
    messageRef?: MessageRef,
    extra: Pick<RuntimeStatusEvent, 'droppedAt' | 'nextAttemptAt' | 'attempting' | 'incompatible' | 'updateNeeded' | 'quit' | 'asleep' | 'signIn'> = {},
  ): void {
    const server = this.serverInfo.get(id)
    // A clear Local Network block rides every can't-reach status of its runtime,
    // the countdown's included, so the card keeps saying it (REQ-008 AC7).
    const block = state === 'unreachable' ? this.blocked.get(id) : undefined
    const event: RuntimeStatusEvent = {
      runtimeId: id,
      phase: state,
      ...(message != null ? { message } : {}),
      ...(messageRef ? { messageRef } : {}),
      seq: ++this.statusSeq,
      ...extra,
      ...(block ? { networkBlock: block } : {}),
      ...(server ? { server } : {}),
    }
    if (id === LOCAL_RUNTIME_ID) this.lastLocalStatus = { phase: state, ...(message != null ? { message } : {}) }
    else if (this.closed.has(id)) return // its workspace closed: nothing shows it
    else this.lastStatus.set(id, event)
    try { this.statusListener?.(id, state, message, messageRef, event) } catch { /* listener must not break connect */ }
    // Looking for a server quit there lasts only while its card shows.
    if (state !== 'notRunning' && id !== LOCAL_RUNTIME_ID) this.look.stop(id)
  }

  /** Journal a runtime failure once per workspace on that runtime (REQ-030 AC1), or once
   *  without a workspace when none is open on it. The runtime id is never a workspace id. */
  private journalRuntimeFailure(id: RuntimeId, event: (ws: string | undefined) => JournalInput): void {
    if (!optimizationCaptureActive()) return
    void workspacesOnRuntime(id).then(workspaces => {
      for (const ws of workspaces.length ? workspaces : [undefined]) recordJournalEvent(event(ws))
    }).catch(() => { /* capture never changes how a runtime failure is handled */ })
  }

  /** Emit a phase whose message is a caught failure. */
  private emitFailure(id: RuntimeId, state: RuntimePhase, error: unknown): void {
    const { message, ref } = describeError(error)
    this.emitStatus(id, state, message, ref)
  }

  /** The card a set-up decision that isn't "use" stands for (REQ-008 to REQ-010). */
  private emitUnavailable(id: RuntimeId, decision: Exclude<SetupDecision, { kind: 'use' }>): void {
    if (decision.kind === 'incompatible') {
      const ref: MessageRef = { key: 'workspace:runtime.errors.incompatible' }
      this.emitStatus(id, 'incompatible', englishText(ref), ref, { incompatible: decision.info })
    } else if (decision.kind === 'updateNeeded') {
      const ref: MessageRef = { key: 'workspace:runtime.errors.updateNeeded' }
      this.emitStatus(id, 'updateNeeded', englishText(ref), ref, { updateNeeded: decision.info })
    } else {
      const ref: MessageRef = { key: 'workspace:runtime.errors.daemonNotInstalled' }
      this.emitStatus(id, 'missing', englishText(ref), ref)
    }
  }

  /** Last status emitted for the LOCAL runtime. Seeds the renderer's startup
   *  loading blocker, since the local connect can finish (or fail) before a
   *  window subscribes to the RUNTIME_STATUS broadcast. */
  localStatus(): { phase: RuntimePhase; message?: string } {
    return this.lastLocalStatus
  }

  /** Resolve a runtime by id. Throws if it isn't registered/connected. */
  resolve(id: RuntimeId): Runtime {
    const runtime = this.runtimes.get(id)
    if (!runtime) {
      throw runtimeNotRegistered(id)
    }
    return runtime
  }

  has(id: RuntimeId): boolean {
    return this.runtimes.has(id)
  }

  /** True only when a runtime is FULLY connected (a live RemoteRuntime), not
   *  while a connect is still in flight (a DeferredRuntime is registered but the
   *  daemon isn't online yet). Backed by the connections map, which doConnect
   *  populates only at the final `connected` step. */
  isConnected(id: RuntimeId): boolean {
    return this.connections.has(id)
  }

  /** The first message of a connected back end, or null while it isn't
   *  connected. The join channel passes it on to joined screens (Always-On
   *  Server §7.2), so they see the real back end's release and contract. */
  backEndHello(id: RuntimeId): HelloFrame | null {
    return this.connections.get(id)?.client.hello ?? null
  }

  journalConnection(id: RuntimeId) {
    const connection = this.connections.get(id)
    const hello = connection?.client.hello
    if (!connection || !hello) return
    const server = this.serverInfo.get(id)
    return {
      hello,
      joinedServer: server?.joined ? server.serverId : undefined,
      clockOffset: connection.journalOffset ??= runtimeClockOffset(connection.client, hello.features),
      current: () => this.connections.get(id) === connection,
    }
  }

  /** The node and program a connected local back end runs from, or null (not
   *  connected, or not a local child). The join channel's bridge launcher runs
   *  the same pair (Always-On Server §7.2 "Bridge"). */
  async localProgram(id: RuntimeId = LOCAL_RUNTIME_ID): Promise<{ node: string; program: string } | null> {
    const transport = this.connections.get(id)?.transport
    return transport instanceof LocalSubprocessTransport ? transport.programPaths() : null
  }

  /** Register (or replace) a runtime. The local runtime cannot be replaced. */
  register(runtime: Runtime): void {
    if (runtime.id === LOCAL_RUNTIME_ID) {
      throw new MessageError({ key: 'workspace:runtime.errors.localNotReplaceable' })
    }
    this.runtimes.set(runtime.id, runtime)
  }

  /** Remove a registered runtime (no-op for the local runtime). */
  unregister(id: RuntimeId): void {
    if (id === LOCAL_RUNTIME_ID) return
    this.runtimes.delete(id)
  }

  /**
   * TEST SEAM: register a stand-in LOCAL runtime synchronously, without a
   * transport. In production the LOCAL workspace is provisioned by
   * `ensureLocalRuntime` (a daemon subprocess over a transport); unit tests
   * that exercise the fs/git IPC handlers directly use this to register an
   * in-process runtime so `resolve(LOCAL_RUNTIME_ID)` works. Not used by the
   * app at runtime.
   */
  registerLocalForTest(runtime: Runtime): void {
    this.runtimes.set(LOCAL_RUNTIME_ID, runtime)
  }

  /**
   * Establish (or reuse) a connection to a remote/WSL runtime over `transport`.
   * Concurrent calls for the same id share one in-flight connect.
   *
   * `opts.install` controls what happens when the host is reachable but the
   * daemon isn't installed: a plain probe (install=false — reconnect / restore /
   * retry) STOPS at the `missing` phase; only an explicit install (install=true)
   * runs bootstrap. `opts.force` wipes any existing install first (clean
   * reinstall). The phase is driven entirely from here, step by step.
   */
  connect(
    id: RuntimeId,
    transport: RuntimeTransport,
    opts: { install?: boolean; force?: boolean; helloTimeoutMs?: number } = {},
  ): Promise<Runtime> {
    // Dedupe an in-flight connect FIRST, so concurrent callers share one attempt
    // AND the DeferredRuntime this connect registers below can't short-circuit
    // its own in-flight connect via the existing-entry check.
    // A connect asked for now (the workspace is open again) may connect.
    this.closed.delete(id)
    const inFlight = this.connecting.get(id)
    if (inFlight) return inFlight
    // A DeferredRuntime is only ever registered for the duration of an in-flight
    // connect (deduped above), so any entry that ISN'T a deferred is a live
    // connection — reused as-is (reconnect / restore / retry).
    const existing = this.runtimes.get(id)
    if (existing && !(existing instanceof DeferredRuntime)) return Promise.resolve(existing)

    // Register a DeferredRuntime SYNCHRONOUSLY so resolve(id) works (and the
    // window can paint) the instant connect() is called — identically for LOCAL
    // and remote. Early ops queue behind `ready`, which settles with the connect
    // outcome below. The returned promise still resolves to the REAL runtime
    // (or rejects), so awaiting callers get connect-completion semantics.
    let resolveReady!: (c: Runtime) => void
    let rejectReady!: (err: unknown) => void
    const ready = new Promise<Runtime>((res, rej) => { resolveReady = res; rejectReady = rej })
    // A bare `ready` must not emit an unhandled-rejection warning when no op was
    // queued before a failed connect (queued ops see the rejection themselves).
    ready.catch(() => {})
    this.runtimes.set(id, new DeferredRuntime(id, ready))

    const promise = this.doConnect(id, transport, opts)
      .then((real) => {
        // doConnect already replaced the deferred with the real runtime.
        resolveReady(real)
        return real
      })
      .catch((err) => {
        // doConnect failed before registering the real runtime, so the deferred
        // is still the registered entry. Drop it (guarding identity against a
        // concurrent replace) so resolve(id) fails clearly and a later connect
        // isn't short-circuited by a stale deferred.
        const cur = this.runtimes.get(id)
        if (cur instanceof DeferredRuntime) this.runtimes.delete(id)
        rejectReady(err)
        throw err
      })
      .finally(() => {
        this.connecting.delete(id)
      })
    this.connecting.set(id, promise)
    return promise
  }

  /** Raised when a probe (install=false) finds the host reachable but the daemon
   *  not installed. Carries the `missing` phase; the IPC layer treats it as a
   *  non-error outcome (the user installs explicitly). */
  static readonly NotInstalled = class extends Error {
    readonly ref: MessageRef = { key: 'workspace:runtime.errors.notInstalled' }
    /** A stop-class outcome: no automatic retry (remoteReconnect.retryClass). */
    readonly code = 'runtime-server-program-unavailable'
    constructor() { super(englishText({ key: 'workspace:runtime.errors.notInstalled' })) }
  }

  /** launch → attach reader → await hello. Caller checks versions. Captures
   *  daemon stderr and a pre-handshake exit so failures carry a real reason
   *  (not just a 10s timeout). The install-state probe and bootstrap run
   *  separately in doConnect so each step maps to its own phase. */
  private async launchAndHandshake(
    transport: RuntimeTransport,
    helloTimeoutMs?: number,
    id?: RuntimeId,
  ): Promise<{ channel: RuntimeChannel; client: RuntimeRpcClient; hello: Awaited<RuntimeRpcClient['ready']> }> {
    const channel = await transport.launch()
    const client: RuntimeRpcClient = new RuntimeRpcClient((line) => channel.write(line), { helloTimeoutMs, onAnswer: (...answer) => {
      // Requests per method and file reads and writes per kind of file, for storms (REQ-073).
      countRuntimeAnswer(workCounts, ...answer)
      const line = fileCallLine(...answer)
      if (line) log.info(line)
    }, onFailure: (method, error) => {
      // An agent's line write records its own failure with its workspace (RemoteRuntime).
      if (id === undefined || method === Methods.agentWriteLine || !isRuntimeDaemonFailure(error)) return
      this.journalRuntimeFailure(id, ws => runtimeFailureEvent(ws, method, error, client.hello?.runtimeVersion))
    } })
    channel.onData((chunk) => client.handleChunk(chunk))

    let stderr = ''
    channel.onStderr?.((chunk) => {
      stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf-8')
      if (stderr.length > 8192) stderr = stderr.slice(-8192)
    })
    // If the daemon dies before the handshake (node missing, node-pty missing,
    // crash), reject immediately instead of waiting out the hello timeout.
    channel.onClose(({ code }) => client.dispose(() => new MessageError(
      { key: 'workspace:runtime.errors.processExited', params: { code: code ?? 'unknown' } },
      'runtime-process-exited',
    )))

    try {
      const hello = await client.ready
      return { channel, client, hello }
    } catch (err) {
      // The two ways the handshake fails each have a whole message with the
      // daemon's own output attached; anything else is passed on as it is.
      const output = stderr.trim().slice(-600)
      const ref = refOf(err)
      if (!output) throw err
      if (ref?.key === 'workspace:runtime.errors.handshakeTimedOut') {
        throw new MessageError({ key: 'workspace:runtime.errors.handshakeTimedOutWithOutput', params: { detail: output } }, 'runtime-handshake-timeout', err)
      }
      if (ref?.key === 'workspace:runtime.errors.processExited') {
        throw new MessageError(
          { key: 'workspace:runtime.errors.processExitedWithOutput', params: { ...ref.params, detail: output } },
          'runtime-process-exited',
          err,
        )
      }
      const base = err instanceof Error ? err.message : String(err)
      throw new Error(englishT('main:runtimeManager.daemonOutput', { detail: String(base), output: String(output) }), { cause: err })
    }
  }

  /**
   * The probe pipeline. Each step maps a failure to a canonical phase, so the
   * renderer never has to guess which state we're in — the first failing step
   * IS the state:
   *   1. reach the server + look at its copies → fail = can't reach, or
   *      `reconnecting` when this runtime keeps trying (REQ-006)
   *   2. no compatible copy → `missing` / `incompatible` / `updateNeeded`
   *      (probe), or Set up when asked (REQ-008 to REQ-010)
   *   3. launch + handshake → fail as step 1
   *   4. contract version in the supported range (REQ-020; releases don't
   *      decide) → else `incompatible` / `updateNeeded`
   *   5. all pass → `connected`
   */
  private async doConnect(
    id: RuntimeId,
    transport: RuntimeTransport,
    { install = false, force = false, helloTimeoutMs }: { install?: boolean; force?: boolean; helloTimeoutMs?: number },
  ): Promise<Runtime> {
    // While the schedule runs, an attempt stays "reconnecting" (attempting);
    // "connecting" is the card of a first connect only, of a workspace never
    // connected in this session (REQ-004). Retry, Edit, Set up and Remove's probe
    // of one connected before keep its card until the outcome.
    const reconnecting = this.reconnect.isActive(id) || this.look.isActive(id)
    const firstConnect = !this.everConnected.has(id)
    if (!reconnecting && firstConnect) this.emitStatus(id, 'connecting')

    // Step 1: reach the server and look at its copies. A transport without a
    // look (local subprocess / in-proc fakes) falls back to isInstalled, and one
    // without that is treated as always-installed.
    let probe: ServerProgramProbe | null = null
    let installed = true
    try {
      if (transport.findServerProgram) probe = await transport.findServerProgram()
      else if (transport.isInstalled) installed = await transport.isInstalled(RUNTIME_VERSION)
    } catch (err) {
      await transport.dispose().catch(() => {})
      this.failUnreachable(id, err)
      throw err
    }
    if (probe) this.serverInfo.set(id, probe.server)
    const decision: SetupDecision = probe?.decision ?? (installed ? { kind: 'use', dir: '', release: RUNTIME_VERSION, copy: 'setUp' } : { kind: 'missing' })

    // Step 2: copy only when explicitly asked, and only when this computer can.
    if (force || decision.kind !== 'use') {
      if (!install || decision.kind === 'updateNeeded') {
        await transport.dispose().catch(() => {})
        this.reconnect.stop(id)
        this.emitUnavailable(id, decision.kind === 'use' ? { kind: 'missing' } : decision)
        throw new RuntimeManager.NotInstalled()
      }
      this.reconnect.stop(id)
      this.emitStatus(id, 'installing')
      try {
        await transport.bootstrap(RUNTIME_VERSION, force)
      } catch (err) {
        await transport.dispose().catch(() => {})
        if (noSourceForSetup(err)) {
          // Nothing this computer could copy (REQ-009 failure mode → REQ-010).
          // The probe's own decision says which side is behind; with no
          // CoOperate there, the card has no release to name (REQ-010 c3).
          const serverNewer = decision.kind === 'incompatible' && decision.info.newer === 'server'
          const serverRelease = decision.kind === 'incompatible' ? decision.info.serverRelease : undefined
          this.emitUnavailable(id, { kind: 'updateNeeded', info: { side: serverNewer ? 'computer' : 'server', ...(serverRelease ? { serverRelease } : {}), localRelease: RUNTIME_VERSION } })
        } else {
          this.journalRuntimeFailure(id, ws => runtimeConnectFailureEvent(ws, err))
          this.emitFailure(id, 'missing', err)
        }
        throw err
      }
      const known = this.serverInfo.get(id)
      if (known) this.serverInfo.set(id, { ...known, setUpCopy: true })
      // installing → back to connecting for launch (a first connect only;
      // otherwise "Setting up" stays until it connects).
      if (firstConnect) this.emitStatus(id, 'connecting')
    }

    // Step 3: launch + handshake.
    let attempt: Awaited<ReturnType<RuntimeManager['launchAndHandshake']>>
    try {
      attempt = await this.launchAndHandshake(transport, helloTimeoutMs, id)
    } catch (err) {
      await transport.dispose().catch(() => {})
      this.failUnreachable(id, err)
      throw err
    }

    // A joined server (Always-On Server): what the join told of it.
    const joinedServer = transport.serverInfo?.()
    if (joinedServer) this.serverInfo.set(id, joinedServer)

    // Step 4: the contract decides, never the releases (REQ-020 AC2). A copy whose
    // manifest claimed a compatible contract but whose program says otherwise
    // ends in a stop card, never a broken connection (AC3).
    const fit = helloContractFit(attempt.hello)
    if (fit !== 'compatible' && id !== LOCAL_RUNTIME_ID) {
      attempt.client.dispose()
      attempt.channel.kill()
      await transport.dispose().catch(() => {})
      this.reconnect.stop(id)
      const serverRelease = attempt.hello.runtimeVersion
      const canSupply = this.serverInfo.get(id)?.canSupply ?? true
      const serverNewer = fit === 'newer'
      this.emitUnavailable(id, canSupply
        ? { kind: 'incompatible', info: { serverRelease, localRelease: RUNTIME_VERSION, newer: serverNewer ? 'server' : 'computer' } }
        : { kind: 'updateNeeded', info: { side: serverNewer ? 'computer' : 'server', serverRelease, localRelease: RUNTIME_VERSION, ...(joinedServer ? { joined: true } : {}) } })
      throw new RuntimeManager.NotInstalled()
    }
    if (fit !== 'compatible') {
      // LOCAL always runs this app's own program; a mismatch there is a broken bundle.
      attempt.client.dispose()
      attempt.channel.kill()
      await transport.dispose().catch(() => {})
      const mismatch = new MessageError({
        key: 'workspace:runtime.errors.protocolMismatch',
        params: { daemon: attempt.hello.protocolVersion, client: RUNTIME_VERSION },
      }, 'runtime-protocol-mismatch')
      this.journalRuntimeFailure(id, ws => runtimeConnectFailureEvent(ws, mismatch))
      this.emitFailure(id, 'missing', mismatch)
      throw mismatch
    }

    // Step 5: connected — unless its workspace closed meanwhile (REQ-005 AC7).
    if (this.closed.has(id)) {
      attempt.client.dispose()
      attempt.channel.kill()
      await transport.dispose().catch(() => {})
      throw runtimeDisposed()
    }
    const { channel, client, hello } = attempt
    const runtime = new RemoteRuntime(id, client)
    const conn: Connection = { transport, channel, client, runtime }
    channel.onClose(({ code }) => {
      client.dispose(connectionClosed)
      // A *live* drop is the interesting one; an intentional teardown already
      // logged its own reason. Always record the close (with exit/disconnect
      // code) so a reconnect loop is visible in main.log — previously only
      // `connected` was logged, so a flapping connection looked healthy. The
      // `live=` flag tells a reader whether this was the active transport.
      log.info('[runtime] disconnected %s (%s) code=%s live=%s', id, transport.kind, code ?? 'unknown', this.connections.get(id) === conn)
      // Only report a *drop* if this is still the live connection. An
      // intentional teardown (disposeConnection during reinstall/remove)
      // removes it first and drives the phase itself — a late close event from
      // the killed channel must not clobber that.
      if (this.connections.get(id) !== conn) return
      this.connections.delete(id)
      this.runtimes.delete(id)
      const closedMessage = connectionClosed().message
      this.journalRuntimeFailure(id, ws => runtimeDropEvent(ws, closedMessage, code ?? null, hello.runtimeVersion))
      // Notify subscribers the runtime is gone (both LOCAL and remote reach
      // here). Fires exactly once per live drop — the intentional-teardown case
      // returned above (disposeConnection removed the connection first). Lets the
      // extension layer release the stranded server sessions / reverse endpoints
      // that were bound to this now-dead runtime handle.
      this.emitDisconnected(id)
      // The far end said why it ended (a joined server's switch turned off,
      // Always-On Server REQ-029 AC6): its card at once, no reconnect.
      const reason = transport.closeError?.() ?? null
      if (reason && id !== LOCAL_RUNTIME_ID) {
        this.failUnreachable(id, reason, false)
        return
      }
      // A LOCAL crash leaves the whole workspace dead until it relaunches.
      if (id === LOCAL_RUNTIME_ID) {
        this.scheduleLocalReconnect()
        return
      }
      // A remote drop comes back on its own (REQ-005): reconnecting, 2 s first.
      if (this.autoRetryEligible(id)) this.reconnect.start(id)
      else this.emitStatus(id, 'disconnected')
    })
    this.replayFileGrants(runtime)
    this.runtimes.set(id, runtime)
    this.connections.set(id, conn)
    log.info('[runtime] connected %s (%s) node=%s', id, transport.kind, hello.node.version)
    if (id !== LOCAL_RUNTIME_ID) {
      this.everConnected.add(id)
      this.formFirst.delete(id)
      this.asleep.delete(id)
      this.blocked.delete(id)
      const known = this.serverInfo.get(id)
      // A joined server's release is the server app's own, from the join
      // (Always-On Server REQ-005 AC1), not its back end's.
      if (known && !known.joined) this.serverInfo.set(id, { ...known, serverRelease: hello.runtimeVersion })
    }
    // A success ends any schedule (its next drop starts a fresh one).
    this.reconnect.stop(id)
    this.emitStatus(id, 'connected')
    this.emitConnected(id, runtime)
    return runtime
  }

  /** Ids of currently-connected remote/WSL runtimes. */
  connectedIds(): RuntimeId[] {
    return [...this.connections.keys()]
  }

  /** Each connected runtime with what its program offers, for the journal's process samples. */
  usageClients(): Array<{ id: RuntimeId; features?: string[]; call: RuntimeRpcClient['call'] }> {
    return [...this.connections].map(([id, conn]) => ({ id, features: conn.client.hello?.features, call: conn.client.call.bind(conn.client) }))
  }

  /** Ids of every registered runtime (LOCAL deferred/real + any remote/WSL).
   *  Used to fan window-close grant clears out to every host. */
  registeredIds(): RuntimeId[] {
    return [...this.runtimes.keys()]
  }

  /** Re-assert the `connected` phase for an already-registered runtime. Used
   *  by the ensure short-circuit so a renderer that missed the original
   *  broadcast (e.g. a window opened after the connect) still learns it's live —
   *  keeps the phase main-driven instead of having the client assume it. */
  reportConnected(id: RuntimeId): void {
    if (this.runtimes.has(id)) this.emitStatus(id, 'connected')
  }

  /** Emit a phase for an id that has no in-flight connect — used by the IPC layer
   *  when a connect can't even be ATTEMPTED (e.g. the SSH key file is missing or
   *  an unsupported format), so the renderer shows the real reason instead of a
   *  bare "failed to connect". doConnect owns the phase once a connect starts. */
  report(id: RuntimeId, phase: RuntimePhase, message?: string, messageRef?: MessageRef): void {
    this.emitStatus(id, phase, message, messageRef)
  }

  /** E2E only: drop a live connection the way a network loss or a stopped
   *  server program would (the close handler sees a live drop). */
  dropForTest(id: RuntimeId): boolean {
    const conn = this.connections.get(id)
    if (!conn) return false
    try { conn.channel.kill() } catch { /* already gone */ }
    return true
  }

  /**
   * Remove {{appName}} from a server (REQ-007): delete the copies connecting
   * computers made, over `transport`, FIRST — when the server can't be reached
   * nothing is changed (AC7). Then every runtime in `ids` (the open workspaces on
   * that server) disconnects and is probed once, with no automatic retry, so
   * each shows the card its state calls for (AC5).
   */
  async removeFromServer(
    ids: RuntimeId[],
    transport: RuntimeTransport,
    probeTransport: (id: RuntimeId) => Promise<RuntimeTransport | null>,
  ): Promise<RuntimeServerActionResult> {
    try {
      if (transport.uninstall) await transport.uninstall()
    } catch (err) {
      // Reached, but the removal stopped part-way: not "Nothing was removed".
      const reason = (err as { code?: unknown } | null)?.code === REMOVE_FAILED_CODE ? 'failed' : 'unreachable'
      const { message, ref } = describeError(err)
      return { ok: false, reason, error: message, ...(ref ? { errorRef: ref } : {}) }
    } finally {
      await transport.dispose().catch(() => {})
    }
    for (const id of ids) {
      this.reconnect.stop(id)
      await this.disposeConnection(id)
      const known = this.serverInfo.get(id)
      if (known) this.serverInfo.set(id, { ...known, setUpCopy: false })
    }
    await Promise.all(ids.map(async (id) => {
      this.noAutoRetry.add(id)
      try {
        const next = await probeTransport(id)
        if (next) await this.connect(id, next).catch(() => { /* its card is the outcome */ })
      } catch (err) {
        this.emitFailure(id, 'unreachable', err)
      } finally {
        this.noAutoRetry.delete(id)
      }
    }))
    return { ok: true, runtimeIds: ids }
  }

  /**
   * Update {{appName}} on a server (REQ-021 AC2): copy this computer's server
   * program there (Set up of the first runtime) and connect every workspace on
   * that server again. A server that can't be reached changes nothing; a failure
   * part-way leaves the set-up card, as an interrupted Set up.
   */
  async updateServer(ids: RuntimeId[], makeTransport: (id: RuntimeId) => Promise<RuntimeTransport | null>): Promise<RuntimeServerActionResult> {
    const [first, ...rest] = ids
    if (!first) return { ok: true, runtimeIds: [] }
    const transport = await makeTransport(first)
    if (!transport) return { ok: true, runtimeIds: [] }
    try {
      // Reach it before touching anything.
      if (transport.findServerProgram) await transport.findServerProgram()
      else if (transport.isInstalled) await transport.isInstalled(RUNTIME_VERSION)
    } catch (err) {
      await transport.dispose().catch(() => {})
      const { message, ref } = describeError(err)
      return { ok: false, reason: 'unreachable', error: message, ...(ref ? { errorRef: ref } : {}) }
    }
    for (const id of ids) {
      this.reconnect.stop(id)
      await this.disposeConnection(id)
    }
    for (const id of rest) this.emitStatus(id, 'installing')
    try {
      await this.connect(first, transport, { install: true, force: true })
    } catch (err) {
      for (const id of rest) this.emitFailure(id, 'missing', err)
      const { message, ref } = describeError(err)
      return { ok: false, reason: 'failed', error: message, ...(ref ? { errorRef: ref } : {}) }
    }
    await Promise.all(rest.map(async (id) => {
      const next = await makeTransport(id).catch(() => null)
      if (next) await this.connect(id, next).catch(() => { /* its card is the outcome */ })
    }))
    return { ok: true, runtimeIds: ids }
  }

  /** Tear down a remote connection and unregister it. */
  async disposeConnection(id: RuntimeId): Promise<void> {
    const conn = this.connections.get(id)
    if (!conn) return
    this.connections.delete(id)
    this.runtimes.delete(id)
    conn.client.dispose(runtimeDisposed)
    try { conn.channel.kill() } catch { /* ignore */ }
    await conn.transport.dispose().catch(() => {})
  }

  /** Tear down every connection (app quit). Cancels any pending LOCAL reconnect
   *  so a quit during a crash backoff doesn't relaunch the daemon. */
  async disposeAll(): Promise<void> {
    this.reconnect.stopAll()
    if (this.localReconnectTimer) {
      clearTimeout(this.localReconnectTimer)
      this.localReconnectTimer = null
    }
    await Promise.all([...this.connections.keys()].map((id) => this.disposeConnection(id)))
    // Quitting: no shared SSH connection stays signed in after (GAP-008).
    await endIdleSharedConnections()
  }
}

/** The open workspaces whose folder is on this runtime. Loaded when first needed: the
 *  workspace manager depends on this module. */
async function workspacesOnRuntime(id: RuntimeId): Promise<string[]> {
  const { listWorkspaces } = await import('../workspaceManager')
  return listWorkspaces().filter(workspace => parseLocator(workspace.rootPath).runtimeId === id).map(workspace => workspace.id)
}

/** Stopped states a reload or a switch shows as they are, without a new probe
 *  (REQ-002 AC3). Reconnecting keeps its schedule; Retry and the dot still probe. */
/** How often a joined screen looks for a server app quit there (Matt, 2026-12-12). */
export const SERVER_LOOK_MS = 10_000

/** A look's state as a status's countdown fields. */
function lookFields(state: ReconnectState | null): Pick<RuntimeStatusEvent, 'nextAttemptAt' | 'attempting'> {
  if (!state) return {}
  return { attempting: state.attempting, ...(state.nextAttemptAt !== undefined ? { nextAttemptAt: state.nextAttemptAt } : {}) }
}

const HELD_PHASES: ReadonlySet<RuntimePhase> = new Set(['missing', 'incompatible', 'updateNeeded', 'unreachable', 'reconnecting', 'notRunning', 'cantStart', 'notInstalled', 'folderLocked', 'servingOff', 'noXvfb'])

/** Set up failed because this computer had nothing to copy (REQ-010). */
function noSourceForSetup(err: unknown): boolean {
  const key = refOf(err)?.key
  return key === 'workspace:runtime.errors.install.noRelease'
    || key === 'workspace:runtime.errors.install.tarballMissing'
    || key === 'workspace:runtime.errors.install.releaseUnreachable'
}

/** Process-wide singleton used by the IPC handlers. */
export const runtimes = new RuntimeManager()

/**
 * Forward a persistent per-window file grant to the runtime that OWNS the
 * granted path. The main process keeps its own grant maps (for its own path
 * checks), but the owning runtime (the LOCAL daemon, or a remote/WSL one) runs
 * its own authoritative check against its OWN grant map, so a Save-As / restored
 * grant must be mirrored there too. Decodes the locator's host-absolute path and
 * forwards only when the runtime is registered. Best-effort: a rejected RPC
 * never breaks the dialog / restore flow. Mirrors workspaceManager.forwardAllowedRoot.
 */
/**
 * Decode a cwd/path-bearing locator and resolve its target runtime in one hop.
 * Shared by the fs/git IPC routers (filesystem.ts's `fileRuntimeFor`, git.ts's
 * `vcsFor`), which both did the identical parse+resolve before building their
 * host-specific view (`.vcs` vs the whole runtime) on top. Returns the resolved
 * runtime plus the decoded path and the runtime id (needed to re-encode any
 * path handed back to the renderer).
 */
export function resolveLocator(locator: string): { runtime: Runtime; path: string; runtimeId: string } {
  const { runtimeId, path } = parseLocator(locator)
  return { runtime: runtimes.resolve(runtimeId), path, runtimeId }
}

export function forwardFileGrant(rawPath: string, ownerWindowId: number): void {
  void runtimes.forwardFileGrant(rawPath, ownerWindowId)
}

/** forwardFileGrant, for a caller about to read the file: resolves once the
 *  runtime holds the grant, since the runtime handles requests concurrently and
 *  a read sent at once could be checked before the grant lands. */
export function forwardFileGrantSettled(rawPath: string, ownerWindowId: number): Promise<void> {
  return runtimes.forwardFileGrant(rawPath, ownerWindowId)
}

/** Forward a one-shot scoped write allowance to the owning runtime. See
 *  forwardFileGrant for the rationale; same best-effort, decode-first contract. */
export function forwardScopedWriteAllowance(rawPath: string, ownerWindowId: number): void {
  const { runtimeId, path } = parseLocator(rawPath)
  if (!path || !runtimes.has(runtimeId)) return
  runtimes.resolve(runtimeId).registerScopedWriteAllowance(path, ownerWindowId).catch(() => { /* best-effort */ })
}

/**
 * On window close, drop that window's per-window grants on EVERY registered
 * runtime — additions are forwarded per-runtime (by the path's owner), but a
 * close has only a window id, no locator, so we can't know which runtimes
 * accumulated grants for it. Forwarding to all is cheap and keeps the daemons
 * from leaking stale per-window grants. Best-effort: a rejected RPC never breaks
 * window teardown. Mirrors pathValidation.clearFileGrantsForWindow.
 */
export function forwardClearFileGrantsForWindow(windowId: number): void {
  runtimes.clearFileGrants(windowId)
}

/** Forward a per-window scoped-write-allowance clear to all runtimes. See
 *  forwardClearFileGrantsForWindow for the rationale. Mirrors
 *  pathValidation.clearScopedWriteAllowancesForWindow. */
export function forwardClearScopedWriteAllowancesForWindow(windowId: number): void {
  forwardToAll((c) => c.clearScopedWriteAllowancesForWindow(windowId))
}

/** Run a best-effort RPC against every registered runtime. A single
 *  runtime's rejection is swallowed per-call so it never aborts the others. */
function forwardToAll(fn: (runtime: Runtime) => Promise<unknown>): void {
  for (const id of runtimes.registeredIds()) {
    fn(runtimes.resolve(id)).catch(() => { /* best-effort */ })
  }
}
