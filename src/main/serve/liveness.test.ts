// T-U-23.2.16 — liveness on the join channel (Always-On Server REQ-016 AC1,
// Spec §7.2 "Liveness"): pings every 15 s, the other side gone after three in a
// row go unanswered, within 60 s (fake time); and the bridge ends when its stdin
// closes. Test Plan §4.4.2.
import { rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MISSED_PINGS_LIMIT, PING_INTERVAL_MS, pongFor, startLiveness, type JoinPingFrame } from './liveness'
import { BRIDGE_EXIT, runBridge } from '../../runtime/joinBridge'
import { makeTestTemp } from '../../test/testTempFolder'

describe('liveness timing (fake time)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('T-U-23.2.16 pings every 15 s', () => {
    const pings: JoinPingFrame[] = []
    const live = startLiveness({ sendPing: frame => pings.push(frame), onGone: () => {} })
    vi.advanceTimersByTime(PING_INTERVAL_MS - 1)
    expect(pings).toStrictEqual([])
    vi.advanceTimersByTime(1)
    expect(pings).toStrictEqual([{ t: 'join-ping', n: 1 }])
    live.heard()
    vi.advanceTimersByTime(PING_INTERVAL_MS)
    expect(pings.map(p => p.n)).toStrictEqual([1, 2])
    live.stop()
    expect(PING_INTERVAL_MS).toBe(15_000)
    expect(MISSED_PINGS_LIMIT).toBe(3)
  })

  it('T-U-23.2.16 three missed pings mark the other side gone, within 60 s, once', () => {
    const onGone = vi.fn()
    const pings: JoinPingFrame[] = []
    startLiveness({ sendPing: frame => pings.push(frame), onGone })
    vi.advanceTimersByTime(59_999)
    expect(onGone).not.toHaveBeenCalled()
    expect(pings).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(onGone).toHaveBeenCalledExactlyOnceWith()
    vi.advanceTimersByTime(10 * PING_INTERVAL_MS)
    expect(onGone).toHaveBeenCalledExactlyOnceWith()
    expect(pings).toHaveLength(3)
  })

  it('T-U-23.2.16 an answer resets the count: a live side is never marked gone', () => {
    const onGone = vi.fn()
    const live = startLiveness({ sendPing: () => {}, onGone })
    for (let i = 0; i < 20; i += 1) {
      vi.advanceTimersByTime(2 * PING_INTERVAL_MS)
      live.heard()
    }
    expect(onGone).not.toHaveBeenCalled()
    live.stop()
  })

  it('T-U-23.2.16 two missed then an answer, then three more missed: gone 60 s after the last answer', () => {
    const onGone = vi.fn()
    const live = startLiveness({ sendPing: () => {}, onGone })
    vi.advanceTimersByTime(2 * PING_INTERVAL_MS + 1_000)
    live.heard()
    vi.advanceTimersByTime(58_000)
    expect(onGone).not.toHaveBeenCalled()
    vi.advanceTimersByTime(PING_INTERVAL_MS)
    expect(onGone).toHaveBeenCalledExactlyOnceWith()
  })

  it('a failing write counts as a ping not answered; stop ends it for good', () => {
    const onGone = vi.fn()
    const live = startLiveness({ sendPing: () => { throw new Error('closed') }, onGone })
    vi.advanceTimersByTime(4 * PING_INTERVAL_MS)
    expect(onGone).toHaveBeenCalledExactlyOnceWith()
    const quiet = vi.fn()
    const stopped = startLiveness({ sendPing: quiet, onGone: quiet })
    stopped.stop()
    vi.advanceTimersByTime(10 * PING_INTERVAL_MS)
    expect(quiet).not.toHaveBeenCalled()
    live.stop()
  })

  it('takes a shorter interval and limit (tests of the join pair use them)', () => {
    const onGone = vi.fn()
    startLiveness({ sendPing: () => {}, onGone, intervalMs: 100, missLimit: 2 })
    vi.advanceTimersByTime(300)
    expect(onGone).toHaveBeenCalledExactlyOnceWith()
  })

  it('answers a ping with a pong of the same number, and nothing else', () => {
    expect(pongFor({ t: 'join-ping', n: 4 })).toStrictEqual({ t: 'join-pong', n: 4 })
    expect(pongFor({ t: 'join-pong', n: 4 })).toBeNull()
    expect(pongFor({ t: 'join-ping', n: 'x' })).toBeNull()
  })
})

// The bridge runs on macOS and Linux servers only (Unix-domain socket, INV-06).
describe.skipIf(process.platform === 'win32')('the bridge ends when its stdin closes', () => {
  let dir: string
  beforeEach(() => { dir = makeTestTemp('bridge-') })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('T-U-23.2.16 stdin close closes the socket and exits 0', async () => {
    const socketPath = path.join(dir, 's.sock')
    const serverSaw: string[] = []
    let serverClosed!: () => void
    const closed = new Promise<void>(resolve => { serverClosed = resolve })
    const server = net.createServer(conn => {
      conn.on('data', d => serverSaw.push(String(d)))
      conn.on('close', serverClosed)
    })
    await new Promise<void>(resolve => server.listen(socketPath, resolve))
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const exited = new Promise<number>(resolve => runBridge(socketPath, { stdin, stdout, stderr, exit: resolve }))
    stdin.write('hello\n')
    await vi.waitFor(() => expect(serverSaw.join('')).toBe('hello\n'))
    stdin.end()
    await expect(exited).resolves.toBe(BRIDGE_EXIT.ended)
    await closed
    server.close()
  })
})
