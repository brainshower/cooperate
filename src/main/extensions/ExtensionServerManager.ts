import { englishT, englishText, type MessageRef } from '../../shared/i18n'
// =============================================================================
// ExtensionServerManager — one long-lived server child per (extension,
// workspace), run THROUGH the runtime (3A). Modeled structurally on
// CodingManager: a keyed Map of sessions, a per-key lock to serialize lifecycle
// transitions, runtime resolution from the workspace locator, and
// disposeForWebContents to tie server lifetime to the owning windows.
//
// A server-backed extension (manifest.server present) ships its own HTTP server.
// We spawn it on whichever host owns the workspace files (local OR remote — the
// daemon allocates a free loopback port THERE and injects it), probe its ready
// path, and only then consider it READY. The proxy reverse-proxies to it over a
// tunnel Duplex (see serverTunnel.ts + proxyServer.ts).
//
// Lifecycle state machine (serialized via withLock(key)):
//   IDLE → SPAWNING → READY ⇄ GRACE → STOPPING → IDLE
//                     READY → CRASHED → (auto-restart) → READY | ERROR
//                     SPAWNING → ERROR (start rejected / early exit)
// A panel "joins" to ensure the server is up and "leaves" on unmount; when the
// last panel leaves we start a grace timer and stop the server on expiry. A
// rejoin within grace cancels the timer (cheap reuse on a quick reopen).
// =============================================================================

import { type WebContents } from 'electron'
import log from '../logger'
import type { Runtime, ServerHandle, ServerStartOptions } from '../runtime/types'
import { extensionManager } from './ExtensionManager'
import { DEFAULT_PORT_ENV, DEFAULT_READY_PATH } from '../../shared/extensions'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { KeyedLock } from '../keyedLock'
import { extensionLogs } from './extensionLogs'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { CateApiEndpointManager, cateApiEndpointManager, resolveWorkspaceRuntime } from './extensionHostEndpointManager'
import { workspaceJoinedToServerApp } from '../serve/joinedWorkspace'
import { EXTENSION_PANEL_RELOAD } from '../../shared/ipc-channels'
import type { ExtensionPanelReloadRequest } from '../../shared/extensionData'

type ServerState = 'IDLE' | 'SPAWNING' | 'READY' | 'GRACE' | 'STOPPING' | 'CRASHED' | 'ERROR'

const GRACE_MS = 30_000

/** How long a program outlives its last panel: 30 s, or, for tests only,
 *  `CATE_E2E_EXTENSION_GRACE_MS` (a positive whole number of ms) in a test run (`CATE_E2E=1`, or
 *  under vitest), so an E2E case sees the stop without waiting 30 s (Always-On Server Test Plan
 *  §4.11). Read when the last panel leaves. */
export function extensionGraceMs(): number {
  const testRun = process.env.CATE_E2E === '1' || process.env.VITEST === 'true'
  const value = testRun ? process.env.CATE_E2E_EXTENSION_GRACE_MS : undefined
  return value && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : GRACE_MS
}
const READY_TIMEOUT_MS = 15_000
/** Crash-restart budget: at most this many auto-restarts within the window. */
const MAX_RESTARTS = 2
const RESTART_WINDOW_MS = 60_000
/** Cap the captured stdout/stderr we keep for the error UI (~8KB). */
const OUTPUT_RING_MAX = 8 * 1024

/** A joined screen holding a panel of a program run here (Always-On Server REQ-030 AC5):
 *  released with the screen (`disposeForScreen`), never by a window closing. */
export interface ScreenOwner {
  screenId: string
}

/** Who holds a panel: a window of this app, or a joined screen. */
export type PanelOwner = WebContents | ScreenOwner

function isScreenOwner(owner: PanelOwner): owner is ScreenOwner {
  return typeof (owner as ScreenOwner).screenId === 'string'
}

/** One panel holding a program. A window's hold is its own: keyed by the window and the panel
 *  (`wc:<id>/<panelId>`), so one panel id shown in two windows is two holds, and a close from one
 *  window can't drop the other's (GAP-062). A joined screen's hold key is already its own
 *  (`screen:<screenId>/<panelId>`, extensionsServed.ts). */
interface PanelHold {
  /** The panel id as its owner names it. */
  panelId: string
  owner: PanelOwner
  /** The panel's current mount in that window (the renderer's mount id): the last to open. A
   *  remount whose new mount opens before the old one's close lands keeps the hold: the late
   *  close is the old mount's and changes nothing. A mount that never closes (a window's page
   *  reloaded) is replaced by the next, so it can't keep the hold. None for an owner that sends
   *  none (a screen). */
  mount?: string
  /** The send order of the open that set `mount` (the window's opens are stamped as they arrive,
   *  before any wait). An older open that reaches `joinPanel` after a newer one never takes the
   *  hold back: only the mount that holds it can let it go (GAP-070). */
  order?: number
}

/** The key of `panelId`'s hold for `owner`; with no owner, `panelId` is the key itself (a screen's). */
function holdKey(panelId: string, owner?: PanelOwner): string {
  if (!owner || isScreenOwner(owner)) return panelId
  return `wc:${owner.id}/${panelId}`
}

/** A program came back after a crash (or Reload), or the server gave up on it: every panel
 *  holding it follows (Always-On Server REQ-030 AC6, GAP-057), the server's own windows' and
 *  each joined screen's. */
export interface ProgramChange {
  extensionId: string
  workspaceId: string
  kind: 'restarted' | 'failed'
}

export interface ServerEndpoint {
  runtime: Runtime
  port: number
  token: string
}

interface ServerSession {
  extensionId: string
  workspaceId: string
  runtime: Runtime
  /** Runtime-absolute workspace path (the locator's path part). */
  cwd: string
  /** Per-server bearer token the proxy injects so the webview never holds it. */
  token: string
  handle: ServerHandle | null
  state: ServerState
  /** The panels holding the program, by hold key (`holdKey`). */
  holds: Map<string, PanelHold>
  /** Last ~8KB of combined stdout/stderr, for the error UI. */
  outputRing: string
  graceTimer: ReturnType<typeof setTimeout> | null
  /** Timestamps (ms) of recent auto-restarts, for the backoff budget. */
  restartTimes: number[]
  /** Last error message (start failure / crash), surfaced to the panel. */
  lastError: string | null
  /** The same error as a resource, where it is one: the screen shows it in its own language
   *  (a give-up, an exit, a refusal; DGAP-028). `lastError` stays its English. */
  lastErrorRef?: MessageRef | null
}

/** A Reload's answer: refused with its text as a resource (`error` is that text's English). */
export type RestartResult = { ok: boolean; error?: string; messageRef?: MessageRef }

function refused(ref: MessageRef): RestartResult {
  return { ok: false, error: englishText(ref), messageRef: ref }
}

/** The session's error as the panel's open throws it: with its resource where it has one. */
function sessionError(session: ServerSession): Error {
  if (session.lastErrorRef) return new MessageError(session.lastErrorRef, 'program-failed')
  return new Error(session.lastError ?? englishT('extensions:serverProcess.startFailed'))
}

/** The name a program's messages give it: the extension's own, else its id. */
function programName(extensionId: string): string {
  return extensionManager.getManifest(extensionId)?.name || extensionId
}

function keyFor(extensionId: string, workspaceId: string): string {
  return `${extensionId} ${workspaceId}`
}

export class ExtensionServerManager {
  private sessions = new Map<string, ServerSession>()
  private locks = new KeyedLock()
  private changeListeners = new Set<(change: ProgramChange) => void>()

  constructor(private readonly endpoints = new CateApiEndpointManager()) {}

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * The proxy's request path (a panel's page, asset or WebSocket asking its program): the
   * live program's endpoint. It holds nothing, so it starts a program only for a panel that
   * holds one (never an unheld start), leaves a grace running (a request during the 30 s
   * after the last panel left doesn't keep the program), and past the crash budget answers
   * the error until Reload restarts it (Always-On Server REQ-030 AC5, AC6; GAP-063). Throws
   * (with captured output where available) on a spawn / ready failure so the proxy can
   * render the error.
   */
  async ensureServer(extensionId: string, workspaceId: string): Promise<ServerEndpoint> {
    const key = keyFor(extensionId, workspaceId)
    return this.locks.run(key, async () => {
      const session = this.sessions.get(key)
      if (session?.state === 'ERROR') throw sessionError(session)
      if (session?.handle && (session.state === 'READY' || session.state === 'GRACE')) {
        return { runtime: session.runtime, port: session.handle.port, token: session.token }
      }
      if (!session || session.holds.size === 0) {
        throw new MessageError({ key: 'panels:extension.errors.startFailed' }, 'not-held')
      }
      return this.ensureServerLocked(extensionId, workspaceId)
    })
  }

  /** Ensure the server is READY for a panel that holds it, WITHOUT acquiring the lock — so
   *  joinPanel can register a panel and ensure the server under ONE lock acquisition (no gap
   *  for a disable→stopForExtension to interleave between the two). Always called under
   *  withLock(key). */
  private async ensureServerLocked(extensionId: string, workspaceId: string): Promise<ServerEndpoint> {
    const session = this.getOrCreateSession(extensionId, workspaceId)
    // Reuse a live server — including a straggler that lands during GRACE (the
    // 30s window after the last panel left, where the handle is still up). Without
    // this, a GRACE-window request would fall through to startServer and spawn a
    // SECOND child, overwriting handle/cateApi and orphaning the first process.
    const live = this.reuseLiveServer(session)
    if (live) return live
    await this.startServer(session)
    if (!session.handle) {
      throw session.lastError
        ? sessionError(session)
        : new MessageError({ key: 'panels:extension.errors.startFailed' }, 'start-failed')
    }
    return { runtime: session.runtime, port: session.handle.port, token: session.token }
  }

  /** If the session already holds a live server (READY, or GRACE within the 30s
   *  window), cancel any pending grace timer, transition GRACE→READY, and return
   *  the live endpoint — reusing the server instead of spawning a second one.
   *  Returns null when there is no live handle to reuse (IDLE / SPAWNING /
   *  STOPPING / CRASHED / ERROR). Shared by ensureServerLocked and joinPanel. */
  private reuseLiveServer(session: ServerSession): ServerEndpoint | null {
    if (!session.handle || (session.state !== 'READY' && session.state !== 'GRACE')) {
      return null
    }
    if (session.graceTimer) {
      clearTimeout(session.graceTimer)
      session.graceTimer = null
    }
    session.state = 'READY'
    return { runtime: session.runtime, port: session.handle.port, token: session.token }
  }

  /** Add a panel to the server's owners and ensure it's running. Cancels any
   *  in-flight grace timer (a rejoin during grace reuses the live server). Decided under the
   *  program's lock, however the window's opens were reordered on the way (GAP-070): a mount
   *  already closed (`closed`) takes no hold and starts nothing (null), and an open older than
   *  the one whose mount holds the panel (`order`) leaves that hold as it is. */
  joinPanel(extensionId: string, workspaceId: string, panelId: string, sender: PanelOwner, opts?: { keepError?: boolean; mount?: string; order?: number }): Promise<ServerEndpoint>
  joinPanel(extensionId: string, workspaceId: string, panelId: string, sender: PanelOwner, opts: { keepError?: boolean; mount?: string; order?: number; closed?: () => boolean }): Promise<ServerEndpoint | null>
  async joinPanel(
    extensionId: string,
    workspaceId: string,
    panelId: string,
    sender: PanelOwner,
    opts: { keepError?: boolean; mount?: string; order?: number; closed?: () => boolean } = {},
  ): Promise<ServerEndpoint | null> {
    const key = keyFor(extensionId, workspaceId)
    // Cancel grace, register the panel, AND ensure the server all under ONE lock
    // acquisition: a disable→stopForExtension (which takes the same lock) can no
    // longer interleave between register and ensure and leave a spawned server for
    // a now-disabled extension.
    return this.locks.run(key, async () => {
      // Closed while its open waited: nothing is held for it (no await between here and the hold).
      if (opts.closed?.()) return null
      const session = this.getOrCreateSession(extensionId, workspaceId)
      const key = holdKey(panelId, sender)
      const held = session.holds.get(key)
      const older = held?.order !== undefined && opts.order !== undefined && opts.order < held.order
      if (!older) {
        const hold: PanelHold = held ?? { panelId, owner: sender }
        hold.owner = sender
        if (opts.mount) hold.mount = opts.mount
        if (opts.order !== undefined) hold.order = opts.order
        session.holds.set(key, hold)
      }
      // A screen's panel after the crash budget is spent (REQ-030 AC6): it holds the program, and
      // is answered the server's error until Reload asks for `restart`.
      if (opts.keepError && session.state === 'ERROR') throw sessionError(session)
      // ensureServerLocked reuses a live server (cancelling any grace timer +
      // GRACE→READY) or spawns one — no separate grace handling needed here.
      return this.ensureServerLocked(extensionId, workspaceId)
    })
  }

  /** A panel closed: its owner's hold goes (a window's is keyed by the window, GAP-062; with no
   *  owner, `panelId` is the hold key, a screen's). With `mount`, only the hold's current mount
   *  lets go: a close from an older mount changes nothing. When the last hold goes, start a grace
   *  timer; on expiry stop the server and drop the session. */
  leavePanel(extensionId: string, workspaceId: string, panelId: string, owner?: PanelOwner, mount?: string): void {
    const session = this.sessions.get(keyFor(extensionId, workspaceId))
    if (!session) return
    const key = holdKey(panelId, owner)
    const hold = session.holds.get(key)
    if (!hold) return
    if (mount !== undefined && hold.mount !== undefined && hold.mount !== mount) return
    this.dropHold(session, key)
  }

  /** One hold goes; the grace starts when it was the last. */
  private dropHold(session: ServerSession, holdId: string): void {
    const key = keyFor(session.extensionId, session.workspaceId)
    session.holds.delete(holdId)
    if (session.holds.size > 0) return
    if (session.graceTimer) clearTimeout(session.graceTimer)
    if (session.state === 'READY') session.state = 'GRACE'
    session.graceTimer = setTimeout(() => {
      void this.locks.run(key, async () => {
        const s = this.sessions.get(key)
        // A rejoin during grace would have cancelled this timer + re-added a
        // panel; bail if anything changed.
        if (!s || s.holds.size > 0 || s.graceTimer == null) return
        s.graceTimer = null
        await this.stopServer(s)
        this.sessions.delete(key)
        log.info('[ext-server] grace expired, stopped %s', key)
      })
    }, extensionGraceMs())
    if (session.graceTimer.unref) session.graceTimer.unref()
  }

  /** Manual restart from ERROR/CRASHED (resets the crash budget). A refusal carries its text as a
   *  resource (`messageRef`), so a screen shows it in its own language; `error` is its English. */
  async restart(extensionId: string, workspaceId: string): Promise<RestartResult> {
    const key = keyFor(extensionId, workspaceId)
    return this.locks.run(key, async () => {
      const session = this.sessions.get(key)
      if (!session) return refused({ key: 'extensions:serverProcess.noSession' })
      session.restartTimes = []
      session.lastError = null
      session.lastErrorRef = null
      // Every panel holding it follows, not only the one whose Reload asked (GAP-057).
      let result: RestartResult
      try {
        await this.stopServer(session)
        await this.startServer(session)
        result = session.handle ? { ok: true } : refused(session.lastErrorRef ?? { key: 'extensions:serverProcess.didNotStart', params: { name: programName(extensionId) } })
      } catch (err) {
        log.warn('[ext-server] restart of %s failed: %O', key, err)
        result = refused(refOf(err) ?? { key: 'extensions:serverProcess.didNotStart', params: { name: programName(extensionId) } })
      }
      this.announce(session, result.ok ? 'restarted' : 'failed')
      return result
    })
  }

  /** Hear each program's restart and give-up (`ProgramChange`). */
  onChange(listener: (change: ProgramChange) => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  /** The panels this app's own windows show of a program, with the window showing each. */
  windowHolds(extensionId: string, workspaceId: string): Array<{ panelId: string; owner: WebContents }> {
    const session = this.sessions.get(keyFor(extensionId, workspaceId))
    if (!session) return []
    return [...session.holds.values()].flatMap(({ panelId, owner }) => isScreenOwner(owner) ? [] : [{ panelId, owner }])
  }

  private announce(session: ServerSession, kind: ProgramChange['kind']): void {
    const change: ProgramChange = { extensionId: session.extensionId, workspaceId: session.workspaceId, kind }
    for (const listener of [...this.changeListeners]) {
      try { listener(change) } catch (err) { log.warn('[ext-server] a program change listener failed: %O', err) }
    }
  }

  /** Drop every panel whose owner WebContents has gone away (window closed). */
  disposeForWebContents(wcId: number): void {
    for (const session of this.sessions.values()) {
      // Snapshot the holds before iterating — dropHold() deletes from the same map.
      for (const [id, { owner }] of [...session.holds]) {
        if (!isScreenOwner(owner) && owner.id === wcId) this.dropHold(session, id)
      }
    }
  }

  /** Drop every panel a joined screen held: it left or missed its pings (REQ-030 AC5). Only that
   *  screen's holds go; the program stops 30 s after the last hold anywhere. */
  disposeForScreen(screenId: string): void {
    for (const session of [...this.sessions.values()]) {
      for (const [id, { owner }] of [...session.holds]) {
        if (isScreenOwner(owner) && owner.screenId === screenId) this.dropHold(session, id)
      }
    }
  }

  /**
   * Shared teardown loop for stopForExtension / disposeForRuntime / disposeAll:
   * select every session matching `predicate`, then per session under the
   * per-key lock cancel any pending grace timer, tear the server down, and drop
   * the session from the map.
   *
   * `opts.stopRpc` selects HOW the server is torn down:
   *  - true  → issue the runtime stop RPC via stopServer() (STOPPING → stop →
   *            teardownCateApi → IDLE). For a live runtime we still own.
   *  - false → the runtime has already DISCONNECTED, so its child processes are
   *            gone with the transport and a stop RPC would only reject. Release
   *            local state only: teardownCateApi (fire-and-forget, safe against a
   *            dead runtime) + drop the stale handle + reset to IDLE.
   *
   * (Grace-timer handling is unified to always clear AND null the timer. The
   * old stopForExtension/disposeAll only cleared it, but they delete the session
   * in the same tick so the un-nulled field was unobservable — nulling matches
   * disposeForRuntime and is strictly more complete.)
   */
  private async disposeSessions(
    predicate: (session: ServerSession, key: string) => boolean,
    opts: { stopRpc: boolean; onDisposed?: (key: string) => void },
  ): Promise<void> {
    const keys = [...this.sessions.entries()]
      .filter(([key, session]) => predicate(session, key))
      .map(([key]) => key)
    await Promise.all(
      keys.map((key) =>
        this.locks.run(key, async () => {
          const session = this.sessions.get(key)
          if (!session) return
          if (session.graceTimer) { clearTimeout(session.graceTimer); session.graceTimer = null }
          if (opts.stopRpc) {
            await this.stopServer(session)
          } else {
            // teardownCateApi's tunnel.stopListen is fire-and-forget (swallows
            // its own rejection), so it's safe against a dead runtime — it just
            // frees the main-side reverse endpoint + inbound duplexes.
            this.teardownCateApi(session)
            session.handle = null
            session.state = 'IDLE'
          }
          this.sessions.delete(key)
          opts.onDisposed?.(key)
        }),
      ),
    )
  }

  /**
   * Stop ALL servers for one extension, across every workspace. Sessions are
   * keyed `"${extensionId} ${workspaceId}"`, so we match on the session's
   * `extensionId` field (not the key string). Called when the extension's
   * bytes/enable-state change (disable, uninstall, update, reinstall) so a
   * stale or now-disabled process isn't left running. Takes the per-key lock,
   * clears any grace timer, stops the server (RPC), and drops the session.
   */
  async stopForExtension(extensionId: string): Promise<void> {
    await this.disposeSessions((session) => session.extensionId === extensionId, { stopRpc: true })
  }

  /**
   * Release every session bound to a runtime that has just DISCONNECTED (a live
   * transport drop — crash / network / daemon exit). The daemon and its child
   * server processes are already gone WITH the transport, so there is nothing to
   * stop over RPC — talking to the dead runtime (runtime.server.stop) would only
   * reject. We just release the local state under the per-key lock: cancel the
   * grace timer, tear down the (now-dead) CATE_API reverse endpoint, drop the
   * stale handle, and DELETE the session so the next joinPanel/ensureServer
   * rebuilds it fresh against the reconnected runtime (instead of short-
   * circuiting on the READY+handle guard and handing back a dead port → 502).
   * Sessions are keyed `"${extensionId} ${workspaceId}"`, so we match on the
   * session's `runtime.id`. Same teardown as disposeAll, minus the stop RPC.
   */
  async disposeForRuntime(runtimeId: string): Promise<void> {
    await this.disposeSessions((session) => session.runtime.id === runtimeId, {
      stopRpc: false,
      onDisposed: (key) => log.info('[ext-server] runtime %s disconnected, dropped %s', runtimeId, key),
    })
  }

  /** Stop every server (app quit). The daemon already kills its children on
   *  transport close, so this is best-effort belt-and-suspenders. */
  async disposeAll(): Promise<void> {
    await this.disposeSessions(() => true, { stopRpc: true })
  }

  // --- Accessors for the error UI -------------------------------------------

  getOutput(extensionId: string, workspaceId: string): string {
    return this.sessions.get(keyFor(extensionId, workspaceId))?.outputRing ?? ''
  }

  getState(extensionId: string, workspaceId: string): ServerState | null {
    return this.sessions.get(keyFor(extensionId, workspaceId))?.state ?? null
  }

  /** How many panels hold the program now, on windows and screens (tests and logs). */
  holdCount(extensionId: string, workspaceId: string): number {
    return this.sessions.get(keyFor(extensionId, workspaceId))?.holds.size ?? 0
  }

  // ---------------------------------------------------------------------------
  // Internals (always called under withLock(key))
  // ---------------------------------------------------------------------------

  private getOrCreateSession(extensionId: string, workspaceId: string): ServerSession {
    const key = keyFor(extensionId, workspaceId)
    const existing = this.sessions.get(key)
    if (existing) return existing

    // Resolve runtime + cwd from the workspace locator (throws if a remote
    // runtime isn't connected — surfaced as a start error). A workspace with no
    // info / no root falls back to the local runtime with an empty cwd.
    const { runtime, cwd } = resolveWorkspaceRuntime(workspaceId)

    const session: ServerSession = {
      extensionId,
      workspaceId,
      runtime,
      cwd,
      token: '',
      handle: null,
      state: 'IDLE',
      holds: new Map(),
      outputRing: '',
      graceTimer: null,
      restartTimes: [],
      lastError: null,
    }
    this.sessions.set(key, session)
    return session
  }

  /** Build ServerStartOptions from the manifest and spawn the server, blocking
   *  until the ready probe passes. Sets handle + READY, or ERROR + lastError. */
  private async startServer(session: ServerSession): Promise<void> {
    // Defensive: never spawn over a live handle. A caller holding a running
    // server (READY, or a straggler during GRACE) should have reused it via
    // reuseLiveServer; if we still got here with a live handle, reuse it rather
    // than orphaning the process and double-listening the CATE_API listenerId.
    if (session.handle && (session.state === 'READY' || session.state === 'GRACE')) {
      if (session.graceTimer) { clearTimeout(session.graceTimer); session.graceTimer = null }
      session.state = 'READY'
      return
    }

    // Re-check under the lock that the extension is still installed: a Remove may have landed after this
    // panel joined (its stopForExtension serializes on the same lock). Bail before spawning so a removed
    // extension is never left with a running server that no leavePanel would ever stop. (`isEnabled` means
    // "installed": extensions have no on/off switch.)
    if (!extensionManager.isEnabled(session.extensionId)) {
      session.state = 'IDLE'
      throw this.fail(session, new MessageError({ key: 'panels:extension.errors.removed' }, 'removed'))
    }

    const manifest = extensionManager.getManifest(session.extensionId)
    const server = manifest?.server
    if (!manifest || !server) {
      session.state = 'ERROR'
      throw this.fail(session, new MessageError({ key: 'panels:extension.errors.notServerBacked' }, 'not-server-backed'))
    }

    // A workspace joined to a server app (Always-On Server REQ-026 AC5, GAP-046): its extensions are the
    // server's. This computer provisions nothing there and starts no server, so none runs on the server
    // under this computer's extension list, with this computer's reverse API and token in its env. The
    // panel says what it says in any workspace not on this computer (ExtensionFrame's local-only state).
    if (workspaceJoinedToServerApp(session.workspaceId)) {
      session.state = 'ERROR'
      throw this.fail(session, new MessageError({ key: 'extensions:states.localOnly.title', params: { name: manifest.name } }, 'joined-server'))
    }

    // The server process runs from the EXTENSION's own dir (where server.js +
    // assets live), not the workspace root — `command` paths (e.g. "node
    // server.js") are relative to it. The workspace is passed via WORKSPACE_ROOT.
    // ensureProvisioned places the extension's bytes ON this session's runtime
    // host (local OR remote) and returns the host-absolute dir, so the daemon can
    // see them and `cwd` is valid wherever the workspace lives.
    let extensionDir: string
    try {
      extensionDir = await extensionManager.ensureProvisioned(session.extensionId, session.runtime)
    } catch (err) {
      session.state = 'ERROR'
      throw this.fail(
        session,
        new MessageError(
          {
            key: 'panels:extension.errors.provisionFailed',
            params: { detail: err instanceof Error ? err.message : String(err) },
          },
          'provision-failed',
        ),
      )
    }

    const id = `extsrv_${session.extensionId}_${Date.now()}`
    const key = keyFor(session.extensionId, session.workspaceId)
    const listenerId = `cateapi-${key}`

    session.state = 'SPAWNING'
    session.lastError = null
    session.lastErrorRef = null

    let cateApiPort: number
    try {
      const endpoint = await this.endpoints.ensure({
        key,
        owner: 'extension',
        extensionId: session.extensionId,
        workspaceId: session.workspaceId,
        listenerId,
      })
      session.token = endpoint.token
      cateApiPort = endpoint.port
    } catch (err) {
      session.state = 'ERROR'
      throw this.fail(
        session,
        new MessageError(
          {
            key: 'panels:extension.errors.listenerFailed',
            params: { detail: err instanceof Error ? err.message : String(err) },
          },
          'listener-failed',
        ),
      )
    }

    const opts: ServerStartOptions = {
      id,
      // Tokenize the command on whitespace (e.g. "node server.js").
      command: server.command.split(/\s+/).filter(Boolean),
      cwd: extensionDir,
      env: {
        [ENV_NAMES.TOKEN]: session.token,
        WORKSPACE_ROOT: session.cwd,
        // Force the server to bind loopback only (security hygiene: extension
        // servers must never be reachable from the network — the proxy reaches
        // them over a tunnel, not a public socket). HOST is the conventional bind
        // var; servers honoring it stay on 127.0.0.1.
        HOST: '127.0.0.1',
        // Phase 3C: the loopback URL (on the daemon host) the server uses to call
        // back into Cate's reverse API; the listener tunnels it back to main.
        [ENV_NAMES.API]: `http://127.0.0.1:${cateApiPort}`,
      },
      portEnv: server.portEnv || DEFAULT_PORT_ENV,
      readyPath: server.readyPath || DEFAULT_READY_PATH,
      readyTimeoutMs: READY_TIMEOUT_MS,
    }

    const onOutput = (_id: string, _stream: 'stdout' | 'stderr', chunk: string): void => {
      session.outputRing = (session.outputRing + chunk).slice(-OUTPUT_RING_MAX)
      extensionLogs.recordServerOutput(session.extensionId, chunk)
    }
    const onExit = (_id: string, code: number | null, signal: string | null): void => {
      this.handleExit(session, code, signal)
    }

    try {
      const handle = await session.runtime.server.start(opts, onOutput, onExit)
      session.handle = handle
      session.state = 'READY'
      log.info(
        '[ext-server] READY %s pid=%d port=%d',
        keyFor(session.extensionId, session.workspaceId),
        handle.pid,
        handle.port,
      )
    } catch (err) {
      const base = err instanceof Error ? err.message : String(err)
      const output = session.outputRing.trim().slice(-600)
      session.handle = null
      this.teardownCateApi(session)
      session.state = 'ERROR'
      // Named as the extension's program, in the screen's language (DGAP-033, as DGAP-028): the
      // runtime's own wording ("server exited before ready…", "…probe timed out…") stays in the log.
      const name = programName(session.extensionId)
      session.lastErrorRef = output
        ? { key: 'extensions:serverProcess.didNotStartWithOutput', params: { name, output } }
        : { key: 'extensions:serverProcess.didNotStart', params: { name } }
      session.lastError = englishText(session.lastErrorRef)
      log.warn('[ext-server] start failed %s: %s%s', keyFor(session.extensionId, session.workspaceId), base, output ? `\n${output}` : '')
      throw sessionError(session)
    }
  }

  /** Record a start refusal on the session (English, as the log holds it) and
   *  hand the error back to throw; the panel shows its message. */
  private fail(session: ServerSession, error: MessageError): MessageError {
    session.lastError = error.message
    session.lastErrorRef = error.ref
    return error
  }

  /** Stop the reverse CATE_API listener + endpoint for a session (idempotent). */
  private teardownCateApi(session: ServerSession): void {
    this.endpoints.dispose(keyFor(session.extensionId, session.workspaceId))
    session.token = ''
  }

  /** Stop the running server (if any) and reset to IDLE. */
  private async stopServer(session: ServerSession): Promise<void> {
    const handle = session.handle
    session.handle = null
    if (handle) {
      session.state = 'STOPPING'
      try { session.runtime.server.stop(handle.id) } catch { /* already gone */ }
    }
    this.teardownCateApi(session)
    session.state = 'IDLE'
  }

  /**
   * Handle an unexpected server exit. While READY this is a crash: auto-restart
   * with a budget (MAX_RESTARTS per RESTART_WINDOW_MS) then give up to ERROR.
   * Exits during STOPPING/IDLE are expected and ignored. Runs OUTSIDE the lock
   * (it's a runtime callback), so the restart re-acquires it.
   */
  private handleExit(session: ServerSession, code: number | null, signal: string | null): void {
    if (session.state === 'STOPPING' || session.state === 'IDLE') return
    if (session.state !== 'READY' && session.state !== 'GRACE') return

    const key = keyFor(session.extensionId, session.workspaceId)
    session.handle = null
    // Tear down the (now-orphaned) reverse listener; a restart re-creates it.
    this.teardownCateApi(session)
    session.state = 'CRASHED'
    extensionLogs.recordServerExit(session.extensionId, code, signal)
    // Named as the extension's program, not "the server": on a joined screen that is the computer (DGAP-028).
    const name = programName(session.extensionId)
    session.lastErrorRef = signal
      ? { key: 'extensions:serverProcess.exitedSignal', params: { name, code: String(code ?? '—'), signal } }
      : { key: 'extensions:serverProcess.exited', params: { name, code: String(code ?? '—') } }
    session.lastError = englishText(session.lastErrorRef)
    log.warn('[ext-server] CRASHED %s: %s', key, session.lastError)

    // Prune the restart window, then decide.
    const now = Date.now()
    session.restartTimes = session.restartTimes.filter((t) => now - t < RESTART_WINDOW_MS)
    if (session.restartTimes.length >= MAX_RESTARTS) {
      session.state = 'ERROR'
      const output = session.outputRing.trim().slice(-600)
      session.lastErrorRef = output
        ? { key: 'extensions:serverProcess.gaveUpWithOutput', params: { name, output } }
        : { key: 'extensions:serverProcess.gaveUp', params: { name } }
      session.lastError = englishText(session.lastErrorRef)
      log.warn('[ext-server] ERROR (restart budget exhausted) %s', key)
      // Its panels show the error with Reload (REQ-030 AC6).
      this.announce(session, 'failed')
      return
    }

    session.restartTimes.push(now)
    void this.locks.run(key, async () => {
      const s = this.sessions.get(key)
      // Only restart if the session still exists, still wants to run (has
      // panels), and is still in the crashed state.
      if (!s || s.state !== 'CRASHED' || s.holds.size === 0) return
      try {
        await this.startServer(s)
      } catch {
        // startServer already set ERROR + lastError.
      }
      // Its panels load again onto the new program, or show why it couldn't start (REQ-030 AC6).
      this.announce(s, s.handle ? 'restarted' : 'failed')
    })
  }
}

/** A program restarted or given up on: this app's own windows' panels of it load again (GAP-057),
 *  onto the new program or into the server's error. `follow`: the reload doesn't ask for a
 *  restart itself, so a broken panel following a give-up doesn't start the program again. */
export function reloadWindowPanels(manager: Pick<ExtensionServerManager, 'windowHolds'>, change: ProgramChange): void {
  const byOwner = new Map<WebContents, string[]>()
  for (const { panelId, owner } of manager.windowHolds(change.extensionId, change.workspaceId)) {
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), panelId])
  }
  for (const [owner, panelIds] of byOwner) {
    if (owner.isDestroyed()) continue
    try {
      owner.send(EXTENSION_PANEL_RELOAD, { extensionId: change.extensionId, panelIds, follow: true } satisfies ExtensionPanelReloadRequest)
    } catch { /* the window is going */ }
  }
}

export const extensionServerManager = new ExtensionServerManager(cateApiEndpointManager)
