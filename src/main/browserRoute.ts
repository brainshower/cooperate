// =============================================================================
// The browser route of a remote workspace (phase 23 REQ-015 to REQ-017,
// Requirements §7.4): its browser reaches what the server reaches.
//
// Each remote server (same user, host and port: `runtimeServerKey`) gets one
// SOCKS5 listener on this computer's 127.0.0.1, for the app's lifetime, and two
// stores (signed-in and research, `remotePartitionFor`) whose proxy is that
// listener with no direct bypass (`browserRouteProxyConfig`). Each connection
// Chromium opens through it becomes a `tunnel.connect` on a connected runtime of
// that server: the server program opens the TCP connection, resolving the name
// itself. The route rides the existing server connection, so it works the same
// over SSH, WSL and the E2E loopback host (INV-10).
//
// The runtime is picked per connection, so after a reconnect the next request
// simply uses the new connection (REQ-017 AC4). With no connected runtime, or a
// server program without the `browser.route` feature, the listener refuses the
// connection: the page fails to load and nothing goes direct (INV-03). A
// missing feature is remembered per server, so the panel's load error can say
// the server needs an update (REQ-020 AC4, `browserRouteNeedsServerUpdate`).
//
// Main alone picks a panel's store from its workspace (INV-04):
// `browserStoreFor` ignores the renderer's partition for a remote workspace and
// refuses a remote store for anything else.
// =============================================================================

import net from 'net'
import type { Duplex } from 'stream'
import log from './logger'
import { configureBrowserRoute } from './browserProxy'
import { openRouteDuplex } from './extensions/serverTunnel'
import { getWorkspaceInfo, listWorkspaces } from './workspaceManager'
import { runtimes } from './runtime/runtimeManager'
import type { Runtime } from './runtime/types'
import {
  RESEARCH_PARTITION,
  isRemoteBrowserPartition,
  remotePartitionFor,
} from '../shared/browserPartition'
import { isRemoteRuntimeConnection, runtimeServerKey, type RemoteRuntimeConnection } from '../shared/runtimeConnection'
import { isLocalLocator } from '../shared/runtimeLocator'
import type { BrowserJar } from '../shared/types'

// SOCKS5 (RFC 1928) constants.
const SOCKS_VERSION = 0x05
const NO_AUTH = 0x00
const NO_ACCEPTABLE_METHOD = 0xff
const CMD_CONNECT = 0x01
const ATYP_IPV4 = 0x01
const ATYP_DOMAIN = 0x03
const ATYP_IPV6 = 0x04

/** SOCKS5 reply codes the route answers with. */
export const SocksReply = {
  succeeded: 0x00,
  generalFailure: 0x01,
  networkUnreachable: 0x03,
  hostUnreachable: 0x04,
  connectionRefused: 0x05,
  commandNotSupported: 0x07,
  addressTypeNotSupported: 0x08,
} as const

/** Opens the server end of one routed connection, or rejects with the reply. */
export type RouteOpener = (host: string, port: number) => Promise<Duplex>

/** A failure the opener reports with a specific SOCKS reply. */
export class RouteRefusal extends Error {
  constructor(readonly reply: number, code: string) {
    super(code)
  }
}

/** The SOCKS reply for an error from the server's connect. */
export function socksReplyFor(error: unknown): number {
  if (error instanceof RouteRefusal) return error.reply
  const text = error instanceof Error ? `${(error as { code?: unknown }).code ?? ''} ${error.message}` : String(error)
  if (/ECONNREFUSED/.test(text)) return SocksReply.connectionRefused
  if (/ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ETIMEDOUT/.test(text)) return SocksReply.hostUnreachable
  if (/ENETUNREACH/.test(text)) return SocksReply.networkUnreachable
  return SocksReply.generalFailure
}

function reply(code: number): Buffer {
  // VER REP RSV ATYP(IPv4) BND.ADDR(0.0.0.0) BND.PORT(0)
  return Buffer.from([SOCKS_VERSION, code, 0x00, ATYP_IPV4, 0, 0, 0, 0, 0, 0])
}

/** The destination of a CONNECT request in `buf` (after the greeting), or
 *  `null` when more bytes are needed. `used` is the request's length. */
export function parseSocksRequest(buf: Buffer):
  | null
  | { ok: true; host: string; port: number; used: number }
  | { ok: false; reply: number } {
  if (buf.length < 5) return null
  if (buf[0] !== SOCKS_VERSION) return { ok: false, reply: SocksReply.generalFailure }
  if (buf[1] !== CMD_CONNECT) return { ok: false, reply: SocksReply.commandNotSupported }
  const atyp = buf[3]
  let host: string
  let at: number
  if (atyp === ATYP_IPV4) {
    if (buf.length < 10) return null
    host = [...buf.subarray(4, 8)].join('.')
    at = 8
  } else if (atyp === ATYP_DOMAIN) {
    const len = buf[4]
    if (buf.length < 5 + len + 2) return null
    host = buf.subarray(5, 5 + len).toString('utf8')
    at = 5 + len
  } else if (atyp === ATYP_IPV6) {
    if (buf.length < 22) return null
    const parts: string[] = []
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(4 + i).toString(16))
    host = parts.join(':')
    at = 20
  } else {
    return { ok: false, reply: SocksReply.addressTypeNotSupported }
  }
  return { ok: true, host, port: buf.readUInt16BE(at), used: at + 2 }
}

/**
 * Serve one SOCKS5 client socket: greet (no authentication), read its CONNECT,
 * open the server end with `open`, answer, then pipe both ways. Anything but a
 * well-formed CONNECT that opens is answered with a failure and closed: a
 * failure never turns into a direct connection.
 */
export function serveSocksClient(client: net.Socket, open: RouteOpener): void {
  let buffered = Buffer.alloc(0)
  let stage: 'greeting' | 'request' | 'opening' | 'piping' = 'greeting'
  const fail = (code: number): void => {
    stage = 'opening' // ignore further input
    try { client.end(reply(code)) } catch { client.destroy() }
  }
  client.on('error', () => { /* close follows */ })
  const onData = (chunk: Buffer): void => {
    buffered = Buffer.concat([buffered, chunk])
    if (stage === 'greeting') {
      if (buffered.length < 2) return
      const methods = buffered[1]
      if (buffered.length < 2 + methods) return
      if (buffered[0] !== SOCKS_VERSION) { client.destroy(); return }
      const offered = buffered.subarray(2, 2 + methods)
      buffered = buffered.subarray(2 + methods)
      if (!offered.includes(NO_AUTH)) {
        stage = 'opening'
        client.end(Buffer.from([SOCKS_VERSION, NO_ACCEPTABLE_METHOD]))
        return
      }
      client.write(Buffer.from([SOCKS_VERSION, NO_AUTH]))
      stage = 'request'
    }
    if (stage === 'request') {
      const request = parseSocksRequest(buffered)
      if (!request) return
      if (!request.ok) { fail(request.reply); return }
      const early = buffered.subarray(request.used)
      buffered = Buffer.alloc(0)
      stage = 'opening'
      client.pause()
      open(request.host, request.port).then((upstream) => {
        if (client.destroyed) { upstream.destroy(); return }
        stage = 'piping'
        client.off('data', onData)
        client.write(reply(SocksReply.succeeded))
        if (early.length) upstream.write(early)
        upstream.on('error', () => client.destroy())
        client.on('close', () => upstream.destroy())
        upstream.on('close', () => client.destroy())
        upstream.pipe(client)
        client.pipe(upstream)
        client.resume()
      }, (error: unknown) => {
        if (!client.destroyed) fail(socksReplyFor(error))
      })
    }
  }
  client.on('data', onData)
}

// ---- Routes per server -----------------------------------------------------

interface Route {
  server: net.Server
  port: Promise<number>
}

const routes = new Map<string, Route>()
/** Stores whose proxy is already the route, this run. */
const configured = new Map<string, Promise<void>>()
/** Route connections the server program opened, per runtime (E2E hook). */
const opened = new Map<string, number>()
/** Servers whose last route attempt found a server program without the
 *  `browser.route` feature (REQ-020 AC4). Any other outcome clears it, so an
 *  updated server program is never reported as lacking it. */
const lackingRoute = new Set<string>()

/** A connected runtime on `serverKey`, or null when none is. Only a live
 *  connection: a connect still in flight would hold the request, not fail it. */
function connectedRuntimeOn(serverKey: string): { runtimeId: string; runtime: Runtime } | null {
  for (const ws of listWorkspaces()) {
    const connection = ws.connection
    if (!isRemoteRuntimeConnection(connection) || runtimeServerKey(connection) !== serverKey) continue
    if (!runtimes.isConnected(connection.runtimeId)) continue
    try {
      return { runtimeId: connection.runtimeId, runtime: runtimes.resolve(connection.runtimeId) }
    } catch { /* dropped since */ }
  }
  return null
}

/** Open the server end of a routed connection through a runtime of `serverKey`. */
async function openOnServer(serverKey: string, host: string, port: number): Promise<Duplex> {
  const live = connectedRuntimeOn(serverKey)
  if (!live) {
    lackingRoute.delete(serverKey)
    throw new RouteRefusal(SocksReply.generalFailure, 'route-not-connected')
  }
  let duplex: Duplex
  try {
    duplex = await openRouteDuplex(live.runtime, host, port)
  } catch (error) {
    if (isFeatureMissing(error)) lackingRoute.add(serverKey)
    else lackingRoute.delete(serverKey)
    throw error
  }
  lackingRoute.delete(serverKey)
  opened.set(live.runtimeId, (opened.get(live.runtimeId) ?? 0) + 1)
  return duplex
}

/** The refusal a server program without a feature answers with (runtimeContract.ts). */
function isFeatureMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && code.startsWith('runtime-feature-missing:')
}

/** Whether the route of the remote store `partition` last failed because the
 *  server program lacks the `browser.route` feature: the panel then says the
 *  server needs an update, not that the page couldn't load (REQ-020 AC4). */
export function browserRouteNeedsServerUpdate(partition: string): boolean {
  for (const serverKey of lackingRoute) {
    if (partition === remotePartitionFor(serverKey, 'authenticated') || partition === remotePartitionFor(serverKey, 'research')) return true
  }
  return false
}

function routeFor(serverKey: string): Route {
  const existing = routes.get(serverKey)
  if (existing) return existing
  const server = net.createServer((client) => {
    serveSocksClient(client, (host, port) => openOnServer(serverKey, host, port).catch((error: unknown) => {
      log.info('[browserRoute] %s:%d through %s failed: %s', host, port, serverKey, error instanceof Error ? error.message : String(error))
      throw error
    }))
  })
  const port = new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      resolve(address && typeof address === 'object' ? address.port : 0)
    })
  })
  const route: Route = { server, port }
  routes.set(serverKey, route)
  // A listener that couldn't start is forgotten, so the next panel tries again.
  port.catch(() => { if (routes.get(serverKey) === route) routes.delete(serverKey) })
  return route
}

/** The store of a remote server for `jar`, its proxy set to the server's route. */
export async function openRemoteBrowserStore(connection: RemoteRuntimeConnection, jar: BrowserJar): Promise<string> {
  const serverKey = runtimeServerKey(connection)
  const partition = remotePartitionFor(serverKey, jar)
  let ready = configured.get(partition)
  if (!ready) {
    ready = routeFor(serverKey).port.then((port) => configureBrowserRoute(partition, port))
    configured.set(partition, ready)
    ready.catch(() => { if (configured.get(partition) === ready) configured.delete(partition) })
  }
  await ready
  return partition
}

/** The jar a renderer-chosen partition stands for. */
function jarOf(partition: string): BrowserJar {
  return partition === RESEARCH_PARTITION ? 'research' : 'authenticated'
}

/**
 * The store a browser panel runs in, decided by main (INV-04). `workspaceIds`
 * are the panel's workspace as the request names it and as the window report
 * has it; a remote one among them decides:
 *  - a remote workspace: its server's store for the panel's jar, routed through
 *    the server; the renderer's partition (and any proxy it implies) is ignored;
 *  - a remote workspace main can't place (no connection record): null, refused;
 *  - a local workspace: the renderer's partition, as before (INV-02), unless it
 *    names a remote server's store (refused).
 */
export async function browserStoreFor(request: {
  workspaceIds: ReadonlyArray<string | undefined>
  partition: string
  jar?: BrowserJar
}): Promise<string | null> {
  for (const id of request.workspaceIds) {
    const info = id ? getWorkspaceInfo(id) : undefined
    if (!info) continue
    if (isRemoteRuntimeConnection(info.connection)) {
      return openRemoteBrowserStore(info.connection, request.jar ?? jarOf(request.partition))
    }
    if (info.rootPath && !isLocalLocator(info.rootPath)) return null
  }
  if (isRemoteBrowserPartition(request.partition)) return null
  return request.partition
}

/** Every remote store opened this run (flushed before quit, REQ-016 AC2). */
export function remoteBrowserStores(): string[] {
  return [...configured.keys()]
}

/** E2E hook: how many route connections the server program opened for a runtime. */
export function routeConnectionCount(runtimeId: string): number {
  return opened.get(runtimeId) ?? 0
}

/** Close every route listener (quit, and tests). */
export function closeBrowserRoutes(): void {
  for (const route of routes.values()) {
    try { route.server.close() } catch { /* gone */ }
  }
  routes.clear()
  configured.clear()
  opened.clear()
  lackingRoute.clear()
}
