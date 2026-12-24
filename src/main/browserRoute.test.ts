// Remote Connection — the browser route through the server — Phase: 23, sub-phase 1 (REQ-015, REQ-016, REQ-017)
// Test Plan: remote-connection §4.6.1, remote-connection §4.6.2
//
// The route's SOCKS5 listener, driven by a hand-written SOCKS client, over a real
// RPC pair to the real tunnel capability. Only the workspace list, the runtime
// registry and the session proxy are stand-ins.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import net from 'net'

const h = vi.hoisted(() => ({
  workspaces: [] as Array<{ id: string; rootPath: string; connection?: unknown }>,
  connected: new Map<string, unknown>(),
  configureBrowserRoute: vi.fn(async (_partition: string, _port: number) => undefined),
}))

vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('./browserProxy', () => ({ configureBrowserRoute: h.configureBrowserRoute }))
vi.mock('./workspaceManager', () => ({
  listWorkspaces: () => h.workspaces,
  getWorkspaceInfo: (id: string) => h.workspaces.find(ws => ws.id === id),
}))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    isConnected: (id: string) => h.connected.has(id),
    resolve: (id: string) => {
      const runtime = h.connected.get(id)
      if (!runtime) throw new Error('not registered')
      return runtime
    },
  },
}))

import { browserRouteNeedsServerUpdate, browserStoreFor, closeBrowserRoutes, routeConnectionCount, SocksReply } from './browserRoute'
import { loopbackRuntime } from './runtime/testHarness'
import { buildDaemonRuntime } from '../runtime/capabilities'
import { RuntimeRpcClient } from './runtime/rpcClient'
import { RemoteRuntime } from './runtime/RemoteRuntime'
import { RpcServer } from '../runtime/rpcServer'
import { BROWSER_PARTITION, RESEARCH_PARTITION, remotePartitionFor } from '../shared/browserPartition'

const connection = { kind: 'server', runtimeId: 'srv_a', host: 'nas.local', user: 'fixture-user', port: 22, remotePath: '/fixture/remote-account/a' } as const
const SERVER_KEY = 'server:fixture-user@nas.local:22'

/** Ask the route for `host:port` as Chromium does (SOCKS5, no auth, name sent as is). */
async function socksConnect(routePort: number, host: string, port: number): Promise<{ reply: number; socket: net.Socket }> {
  const socket = net.connect(routePort, '127.0.0.1')
  await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('error', reject) })
  const read = (n: number) => new Promise<Buffer>((resolve, reject) => {
    let buf = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length >= n) { socket.off('data', onData); if (buf.length > n) socket.unshift(buf.subarray(n)); resolve(buf.subarray(0, n)) }
    }
    socket.on('data', onData)
    socket.once('close', () => reject(new Error(`closed after ${buf.length} bytes`)))
  })
  socket.write(Buffer.from([5, 1, 0]))
  expect([...await read(2)]).toStrictEqual([5, 0])
  const name = Buffer.from(host)
  const portBytes = Buffer.alloc(2); portBytes.writeUInt16BE(port)
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, portBytes]))
  const answer = await read(10)
  return { reply: answer[1], socket }
}

/** The route's listening port, from the proxy main set on the server's store. */
async function routePort(): Promise<number> {
  await browserStoreFor({ workspaceIds: ['ws-remote'], partition: BROWSER_PARTITION })
  return h.configureBrowserRoute.mock.calls.at(-1)![1]
}

let echo: net.Server
let echoPort = 0
let daemons: Array<{ tunnel: { closeAll(): void } }> = []

beforeEach(async () => {
  h.workspaces = [
    { id: 'ws-local', rootPath: '/fixture/local-account/local' },
    { id: 'ws-remote', rootPath: 'cooperate-runtime://srv_a/fixture/remote-account/a', connection },
  ]
  h.connected.clear()
  h.configureBrowserRoute.mockClear()
  echo = net.createServer(socket => socket.on('data', buf => socket.write(`echo:${buf.toString()}`)))
  await new Promise<void>(resolve => echo.listen(0, '127.0.0.1', resolve))
  echoPort = (echo.address() as net.AddressInfo).port
})

afterEach(async () => {
  closeBrowserRoutes()
  for (const daemon of daemons) daemon.tunnel.closeAll()
  daemons = []
  await new Promise<void>(resolve => echo.close(() => resolve()))
})

function connectServer(runtimeId = 'srv_a'): void {
  const daemon = buildDaemonRuntime({ id: runtimeId })
  daemons.push(daemon)
  h.connected.set(runtimeId, loopbackRuntime(daemon.runtime, runtimeId))
}

describe('browserRoute: the route through the server (phase 23 REQ-015, REQ-017)', () => {
  it('T-U-23.1.32 carries a connection to the server\'s localhost, by name, through the server program and counts it', async () => {
    connectServer()
    const port = await routePort()
    const { reply, socket } = await socksConnect(port, 'localhost', echoPort)
    expect(reply).toBe(SocksReply.succeeded)
    const answer = new Promise<string>(resolve => socket.once('data', (buf: Buffer) => resolve(buf.toString())))
    socket.write('ping')
    await expect(answer).resolves.toBe('echo:ping')
    expect(routeConnectionCount('srv_a')).toBe(1)
    socket.destroy()
  })

  it('T-U-23.1.32 refuses every connection while the server isn\'t connected; the next one after a reconnect goes through', async () => {
    const port = await routePort()
    const refused = await socksConnect(port, 'localhost', echoPort)
    expect(refused.reply).toBe(SocksReply.generalFailure)
    refused.socket.destroy()
    expect(routeConnectionCount('srv_a')).toBe(0)

    connectServer()
    const after = await socksConnect(port, 'localhost', echoPort)
    expect(after.reply).toBe(SocksReply.succeeded)
    after.socket.destroy()
  })

  it('T-U-23.1.32 a server program without the browser.route feature is never asked: the connection is refused', async () => {
    const daemon = buildDaemonRuntime({ id: 'srv_a' })
    daemons.push(daemon)
    const connect = vi.spyOn(daemon.runtime.tunnel, 'connect')
    // A contract-3 program that lists no features.
    // eslint-disable-next-line prefer-const
    let client!: RuntimeRpcClient
    const server = new RpcServer(daemon.runtime, line => client.handleChunk(line), { hello: { features: [] } })
    client = new RuntimeRpcClient(line => server.handleChunk(line))
    server.start()
    h.connected.set('srv_a', new RemoteRuntime('srv_a', client))

    const port = await routePort()
    const { reply, socket } = await socksConnect(port, 'localhost', echoPort)
    expect(reply).toBe(SocksReply.generalFailure)
    expect(connect).not.toHaveBeenCalled()
    socket.destroy()
    // The panel's load error is told why: the server needs an update (REQ-020 AC4),
    // for both of that server's stores, and no other server's.
    expect(browserRouteNeedsServerUpdate(remotePartitionFor(SERVER_KEY, 'authenticated'))).toBe(true)
    expect(browserRouteNeedsServerUpdate(remotePartitionFor(SERVER_KEY, 'research'))).toBe(true)
    expect(browserRouteNeedsServerUpdate(remotePartitionFor('server:fixture-user@other.local:22'))).toBe(false)
    expect(browserRouteNeedsServerUpdate(BROWSER_PARTITION)).toBe(false)

    // Once an updated server program is connected, it is never reported as lacking it.
    connectServer()
    const after = await socksConnect(port, 'localhost', echoPort)
    expect(after.reply).toBe(SocksReply.succeeded)
    after.socket.destroy()
    expect(browserRouteNeedsServerUpdate(remotePartitionFor(SERVER_KEY))).toBe(false)
  })

  it('T-U-23.1.32 a route refused for any other reason never reports a server update', async () => {
    const port = await routePort()
    const refused = await socksConnect(port, 'localhost', echoPort)
    expect(refused.reply).toBe(SocksReply.generalFailure)
    refused.socket.destroy()
    expect(browserRouteNeedsServerUpdate(remotePartitionFor(SERVER_KEY))).toBe(false)
  })

  it('T-U-23.1.32 a closed port on the server is answered as refused', async () => {
    connectServer()
    const port = await routePort()
    const closed = net.createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const deadPort = (closed.address() as net.AddressInfo).port
    await new Promise<void>(resolve => closed.close(() => resolve()))
    const { reply, socket } = await socksConnect(port, '127.0.0.1', deadPort)
    expect(reply).toBe(SocksReply.connectionRefused)
    socket.destroy()
  })
})

describe('browserRoute: main picks the store (phase 23 REQ-016, INV-04)', () => {
  // Covers: T-U-23.1.31
  it('a remote workspace gets its server\'s store for the jar; a renderer partition never decides it', async () => {
    await expect(browserStoreFor({ workspaceIds: ['ws-remote'], partition: BROWSER_PARTITION, jar: 'research' })).resolves
      .toBe(remotePartitionFor(SERVER_KEY, 'research'))
    // A renderer naming a proxy partition, or a local workspace's store, still gets the server's.
    await expect(browserStoreFor({ workspaceIds: ['ws-remote'], partition: 'persist:browser-proxy-abc', jar: 'authenticated' })).resolves
      .toBe(remotePartitionFor(SERVER_KEY, 'authenticated'))
    // The request naming a local workspace can't argue the report's remote one away.
    await expect(browserStoreFor({ workspaceIds: ['ws-local', 'ws-remote'], partition: RESEARCH_PARTITION })).resolves
      .toBe(remotePartitionFor(SERVER_KEY, 'research'))
    // Each store's proxy was set to the one route of that server, once per store.
    expect(h.configureBrowserRoute.mock.calls.map(call => call[0]).sort())
      .toStrictEqual([remotePartitionFor(SERVER_KEY, 'authenticated'), remotePartitionFor(SERVER_KEY, 'research')].sort())
    expect(new Set(h.configureBrowserRoute.mock.calls.map(call => call[1])).size).toBe(1)
  })

  // Covers: T-U-23.1.31
  it('local workspaces keep the renderer\'s partition; a server\'s store is refused for them, and a remote root with no connection record is refused', async () => {
    await expect(browserStoreFor({ workspaceIds: ['ws-local'], partition: BROWSER_PARTITION })).resolves.toBe(BROWSER_PARTITION)
    await expect(browserStoreFor({ workspaceIds: ['ws-local'], partition: 'persist:browser-proxy-abc' })).resolves.toBe('persist:browser-proxy-abc')
    await expect(browserStoreFor({ workspaceIds: [undefined], partition: RESEARCH_PARTITION })).resolves.toBe(RESEARCH_PARTITION)
    await expect(browserStoreFor({ workspaceIds: ['ws-local'], partition: remotePartitionFor(SERVER_KEY) })).resolves.toBeNull()
    h.workspaces.push({ id: 'ws-half', rootPath: 'cooperate-runtime://srv_b/x' })
    await expect(browserStoreFor({ workspaceIds: ['ws-half'], partition: BROWSER_PARTITION })).resolves.toBeNull()
    expect(h.configureBrowserRoute).not.toHaveBeenCalled()
  })

  it('T-U-23.1.48 two servers keep separate stores and routes; two folders on one server share one', async () => {
    const other = { kind: 'server', runtimeId: 'srv_b', host: 'build.example', user: 'fixture-user', port: 22, remotePath: '/srv/b' } as const
    h.workspaces.push(
      { id: 'ws-remote-sibling', rootPath: 'cooperate-runtime://srv_a/fixture/remote-account/other', connection: { ...connection, remotePath: '/fixture/remote-account/other' } },
      { id: 'ws-other-server', rootPath: 'cooperate-runtime://srv_b/srv/b', connection: other },
    )
    connectServer('srv_a')
    connectServer('srv_b')
    const storeA = await browserStoreFor({ workspaceIds: ['ws-remote'], partition: BROWSER_PARTITION, jar: 'authenticated' })
    const storeSibling = await browserStoreFor({ workspaceIds: ['ws-remote-sibling'], partition: BROWSER_PARTITION, jar: 'authenticated' })
    const storeB = await browserStoreFor({ workspaceIds: ['ws-other-server'], partition: BROWSER_PARTITION, jar: 'authenticated' })
    const researchB = await browserStoreFor({ workspaceIds: ['ws-other-server'], partition: RESEARCH_PARTITION, jar: 'research' })
    expect(storeSibling).toBe(storeA)
    expect(storeB).toBe(remotePartitionFor('server:fixture-user@build.example:22', 'authenticated'))
    expect(new Set([storeA, storeB, researchB, BROWSER_PARTITION, RESEARCH_PARTITION]).size).toBe(5)

    // Each store's proxy is its own server's route: a connection through B's reaches B's program only.
    const portOf = (partition: string | null) => h.configureBrowserRoute.mock.calls.find(call => call[0] === partition)![1]
    expect(portOf(storeB)).not.toBe(portOf(storeA))
    expect(portOf(researchB)).toBe(portOf(storeB))
    const { reply, socket } = await socksConnect(portOf(storeB), 'localhost', echoPort)
    expect(reply).toBe(SocksReply.succeeded)
    socket.destroy()
    expect(routeConnectionCount('srv_b')).toBe(1)
    expect(routeConnectionCount('srv_a')).toBe(0)
  })
})
