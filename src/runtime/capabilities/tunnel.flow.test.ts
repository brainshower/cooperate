// =============================================================================
// Flow-control e2e for the tunnel capability (electron-free, no mocks). Stands up
// a localhost server that floods a large response, opens a tunnel to it, consumes
// the data slowly while sending acks, and asserts every byte arrives intact
// (round-trip integrity). The credit window (WINDOW_HIGH/LOW in tunnel.ts) pauses
// the source socket once enough is outstanding; acking eventually resumes it and
// delivers all bytes. We assert integrity + full delivery rather than exact pause
// timing (a strict pause assertion would be flaky).
// =============================================================================
// Test Plan: remote-connection §4.6.1

import { describe, it, expect, vi } from 'vitest'
import net from 'net'
import { createTunnelCapability } from './tunnel'

describe('tunnel capability — daemon→client flow control', () => {
  it('delivers a large flooded response intact when the client acks', async () => {
    // Server that immediately floods ~4 MiB (well past the 1 MiB window) on connect.
    const TOTAL = 4 * 1024 * 1024
    const payload = Buffer.alloc(TOTAL, 0)
    for (let i = 0; i < TOTAL; i++) payload[i] = i & 0xff // deterministic pattern
    const server = net.createServer((socket) => { socket.end(payload) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = addr && typeof addr === 'object' ? addr.port : 0

    const tunnel = createTunnelCapability()
    const received: Buffer[] = []
    let closed = false
    const closeGate = new Promise<void>((resolve) => {
      void tunnel.open(
        'c1',
        port,
        (connId, b64) => {
          const buf = Buffer.from(b64, 'base64')
          received.push(buf)
          // Consume slowly: ack after a short delay so the window has a chance to
          // fill and pause the source, then drains as acks arrive.
          setTimeout(() => tunnel.ack(connId, buf.length), 1)
        },
        () => { closed = true; resolve() },
      )
    })

    await closeGate
    expect(closed).toBe(true)
    const got = Buffer.concat(received)
    expect(got).toHaveLength(TOTAL)
    expect(got.equals(payload)).toBe(true) // every byte intact, in order

    tunnel.closeAll()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('ack on an unknown/closed conn is a no-op (no throw)', () => {
    const tunnel = createTunnelCapability()
    expect(() => tunnel.ack('nope', 1024)).not.toThrow()
  })
})

// -----------------------------------------------------------------------------
// The browser route (phase 23 REQ-015, Remote Connection Test Plan §4.6.1):
// `tunnel.connect` through the real RPC pair (RemoteRuntime → RpcServer → this
// capability), to an address the server program names itself.
// -----------------------------------------------------------------------------

describe('tunnel capability — the browser route (phase 23 REQ-015)', () => {
  it('T-I-23.1.16 opens a connection from the server program to a named host and carries data both ways', async () => {
    const { loopbackRuntime } = await import('../../main/runtime/testHarness')
    const { openRouteDuplex } = await import('../../main/extensions/serverTunnel')
    const { buildDaemonRuntime } = await import('./index')
    const { RUNTIME_FEATURES } = await import('../protocol')
    expect(RUNTIME_FEATURES).toContain('browser.route')

    // An echo server on the server's loopback, reached by NAME: the server
    // program resolves `localhost` itself, as it would a NAS name.
    const seen: string[] = []
    const echo = net.createServer((socket) => {
      socket.on('data', (buf) => { seen.push(buf.toString()); socket.write(`echo:${buf.toString()}`) })
    })
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve))
    const port = (echo.address() as net.AddressInfo).port
    const daemon = buildDaemonRuntime({ id: 'srv_route' })
    const runtime = loopbackRuntime(daemon.runtime, 'srv_route')
    const connect = vi.spyOn(daemon.runtime.tunnel, 'connect')

    const duplex = await openRouteDuplex(runtime, 'localhost', port)
    expect(connect).toHaveBeenCalledWith(expect.any(String), 'localhost', port, expect.any(Function), expect.any(Function))
    const reply = new Promise<string>((resolve) => duplex.once('data', (buf: Buffer) => resolve(buf.toString())))
    duplex.write('hello')
    await expect(reply).resolves.toBe('echo:hello')
    expect(seen).toStrictEqual(['hello'])

    // A port nothing listens on fails the open (the route answers it as refused).
    const closed = net.createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const deadPort = (closed.address() as net.AddressInfo).port
    await new Promise<void>((resolve) => closed.close(() => resolve()))
    await expect(openRouteDuplex(runtime, '127.0.0.1', deadPort)).rejects.toThrow(/ECONNREFUSED/)

    duplex.destroy()
    daemon.tunnel.closeAll()
    await new Promise<void>((resolve) => echo.close(() => resolve()))
  })
})
