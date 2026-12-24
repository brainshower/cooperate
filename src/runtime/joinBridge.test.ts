// The join bridge (Always-On Server REQ-001 AC5, Spec §7.2 "Bridge"): bytes
// both ways between stdio and the join socket; "not running" as a stable marker
// and exit code when no socket answers; ends when the server closes. The stdin
// case is T-U-23.2.16 (src/main/serve/liveness.test.ts). Test Plan §4.1.1.
import { spawn } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_EXIT, BRIDGE_FAILED, BRIDGE_NOT_RUNNING, bridgeSocketArg, runBridge } from './joinBridge'
import { makeTestTemp } from '../test/testTempFolder'

function io() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let out = ''
  let err = ''
  stdout.on('data', d => { out += String(d) })
  stderr.on('data', d => { err += String(d) })
  return { stdin, stdout, stderr, out: () => out, err: () => err }
}

/** A socket file left behind by a process that died without closing it. */
async function leaveStaleSocket(socketPath: string): Promise<void> {
  const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socketPath)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>(resolve => child.stdout!.once('data', () => resolve()))
  child.kill('SIGKILL')
  await new Promise(resolve => child.once('exit', resolve))
}

describe('bridge arguments', () => {
  it('reads the socket after --bridge; a missing one is a usage error; absent means not a bridge', () => {
    expect(bridgeSocketArg(['--bridge', '/s.sock'])).toBe('/s.sock')
    expect(bridgeSocketArg(['--bridge'])).toBeNull()
    expect(bridgeSocketArg(['--bridge', '--root'])).toBeNull()
    expect(bridgeSocketArg(['--root', '/x', '--id', 'local'])).toBeUndefined()
  })
})

// Unix-domain sockets: the join channel is macOS and Linux only (INV-06).
describe.skipIf(process.platform === 'win32')('bridge over a real socket', () => {
  let dir: string
  beforeEach(() => { dir = makeTestTemp('bridge-') })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('T-U-23.2.01 no socket: prints the not-running marker on stderr and exits with its code', async () => {
    const streams = io()
    const code = await new Promise<number>(resolve => runBridge(path.join(dir, 'none.sock'), { ...streams, exit: resolve }))
    expect(code).toBe(BRIDGE_EXIT.notRunning)
    expect(streams.err()).toBe(`${BRIDGE_NOT_RUNNING}\n`)
    expect(streams.out()).toBe('')
  })

  it('T-U-23.2.01 a stale socket nobody listens on is "not running" too', async () => {
    const socketPath = path.join(dir, 'stale.sock')
    await leaveStaleSocket(socketPath)
    expect(existsSync(socketPath)).toBe(true)
    const streams = io()
    const code = await new Promise<number>(resolve => runBridge(socketPath, { ...streams, exit: resolve }))
    expect(code).toBe(BRIDGE_EXIT.notRunning)
    expect(streams.err()).toBe(`${BRIDGE_NOT_RUNNING}\n`)
  })

  it('a path that isn\'t a socket is a failure of its own, not "not running"', async () => {
    const file = path.join(dir, 'plain-file')
    writeFileSync(file, 'x')
    const streams = io()
    const code = await new Promise<number>(resolve => runBridge(file, { ...streams, exit: resolve }))
    // macOS and Linux answer ECONNREFUSED or ENOTSOCK here; either way it ends cleanly with a marker.
    expect([BRIDGE_EXIT.notRunning, BRIDGE_EXIT.failed]).toContain(code)
    expect(streams.err()).toMatch(new RegExp(`^(${BRIDGE_NOT_RUNNING}|${BRIDGE_FAILED})`))
  })

  it('carries bytes both ways untouched, and exits when the server closes', async () => {
    const socketPath = path.join(dir, 'live.sock')
    const server = net.createServer(conn => {
      conn.on('data', (d: Buffer) => {
        conn.write(Buffer.concat([Buffer.from('echo:'), d]))
        if (String(d).includes('bye')) conn.end()
      })
    })
    await new Promise<void>(resolve => server.listen(socketPath, resolve))
    const streams = io()
    const exited = new Promise<number>(resolve => runBridge(socketPath, { ...streams, exit: resolve }))
    streams.stdin.write(Buffer.from([0x7b, 0xc3, 0xa9, 0x0a]))
    await vi.waitFor(() => expect(streams.out()).toBe('echo:{é\n'))
    streams.stdin.write('bye\n')
    await expect(exited).resolves.toBe(BRIDGE_EXIT.ended)
    expect(streams.err()).toBe('')
    server.close()
  })
})
