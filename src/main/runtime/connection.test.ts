// Test Plans: extension-sources §4.1.5, remote-connection §4.1.2, remote-connection §4.2.2, remote-connection §4.3.1, remote-connection §4.3.3, remote-connection §4.4.2, always-on-server §4.1.3, always-on-server §4.1.5, always-on-server-fixes §4.3.2, always-on-server-fixes §4.5.3
import os from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, vi, it } from 'vitest'
import { RuntimeManager } from './runtimeManager'
import { formatLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { buildDaemonRuntime } from '../../runtime/capabilities'
import { RpcServer, type RpcServerOptions } from '../../runtime/rpcServer'
import type { Runtime } from './types'
import type { RuntimeChannel, RuntimeTransport } from './transports/transport'
import type { ServerProgramProbe } from './transports/serverProgramSetup'
import type { RuntimeStatusEvent } from '../../shared/types'
import { MessageError } from '../../shared/i18n/messageError'
import { TestServerTransport } from './testServerTransport'
import { openSshFailure } from './transports/sshTransport'
import { cantStartError, contractError, notLoggedInError, notRunningError } from '../serve/joinFailure'
import { makeTestTemp } from '../../test/testTempFolder'

// The real daemon capability set, hosted by the fake transport's in-process
// RpcServer — same api the local/remote workspace daemons serve.
const daemonApi: Runtime = buildDaemonRuntime({ id: 'srv_test' }).runtime

// A transport whose "daemon" is an in-process RpcServer backed by the real
// daemon capabilities — exercises the full connect/handshake/version lifecycle in
// RuntimeManager without a real host. The server is started only once a data
// listener attaches, so the hello frame is never dropped.
class FakeTransport implements RuntimeTransport {
  readonly kind = 'wsl'
  installed = true
  bootstrapped = false
  forcedBootstrap = false
  uninstalled = false
  disposed = false
  private server: RpcServer | null = null
  private dataCb: ((chunk: string | Buffer) => void) | null = null
  private closeCb: ((info: { code: number | null }) => void) | null = null

  constructor(private readonly serverOpts: RpcServerOptions = {}) {}

  async isInstalled(): Promise<boolean> {
    return this.installed
  }

  async bootstrap(_version?: string, force = false): Promise<void> {
    this.bootstrapped = true
    this.forcedBootstrap = force
    this.installed = true
  }

  async uninstall(): Promise<void> {
    this.uninstalled = true
    this.installed = false
  }

  async launch(): Promise<RuntimeChannel> {
    const server = new RpcServer(daemonApi, (line) => this.dataCb?.(line), this.serverOpts)
    this.server = server
    return {
      write: (line) => server.handleChunk(line),
      onData: (cb) => {
        this.dataCb = cb
        server.start() // emit hello now that someone is listening
      },
      onClose: (cb) => { this.closeCb = cb },
      kill: () => { server.dispose(); this.closeCb?.({ code: 0 }) },
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.server?.dispose()
  }

  /** Simulate an *unexpected* drop (daemon crash / network), distinct from an
   *  intentional disposeConnection() teardown. */
  triggerClose(code = 1): void {
    this.closeCb?.({ code })
  }
}

describe('RuntimeManager connection lifecycle', () => {
  it('T-U-013 replays live window grants on connect and reconnect', async () => {
    const manager = new RuntimeManager()
    const grant = vi.spyOn(daemonApi, 'grantFileAccess').mockResolvedValue(undefined)
    const locator = (runtimeId: string) => formatLocator({ runtimeId, path: '/chosen/contacts.xlsx' })
    manager.forwardFileGrant(locator('srv_test'), 21)
    manager.forwardFileGrant(locator('srv_other'), 22)
    manager.forwardFileGrant(locator('srv_test'), 23)
    manager.clearFileGrants(23)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        await manager.connect('srv_test', new FakeTransport())
        expect(grant.mock.calls).toStrictEqual([['/chosen/contacts.xlsx', 21]])
        await manager.disposeConnection('srv_test')
        grant.mockClear()
      }
      manager.clearFileGrants(21)
      await manager.connect('srv_test', new FakeTransport())
      expect(grant).not.toHaveBeenCalled()
    } finally {
      await manager.disposeAll()
      grant.mockRestore()
    }
  })

  it('a probe connect to an installed host connects WITHOUT installing', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport() // installed = true
    const runtime = await mgr.connect('wsl_test', transport)

    expect(transport.bootstrapped).toBe(false) // probe never installs
    expect(runtime.id).toBe('wsl_test')
    expect(mgr.resolve('wsl_test')).toBe(runtime)

    // Prove the connected runtime works over the wire with a file we own;
    // the machine's temp folder may itself be inside a Git repository.
    const root = makeTestTemp('connect-')
    try {
      const file = path.join(root, 'probe.txt')
      await fs.writeFile(file, 'connected')
      await expect(runtime.file.readFile(file)).resolves.toBe('connected')
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })

  it('a probe to a NOT-installed host stops at missing and does not register', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    transport.installed = false
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))

    await expect(mgr.connect('wsl_test', transport)).rejects.toThrow(/not installed/i)
    expect(transport.bootstrapped).toBe(false) // probe never installs
    expect(seen).toContain('missing')
    expect(mgr.has('wsl_test')).toBe(false)
  })

  it('an install connect bootstraps a not-installed host, then connects', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    transport.installed = false
    const runtime = await mgr.connect('wsl_test', transport, { install: true })
    expect(transport.bootstrapped).toBe(true)
    expect(runtime.id).toBe('wsl_test')
  })

  it('install threads the force flag to transport.bootstrap (clean reinstall)', async () => {
    const mgr = new RuntimeManager()
    const def = new FakeTransport()
    await mgr.connect('wsl_default', def) // probe only — installed, no bootstrap
    expect(def.forcedBootstrap).toBe(false)
    expect(def.bootstrapped).toBe(false)

    const forced = new FakeTransport()
    await mgr.connect('wsl_forced', forced, { install: true, force: true })
    expect(forced.forcedBootstrap).toBe(true)
  })

  it('concurrent connects to the same id share one in-flight attempt', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    const [a, b] = await Promise.all([
      mgr.connect('wsl_test', transport),
      mgr.connect('wsl_test', transport),
    ])
    expect(a).toBe(b)
  })

  it('connect registers synchronously (a deferred) and resolves to the real runtime', () => {
    // The local and remote paths share this: connect() registers a runtime the
    // instant it is called (so resolve() works / the window paints before the
    // daemon is online), while only reporting `isConnected` once fully connected.
    const mgr = new RuntimeManager()
    const p = mgr.connect('wsl_test', new FakeTransport())
    expect(mgr.has('wsl_test')).toBe(true) // registered synchronously…
    expect(mgr.isConnected('wsl_test')).toBe(false) // …but not yet fully connected
    return p.then((runtime) => {
      expect(mgr.isConnected('wsl_test')).toBe(true)
      expect(mgr.resolve('wsl_test')).toBe(runtime) // deferred replaced by the real one
    })
  })

  it('a contract outside the range stops at a card, rejects, and disposes (no auto-upgrade, phase 23 REQ-020)', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport({ hello: { protocolVersion: 2, omitFeatures: true } })
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))
    // An installed program of another contract isn't silently re-bootstrapped:
    // it surfaces as "doesn't work with this computer" so the person sets up.
    await expect(mgr.connect('wsl_test', transport)).rejects.toThrow(/not installed/i)
    expect(seen).toContain('incompatible')
    expect(transport.disposed).toBe(true)
    expect(mgr.has('wsl_test')).toBe(false)
  })

  it('disposeConnection tears the runtime down', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    await mgr.connect('wsl_test', transport)
    expect(mgr.has('wsl_test')).toBe(true)
    await mgr.disposeConnection('wsl_test')
    expect(mgr.has('wsl_test')).toBe(false)
    expect(transport.disposed).toBe(true)
  })

  it('a status message that is first-party carries its message ref beside the English', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    transport.installed = false
    const seen: Array<{ state: string; message?: string; key?: string }> = []
    mgr.setStatusListener((_id, state, message, messageRef) => seen.push({ state, message, key: messageRef?.key }))

    await expect(mgr.connect('wsl_test', transport)).rejects.toThrow('Runtime is not installed on the host')
    expect(seen).toContainEqual({
      state: 'missing',
      message: 'The runtime daemon is not installed on the host.',
      key: 'workspace:runtime.errors.daemonNotInstalled',
    })
    // Phases without a message carry neither.
    expect(seen).toContainEqual({ state: 'connecting', message: undefined, key: undefined })
  })

  it('a daemon that exits before handshake surfaces its stderr in the error', async () => {
    // Simulates `node: command not found` / missing node-pty on the host: the
    // process writes to stderr and exits without ever sending hello.
    class FailingTransport implements RuntimeTransport {
      readonly kind = 'wsl'
      async bootstrap(): Promise<void> {}
      async launch(): Promise<RuntimeChannel> {
        let stderrCb: ((c: string | Buffer) => void) | null = null
        let closeCb: ((info: { code: number | null }) => void) | null = null
        setTimeout(() => {
          stderrCb?.('node: command not found\n')
          closeCb?.({ code: 127 })
        }, 0)
        return {
          write: () => {},
          onData: () => {},
          onStderr: (cb) => { stderrCb = cb },
          onClose: (cb) => { closeCb = cb },
          kill: () => {},
        }
      }
      async dispose(): Promise<void> {}
    }
    const mgr = new RuntimeManager()
    await expect(mgr.connect('wsl_test', new FailingTransport())).rejects.toThrow(/node: command not found/)
  })

  it('status transitions are reported to a listener', async () => {
    const mgr = new RuntimeManager()
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))
    await mgr.connect('wsl_test', new FakeTransport())
    // Probe of an installed host: connecting (probe + launch) → connected. No
    // 'installing' — probes never install.
    expect(seen).toStrictEqual(['connecting', 'connected'])
    // An intentional teardown must NOT report a drop — the caller (reinstall /
    // remove) drives the phase itself, and a late 'disconnected' would clobber
    // a freshly reconnected runtime back to disconnected.
    await mgr.disposeConnection('wsl_test')
    expect(seen).not.toContain('disconnected')
  })

  it('an unexpected channel close reports reconnecting (phase 23 REQ-005)', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))
    await mgr.connect('wsl_test', transport)
    // Daemon crash / network drop while still the live connection.
    transport.triggerClose()
    expect(seen).toContain('reconnecting')
    expect(seen).not.toContain('disconnected')
    expect(mgr.has('wsl_test')).toBe(false)
    await mgr.disposeAll()
  })

  it('onDisconnected fires exactly once on a live drop and the unsubscribe stops it', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    const dropped: string[] = []
    const off = mgr.onDisconnected((id) => dropped.push(id))
    await mgr.connect('wsl_test', transport)

    transport.triggerClose() // live drop
    expect(dropped).toStrictEqual(['wsl_test'])

    // A second close on the already-removed connection must not re-fire.
    transport.triggerClose()
    expect(dropped).toStrictEqual(['wsl_test'])

    // Unsubscribe: a later runtime's drop is no longer delivered.
    off()
    const t2 = new FakeTransport()
    await mgr.connect('wsl_two', t2)
    t2.triggerClose()
    expect(dropped).toStrictEqual(['wsl_test'])
  })

  it('onDisconnected fires for a LOCAL drop too, and a throwing subscriber is isolated', async () => {
    const mgr = new RuntimeManager()
    // No localOpts primed, so scheduleLocalReconnect no-ops (no dangling timer);
    // emitDisconnected fires before the LOCAL branch regardless.
    const dropped: string[] = []
    mgr.onDisconnected(() => { throw new Error('subscriber boom') }) // must not break the handler
    mgr.onDisconnected((id) => dropped.push(id))
    const transport = new FakeTransport()
    await mgr.connect(LOCAL_RUNTIME_ID, transport, { install: true })

    transport.triggerClose()
    // The throwing subscriber is swallowed + logged; the second still ran.
    expect(dropped).toStrictEqual([LOCAL_RUNTIME_ID])
    expect(mgr.has(LOCAL_RUNTIME_ID)).toBe(false)
  })

  it('an intentional disposeConnection does NOT fire onDisconnected', async () => {
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    const dropped: string[] = []
    mgr.onDisconnected((id) => dropped.push(id))
    await mgr.connect('wsl_test', transport)
    // disposeConnection removes the connection first, so the late close event is
    // ignored — an intentional teardown is not a "drop".
    await mgr.disposeConnection('wsl_test')
    expect(dropped).toStrictEqual([])
  })

  it('the local runtime is NOT registered until ensureLocalRuntime brings it online', () => {
    const mgr = new RuntimeManager()
    // The LOCAL workspace runs as the daemon subprocess, provisioned by
    // ensureLocalRuntime. Until then it's unregistered and resolve() throws.
    expect(mgr.has(LOCAL_RUNTIME_ID)).toBe(false)
    expect(() => mgr.resolve(LOCAL_RUNTIME_ID)).toThrow(/No runtime registered/)
  })

  it('the LOCAL runtime connects over a transport like any other (no special guard)', async () => {
    const mgr = new RuntimeManager()
    const runtime = await mgr.connect(LOCAL_RUNTIME_ID, new FakeTransport(), { install: true })
    expect(runtime.id).toBe(LOCAL_RUNTIME_ID)
    expect(mgr.resolve(LOCAL_RUNTIME_ID)).toBe(runtime)
  })

  it('localStatus() tracks the last LOCAL phase and ignores remote connects', async () => {
    // Seeds the renderer's startup loading blocker, so it must be readable before
    // any connect and reflect LOCAL transitions only.
    const mgr = new RuntimeManager()
    expect(mgr.localStatus().phase).toBe('connecting') // default: LOCAL always comes up at launch
    await mgr.connect('wsl_remote', new FakeTransport())
    expect(mgr.localStatus().phase).toBe('connecting') // a remote connect doesn't touch it
    await mgr.connect(LOCAL_RUNTIME_ID, new FakeTransport(), { install: true })
    expect(mgr.localStatus().phase).toBe('connected')
  })
})

// The renderer's Retry path: a failed LOCAL startup connect used to be dead
// until app restart (nothing re-ran ensureLocalRuntime, and runtime:ensure
// rejects local connections). retryLocal re-attempts the connect on demand.
describe('RuntimeManager retryLocal', () => {
  afterEach(() => { vi.restoreAllMocks() })

  /** Prime localOpts the way ensureLocalRuntime would at startup. */
  function primeLocalOpts(mgr: RuntimeManager): void {
    ;(mgr as unknown as { localOpts: unknown }).localOpts = { root: os.homedir() }
  }

  it('fails clearly when the local runtime was never initialised', async () => {
    const mgr = new RuntimeManager()
    const res = await mgr.retryLocal()
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/not been initialised/)
  })

  it('is a no-op when LOCAL is already connected', async () => {
    const mgr = new RuntimeManager()
    primeLocalOpts(mgr)
    await mgr.connect(LOCAL_RUNTIME_ID, new FakeTransport(), { install: true })
    const ensureSpy = vi.spyOn(mgr, 'ensureLocalRuntime')
    await expect(mgr.retryLocal()).resolves.toStrictEqual({ ok: true })
    expect(ensureSpy).not.toHaveBeenCalled()
  })

  it('relaunches LOCAL after a failed startup connect and resolves once live', async () => {
    const mgr = new RuntimeManager()
    primeLocalOpts(mgr)
    // Stand in for ensureLocalRuntime's transport construction (which needs a
    // real tarball): kick the same connect() it would, over a fake transport.
    vi.spyOn(mgr, 'ensureLocalRuntime').mockImplementation(() => {
      void mgr.connect(LOCAL_RUNTIME_ID, new FakeTransport(), { install: true }).catch(() => {})
    })
    expect(mgr.has(LOCAL_RUNTIME_ID)).toBe(false) // the startup connect failed
    const res = await mgr.retryLocal()
    expect(res).toStrictEqual({ ok: true })
    expect(mgr.isConnected(LOCAL_RUNTIME_ID)).toBe(true)
  })

  it('surfaces the unreachable reason when no connect can even start (no tarball)', async () => {
    const mgr = new RuntimeManager()
    primeLocalOpts(mgr)
    // ensureLocalRuntime with no transport available: emits unreachable and
    // registers nothing.
    vi.spyOn(mgr, 'ensureLocalRuntime').mockImplementation(() => {
      mgr.report(LOCAL_RUNTIME_ID, 'unreachable', 'No local runtime tarball/target available')
    })
    const res = await mgr.retryLocal()
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/tarball/)
  })

  it('a retry whose connect fails resolves ok:false with the connect error', async () => {
    const mgr = new RuntimeManager()
    primeLocalOpts(mgr)
    vi.spyOn(mgr, 'ensureLocalRuntime').mockImplementation(() => {
      const transport = new FakeTransport()
      transport.installed = false
      // Probe (no install) of a not-installed host → NotInstalled rejection.
      void mgr.connect(LOCAL_RUNTIME_ID, transport).catch(() => {})
    })
    const res = await mgr.retryLocal()
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/not installed/i)
  })
})

// FIX [4]: a LOCAL daemon crash auto-reconnects (the whole workspace is dead
// otherwise), while REMOTE drops stay the user's to reconnect.
describe('RuntimeManager LOCAL auto-reconnect (FIX 4)', () => {
  afterEach(() => { vi.useRealTimers() })

  /** Prime localOpts the way ensureLocalRuntime would, then connect LOCAL over
   *  a fake transport so we have a live connection to drop. */
  async function connectLocal(mgr: RuntimeManager): Promise<FakeTransport> {
    ;(mgr as unknown as { localOpts: unknown }).localOpts = { root: os.homedir() }
    const transport = new FakeTransport()
    await mgr.connect(LOCAL_RUNTIME_ID, transport, { install: true })
    return transport
  }

  it('a LOCAL crash schedules a reconnect (connecting, not disconnected)', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const transport = await connectLocal(mgr)
    // Spy on the relaunch entry point. Stub the body so the test doesn't depend on
    // whether a real tarball happens to exist in the env — we only assert the
    // reconnect FIRES with the original opts.
    const ensureSpy = vi
      .spyOn(mgr, 'ensureLocalRuntime')
      .mockResolvedValue(undefined)
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))

    transport.triggerClose() // daemon crash on the live connection
    // Reconnect path: emits 'connecting' immediately, NOT 'disconnected'.
    expect(seen).toContain('connecting')
    expect(seen).not.toContain('disconnected')
    expect(mgr.has(LOCAL_RUNTIME_ID)).toBe(false) // dropped, awaiting relaunch

    // A second close while a reconnect is pending must NOT stack a second timer.
    seen.length = 0
    transport.triggerClose()
    expect(seen).not.toContain('connecting')

    // Let the backoff fire: ensureLocalRuntime re-runs once with the same opts.
    // First retry assumes a transient failure → no forced re-extract.
    await vi.advanceTimersByTimeAsync(1100)
    expect(ensureSpy).toHaveBeenCalledTimes(1)
    expect(ensureSpy).toHaveBeenCalledWith({ root: os.homedir() }, { force: false })
  })

  it('reconnect backs off, forces a re-extract, then gives up at the cap', () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    ;(mgr as unknown as { localOpts: unknown }).localOpts = { root: os.homedir() }
    // Stub the relaunch so each scheduled reconnect is a no-op "failure" — the
    // retry budget only resets on a real successful connect (which we never let
    // happen here), so consecutive schedules escalate toward the cap.
    const ensureSpy = vi.spyOn(mgr, 'ensureLocalRuntime').mockReturnValue(undefined)
    const schedule = () => (mgr as unknown as { scheduleLocalReconnect(): void }).scheduleLocalReconnect()
    const home = os.homedir()

    // Attempt 1: ~1s backoff, no forced re-extract (transient-failure assumption).
    schedule()
    vi.advanceTimersByTime(1000)
    expect(ensureSpy).toHaveBeenLastCalledWith({ root: home }, { force: false })

    // Attempt 2+: force a clean re-extract to repair a corrupt/partial install.
    schedule()
    vi.advanceTimersByTime(2000)
    expect(ensureSpy).toHaveBeenLastCalledWith({ root: home }, { force: true })

    schedule(); vi.advanceTimersByTime(4000) // attempt 3
    schedule(); vi.advanceTimersByTime(8000) // attempt 4 (cap)
    expect(ensureSpy).toHaveBeenCalledTimes(4)

    // Past LOCAL_MAX_RETRIES the auto-retry stops — no further relaunch scheduled.
    schedule()
    vi.advanceTimersByTime(8000)
    expect(ensureSpy).toHaveBeenCalledTimes(4)
  })

  it('an intentional LOCAL teardown does NOT reconnect', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    await connectLocal(mgr)
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))

    await mgr.disposeConnection(LOCAL_RUNTIME_ID)
    // disposeConnection removes the connection first, so the late close event is
    // ignored — no reconnect 'connecting' is emitted.
    await vi.advanceTimersByTimeAsync(1100)
    expect(seen).not.toContain('connecting')
  })

  it('a REMOTE drop goes to its own reconnect schedule, never the LOCAL relaunch (phase 23 REQ-005)', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const transport = new FakeTransport()
    await mgr.connect('wsl_remote', transport)
    const seen: string[] = []
    mgr.setStatusListener((_id, state) => seen.push(state))

    transport.triggerClose()
    expect(seen).toStrictEqual(['reconnecting'])
    await vi.advanceTimersByTimeAsync(1100)
    expect(seen).not.toContain('connecting') // a reconnect stays "reconnecting", never the first-connect card
    await mgr.disposeAll()
  })
})

// ── Phase 23 sub-phase 1: status snapshot and Remove (REQ-002, REQ-007) ──────
// Test Plan: remote-connection §4.1.2, §4.3

describe('remote status record and Remove (phase 23)', () => {
  afterEach(() => { vi.useRealTimers() })
  const refused = () => new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Connection refused' } }, 'ssh-failed')

  it('T-U-23.1.05 main keeps the latest status per remote runtime, and the snapshot returns it', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    mgr.setRemoteTransportFactory(async () => new TestServerTransport({ probeError: refused() }))
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    await mgr.connect('srv_b', new TestServerTransport())
    expect(mgr.statusSnapshot().map(e => [e.runtimeId, e.phase])).toStrictEqual([['srv_a', 'connected'], ['srv_b', 'connected']])
    live.drop()
    const [a] = mgr.statusSnapshot().filter(e => e.runtimeId === 'srv_a')
    expect(a).toMatchObject({ phase: 'reconnecting', droppedAt: Date.now(), nextAttemptAt: Date.now() + 2_000 })
    expect(typeof a.seq).toBe('number')
    await vi.advanceTimersByTimeAsync(2_000)
    const after = mgr.lastStatusOf('srv_a')!
    expect(after).toMatchObject({ phase: 'reconnecting', droppedAt: a.droppedAt, nextAttemptAt: Date.now() + 4_000 })
    // The message is the last attempt's reason, kept as its ref beside the English.
    expect(after.message).toContain('Connection refused')
    expect(after.messageRef).toMatchObject({ key: 'workspace:runtime.errors.ssh.failed' })
    expect(after.seq!).toBeGreaterThan(a.seq!)
    // LOCAL is not kept: the window seeds it on its own.
    expect(mgr.statusSnapshot().some(e => e.runtimeId === LOCAL_RUNTIME_ID)).toBe(false)
    await mgr.disposeAll()
  })

  it('T-U-23.1.15 Remove disconnects every runtime on the server, each reports not set up, none retries; others untouched', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    await mgr.connect('srv_b', new TestServerTransport())
    await mgr.connect('srv_other', new TestServerTransport())
    const seen: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _p, _m, _r, e) => { if (e) seen.push(e) })
    const remover = new TestServerTransport()
    const notSetUp = { decision: { kind: 'missing' as const }, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } }
    const result = await mgr.removeFromServer(['srv_a', 'srv_b'], remover, async () => new TestServerTransport({ probe: notSetUp }))
    expect(result).toStrictEqual({ ok: true, runtimeIds: ['srv_a', 'srv_b'] })
    expect(remover.uninstalled && remover.disposed).toBe(true)
    for (const id of ['srv_a', 'srv_b']) {
      expect(mgr.isConnected(id)).toBe(false)
      expect(mgr.lastStatusOf(id)?.phase).toBe('missing')
      expect(mgr.isReconnecting(id)).toBe(false)
    }
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(seen.some(e => e.phase === 'reconnecting')).toBe(false)
    expect(mgr.isConnected('srv_other')).toBe(true)
    expect(seen.some(e => e.runtimeId === 'srv_other')).toBe(false)
    await mgr.disposeAll()
  })

  it('T-U-23.1.15 a server that can\'t be reached after the removal stops at can\'t reach, with no retry', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    await mgr.removeFromServer(['srv_a'], new TestServerTransport(), async () => new TestServerTransport({ probeError: refused() }))
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('unreachable')
    expect(mgr.isReconnecting('srv_a')).toBe(false)
  })

  it('T-U-23.1.17 Remove with the server unreachable deletes nothing, says so, and the workspaces keep their state', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    await mgr.connect('srv_b', new TestServerTransport())
    const remover = new TestServerTransport({ uninstallError: refused() })
    const probe = vi.fn()
    const result = await mgr.removeFromServer(['srv_a', 'srv_b'], remover, probe)
    expect(result).toMatchObject({ ok: false, reason: 'unreachable', errorRef: { key: 'workspace:runtime.errors.ssh.failed' } })
    expect(remover.uninstalled).toBe(false)
    expect(remover.disposed).toBe(true)
    expect(probe).not.toHaveBeenCalled()
    expect(mgr.isConnected('srv_a') && mgr.isConnected('srv_b')).toBe(true)
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('connected')
    await mgr.disposeAll()
  })

  it('T-U-23.1.17 a server reached whose removal stops part-way reports a failure of its own, not "couldn\'t reach"', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport())
    const partWay = new MessageError({ key: 'workspace:runtime.errors.removeFailed', params: { detail: 'rm: Permission denied' } }, 'runtime-remove-failed')
    const result = await mgr.removeFromServer(['srv_a'], new TestServerTransport({ uninstallError: partWay }), vi.fn())
    expect(result).toMatchObject({ ok: false, reason: 'failed', errorRef: { key: 'workspace:runtime.errors.removeFailed' } })
    await mgr.disposeAll()
  })
})

// ── Phase 23 sub-phase 1: first-connect title, close, held state, set-up sides ─
// Test Plan: Remote Connection Test Plan.md §4.1.2, §4.2.2, §4.3, §4.4.3

describe('remote connect states after the first connect (phase 23)', () => {
  afterEach(() => { vi.useRealTimers() })
  const refused = () => new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Connection refused' } }, 'ssh-failed')

  it('T-I-23.1.03 "connecting" shows for a first connect only: Retry, Set up and Remove\'s probe of a workspace connected before never show it', async () => {
    const mgr = new RuntimeManager()
    const seen: string[] = []
    mgr.setStatusListener((_id, phase) => seen.push(phase))
    await mgr.connect('srv_a', new TestServerTransport())
    expect(seen).toStrictEqual(['connecting', 'connected'])
    seen.length = 0
    // Remove, then its probe finds it not set up; then Set up; then a Retry.
    const notSetUp = { decision: { kind: 'missing' as const }, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } }
    await mgr.removeFromServer(['srv_a'], new TestServerTransport(), async () => new TestServerTransport({ probe: notSetUp }))
    await mgr.connect('srv_a', new TestServerTransport({ probe: notSetUp }), { install: true }).catch(() => {})
    await mgr.disposeConnection('srv_a')
    await mgr.connect('srv_a', new TestServerTransport())
    expect(seen).toStrictEqual(['missing', 'installing', 'connected', 'connected'])
    expect(seen).not.toContain('connecting')
    await mgr.disposeAll()
  })

  it('T-U-23.1.11 closing a remote workspace closes its connection: a later drop starts no schedule, and no status is kept for it', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const attempts = vi.fn(async () => new TestServerTransport({ probeError: refused() }))
    mgr.setRemoteTransportFactory(attempts)
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    const seen: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _p, _m, _r, e) => { if (e) seen.push(e) })
    await mgr.closeRemote('srv_a')
    expect(mgr.isConnected('srv_a')).toBe(false)
    expect(live.disposed).toBe(true)
    live.drop() // a late close from the killed connection
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(mgr.isReconnecting('srv_a')).toBe(false)
    expect(attempts).not.toHaveBeenCalled()
    expect(seen).toStrictEqual([])
    expect(mgr.lastStatusOf('srv_a')).toBeUndefined()
    // Opened again later: a first connect, as any.
    await mgr.connect('srv_a', new TestServerTransport())
    expect(seen.map(e => e.phase)).toStrictEqual(['connecting', 'connected'])
    await mgr.disposeAll()
  })

  it('T-U-23.1.11 an attempt still running when its workspace closes does not connect, and no schedule starts', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const slow = new TestServerTransport()
    const look = slow.findServerProgram.bind(slow)
    slow.findServerProgram = async () => { await held; return look() }
    mgr.setRemoteTransportFactory(async () => slow)
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    live.drop()
    await vi.advanceTimersByTimeAsync(2_000) // the attempt is running
    await mgr.closeRemote('srv_a')
    release()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(mgr.isConnected('srv_a')).toBe(false)
    expect(mgr.isReconnecting('srv_a')).toBe(false)
    expect(mgr.lastStatusOf('srv_a')).toBeUndefined()
    expect(slow.disposed).toBe(true)
    await mgr.disposeAll()
  })

  it('T-U-23.1.06 a stopped or reconnecting status is shown again as it is, with no probe; a cold start, connected or busy one is not held', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    mgr.setRemoteTransportFactory(async () => new TestServerTransport({ probeError: refused() }))
    expect(mgr.reassertHeldStatus('srv_a')).toBeNull() // never asked: probe
    const notSetUp = { decision: { kind: 'missing' as const }, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } }
    await mgr.connect('srv_a', new TestServerTransport({ probe: notSetUp })).catch(() => {})
    const seen: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _p, _m, _r, e) => { if (e) seen.push(e) })
    const held = mgr.reassertHeldStatus('srv_a')
    expect(held).toMatchObject({ phase: 'missing' })
    expect(seen).toStrictEqual([held])

    const live = new TestServerTransport()
    await mgr.connect('srv_b', live)
    expect(mgr.reassertHeldStatus('srv_b')).toBeNull() // connected
    live.drop()
    expect(mgr.reassertHeldStatus('srv_b')).toMatchObject({ phase: 'reconnecting', nextAttemptAt: Date.now() + 2_000 })
    await mgr.disposeAll()
  })

  it('T-U-23.1.21 Set up with nothing to copy after "the server is newer" names this computer\'s side, not the server\'s', async () => {
    const mgr = new RuntimeManager()
    const noSource = new MessageError({ key: 'workspace:runtime.errors.install.noRelease', params: { target: 'linux-x64' } })
    const newer = { decision: { kind: 'incompatible' as const, info: { serverRelease: '0.2.0', localRelease: '0.1.0-dev.18', newer: 'server' as const } }, server: { setUpCopy: false, serverRelease: '0.2.0', localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } }
    await expect(mgr.connect('srv_a', new TestServerTransport({ probe: newer, bootstrapError: noSource }), { install: true })).rejects.toThrow()
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'updateNeeded', updateNeeded: { side: 'computer', serverRelease: '0.2.0' } })
    // Not set up before: no release to name (REQ-010 c3's wording).
    const missing = { decision: { kind: 'missing' as const }, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } }
    await expect(mgr.connect('srv_b', new TestServerTransport({ probe: missing, bootstrapError: noSource }), { install: true })).rejects.toThrow()
    const b = mgr.lastStatusOf('srv_b')
    expect(b).toMatchObject({ phase: 'updateNeeded', updateNeeded: { side: 'server' } })
    expect(b?.updateNeeded?.serverRelease).toBeUndefined()
  })
})

// ── Always-On Server (phase 23 sub-phase 2): a joined server's card states ─────
// REQ-003 AC1–AC3, REQ-005 AC1, AC4; Build Spec C-1. Test Plan §4.1.3
// (T-U-23.2.03, the manager's side): always-on-server

describe('joined server states (Always-On Server)', () => {
  afterEach(() => { vi.useRealTimers() })
  const noAnswer = () => openSshFailure('ssh', 'matt@home-mac', 'ssh: connect to host home-mac port 22: Operation timed out')

  /** A transport that joined: what the join told of the server. */
  class JoinedTestTransport extends TestServerTransport {
    serverInfo() {
      return { setUpCopy: false, serverRelease: '0.1.0-dev.1', localRelease: '0.1.0-dev.29', processorsMatch: false, canSupply: false, joined: true }
    }
  }

  it('T-U-23.2.03 no answer while reconnecting: can\'t reach, may be asleep, with the countdown; retries go on, then it connects', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    let next: () => TestServerTransport = () => new TestServerTransport({ probeError: noAnswer() })
    mgr.setRemoteTransportFactory(async () => next())
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    live.drop()
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true, nextAttemptAt: Date.now() + 4_000, attempting: false })
    expect(mgr.isReconnecting('srv_a')).toBe(true)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true, nextAttemptAt: Date.now() + 8_000 })
    next = () => new TestServerTransport()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('connected')
    expect(mgr.lastStatusOf('srv_a')?.asleep).toBeUndefined()
    await mgr.disposeAll()
  })

  // T-U-23.3.10 (the manager's side) — a clear Local Network block rides every
  // can't-reach status of the schedule, the countdown's included, from the first
  // with its reason; a later unclear failure or a join clears it (Always-On
  // Server Fixes REQ-008 AC5, AC7). Test Plan §4.3.2.
  it('T-U-23.3.10 a Local Network block while reconnecting: every can\'t-reach status carries it; an unclear failure, then a join, clear it', async () => {
    vi.useFakeTimers()
    const platform = process.env.CATE_E2E_CONNECT_PLATFORM
    process.env.CATE_E2E_CONNECT_PLATFORM = 'darwin'
    try {
      const mgr = new RuntimeManager()
      const blockedSsh = () => openSshFailure('ssh', 'matt@192.168.1.10', 'ssh: connect to host 192.168.1.10 port 22: No route to host', undefined, { address: '192.168.1.10', elapsedMs: 3 })
      let next: () => TestServerTransport = () => new TestServerTransport({ probeError: blockedSsh() })
      mgr.setRemoteTransportFactory(async () => next())
      const live = new TestServerTransport()
      await mgr.connect('srv_a', live)
      live.drop()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true, networkBlock: { kind: 'local-network-blocked', platform: 'darwin' }, nextAttemptAt: Date.now() + 4_000 })
      expect(mgr.lastStatusOf('srv_a')?.message).toContain('No route to host')
      expect(mgr.reassertHeldStatus('srv_a')).toMatchObject({ networkBlock: { kind: 'local-network-blocked' } })
      next = () => new TestServerTransport({ probeError: noAnswer() })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true })
      expect(mgr.lastStatusOf('srv_a')?.networkBlock).toBeUndefined()
      next = () => new TestServerTransport()
      await vi.advanceTimersByTimeAsync(8_000)
      expect(mgr.lastStatusOf('srv_a')?.phase).toBe('connected')
      expect(mgr.lastStatusOf('srv_a')?.networkBlock).toBeUndefined()
      await mgr.disposeAll()
    } finally {
      if (platform === undefined) delete process.env.CATE_E2E_CONNECT_PLATFORM
      else process.env.CATE_E2E_CONNECT_PLATFORM = platform
    }
  })

  it('T-U-23.3.10 the same block judged on Linux carries nothing: today\'s asleep status', async () => {
    vi.useFakeTimers()
    const platform = process.env.CATE_E2E_CONNECT_PLATFORM
    process.env.CATE_E2E_CONNECT_PLATFORM = 'linux'
    try {
      const mgr = new RuntimeManager()
      mgr.markFormConnect('srv_a')
      const blockedSsh = openSshFailure('ssh', 'matt@192.168.1.10', 'ssh: connect to host 192.168.1.10 port 22: No route to host', undefined, { address: '192.168.1.10', elapsedMs: 3 })
      await mgr.connect('srv_a', new TestServerTransport({ probeError: blockedSsh })).catch(() => {})
      expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true })
      expect(mgr.lastStatusOf('srv_a')?.networkBlock).toBeUndefined()
    } finally {
      if (platform === undefined) delete process.env.CATE_E2E_CONNECT_PLATFORM
      else process.env.CATE_E2E_CONNECT_PLATFORM = platform
    }
  })

  it('T-U-23.2.03 a refused attempt while reconnecting stays Reconnecting (the plain reason), not asleep', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const refused = new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Connection refused' } }, 'ssh-failed')
    mgr.setRemoteTransportFactory(async () => new TestServerTransport({ probeError: refused }))
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    live.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'reconnecting' })
    expect(mgr.lastStatusOf('srv_a')?.asleep).toBeUndefined()
    await mgr.disposeAll()
  })

  it('T-U-23.2.03 a first Connect with no answer: may be asleep, no automatic retry', async () => {
    const mgr = new RuntimeManager()
    mgr.markFormConnect('srv_a')
    await mgr.connect('srv_a', new TestServerTransport({ probeError: noAnswer() })).catch(() => {})
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true })
    expect(mgr.lastStatusOf('srv_a')?.nextAttemptAt).toBeUndefined()
    expect(mgr.isReconnecting('srv_a')).toBe(false)
  })

  it('T-U-23.2.03 quit there, after a drop: not running with Start it there; no retry starts it (Parked 4 A)', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const attempts = vi.fn(async (_id: string, _opts?: { startPolicy?: string }) => new TestServerTransport({ probeError: notRunningError('matt@home-mac', true) }))
    mgr.setRemoteTransportFactory(attempts)
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    live.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', quit: true })
    expect(mgr.isReconnecting('srv_a')).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    // One reconnect; after it only the looks every 10 s, none of which may start it
    // (Always-On Server Fixes REQ-022, T-U-23.3.28).
    expect(attempts.mock.calls.filter(([, opts]) => opts?.startPolicy !== 'never')).toHaveLength(1)
    expect(attempts.mock.calls.length).toBeGreaterThan(1)
    // A reload shows it as it is, without a new attempt (REQ-002 AC3 of sub-phase 1).
    expect(mgr.reassertHeldStatus('srv_a')).toMatchObject({ phase: 'notRunning', quit: true })
    await mgr.disposeAll()
  })

  it('T-U-23.2.03 nobody logged in and a start that failed are their own cards, held across a reload', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new TestServerTransport({ probeError: notLoggedInError('matt@home-mac') })).catch(() => {})
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', quit: false })
    await mgr.connect('srv_b', new TestServerTransport({ probeError: cantStartError('matt@home-mac') })).catch(() => {})
    expect(mgr.lastStatusOf('srv_b')).toMatchObject({ phase: 'cantStart' })
    expect(mgr.reassertHeldStatus('srv_b')).toMatchObject({ phase: 'cantStart' })
    expect(mgr.isReconnecting('srv_a') || mgr.isReconnecting('srv_b')).toBe(false)
  })

  it('T-U-23.2.07 outside the join contract: the update card with this computer\'s nothing to copy; never connected', async () => {
    const mgr = new RuntimeManager()
    const info = { side: 'server' as const, serverRelease: '0.0.9', localRelease: '0.1.0-dev.29', joined: true }
    await mgr.connect('srv_a', new TestServerTransport({ probeError: contractError(info) })).catch(() => {})
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'updateNeeded', updateNeeded: info })
    expect(mgr.isConnected('srv_a')).toBe(false)
  })

  it('T-U-23.2.07 a joined server keeps the server app\'s own release (the note), with nothing to remove or update', async () => {
    const mgr = new RuntimeManager()
    await mgr.connect('srv_a', new JoinedTestTransport())
    expect(mgr.lastStatusOf('srv_a')?.server).toStrictEqual({ setUpCopy: false, serverRelease: '0.1.0-dev.1', localRelease: '0.1.0-dev.29', processorsMatch: false, canSupply: false, joined: true })
    await mgr.disposeAll()
  })
})

describe('looking for a server quit there (Always-On Server Fixes REQ-022)', () => {
  afterEach(() => { vi.useRealTimers() })
  const quit = () => notRunningError('matt@home-mac', true)
  const noAnswer = () => openSshFailure('ssh', 'matt@home-mac', 'ssh: connect to host home-mac port 22: Operation timed out')

  /** A manager joined to srv_a whose server then quit there: the quit card shows. */
  async function quitCard(next: (opts?: { startPolicy?: string }) => RuntimeTransport) {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const builds = vi.fn(async (_id: string, opts?: { startPolicy?: string }) => next(opts))
    // The reconnect after the drop finds it quit there; every later build is a look.
    let first = true
    mgr.setRemoteTransportFactory(async (id, opts) => {
      if (first) { first = false; return new TestServerTransport({ probeError: quit() }) }
      return builds(id, opts)
    })
    const statuses: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _phase, _message, _ref, event) => { if (event) statuses.push(event) })
    const live = new TestServerTransport()
    await mgr.connect('srv_a', live)
    live.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    return { mgr, builds, statuses }
  }

  it('T-U-23.3.28 the quit card counts down to a look every 10 s; each look only joins, never starts it, and the card stays while nothing serves', async () => {
    const { mgr, builds, statuses } = await quitCard(() => new TestServerTransport({ probeError: quit() }))
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', quit: true, attempting: false, nextAttemptAt: Date.now() + 10_000 })
    expect(mgr.isLooking('srv_a')).toBe(true)
    expect(builds).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(builds).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(builds).toHaveBeenCalledTimes(1)
    expect(statuses.some(event => event.phase === 'notRunning' && event.attempting === true)).toBe(true)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', quit: true, attempting: false, nextAttemptAt: Date.now() + 10_000 })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(builds).toHaveBeenCalledTimes(31)
    // Every look is built so it can't start the server app; nothing else is asked.
    expect(builds.mock.calls.every(([, opts]) => opts?.startPolicy === 'never')).toBe(true)
    // While looking, only the quit card shows: never "connecting" or "reconnecting".
    const fromCard = statuses.slice(statuses.findIndex(event => event.phase === 'notRunning'))
    expect(fromCard.length).toBeGreaterThan(60)
    expect(fromCard.every(event => event.phase === 'notRunning')).toBe(true)
    // A reload shows the card with its countdown, without a look of its own.
    expect(mgr.reassertHeldStatus('srv_a')).toMatchObject({ phase: 'notRunning', quit: true, nextAttemptAt: Date.now() + 10_000 })
    expect(builds).toHaveBeenCalledTimes(31)
    await mgr.disposeAll()
  })

  it('T-U-23.3.28 the server serving again: the next look rejoins by itself and looking ends', async () => {
    let serving = false
    const { mgr, builds } = await quitCard(() => serving ? new TestServerTransport() : new TestServerTransport({ probeError: quit() }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('notRunning')
    serving = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('connected')
    expect(mgr.isConnected('srv_a')).toBe(true)
    expect(mgr.isLooking('srv_a')).toBe(false)
    expect(mgr.lastStatusOf('srv_a')?.nextAttemptAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(builds).toHaveBeenCalledTimes(2)
    await mgr.disposeAll()
  })

  it('T-U-23.3.28 a look that runs long: no second look starts until it ends', async () => {
    let release!: () => void
    const slow = new Promise<void>(resolve => { release = resolve })
    class SlowTransport extends TestServerTransport {
      override async findServerProgram(): Promise<ServerProgramProbe> { await slow; throw quit() }
    }
    const { mgr, builds } = await quitCard(() => new SlowTransport())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(builds).toHaveBeenCalledTimes(1)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', attempting: true })
    expect(mgr.lastStatusOf('srv_a')?.nextAttemptAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(builds).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', attempting: false, nextAttemptAt: Date.now() + 10_000 })
    await mgr.disposeAll()
  })

  it('T-U-23.3.28 another failure while looking shows its own card and looking ends (the reconnect takes over)', async () => {
    const { mgr } = await quitCard(() => new TestServerTransport({ probeError: noAnswer() }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'unreachable', asleep: true })
    expect(mgr.isLooking('srv_a')).toBe(false)
    expect(mgr.isReconnecting('srv_a')).toBe(true)
    await mgr.disposeAll()
  })

  it('T-U-23.3.28 the workspace closing ends looking: no more looks, no status', async () => {
    const { mgr, builds } = await quitCard(() => new TestServerTransport({ probeError: quit() }))
    await mgr.closeRemote('srv_a')
    expect(mgr.isLooking('srv_a')).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(builds).not.toHaveBeenCalled()
    expect(mgr.lastStatusOf('srv_a')).toBeUndefined()
  })

  it('T-U-23.3.28 Start it there: looking stops and a look already running ends first; the person\'s connect is the one that runs, and looking resumes only if the card is still the quit one', async () => {
    let release!: () => void
    const slow = new Promise<void>(resolve => { release = resolve })
    class SlowTransport extends TestServerTransport {
      override async findServerProgram(): Promise<ServerProgramProbe> { await slow; throw quit() }
    }
    const { mgr, builds } = await quitCard(() => new SlowTransport())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(builds).toHaveBeenCalledTimes(1)
    let held = false
    const holding = mgr.holdLooking('srv_a').then(end => { held = true; return end })
    await vi.advanceTimersByTimeAsync(0)
    expect(held).toBe(false) // waits for the running look
    release()
    const end = await holding
    expect(mgr.isLooking('srv_a')).toBe(false)
    // The countdown is gone while the person's connect runs; no look starts meanwhile.
    expect(mgr.lastStatusOf('srv_a')?.nextAttemptAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(builds).toHaveBeenCalledTimes(1)
    // The person's connect fails the same way: the card stays, and looking resumes.
    await mgr.connect('srv_a', new TestServerTransport({ probeError: quit() })).catch(() => {})
    end()
    expect(mgr.isLooking('srv_a')).toBe(true)
    // Started there this time: connected, and no look is left.
    const again = await mgr.holdLooking('srv_a')
    await mgr.connect('srv_a', new TestServerTransport())
    again()
    expect(mgr.isLooking('srv_a')).toBe(false)
    expect(mgr.lastStatusOf('srv_a')?.phase).toBe('connected')
    await mgr.disposeAll()
  })

  it('T-U-23.3.28 nobody logged in there (not the quit card): no looking', async () => {
    vi.useFakeTimers()
    const mgr = new RuntimeManager()
    const builds = vi.fn(async () => new TestServerTransport())
    mgr.setRemoteTransportFactory(builds)
    await mgr.connect('srv_a', new TestServerTransport({ probeError: notLoggedInError('matt@home-mac') })).catch(() => {})
    expect(mgr.lastStatusOf('srv_a')).toMatchObject({ phase: 'notRunning', quit: false })
    expect(mgr.isLooking('srv_a')).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(builds).not.toHaveBeenCalled()
  })
})

describe('T-U-23.3.30 why a joined terminal ended crosses the join (Always-On Server Fixes REQ-022)', () => {
  it('a terminal the server ends because its back end\'s connection closed reaches this computer with that reason; one exiting on its own, with none', async () => {
    const api = {
      process: {
        create: async (opts: { id: string }, _onData: unknown, onExit: (id: string, code: number, reason?: 'connectionClosed') => void) => {
          setTimeout(() => onExit(opts.id, opts.id === 'pty-dropped' ? -1 : 0, opts.id === 'pty-dropped' ? 'connectionClosed' : undefined), 0)
          return { id: opts.id, pid: 1, shell: '/bin/sh' }
        },
      },
    } as unknown as Runtime
    const mgr = new RuntimeManager()
    const runtime = await mgr.connect('srv_a', new TestServerTransport({ api }))
    const ended: Array<[string, number, string | undefined]> = []
    const exited = (count: number) => new Promise<void>(resolve => {
      const check = () => ended.length >= count ? resolve() : setTimeout(check, 5)
      check()
    })
    await runtime.process.create({ id: 'pty-dropped', cols: 80, rows: 24 } as never, () => {}, (id, code, reason) => { ended.push([id, code, reason]) })
    await exited(1)
    await runtime.process.create({ id: 'pty-done', cols: 80, rows: 24 } as never, () => {}, (id, code, reason) => { ended.push([id, code, reason]) })
    await exited(2)
    expect(ended).toStrictEqual([['pty-dropped', -1, 'connectionClosed'], ['pty-done', 0, undefined]])
    await mgr.disposeAll()
  })
})
