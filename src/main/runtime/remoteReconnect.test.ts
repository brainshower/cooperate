// Remote connection — reconnecting on its own — Phase: 23, sub-phase 1 (REQ-005, REQ-006)
// Test Plan: remote-connection §4.3.1, remote-connection §4.3.2, remote-connection §4.4.2

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageError } from '../../shared/i18n/messageError'
import type { RuntimeStatusEvent } from '../../shared/types'
import { RuntimeManager } from './runtimeManager'
import { RECONNECT_STEADY_MS, reconnectDelay, retryClass } from './remoteReconnect'
import { TestServerTransport } from './testServerTransport'

const ID = 'srv_reconnect'
const refused = () => new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'ssh: connect to host mbp port 22: Connection refused' } }, 'ssh-failed')
const signInRefused = () => new MessageError({ key: 'workspace:runtime.errors.ssh.authFailed', params: { target: 'mbp', detail: 'Permission denied (publickey).' } }, 'ssh-auth-failed')

interface Rig {
  mgr: RuntimeManager
  seen: RuntimeStatusEvent[]
  /** Times (ms since the drop) at which each attempt built its transport. */
  attempts: number[]
  made: TestServerTransport[]
  /** What the next attempts find. */
  next: { error?: () => Error; closed?: boolean }
}

async function connectedRig(): Promise<{ rig: Rig; first: TestServerTransport; t0: () => number }> {
  const mgr = new RuntimeManager()
  const rig: Rig = { mgr, seen: [], attempts: [], made: [], next: { error: refused } }
  let start = Date.now()
  mgr.setRemoteTransportFactory(async () => {
    if (rig.next.closed) return null
    rig.attempts.push(Date.now() - start)
    const t = new TestServerTransport(rig.next.error ? { probeError: rig.next.error() } : {})
    rig.made.push(t)
    return t
  })
  mgr.setStatusListener((_id, _phase, _m, _r, event) => { if (event) rig.seen.push(event) })
  const first = new TestServerTransport()
  await mgr.connect(ID, first)
  start = Date.now()
  return { rig, first, t0: () => start }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('remoteReconnect schedule (REQ-005)', () => {
  it('T-U-23.1.07 after a remote close, attempts run at 2, 4, 8, 16, 32 s, then every 60 s', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', attempting: false, droppedAt: Date.now(), nextAttemptAt: Date.now() + 2_000 })
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000 + 16_000 + 32_000 + 60_000 + 60_000)
    const gaps = rig.attempts.map((t, i) => t - (rig.attempts[i - 1] ?? 0))
    expect(gaps).toStrictEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000])
    expect(reconnectDelay(40)).toBe(RECONNECT_STEADY_MS)
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.07 each attempt builds a new transport from the saved connection and never installs; a success ends it, and the next drop starts over at 2 s', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    const fromDrop = rig.seen.length - 1
    await vi.advanceTimersByTimeAsync(2_000 + 4_000)
    expect(rig.made).toHaveLength(2)
    expect(new Set(rig.made).size).toBe(2)
    expect(rig.made.every(t => !t.bootstrapped)).toBe(true)
    rig.next.error = undefined
    await vi.advanceTimersByTimeAsync(8_000)
    expect(rig.mgr.isConnected(ID)).toBe(true)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)?.phase).toBe('connected')
    // While trying, the card never falls back to the first-connect "connecting".
    expect(rig.seen.slice(fromDrop).map(e => e.phase)).not.toContain('connecting')
    rig.made.at(-1)!.drop()
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', nextAttemptAt: Date.now() + 2_000 })
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.07 while an attempt runs, the status says so and carries no next time', async () => {
    const { rig, first } = await connectedRig()
    let release!: () => void
    rig.mgr.setRemoteTransportFactory(() => new Promise((resolve) => { release = () => resolve(new TestServerTransport({ probeError: refused() })) }))
    first.drop()
    const droppedAt = Date.now()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', attempting: true, droppedAt })
    expect(rig.seen.at(-1)?.nextAttemptAt).toBeUndefined()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', attempting: false, droppedAt, nextAttemptAt: Date.now() + 4_000 })
    await rig.mgr.disposeAll()
  })
})

describe('remoteReconnect Reconnect now and wake (REQ-005 AC5, AC6)', () => {
  it('T-U-23.1.10 Reconnect now runs at once, then the schedule resumes on failure', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    await vi.advanceTimersByTimeAsync(500)
    await expect(rig.mgr.reconnectNow(ID)).resolves.toBe(false)
    expect(rig.attempts).toStrictEqual([500])
    expect(rig.mgr.isReconnecting(ID)).toBe(true)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', nextAttemptAt: Date.now() + 4_000 })
    rig.next.error = undefined
    await expect(rig.mgr.reconnectNow(ID)).resolves.toBe(true)
    expect(rig.mgr.isConnected(ID)).toBe(true)
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.10 a resume-from-sleep or network-change signal runs an attempt at once, whatever the remaining wait', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000 + 16_000 + 32_000) // now waiting 60 s
    const before = rig.attempts.length
    rig.mgr.wakeReconnects()
    await vi.advanceTimersByTimeAsync(0)
    expect(rig.attempts).toHaveLength(before + 1)
    await rig.mgr.disposeAll()
  })
})

describe('remoteReconnect one schedule, close and Edit (REQ-005 AC7, AC8)', () => {
  it('T-U-23.1.11 one schedule per runtime id however many windows ask', async () => {
    const { rig, first } = await connectedRig()
    let release!: () => void
    rig.mgr.setRemoteTransportFactory(() => new Promise((resolve) => { rig.attempts.push(Date.now()); release = () => resolve(new TestServerTransport({ probeError: refused() })) }))
    first.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    // Three windows press Reconnect now while the attempt runs: they share it.
    const shared = [rig.mgr.reconnectNow(ID), rig.mgr.reconnectNow(ID), rig.mgr.reconnectNow(ID)]
    release()
    await expect(Promise.all(shared)).resolves.toStrictEqual([false, false, false])
    expect(rig.attempts).toHaveLength(1)
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.11 closing the workspace stops its retries', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    rig.mgr.cancelReconnect(ID)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(rig.attempts).toStrictEqual([])
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
  })

  it('T-U-23.1.11 a workspace closed between attempts (no saved connection) ends the schedule', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    rig.next.closed = true
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(rig.made).toStrictEqual([])
  })

  it('T-U-23.1.11 an Edit-driven connect pauses the schedule until it ends, then the schedule resumes', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    let release!: () => void
    const edit = new TestServerTransport({ probeError: refused() })
    const editRuns = new Promise<void>((resolve) => { release = resolve })
    const original = edit.findServerProgram.bind(edit)
    edit.findServerProgram = async () => { await editRuns; return original() }
    const editing = rig.mgr.reconnectNow(ID, edit)
    await vi.advanceTimersByTimeAsync(5 * 60_000) // no scheduled attempt fires meanwhile
    expect(rig.attempts).toStrictEqual([])
    release()
    await expect(editing).resolves.toBe(false)
    expect(rig.mgr.isReconnecting(ID)).toBe(true)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', attempting: false })
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.11 an Edit made while a scheduled attempt is running is the connect that decides; it runs with the new details once that attempt ends', async () => {
    const { rig, first } = await connectedRig()
    let releaseScheduled!: () => void
    const scheduled = new TestServerTransport({ probeError: refused() })
    const scheduledHeld = new Promise<void>((resolve) => { releaseScheduled = resolve })
    const look = scheduled.findServerProgram.bind(scheduled)
    scheduled.findServerProgram = async () => { await scheduledHeld; return look() }
    rig.mgr.setRemoteTransportFactory(async () => scheduled)
    first.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'reconnecting', attempting: true })

    // The person edits the sign-in details (same runtime id) while that attempt hangs.
    const edit = new TestServerTransport()
    const editing = rig.mgr.reconnectNow(ID, edit)
    await vi.advanceTimersByTimeAsync(0)
    expect(edit.probed).toBe(0) // one connect per id at a time
    releaseScheduled()
    await expect(editing).resolves.toBe(true)
    expect(edit.probed).toBe(1)
    expect(rig.mgr.isConnected(ID)).toBe(true)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)?.phase).toBe('connected')
    expect(scheduled.disposed).toBe(true)
    await rig.mgr.disposeAll()
  })

  it('T-U-23.1.11 a connection given with Reconnect now that is not used is closed, not left running', async () => {
    const { rig, first } = await connectedRig()
    let releaseScheduled!: () => void
    const scheduled = new TestServerTransport()
    const scheduledHeld = new Promise<void>((resolve) => { releaseScheduled = resolve })
    const look = scheduled.findServerProgram.bind(scheduled)
    scheduled.findServerProgram = async () => { await scheduledHeld; return look() }
    rig.mgr.setRemoteTransportFactory(async () => scheduled)
    first.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    const extra = new TestServerTransport()
    const pressing = rig.mgr.reconnectNow(ID, extra)
    releaseScheduled() // the scheduled attempt connects first
    await expect(pressing).resolves.toBe(true)
    expect(extra.probed).toBe(0)
    expect(extra.disposed).toBe(true)
    expect(scheduled.disposed).toBe(false) // the live connection's
    await rig.mgr.disposeAll()
  })
})

describe('remoteReconnect retry classes (REQ-006)', () => {
  it('T-U-23.1.12 refused, timeout, DNS failure, network down, a stopped server program and an unknown error keep trying', () => {
    const keep = [
      refused(),
      new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Operation timed out' } }, 'ssh-failed'),
      new MessageError({ key: 'workspace:runtime.errors.ssh.unresolved', params: { target: 'mbp', detail: 'Could not resolve hostname' } }, 'ssh-unresolved'),
      new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'mbp', detail: 'Network is unreachable' } }, 'ssh-failed'),
      new MessageError({ key: 'workspace:runtime.errors.processExited', params: { code: 1 } }, 'runtime-process-exited'),
      new MessageError({ key: 'workspace:runtime.errors.connectionClosed' }, 'runtime-connection-closed'),
      new Error('something nobody classified'),
    ]
    for (const error of keep) expect(retryClass(error)).toBe('keepTrying')
  })

  it('T-U-23.1.12 not set up, doesn\'t work, update needed, sign-in refused and identity changed stop', () => {
    expect(retryClass(new RuntimeManager.NotInstalled())).toBe('stop')
    expect(retryClass(signInRefused())).toBe('stop')
    expect(retryClass(new MessageError({ key: 'workspace:runtime.errors.ssh.hostKey', params: { target: 'mbp', detail: 'REMOTE HOST IDENTIFICATION HAS CHANGED' } }, 'ssh-host-key'))).toBe('stop')
  })

  it('T-U-23.1.12 a retry that finds sign-in refused stops at can\'t reach with its reason, and no countdown', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    rig.next.error = signInRefused
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'unreachable', messageRef: { key: 'workspace:runtime.errors.ssh.authFailed' } })
    expect(rig.seen.at(-1)?.nextAttemptAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(rig.attempts).toHaveLength(1)
  })

  it('T-U-23.1.12 a retry that finds no compatible server program stops at its card', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    rig.mgr.setRemoteTransportFactory(async () => new TestServerTransport({
      probe: { decision: { kind: 'incompatible', info: { serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', newer: 'computer' } }, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } },
    }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'incompatible', incompatible: { newer: 'computer' } })
  })

  it('T-U-23.1.40 a reconnect that finds "doesn\'t work with this computer" stops there and copies nothing', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    const made: TestServerTransport[] = []
    rig.mgr.setRemoteTransportFactory(async () => {
      const t = new TestServerTransport({
        probe: { decision: { kind: 'incompatible', info: { serverRelease: '0.1.0-dev.17', localRelease: '0.1.0-dev.18', newer: 'computer' } }, server: { setUpCopy: false, serverRelease: '0.1.0-dev.17', localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true } },
      })
      made.push(t)
      return t
    })
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(made).toHaveLength(1)
    expect(made[0].bootstrapped).toBe(false)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)?.phase).toBe('incompatible')
  })

  it('T-U-23.1.12 a retry that finds an update needed stops at its card, with no further attempts', async () => {
    const { rig, first } = await connectedRig()
    first.drop()
    let made = 0
    rig.mgr.setRemoteTransportFactory(async () => {
      made++
      return new TestServerTransport({
        probe: { decision: { kind: 'updateNeeded', info: { side: 'server', serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18' } }, server: { setUpCopy: false, serverRelease: '0.1.0-dev.12', localRelease: '0.1.0-dev.18', processorsMatch: false, canSupply: false } },
      })
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rig.mgr.isReconnecting(ID)).toBe(false)
    expect(rig.seen.at(-1)).toMatchObject({ phase: 'updateNeeded', updateNeeded: { side: 'server', serverRelease: '0.1.0-dev.12' } })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(made).toBe(1)
  })
})

describe('remoteReconnect first connect versus restore (REQ-006 AC1, AC5)', () => {
  it('T-U-23.1.13 a workspace restored at launch that can\'t be reached is reconnecting, not can\'t reach', async () => {
    const mgr = new RuntimeManager()
    const seen: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _p, _m, _r, event) => { if (event) seen.push(event) })
    mgr.setRemoteTransportFactory(async () => new TestServerTransport({ probeError: refused() }))
    await expect(mgr.connect(ID, new TestServerTransport({ probeError: refused() }))).rejects.toThrow()
    expect(seen.map(e => e.phase)).toStrictEqual(['connecting', 'reconnecting'])
    expect(mgr.isReconnecting(ID)).toBe(true)
    await mgr.disposeAll()
  })

  it('T-U-23.1.13 a first connect from the form that can\'t reach is can\'t reach, with no schedule; Retry from there stays so', async () => {
    const mgr = new RuntimeManager()
    const seen: RuntimeStatusEvent[] = []
    mgr.setStatusListener((_id, _p, _m, _r, event) => { if (event) seen.push(event) })
    mgr.markFormConnect(ID)
    await expect(mgr.connect(ID, new TestServerTransport({ probeError: refused() }))).rejects.toThrow()
    expect(seen.at(-1)?.phase).toBe('unreachable')
    expect(mgr.isReconnecting(ID)).toBe(false)
    await expect(mgr.connect(ID, new TestServerTransport({ probeError: refused() }))).rejects.toThrow()
    expect(mgr.isReconnecting(ID)).toBe(false)
    // Once connected, a later drop does reconnect on its own (REQ-006 AC6).
    const live = new TestServerTransport()
    await mgr.connect(ID, live)
    live.drop()
    expect(mgr.isReconnecting(ID)).toBe(true)
    await mgr.disposeAll()
  })
})
