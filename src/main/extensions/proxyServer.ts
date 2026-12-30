import { englishT } from '../../shared/i18n'
// =============================================================================
// Extension proxy server — one lazily-started Node http.Server bound to
// 127.0.0.1:0 that serves an enabled extension's panel.
//
// Routing is via an opaque per-(extensionId, workspaceId) routeToken so a
// relative asset request carries BOTH ids without re-parsing the query on every
// hit:
//
//   GET /ext/<routeToken>/             -> frontend entry html OR proxied server '/'
//   GET /ext/<routeToken>/<rel-path>   -> static asset OR proxied server path
//
// Two backends share this surface:
//   - FRONTEND-ONLY (manifest.frontend, no server): static files under the
//     extension's root dir, with path-traversal protection (Phase 1 behavior).
//   - SERVER-BACKED (manifest.server): every request (and WebSocket upgrade) is
//     reverse-proxied to the extension's own HTTP server, which runs on the
//     workspace's runtime host and is reached ONLY over a tunnel Duplex (3A).
//     The CATE_TOKEN bearer is injected here so the webview never holds it.
// =============================================================================

import http from 'http'
import path from 'path'
import { statSync } from 'fs'
import { randomBytes } from 'crypto'
import type { Duplex } from 'stream'
import { fileURLToPath } from 'url'
import log from '../logger'
import { pageLoads } from '../loadTimesLog'
import { extensionManager } from './ExtensionManager'
import { extensionServerManager, type PanelOwner } from './ExtensionServerManager'
import { openTunnelDuplex } from './serverTunnel'
import { parseLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { hostJoin } from '../../agent/main/codingDir'
import { getWorkspaceInfo } from '../workspaceManager'
import { extensionsPathOf } from '../serve/joinedExtensionsPath'
import type { Runtime } from '../runtime/types'
import type { ExtensionManifest } from '../../shared/extensions'
import type { MessageRef } from '../../shared/i18n'
import { refOf } from '../../shared/i18n/messageError'
import { installedExtensions } from './installedExtensions'
import { importedTails, PAGE_HEADER, pageTails, requestedBy, type FileLoad } from './joinedLoadProgress'
import { EXTENSION_PANEL_PARAMS, extensionPanelQuery } from '../../shared/extensionHostNames'
import {
  IMPLIED_EXTENSIONS, KIT_ROUTE, compilePanelModule, injectKitHead, isPanelModule, kitImportResolver, kitModuleNotAvailable,
  loadExtensionKit, stylesheetModule, throwingModule, type ExtensionKit,
} from './extensionKitServing'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

let server: http.Server | null = null
let startPromise: Promise<number> | null = null

// ---------------------------------------------------------------------------
// Route registry — a stable opaque token per (extensionId, workspaceId), so the
// path itself identifies the route (relative assets keep working) without
// leaking ids into the URL beyond an opaque handle.
// ---------------------------------------------------------------------------

interface Route {
  extensionId: string
  workspaceId: string
  /** The panels this route's address was given to: the only panel ids its pages may act as. */
  panels: Set<string>
  /** A joined screen's route (Always-On Server REQ-030): its own token, released with the screen. */
  screenId?: string
  /** A screen's route: whether that screen's changes go through now (REQ-020). Its writes are
   *  refused while it watches (REQ-030 AC9). */
  mayChange?: () => boolean
  /** This computer's route for a panel of a server app's own extension (REQ-030 AC2): every
   *  request goes on to the server's proxy, untouched by this computer's list or files. */
  joined?: JoinedTarget
}

/** Where a joined route's requests go: the server's proxy, through the join channel. */
export interface JoinedTarget {
  /** The joined server's runtime here: its `tunnel.open` reaches the server's loopback. */
  runtimeId: string
  /** The server's extension proxy port and the screen's route on it (`/ext/<token>/`). */
  proxyPort: number
  routePath: string
}

const routesByToken = new Map<string, Route>()
const tokenByPair = new Map<string, string>() // `${extensionId} ${workspaceId}` -> routeToken

function registerRoute(extensionId: string, workspaceId: string, panelId: string): string {
  const pair = `${extensionId} ${workspaceId}`
  const existing = tokenByPair.get(pair)
  if (existing) {
    routesByToken.get(existing)?.panels.add(panelId)
    return existing
  }
  const token = randomBytes(12).toString('hex')
  routesByToken.set(token, { extensionId, workspaceId, panels: new Set([panelId]) })
  tokenByPair.set(pair, token)
  return token
}

// ---------------------------------------------------------------------------
// Joined screens' routes (Always-On Server REQ-030, run log "Plan: extension
// mirroring"): one per (extension, workspace, screen), so a screen's address is
// its own and goes when the screen goes. Served exactly as the window's routes:
// this app's list check, its install's files, the kit, its program with its bearer.
// ---------------------------------------------------------------------------

function screenPair(extensionId: string, workspaceId: string, screenId: string): string {
  return `${extensionId} ${workspaceId} screen:${screenId}`
}

/** A screen's route for a panel it shows (`holdKey` names the screen's panel): the
 *  proxy's port and the route's path. The same screen's other panels of the
 *  extension share the route. */
export async function registerScreenRoute(args: {
  extensionId: string
  workspaceId: string
  screenId: string
  holdKey: string
  mayChange?: () => boolean
}): Promise<{ proxyPort: number; routePath: string }> {
  const { extensionId, workspaceId, screenId, holdKey, mayChange } = args
  const proxyPort = await ensureProxyServer()
  const pair = screenPair(extensionId, workspaceId, screenId)
  let token = tokenByPair.get(pair)
  const existing = token ? routesByToken.get(token) : undefined
  if (existing) {
    existing.panels.add(holdKey)
    if (mayChange) existing.mayChange = mayChange
  } else {
    token = randomBytes(12).toString('hex')
    routesByToken.set(token, { extensionId, workspaceId, panels: new Set([holdKey]), screenId, ...(mayChange ? { mayChange } : {}) })
    tokenByPair.set(pair, token)
  }
  return { proxyPort, routePath: `/ext/${token}/` }
}

function dropRoute(pair: string): void {
  const token = tokenByPair.get(pair)
  if (!token) return
  tokenByPair.delete(pair)
  routesByToken.delete(token)
}

/** A screen closed a panel: its route goes with the screen's last panel of the
 *  extension, so no late request on it starts a program that nothing holds. */
export function releaseScreenPanel(args: { extensionId: string; workspaceId: string; screenId: string; holdKey: string }): void {
  const pair = screenPair(args.extensionId, args.workspaceId, args.screenId)
  const token = tokenByPair.get(pair)
  const route = token ? routesByToken.get(token) : undefined
  if (!route) return
  route.panels.delete(args.holdKey)
  if (route.panels.size === 0) dropRoute(pair)
}

/** The screen left: every route of its goes. */
export function releaseScreenRoutes(screenId: string): void {
  for (const [token, route] of [...routesByToken]) {
    if (route.screenId !== screenId) continue
    routesByToken.delete(token)
    tokenByPair.delete(screenPair(route.extensionId, route.workspaceId, screenId))
  }
}

// ---------------------------------------------------------------------------
// This computer's routes for a joined server's own extensions (Always-On Server
// REQ-030, run log "Plan: extension mirroring" §2.2). The webview's address stays
// on this proxy's origin, with a token of this computer's per (extension,
// workspace); each request is passed through over the join channel's
// `tunnel.open` to the server's proxy, with `/ext/<token>/` swapped for the
// server's route. Nothing of this computer's list, files, programs or tokens is
// read or added.
// ---------------------------------------------------------------------------

function joinedPair(extensionId: string, workspaceId: string): string {
  return `${extensionId} ${workspaceId} joined`
}

/** The address of a joined panel on this proxy; the route's target is the server's latest answer. */
export async function registerJoinedRoute(args: {
  extensionId: string
  workspaceId: string
  panelId: string
  target: JoinedTarget
}): Promise<{ url: string; preloadPath: string }> {
  const { extensionId, workspaceId, panelId, target } = args
  const port = await ensureProxyServer()
  const pair = joinedPair(extensionId, workspaceId)
  let token = tokenByPair.get(pair)
  const route = token ? routesByToken.get(token) : undefined
  if (token && route) {
    route.panels.add(panelId)
    route.joined = { ...target }
  } else {
    token = randomBytes(12).toString('hex')
    routesByToken.set(token, { extensionId, workspaceId, panels: new Set([panelId]), joined: { ...target } })
    tokenByPair.set(pair, token)
  }
  const query = extensionPanelQuery({ extensionId, workspaceId, panelId })
  return { url: `http://127.0.0.1:${port}/ext/${token}/?${query}`, preloadPath: getCateHostPreloadPath() }
}

/** A joined panel closed here: the route goes with its last panel. */
export function releaseJoinedPanel(args: { extensionId: string; workspaceId: string; panelId: string }): void {
  const pair = joinedPair(args.extensionId, args.workspaceId)
  const token = tokenByPair.get(pair)
  const route = token ? routesByToken.get(token) : undefined
  if (!route) return
  route.panels.delete(args.panelId)
  if (route.panels.size === 0) dropRoute(pair)
}

/** The join to `runtimeId` dropped: its routes go, and a rejoin gives new tokens. */
export function releaseJoinedRoutes(runtimeId: string): void {
  for (const [token, route] of [...routesByToken]) {
    if (route.joined?.runtimeId !== runtimeId) continue
    routesByToken.delete(token)
    tokenByPair.delete(joinedPair(route.extensionId, route.workspaceId))
  }
}

/** The header the server's proxy sets on its refusal of a watching screen's write, so the joining
 *  app can nudge (a program's own answer never carries it: the proxy drops it from those). */
export const NOT_IN_CONTROL_HEADER = 'x-cooperate-not-in-control'
const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

let joinedNotInControl: ((workspaceId: string) => void) | null = null
/** Told when the server refused a write from this screen's joined panel for not being in control. */
export function onJoinedNotInControl(listener: ((workspaceId: string) => void) | null): void {
  joinedNotInControl = listener
}

/** A screen not in control (REQ-020) changes nothing through its panel's page either
 *  (REQ-030 AC9, T-U-23.2.35): a write is refused with 409 and the API's message. */
function refusedWhileWatching(req: http.IncomingMessage, res: http.ServerResponse, route: Route): boolean {
  if (!route.screenId || !route.mayChange || !WRITE_METHODS.has((req.method ?? 'GET').toUpperCase()) || route.mayChange()) return false
  // Answered once the body is read, so the connection stays usable for the page's next request.
  const answer = () => {
    if (res.headersSent) return
    res.writeHead(409, { 'content-type': 'application/json; charset=utf-8', [NOT_IN_CONTROL_HEADER]: '1' })
      .end(JSON.stringify({ ok: false, code: 'not-in-control', message: englishT('extensions:api.notInControl') }))
  }
  if (req.complete) answer()
  else req.once('end', answer).once('error', answer).resume()
  return true
}

/** True when the guest at `rawUrl` shows a joined server's extension: its calls are the server's to judge. */
export function guestOnJoinedRoute(rawUrl: string): boolean {
  let parsedUrl: URL
  try { parsedUrl = new URL(rawUrl) } catch { return false }
  const origin = getProxyOrigin()
  if (!origin || parsedUrl.origin !== origin) return false
  const parsed = parseExtPath(parsedUrl.pathname)
  return !!parsed && !!routesByToken.get(parsed.token)?.joined
}

/**
 * The server's proxy compiles an agent-built panel with root-absolute kit URLs under its own
 * route (`/ext/<serverToken>/__kit/…`, proxyServer's serveStatic). Through the pass-through
 * those reach this proxy, where the server's token is no route. They are taken as the kit of
 * the one joined route whose server route has that token, and of nothing else:
 *   - only a `__kit/` tail, and only plain HTTP (the kit has no WebSocket);
 *   - the server token is never added to this proxy's routes, so no page under it gets an
 *     identity, a panel or the cate.* API (identityForGuestUrl, guestOwnsPanel);
 *   - read from each route's current target, so a retarget or release ends it at once.
 */
function joinedKitRoute(token: string, tail: string): Route | null {
  if (!tail.startsWith(`${KIT_ROUTE}/`)) return null
  const matches: Route[] = []
  for (const route of routesByToken.values()) {
    if (route.joined && parseExtPath(route.joined.routePath)?.token === token) matches.push(route)
  }
  return matches.length === 1 ? matches[0]! : null
}

/** `/ext/<thisToken>/<tail>?q` on this proxy as the path on the server's: `<routePath><tail>?q`. */
export function joinedUpstreamPath(routePath: string, tail: string, rawUrl: string): string {
  const queryIdx = rawUrl.indexOf('?')
  const query = queryIdx >= 0 ? rawUrl.slice(queryIdx) : ''
  return (routePath.endsWith('/') ? routePath : `${routePath}/`) + tail + query
}

function joinedRuntime(target: JoinedTarget): Runtime | null {
  try { return runtimes.resolve(target.runtimeId) } catch { return null }
}

/** How long to wait before a file the link dropped is asked for again: as many tries more. */
const JOINED_RETRY_MS = [500, 1_500]

/** HTTP for a joined route: passed through to the server's proxy as it came, no bearer added. A GET
 *  that got no answer, or a file of code that came only in part, is asked for again (Remote Window
 *  Loading): on a poor link one lost file would leave the page unable to finish. */
async function passJoinedHttp(req: http.IncomingMessage, res: http.ServerResponse, route: Route, tail: string, mark: string | string[] | undefined): Promise<void> {
  if (req.method !== 'GET') { if (!await tryJoinedHttp(req, res, route, tail)) badGateway(res); return }
  const load = requestedBy(mark, tail)
  // Ends the count when the page stops waiting for the file; one that ended already stays as it ended.
  res.on('close', () => load.cancelled())
  for (let attempt = 0; ; attempt++) {
    if (await tryJoinedHttp(req, res, route, tail, load)) return
    if (attempt >= JOINED_RETRY_MS.length) break
    await new Promise(resolve => setTimeout(resolve, JOINED_RETRY_MS[attempt]))
    // The page went, or the join did (a rejoin opens the panel again).
    if (res.destroyed || ![...routesByToken.values()].includes(route)) break
  }
  load.failed()
  badGateway(res)
}

function badGateway(res: http.ServerResponse): void {
  try { res.writeHead(502).end('Bad gateway') } catch { /* already sent */ }
}

/** One try. False when nothing of an answer has reached the page, so it may be tried again. */
async function tryJoinedHttp(req: http.IncomingMessage, res: http.ServerResponse, route: Route, tail: string, load?: FileLoad): Promise<boolean> {
  const target = route.joined!
  const runtime = joinedRuntime(target)
  let duplex: Duplex
  try {
    if (!runtime) throw new Error('not-connected')
    duplex = await openTunnelDuplex(runtime, target.proxyPort)
  } catch (err) {
    log.warn('[extensions] joined route: the server\'s proxy can\'t be reached: %O', err)
    return false
  }
  const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${target.proxyPort}` }
  delete headers.authorization
  return await new Promise<boolean>(resolve => {
    const lost = (err: unknown): void => {
      log.warn('[extensions] joined route upstream error: %O', err)
      try { duplex.destroy() } catch { /* noop */ }
      // Part of it is with the page: end it, so the page sees a failed file and doesn't wait for the rest.
      if (res.headersSent) { load?.failed(); res.destroy() }
      resolve(res.headersSent)
    }
    const upstream = http.request(
      {
        createConnection: () => duplex as unknown as import('net').Socket,
        host: '127.0.0.1',
        port: target.proxyPort,
        method: req.method,
        path: joinedUpstreamPath(target.routePath, tail, req.url ?? ''),
        headers,
      },
      (upstreamRes) => {
        // The server refused a write from this screen while it watches: its control strip nudges.
        if (upstreamRes.statusCode === 409 && upstreamRes.headers[NOT_IN_CONTROL_HEADER]) {
          try { joinedNotInControl?.(route.workspaceId) } catch { /* window gone */ }
        }
        upstreamRes.on('error', lost)
        const type = String(upstreamRes.headers['content-type'] ?? '')
        const html = type.startsWith('text/html')
        // A module or stylesheet does nothing until it is whole, so it is kept until it is; so is a
        // page of a known length. One without may be sent bit by bit for as long as it is open.
        const whole = !!load && (/^(text|application)\/(javascript|css)\b/.test(type) || (html && upstreamRes.headers['content-length'] !== undefined))
        const readable = load && !upstreamRes.headers['content-encoding'] && (whole || html)
        const chunks: Buffer[] = []
        if (load) {
          upstreamRes.on('data', (chunk: Buffer) => { load.bytes(chunk.length); if (whole || readable) chunks.push(chunk) })
          upstreamRes.on('end', () => {
            const body = Buffer.concat(chunks)
            // Tailwind's own script holds the text of imports it never makes.
            if (readable && tail !== `${KIT_ROUTE}/tailwind.js`) load.found((html ? pageTails : importedTails)(body.toString('utf8'), tail))
            load.done()
            if (whole) { res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers); res.end(body); resolve(true) }
          })
        }
        if (whole) return
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
        resolve(true)
      },
    )
    upstream.on('error', lost)
    req.on('aborted', () => { try { upstream.destroy() } catch { /* noop */ } })
    res.on('close', () => { try { duplex.destroy() } catch { /* noop */ } })
    if (load) upstream.end()
    else req.pipe(upstream)
  })
}

/** A WebSocket upgrade for a joined route: the request re-sent on a tunnel to the server's proxy, then raw bytes both ways. */
async function passJoinedUpgrade(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer, target: JoinedTarget, tail: string): Promise<void> {
  const runtime = joinedRuntime(target)
  let upstream: Duplex
  try {
    if (!runtime) throw new Error('not-connected')
    upstream = await openTunnelDuplex(runtime, target.proxyPort)
  } catch (err) {
    log.warn('[extensions] joined route: ws upstream open failed: %O', err)
    clientSocket.destroy()
    return
  }
  pipeUpgrade(req, clientSocket, head, upstream, joinedUpstreamPath(target.routePath, tail, req.url ?? ''), { host: `127.0.0.1:${target.proxyPort}` }, ['authorization'])
}

/** Re-serialize an upgrade request on `upstream` with `path` and `set` headers (dropping `drop`), then pipe raw both ways. */
function pipeUpgrade(
  req: http.IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  upstream: Duplex,
  upstreamPath: string,
  set: Record<string, string>,
  drop: string[] = [],
): void {
  const headers: Record<string, string> = {}
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    headers[req.rawHeaders[i].toLowerCase()] = req.rawHeaders[i + 1]
  }
  for (const name of drop) delete headers[name]
  Object.assign(headers, set)
  const lines = [`${req.method} ${upstreamPath} HTTP/1.1`]
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`)
  lines.push('', '')
  upstream.write(lines.join('\r\n'))
  if (head && head.length > 0) upstream.write(head)

  const teardown = (): void => {
    try { clientSocket.destroy() } catch { /* noop */ }
    try { upstream.destroy() } catch { /* noop */ }
  }
  clientSocket.on('error', teardown)
  upstream.on('error', teardown)
  clientSocket.on('close', teardown)
  upstream.on('close', teardown)
  upstream.pipe(clientSocket)
  clientSocket.pipe(upstream)
}

/** Whether a route path is served now (tests). */
export function routeServed(routePath: string): boolean {
  const parsed = parseExtPath(routePath)
  return !!parsed && routesByToken.has(parsed.token)
}

/**
 * Resolve the AUTHORITATIVE (extensionId, workspaceId) for a guest webview from
 * its current URL. The proxy assigns the opaque routeToken in the path
 * (`/ext/<routeToken>/`) per (extensionId, workspaceId), so a guest can't forge
 * another extension's identity without knowing its random token — this is the
 * trusted source of identity, NOT the client-supplied query string the preload
 * forwards. The panelId in the query stays client-supplied (validated elsewhere).
 * Returns null when the URL isn't a known extension-proxy route.
 */
export function identityForGuestUrl(
  rawUrl: string,
): { extensionId: string; workspaceId: string } | null {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return null
  }
  // Security: the routeToken alone is not enough — a guest that navigates to
  // `https://attacker.com/ext/<validToken>/…` would otherwise resolve to the
  // extension's identity and get the full cate.* API. Only a URL served by THIS
  // proxy's own origin (127.0.0.1:<port>) is a trusted route.
  const origin = getProxyOrigin()
  if (!origin || parsedUrl.origin !== origin) return null
  const parsed = parseExtPath(parsedUrl.pathname)
  if (!parsed) return null
  const route = routesByToken.get(parsed.token)
  return route ? { extensionId: route.extensionId, workspaceId: route.workspaceId } : null
}

/**
 * Whether the guest at `rawUrl` may act as `panelId`. A guest names its own
 * panel in what it sends, and the host reads which item a panel shows from that
 * id, so the id is only taken when this proxy gave the guest's route to that
 * panel: a page can't name a panel of another extension or workspace and hear
 * its item's changes and context (REQ-021.3, .4).
 */
export function guestOwnsPanel(rawUrl: string, panelId: unknown): boolean {
  if (typeof panelId !== 'string' || panelId === '') return false
  let parsedUrl: URL
  try { parsedUrl = new URL(rawUrl) } catch { return false }
  const origin = getProxyOrigin()
  if (!origin || parsedUrl.origin !== origin) return false
  const parsed = parseExtPath(parsedUrl.pathname)
  return !!parsed && !!routesByToken.get(parsed.token)?.panels.has(panelId)
}

/** The frontend entry (relative) for an extension, defaulting to index.html. */
function frontendEntry(manifest: ExtensionManifest): string {
  return manifest.frontend && manifest.frontend.length > 0 ? manifest.frontend : 'index.html'
}

/**
 * Resolve a request's relative URL path to a host-absolute file inside `rootDir`,
 * or null if it would escape the root (path traversal → 403). The asset lives on
 * the workspace's runtime host, so join with the host's separator (native for
 * LOCAL — client == host — posix for remote daemons). The decoded URL path is
 * always posix; any absolute path or `..` segment is refused outright (rather
 * than silently collapsed) so a traversal attempt is a clear rejection.
 */
function resolveAssetPath(runtime: Runtime, rootDir: string, relPath: string): string | null {
  const decoded = decodeURIComponent(relPath)
  if (path.posix.isAbsolute(decoded)) return null
  const segments = decoded.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.length === 0) return null
  // Reject a `..` segment OR any segment carrying a native separator ('\\' or
  // '/'): the LOCAL runtime joins with the host's native separator (path.win32
  // on Windows), so a backslash-delimited segment like '..\\..\\secret' is ONE
  // non-'..' segment that would otherwise escape rootDir on a Windows host.
  if (segments.some((s) => s === '..' || s.includes('\\') || s.includes('/'))) return null
  const abs = hostJoin(runtime.id, rootDir, ...segments)
  // Final containment re-check with the host's path flavor (native for LOCAL,
  // posix for remote): the normalized join must stay inside rootDir — equal to
  // it, or under it followed by the separator.
  const p = runtime.id === LOCAL_RUNTIME_ID ? path : path.posix
  const normRoot = p.normalize(rootDir)
  const normAbs = p.normalize(abs)
  const rootWithSep = normRoot.endsWith(p.sep) ? normRoot : normRoot + p.sep
  if (normAbs !== normRoot && !normAbs.startsWith(rootWithSep)) return null
  return abs
}

// Asset cache, keyed by `<hostRootDir>\0<hostPath>`. Assets of a remote host
// come over base64 RPC, so caching avoids a round-trip per request; they change
// only when the extension is provisioned again, which clears the cache. A LOCAL
// extension is served from its source folder in place, where files change under
// us: a cached file is served only while the file on disk has the same
// modification time and size (Extensions REQ-019.2).
// Bounded by entry count; oldest-inserted evicted on overflow.
const ASSET_CACHE_MAX = 512
interface CachedAsset { data: Buffer; stamp: string | null }
const assetCache = new Map<string, CachedAsset>()

/** What tells one state of a local file from the next; null when it can't be read. */
function localStamp(abs: string): string | null {
  try { const stat = statSync(abs); return `${stat.mtimeMs}:${stat.size}` } catch { return null }
}

function cacheGet(key: string, stamp: string | null | undefined): Buffer | undefined {
  const cached = assetCache.get(key)
  if (!cached) return undefined
  if (stamp !== undefined && cached.stamp !== stamp) { assetCache.delete(key); return undefined }
  return cached.data
}

function cachePut(key: string, data: Buffer, stamp: string | null): void {
  if (assetCache.size >= ASSET_CACHE_MAX) {
    const oldest = assetCache.keys().next().value
    if (oldest !== undefined) assetCache.delete(oldest)
  }
  assetCache.set(key, { data, stamp })
}

/** Drop all cached static assets. Called when an extension's bytes change
 *  (install, replace, reload, remove) so nothing stale is served. */
export function clearStaticAssetCache(): void {
  assetCache.clear()
}

/** Parse `/ext/<routeToken>/<tail>` -> { token, tail } (tail has no leading /). */
function parseExtPath(pathname: string): { token: string; tail: string } | null {
  const match = /^\/ext\/([^/]+)\/(.*)$/.exec(pathname)
  if (!match) return null
  return { token: decodeURIComponent(match[1]), tail: match[2] }
}

// ---------------------------------------------------------------------------
// The UI kit (Extensions REQ-022) — only for an extension the agent built. Its
// folder holds source files and no build: the proxy compiles them, points their
// bare imports at the built kit under `/ext/<token>/__kit/`, and puts the kit
// head in the page (extensionKitServing.ts). Any other extension is served as
// its files are.
// ---------------------------------------------------------------------------

/** dist/extension-kit, beside dist/main (as getCateHostPreloadPath finds dist/preload). */
export function getExtensionKitDir(): string {
  const base =
    typeof __dirname !== 'undefined'
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url))
  return path.join(base, '../extension-kit')
}

let extensionKit: ExtensionKit | null = null
let kitMissingLogged = false

/** For tests: serve this kit instead of the built one. */
export function useExtensionKit(kit: ExtensionKit | null): void { extensionKit = kit }

/** The built kit when `extensionId` is an extension the agent built, else null. */
function kitFor(extensionId: string): ExtensionKit | null {
  if (installedExtensions().installed(extensionId)?.origin !== 'agent') return null
  extensionKit ??= loadExtensionKit(getExtensionKitDir())
  if (!extensionKit && !kitMissingLogged) {
    kitMissingLogged = true
    log.warn('[extensions] the UI kit is not built (%s); extensions are served without it', getExtensionKitDir())
  }
  return extensionKit
}

const JAVASCRIPT = 'text/javascript; charset=utf-8'

function sendScript(res: http.ServerResponse, body: string | Buffer): void {
  res.writeHead(200, { 'Content-Type': JAVASCRIPT, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(body)
}

/** `GET /ext/<token>/__kit/<file>`: a built kit file, or the module that says a library isn't in the kit. */
function serveKitFile(res: http.ServerResponse, kit: ExtensionKit, file: string, query: URLSearchParams): void {
  if (file === 'unavailable.js') {
    sendScript(res, throwingModule(kitModuleNotAvailable(query.get('name') ?? '')))
    return
  }
  const found = kit.file(file)
  if (!found) {
    res.writeHead(404).end('Not found')
    return
  }
  res.writeHead(200, { 'Content-Type': found.contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(found.data)
}

// ---------------------------------------------------------------------------
// Static (frontend-only) serving
// ---------------------------------------------------------------------------

async function serveStatic(
  res: http.ServerResponse,
  extensionId: string,
  workspaceId: string,
  manifest: ExtensionManifest,
  tail: string,
  routeToken: string,
  query: URLSearchParams,
): Promise<void> {
  const kit = kitFor(extensionId)
  if (kit && tail.startsWith(`${KIT_ROUTE}/`)) {
    serveKitFile(res, kit, tail.slice(KIT_ROUTE.length + 1), query)
    return
  }
  // Resolve the workspace's runtime, provision the extension onto that host, and
  // read assets through runtime.file — so a remote workspace's panel is served
  // from the remote host, with no isLocal branch (LOCAL is just another daemon).
  const { runtimeId } = parseLocator(getWorkspaceInfo(workspaceId)?.rootPath ?? '')
  let runtime: Runtime
  try {
    runtime = runtimes.resolve(runtimeId)
  } catch {
    res.writeHead(404).end('Runtime not connected')
    return
  }

  let rootDir: string
  try {
    rootDir = await extensionManager.ensureProvisioned(extensionId, runtime)
  } catch (err) {
    log.warn('[extensions] provision for static serve failed %s: %O', extensionId, err)
    res.writeHead(404).end('Extension not available')
    return
  }

  const relPath = tail.length === 0 ? frontendEntry(manifest) : tail
  const requested = resolveAssetPath(runtime, rootDir, relPath)
  if (!requested) {
    res.writeHead(403).end('Forbidden')
    return
  }
  const read = async (file: string): Promise<{ data: Buffer; cacheKey: string; stamp: string | null | undefined } | null> => {
    const cacheKey = `${rootDir}\0${file}`
    // The stamp is taken before the read, so a write during the read is seen next time.
    const stamp = runtime.id === LOCAL_RUNTIME_ID ? localStamp(file) : undefined
    let data: Buffer | undefined = cacheGet(cacheKey, stamp)
    if (!data) {
      try {
        data = await runtime.file.readBinary(file)
      } catch {
        return null
      }
      cachePut(cacheKey, data, stamp ?? null)
    }
    return { data, cacheKey, stamp }
  }
  let abs = requested
  let found = await read(abs)
  // `import './Chart'` in a kit panel: the source file it means.
  if (!found && kit && path.extname(abs) === '') {
    for (const ext of IMPLIED_EXTENSIONS) {
      found = await read(requested + ext)
      if (found) { abs = requested + ext; break }
    }
  }
  if (!found) {
    res.writeHead(404).end('Not found')
    return
  }
  let data = found.data
  const ext = path.extname(abs).toLowerCase()
  if (kit && (isPanelModule(abs) || (ext === '.css' && query.has('module')))) {
    // Compiled output is kept under the same stamp as the file it came from, so
    // a changed source file is compiled again (REQ-019.2).
    const kitUrl = `/ext/${encodeURIComponent(routeToken)}/${KIT_ROUTE}/`
    const compiledKey = `${found.cacheKey}\0${kitUrl}${ext === '.css' ? '\0module' : ''}`
    let compiled = cacheGet(compiledKey, found.stamp)
    if (!compiled) {
      compiled = Buffer.from(ext === '.css'
        ? stylesheetModule()
        : compilePanelModule(data.toString('utf8'), decodeURIComponent(relPath) + abs.slice(requested.length), kitImportResolver(kitUrl, kit.modules)))
      cachePut(compiledKey, compiled, found.stamp ?? null)
    }
    sendScript(res, compiled)
    return
  }
  if (kit && ext === '.html') {
    data = Buffer.from(injectKitHead(data.toString('utf8'), kit.head(`/ext/${encodeURIComponent(routeToken)}/${KIT_ROUTE}/`)))
  }
  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': contentTypeFor(abs),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }
  if (ext === '.html') {
    headers['Content-Security-Policy'] =
      "default-src 'self'; " +
      "script-src 'self'; " +
      "style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; " +
      "font-src 'self' data:; " +
      "connect-src 'self'; " +
      "frame-ancestors *"
  }
  res.writeHead(200, headers)
  res.end(data)
}

// ---------------------------------------------------------------------------
// Server-backed reverse proxy (HTTP) — forward over the tunnel Duplex with the
// CATE_TOKEN bearer injected.
// ---------------------------------------------------------------------------

async function proxyHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  extensionId: string,
  workspaceId: string,
  tail: string,
): Promise<void> {
  const { runtime, port, token } = await extensionServerManager.ensureServer(extensionId, workspaceId)
  const duplex = await openTunnelDuplex(runtime, port)
  // Strip the /ext/<routeToken> prefix; the upstream server sees a root-relative
  // path. Preserve the query string.
  const queryIdx = (req.url ?? '').indexOf('?')
  const query = queryIdx >= 0 ? (req.url ?? '').slice(queryIdx) : ''
  const upstreamPath = '/' + tail + query

  const upstream = http.request(
    {
      createConnection: () => duplex as unknown as import('net').Socket,
      host: '127.0.0.1',
      port,
      method: req.method,
      path: upstreamPath,
      headers: {
        ...req.headers,
        host: `127.0.0.1:${port}`,
        authorization: `Bearer ${token}`,
      },
    },
    (upstreamRes) => {
      // Only this proxy's own refusal names a screen not in control.
      delete upstreamRes.headers[NOT_IN_CONTROL_HEADER]
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
      upstreamRes.pipe(res)
    },
  )
  upstream.on('error', (err) => {
    log.warn('[extensions] upstream proxy error %s: %O', extensionId, err)
    try { res.writeHead(502).end('Bad gateway') } catch { /* already sent */ }
    try { duplex.destroy() } catch { /* noop */ }
  })
  req.on('aborted', () => { try { upstream.destroy() } catch { /* noop */ } })
  // Tear the tunnel Duplex down when the response finishes (or the client goes
  // away) — otherwise a keep-alive upstream leaves the Duplex, the tunnel connId,
  // and the daemon-side loopback socket leaked once per request.
  res.on('close', () => { try { duplex.destroy() } catch { /* noop */ } })
  req.pipe(upstream)
}

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const parsed = parseExtPath(url.pathname)
  if (!parsed) {
    res.writeHead(404).end('Not found')
    return
  }
  const mark = req.headers[PAGE_HEADER]
  delete req.headers[PAGE_HEADER]
  const route = routesByToken.get(parsed.token)
  if (!route) {
    // The kit of a joined server's agent-built extension: its pages name it under the server's token.
    const kitOf = joinedKitRoute(parsed.token, parsed.tail)
    if (kitOf) { await passJoinedHttp(req, res, kitOf, parsed.tail, mark); return }
    res.writeHead(404).end('Unknown route')
    return
  }
  // A joined server's extension: the server's proxy answers, never this computer's list (REQ-030 AC2).
  if (route.joined) {
    await passJoinedHttp(req, res, route, parsed.tail, mark)
    return
  }
  if (refusedWhileWatching(req, res, route)) return
  const { extensionId, workspaceId } = route
  if (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId)) {
    res.writeHead(403).end('Extension not enabled')
    return
  }
  const manifest = extensionManager.getManifest(extensionId)
  if (!manifest) {
    res.writeHead(404).end('Extension not found')
    return
  }

  if (manifest.server) {
    await proxyHttp(req, res, extensionId, workspaceId, parsed.tail)
    return
  }
  if (!parsed.tail) pageLoads.step(url.searchParams.get(EXTENSION_PANEL_PARAMS.panelId), 'page')
  await serveStatic(res, extensionId, workspaceId, manifest, parsed.tail, parsed.token, url.searchParams)
}

// ---------------------------------------------------------------------------
// WebSocket upgrade — raw pipe over the tunnel for server-backed routes.
// ---------------------------------------------------------------------------

async function handleUpgrade(
  req: http.IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const parsed = parseExtPath(url.pathname)
  if (!parsed) { clientSocket.destroy(); return }
  const route = routesByToken.get(parsed.token)
  if (!route) { clientSocket.destroy(); return }
  if (route.joined) {
    await passJoinedUpgrade(req, clientSocket, head, route.joined, parsed.tail)
    return
  }
  const { extensionId, workspaceId } = route
  const manifest = extensionManager.getManifest(extensionId)
  if (
    !manifest?.server ||
    !extensionManager.isKnown(extensionId) ||
    !extensionManager.isEnabled(extensionId)
  ) {
    clientSocket.destroy()
    return
  }

  let upstream: Duplex
  let token: string
  let port: number
  try {
    const ep = await extensionServerManager.ensureServer(extensionId, workspaceId)
    token = ep.token
    port = ep.port
    upstream = await openTunnelDuplex(ep.runtime, port)
  } catch (err) {
    log.warn('[extensions] ws upstream open failed %s: %O', extensionId, err)
    clientSocket.destroy()
    return
  }

  // Re-serialize the upgrade request with the prefix-stripped path + the
  // injected auth/host headers, then pipe both directions raw (don't parse WS
  // frames). The upstream server completes the handshake.
  const queryIdx = (req.url ?? '').indexOf('?')
  const query = queryIdx >= 0 ? (req.url ?? '').slice(queryIdx) : ''
  pipeUpgrade(req, clientSocket, head, upstream, '/' + parsed.tail + query, { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}` })
}

/** Start the proxy server if it isn't running. Returns the bound port. */
export async function ensureProxyServer(): Promise<number> {
  if (server) {
    const addr = server.address()
    if (addr && typeof addr === 'object') return addr.port
  }
  if (startPromise) return startPromise
  startPromise = new Promise<number>((resolve, reject) => {
    const s = http.createServer((req, res) => {
      handleRequest(req, res).catch((err) => {
        log.warn('[extensions] proxy request failed: %O', err)
        try { res.writeHead(500).end('Internal error') } catch { /* already sent */ }
      })
    })
    s.on('upgrade', (req, socket, head) => {
      handleUpgrade(req, socket as Duplex, head).catch((err) => {
        log.warn('[extensions] proxy upgrade failed: %O', err)
        try { (socket as Duplex).destroy() } catch { /* noop */ }
      })
    })
    s.on('error', (err) => {
      // Clear the cached promise so a later call retries rather than replaying
      // this same rejection forever.
      startPromise = null
      reject(err)
    })
    s.listen(0, '127.0.0.1', () => {
      server = s
      const addr = s.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      log.info('[extensions] proxy listening on 127.0.0.1:%d', port)
      resolve(port)
    })
  })
  return startPromise
}

/**
 * Absolute path to the BUILT extension host preload. electron-vite emits preload
 * bundles to `dist/preload/`, and the main bundle runs from `dist/main/`, so
 * the main preload is loaded as `<__dirname>/../preload/index.js`
 * (see windowFactory). The extension host preload ships alongside it as `extensionHost.js`.
 */
export function getCateHostPreloadPath(): string {
  const base =
    typeof __dirname !== 'undefined'
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url))
  return path.join(base, '../preload/extensionHost.js')
}

/**
 * Resolve the webview URL + preload path for one (extensionId, workspaceId,
 * panelId). Returns null if the extension is unknown or not enabled. For a
 * server-backed extension this joins the panel + ensures the server is READY
 * (awaiting spawn), so the URL is only returned once the server is up — and a
 * spawn/ready failure surfaces as `{ error }` for the panel to render.
 */
export async function getProxyUrlFor(args: {
  extensionId: string
  workspaceId: string
  panelId: string
  /** Who holds a server-backed extension's program while the page shows: the panel's window,
   *  or a stand-in screen (a screenshot). With none, nothing holds it and the page's requests
   *  start nothing (GAP-063). */
  sender?: PanelOwner
  /** The renderer's mount of the panel: its hold is that mount's (GAP-062). */
  mountId?: string
  /** The open's send order in its window, and whether its mount has closed since: decided where
   *  the hold is taken, under the program's lock (GAP-070). */
  order?: number
  closed?: () => boolean
}): Promise<{ url: string; preloadPath: string } | { error: string; messageRef?: MessageRef } | null> {
  const { extensionId, workspaceId, panelId, sender, mountId, order, closed } = args
  // A workspace joined to a server app that serves its own extensions, or whose hello isn't here
  // now, never takes this computer's path: not its list, its copy or its programs (Always-On
  // Server REQ-030 AC4, AC10; GAP-061). Its panels are opened by the server (joinedExtensions.ts).
  if (extensionsPathOf(workspaceId) !== 'own') {
    return { error: englishT('main:serve.joinFailed'), messageRef: { key: 'main:serve.joinFailed' } }
  }
  if (!extensionManager.isKnown(extensionId) || !extensionManager.isEnabled(extensionId)) {
    return null
  }
  const manifest = extensionManager.getManifest(extensionId)
  if (!manifest) return null

  // The code it was installed with is gone: say so, instead of a page that answers 404 (REQ-005).
  const registry = installedExtensions()
  const installed = registry.installed(extensionId)
  if (installed && await registry.filesMissing(installed)) {
    return { error: englishT('extensions:proxy.filesMissing'), messageRef: { key: 'extensions:states.broken.filesMissing' } }
  }

  const port = await ensureProxyServer()
  const routeToken = registerRoute(extensionId, workspaceId, panelId)

  // Server-backed: join the panel (registers the owner + cancels grace) and
  // ensure the server is READY before handing back the URL.
  if (manifest.server && sender) {
    try {
      // Past the crash budget a panel shows the error until its Reload restarts the program, as a
      // screen's does: a panel following the give-up (GAP-057) must not start it again.
      const held = await extensionServerManager.joinPanel(extensionId, workspaceId, panelId, sender, {
        keepError: true,
        ...(typeof mountId === 'string' ? { mount: mountId } : {}),
        ...(order !== undefined ? { order } : {}),
        ...(closed ? { closed } : {}),
      })
      // Its mount closed while it waited: no hold, no address (the panel isn't shown).
      if (held === null) return null
    } catch (err) {
      const ref = refOf(err)
      const error = err instanceof Error ? err.message : String(err)
      return ref ? { error, messageRef: ref } : { error }
    }
  }

  const query = extensionPanelQuery({ extensionId, workspaceId, panelId })
  const url = `http://127.0.0.1:${port}/ext/${routeToken}/?${query}`
  return { url, preloadPath: getCateHostPreloadPath() }
}

/** The proxy origin (scheme + host + port), or null if not started yet. Used to
 *  scope the guest CSP in webSecurity. */
export function getProxyOrigin(): string | null {
  if (!server) return null
  const addr = server.address()
  if (!addr || typeof addr !== 'object') return null
  return `http://127.0.0.1:${addr.port}`
}
