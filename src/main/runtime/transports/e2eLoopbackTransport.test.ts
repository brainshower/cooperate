// Remote connection — the E2E loopback server's hook can reach every card and dot state — Phase: 23, sub-phase 1 (REQ-005, REQ-010, REQ-021)
// Test Plan: none — the E2E hook that lets the Design Gaps register's states (DGAP-004…009) be rendered; not a plan row.
//
// CATE_E2E=1 only (RUNTIME_E2E_FAULT). The look runs real `sh` against a
// temporary home; the inner transport (the daemon this app extracts) is a fake.

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/', getPath: () => '/' } }))

import {
  E2eLoopbackTransport,
  LoopbackShell,
  clearLoopbackFaults,
  seedLoopbackCopy,
  setLoopbackFault,
  setLoopbackLink,
  setLoopbackProbeAs,
  setLoopbackRelease,
  setLoopbackSlow,
} from './e2eLoopbackTransport'
import { hostRuntimeTarget } from '../runtimeArtifacts'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { RUNTIME_PROTOCOL_VERSION } from '../../../runtime/protocol'
import type { LocalSubprocessTransport } from './localTransport'
import type { RuntimeChannel } from './transport'

const OTHER = hostRuntimeTarget() === 'linux-x64' ? 'linux-arm64' : 'linux-x64'
let home: string
let daemonOut: (chunk: string) => void

function fakeInner(): LocalSubprocessTransport {
  const channel: RuntimeChannel = {
    write: () => {},
    onData: (cb) => { daemonOut = (chunk) => cb(chunk) },
    onClose: () => {},
    kill: () => {},
  }
  return { bootstrap: vi.fn(async () => {}), launch: vi.fn(async () => channel), dispose: vi.fn(async () => {}) } as unknown as LocalSubprocessTransport
}
const loopback = (runtimeId = 'srv_loop') => new E2eLoopbackTransport(fakeInner(), { runtimeId, host: 'cate-e2e-loopback', home })

beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'loopback home ')) })
afterEach(() => {
  clearLoopbackFaults()
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

describe('REQ-010 the look answers as a server this computer can\'t copy to', () => {
  it('another processor with no copy there: update needed on the server, no release named', async () => {
    setLoopbackProbeAs({ processor: OTHER })
    const probe = await loopback().findServerProgram()
    expect(probe.decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'server', localRelease: RUNTIME_VERSION } })
    expect(probe.server).toMatchObject({ processorsMatch: false, canSupply: false })
  })

  it('an older and a newer own copy on that processor name the server side and this computer\'s side', async () => {
    setLoopbackProbeAs({ processor: OTHER })
    await seedLoopbackCopy({ release: '0.0.1-older', contract: RUNTIME_PROTOCOL_VERSION - 1, own: true, processor: OTHER, home })
    expect((await loopback().findServerProgram()).decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'server', serverRelease: '0.0.1-older', localRelease: RUNTIME_VERSION } })
    await seedLoopbackCopy({ release: '99.0.0', contract: RUNTIME_PROTOCOL_VERSION + 1, own: true, processor: OTHER, home })
    expect((await loopback().findServerProgram()).decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'computer', serverRelease: '99.0.0', localRelease: RUNTIME_VERSION } })
  })

  it('with no hook, or after clear, the look is this Mac\'s own and uses the copy already set up', async () => {
    setLoopbackProbeAs({ runtimeId: 'srv_other', processor: OTHER })
    expect((await loopback().findServerProgram()).decision).toMatchObject({ kind: 'use', release: RUNTIME_VERSION })
    setLoopbackProbeAs({ processor: OTHER })
    clearLoopbackFaults()
    const probe = await loopback().findServerProgram()
    expect(probe.decision).toMatchObject({ kind: 'use', release: RUNTIME_VERSION })
    expect(probe.server).toMatchObject({ processorsMatch: true })
  })
})

describe('REQ-021 the handshake reports another release', () => {
  const hello = { t: 'hello', runtimeVersion: RUNTIME_VERSION, protocolVersion: RUNTIME_PROTOCOL_VERSION }

  it('the first hello line carries the fake release; later lines pass through untouched', async () => {
    setLoopbackRelease({ release: '0.0.1-older' })
    const channel = await loopback().launch()
    const seen: string[] = []
    channel.onData((chunk) => seen.push(chunk.toString()))
    daemonOut(JSON.stringify(hello).slice(0, 10))
    expect(seen).toStrictEqual([]) // held until the line is whole
    daemonOut(`${JSON.stringify(hello).slice(10)}\n{"t":"res","id":1}\n`)
    daemonOut('{"t":"res","id":2}\n')
    const [first, ...rest] = seen.join('').split('\n')
    expect(JSON.parse(first)).toStrictEqual({ ...hello, runtimeVersion: '0.0.1-older' })
    expect(rest).toStrictEqual(['{"t":"res","id":1}', '{"t":"res","id":2}', ''])
  })

  it('a Set up clears it: the next launch reports this app\'s release', async () => {
    setLoopbackRelease({ release: '0.0.1-older' })
    const t = loopback()
    await t.bootstrap(RUNTIME_VERSION)
    const channel = await t.launch()
    const seen: string[] = []
    channel.onData((chunk) => seen.push(chunk.toString()))
    daemonOut(`${JSON.stringify(hello)}\n`)
    expect(JSON.parse(seen.join('').trim()).runtimeVersion).toBe(RUNTIME_VERSION)
  })
})

describe('REQ-005 slow and failing attempts last long enough to see', () => {
  it('a failing attempt fails only after its delay', async () => {
    setLoopbackFault('srv_loop', 'unreachable', 1, 200)
    const started = Date.now()
    await expect(loopback().findServerProgram()).rejects.toMatchObject({ code: 'ssh-not-accepting' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(190)
    expect((await loopback().findServerProgram()).decision.kind).toBe('use') // count 1: the next one connects
  })

  it('a failure set for every runtime (\'*\') fails any runtime without its own, for count attempts; its own one wins', async () => {
    setLoopbackFault('*', 'unreachable', 2)
    setLoopbackFault('srv_own', 'authFailed', 1)
    await expect(loopback('srv_a').findServerProgram()).rejects.toMatchObject({ code: 'ssh-not-accepting' })
    await expect(loopback('srv_own').findServerProgram()).rejects.not.toMatchObject({ code: 'ssh-not-accepting' })
    await expect(loopback('srv_b').findServerProgram()).rejects.toMatchObject({ code: 'ssh-not-accepting' })
    expect((await loopback('srv_c').findServerProgram()).decision.kind).toBe('use') // count 2 used up
  })

  it('a slow look holds every loopback runtime for count attempts, then stops', async () => {
    setLoopbackSlow({ ms: 200, count: 1 })
    const timer = vi.spyOn(globalThis, 'setTimeout')
    const started = Date.now()
    await loopback('srv_any').findServerProgram()
    expect(Date.now() - started).toBeGreaterThanOrEqual(190)
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 200)
    timer.mockClear()
    await loopback('srv_any').findServerProgram()
    expect(timer).not.toHaveBeenCalledWith(expect.any(Function), 200)
  })
})

describe('REQ-024 AC4 the slowed link: a round trip and a rate (the browser-pictures trial)', () => {
  /** Opens `cmd` through the joining copy's loopback shell; resolves with the data
   *  that came back, each piece with when it arrived, and when the channel closed. */
  async function through(cmd: string, send?: string): Promise<{ sentAt: number; pieces: Array<{ at: number; bytes: number; text: string }>; closedAt: number }> {
    const shell = new LoopbackShell({ runtimeId: 'srv_link', host: 'cate-e2e-loopback' })
    const channel = await shell.open(cmd)
    const pieces: Array<{ at: number; bytes: number; text: string }> = []
    const closed = new Promise<number>((resolve) => channel.onClose(() => resolve(Date.now())))
    channel.onData((chunk) => pieces.push({ at: Date.now(), bytes: chunk.length, text: chunk.toString() }))
    const sentAt = Date.now()
    if (send !== undefined) channel.write(send)
    const closedAt = await closed
    await shell.dispose()
    return { sentAt, pieces, closedAt }
  }

  it('a line sent and echoed back takes the delay each way, and arrives whole', async () => {
    setLoopbackLink({ runtimeId: 'srv_link', bytesPerSecond: null, delayMs: 60 })
    const { sentAt, pieces } = await through('head -n 1', 'ping\n')
    expect(pieces.map((piece) => piece.text).join('')).toBe('ping\n')
    expect(pieces[0].at - sentAt).toBeGreaterThanOrEqual(115)
  })

  it('with no delay the echo comes straight back', async () => {
    const { sentAt, pieces } = await through('head -n 1', 'ping\n')
    expect(pieces[0].at - sentAt).toBeLessThan(100)
  })

  it('server-to-screen data keeps its order and comes at the set rate, and the close waits for the last piece', async () => {
    setLoopbackLink({ runtimeId: 'srv_link', bytesPerSecond: 2_000_000, delayMs: 30 })
    const { pieces, closedAt } = await through(`node -e "process.stdout.write(Buffer.alloc(2000000, 97))"`)
    const total = pieces.reduce((sum, piece) => sum + piece.bytes, 0)
    expect(total).toBe(2_000_000)
    expect(pieces.map((piece) => piece.text).join('')).toBe('a'.repeat(2_000_000))
    // Timed from the first piece to the last, so starting node and the link's delay
    // don't count: the bytes after the first piece took about 1 s at 2 MB/s.
    expect(pieces.length).toBeGreaterThan(10)
    const first = pieces[0]
    const last = pieces.at(-1)!
    const rate = (total - first.bytes) / ((last.at - first.at) / 1000)
    expect(rate).toBeGreaterThan(1_800_000)
    expect(rate).toBeLessThan(2_200_000)
    expect(closedAt).toBeGreaterThanOrEqual(last.at)
  })
})
