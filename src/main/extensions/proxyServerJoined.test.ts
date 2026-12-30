// Always-On Server REQ-030 AC2, AC3 (run log "Plan: extension mirroring", build step 2).
// Test Plan §4.11, T-U-23.2.34: this computer's extension proxy only passes a joined
// route's traffic through. The laptop's proxy is the real one; the join channel's
// `tunnel.open` is a socket to a real local HTTP server standing in for the server's
// proxy (with a raw WebSocket echo). This computer's list, files and programs are spies
// that must never be called.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import http from 'http'
import net from 'net'
import type { AddressInfo } from 'net'

const h = vi.hoisted(() => ({
  serverPort: 0,
  tunnelFails: false,
  tunnelFailures: 0,
  tunnelOpens: [] as Array<{ runtimeId: string; port: number }>,
  isKnown: vi.fn(() => true),
  isEnabled: vi.fn(() => true),
  getManifest: vi.fn(() => ({ id: 'x', name: 'X', server: { command: 'node server.js' } })),
  ensureProvisioned: vi.fn(async () => '/never'),
  ensureServer: vi.fn(async () => { throw new Error('never') }),
  joinPanel: vi.fn(),
  installed: vi.fn(() => undefined),
}))

vi.mock('./ExtensionManager', () => ({
  extensionManager: { isKnown: h.isKnown, isEnabled: h.isEnabled, getManifest: h.getManifest, ensureProvisioned: h.ensureProvisioned },
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: { ensureServer: h.ensureServer, joinPanel: h.joinPanel } }))
vi.mock('./installedExtensions', () => ({ installedExtensions: () => ({ installed: h.installed, filesMissing: h.installed }) }))
vi.mock('./serverTunnel', () => ({
  openTunnelDuplex: async (runtime: { id: string }, port: number) => {
    h.tunnelOpens.push({ runtimeId: runtime.id, port })
    if (h.tunnelFails) throw new Error('tunnel refused')
    if (h.tunnelFailures > 0) { h.tunnelFailures--; throw new Error('tunnel.open timed out') }
    // The fake join channel: `port` is the server's proxy port; here it lands on the stand-in.
    const socket = net.connect(h.serverPort, '127.0.0.1')
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    return socket
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: 'cooperate-runtime://rt-join/work/repo' }) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: (id: string) => ({ id }) } }))

import {
  guestOnJoinedRoute, guestOwnsPanel, identityForGuestUrl, joinedUpstreamPath, registerJoinedRoute, releaseJoinedPanel, releaseJoinedRoutes, routeServed,
} from './proxyServer'
import { forgetPage, loadProgress, PAGE_HEADER } from './joinedLoadProgress'

const SERVER_PROXY_PORT = 47_001
const TARGET = { runtimeId: 'rt-join', proxyPort: SERVER_PROXY_PORT, routePath: '/ext/server-token-a/' }

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

/** The server's proxy, as far as the laptop can tell: it records what reached it and answers. */
function standIn(): Promise<{ server: http.Server; seen: Seen[]; upgrades: Seen[] }> {
  const seen: Seen[] = []
  const upgrades: Seen[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(200, { 'content-type': 'text/plain', 'x-served-by': 'server-proxy' })
      res.end(`server page for ${req.url}`)
    })
  })
  server.on('upgrade', (req, socket: net.Socket, head: Buffer) => {
    upgrades.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: '' })
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    if (head.length) socket.write(head)
    socket.pipe(socket) // echo every byte back
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, upgrades })))
}

function request(url: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method ?? 'GET', headers: opts.headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
}

/** A raw WebSocket-style upgrade through the laptop's proxy; resolves with the echo of `message`, or null if refused. */
function upgradeEcho(url: string, message: string): Promise<string | null> {
  return new Promise(resolve => {
    const req = http.request(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' } })
    req.on('upgrade', (_res, socket) => {
      socket.once('data', (data: Buffer) => { socket.destroy(); resolve(data.toString('utf8')) })
      socket.write(message)
    })
    req.on('response', () => resolve(null))
    req.on('error', () => resolve(null))
    req.end()
  })
}

function catalogUntouched(): void {
  expect(h.isKnown).not.toHaveBeenCalled()
  expect(h.isEnabled).not.toHaveBeenCalled()
  expect(h.getManifest).not.toHaveBeenCalled()
  expect(h.ensureProvisioned).not.toHaveBeenCalled()
  expect(h.ensureServer).not.toHaveBeenCalled()
  expect(h.joinPanel).not.toHaveBeenCalled()
  expect(h.installed).not.toHaveBeenCalled()
}

describe('T-U-23.2.34 the laptop\'s proxy only passes joined traffic through', () => {
  let stand: Awaited<ReturnType<typeof standIn>>
  beforeEach(async () => {
    stand = await standIn()
    h.serverPort = (stand.server.address() as AddressInfo).port
    h.tunnelFails = false
    h.tunnelFailures = 0
    h.tunnelOpens = []
    for (const spy of [h.isKnown, h.isEnabled, h.getManifest, h.ensureProvisioned, h.ensureServer, h.joinPanel, h.installed]) spy.mockClear()
  })
  afterEach(async () => {
    releaseJoinedRoutes('rt-join')
    await new Promise(resolve => stand.server.close(resolve))
  })

  it('rewrites /ext/<laptopToken>/<tail>?q to <routePath><tail>?q', () => {
    expect(joinedUpstreamPath('/ext/srv/', '', '/ext/laptop/?panelId=p1')).toBe('/ext/srv/?panelId=p1')
    expect(joinedUpstreamPath('/ext/srv/', 'assets/app.js', '/ext/laptop/assets/app.js')).toBe('/ext/srv/assets/app.js')
    expect(joinedUpstreamPath('/ext/srv', 'a/b.css', '/ext/laptop/a/b.css?v=2&x=%20y')).toBe('/ext/srv/a/b.css?v=2&x=%20y')
  })

  it('a GET goes out on a tunnel to the server\'s proxy port, rewritten, query kept, no bearer; the list is never read', async () => {
    const { url } = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    const base = new URL(url)
    const answer = await request(`${base.origin}${base.pathname}assets/app.js?v=3`, { headers: { Authorization: 'Bearer from-the-page' } })
    expect(answer.status).toBe(200)
    expect(answer.headers['x-served-by']).toBe('server-proxy')
    expect(answer.body).toBe('server page for /ext/server-token-a/assets/app.js?v=3')
    expect(h.tunnelOpens).toStrictEqual([{ runtimeId: 'rt-join', port: SERVER_PROXY_PORT }])
    expect(stand.seen[0].headers.authorization).toBeUndefined()
    expect(stand.seen[0].headers.host).toBe(`127.0.0.1:${SERVER_PROXY_PORT}`)
    catalogUntouched()
  })

  it('the page\'s own address (entry and panel query) and a POST body pass through as sent', async () => {
    const { url } = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/ext\/[0-9a-f]+\/\?/)
    await expect(request(url)).resolves.toMatchObject({ status: 200 })
    expect(stand.seen[0].url).toBe(`/ext/server-token-a/${url.slice(url.indexOf('?'))}`)
    const base = new URL(url)
    await request(`${base.origin}${base.pathname}api/save`, { method: 'POST', body: '{"n":1}', headers: { 'content-type': 'application/json' } })
    expect(stand.seen[1]).toMatchObject({ method: 'POST', url: '/ext/server-token-a/api/save', body: '{"n":1}' })
    catalogUntouched()
  })

  it('a WebSocket upgrade is passed through and echoes both ways, with no bearer', async () => {
    const { url } = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    const base = new URL(url)
    await expect(upgradeEcho(`${base.origin}${base.pathname}echo?room=1`, 'hello over the join')).resolves.toBe('hello over the join')
    expect(stand.upgrades[0].url).toBe('/ext/server-token-a/echo?room=1')
    expect(stand.upgrades[0].headers.authorization).toBeUndefined()
    expect(stand.upgrades[0].headers.upgrade).toBe('websocket')
    catalogUntouched()
  })

  it('a tunnel that can\'t open answers 502, and an upgrade is closed', async () => {
    h.tunnelFails = true
    const { url } = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    expect((await request(url)).status).toBe(502)
    const base = new URL(url)
    await expect(upgradeEcho(`${base.origin}${base.pathname}echo`, 'x')).resolves.toBeNull()
    expect(stand.seen).toHaveLength(0)
    catalogUntouched()
  })

  it('panels share the route, the last close drops it, and a dropped join gives a new token', async () => {
    const first = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    const second = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p2', target: TARGET })
    const path1 = new URL(first.url).pathname
    expect(new URL(second.url).pathname).toBe(path1)
    expect(guestOnJoinedRoute(first.url)).toBe(true)
    releaseJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1' })
    expect(routeServed(path1)).toBe(true)
    releaseJoinedRoutes('rt-join')
    expect(routeServed(path1)).toBe(false)
    expect((await request(first.url)).status).toBe(404)
    const again = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: { ...TARGET, routePath: '/ext/server-token-b/' } })
    expect(new URL(again.url).pathname).not.toBe(path1)
    await request(again.url)
    expect(stand.seen.at(-1)!.url.startsWith('/ext/server-token-b/')).toBe(true)
    releaseJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1' })
    expect(routeServed(new URL(again.url).pathname)).toBe(false)
  })

  it('the kit under the server\'s token reaches only that route\'s server route, and only the kit (build step 3)', async () => {
    // The server compiles an agent-built panel with `/ext/<serverToken>/__kit/…`; on this origin that
    // token is no route of ours. Two joined routes, each with its own server route.
    const a = await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })
    await registerJoinedRoute({ extensionId: 'chart', workspaceId: 'ws-1', panelId: 'p2', target: { ...TARGET, routePath: '/ext/server-token-c/' } })
    const origin = new URL(a.url).origin
    const kit = await request(`${origin}/ext/server-token-a/__kit/react.js?v=1`)
    expect(kit.status).toBe(200)
    expect(kit.body).toBe('server page for /ext/server-token-a/__kit/react.js?v=1')
    expect((await request(`${origin}/ext/server-token-c/__kit/react.js`)).body).toBe('server page for /ext/server-token-c/__kit/react.js')
    // Nothing but the kit: a page, an asset or a program path under the server token is unknown here.
    for (const tail of ['', 'index.html', 'assets/app.js', 'api/save', '__kitx/a.js']) {
      expect((await request(`${origin}/ext/server-token-a/${tail}`)).status).toBe(404)
    }
    await expect(upgradeEcho(`${origin}/ext/server-token-a/__kit/echo`, 'x')).resolves.toBeNull()
    expect(stand.seen.map(seen => seen.url)).toStrictEqual(['/ext/server-token-a/__kit/react.js?v=1', '/ext/server-token-c/__kit/react.js'])
    // A page under the server token has no identity, no panel and isn't a joined guest.
    const page = `${origin}/ext/server-token-a/?panelId=p1`
    expect(identityForGuestUrl(page)).toBeNull()
    expect(guestOwnsPanel(page, 'p1')).toBe(false)
    expect(guestOnJoinedRoute(page)).toBe(false)
    // A retarget ends the old alias at once; a release ends the new one.
    await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: { ...TARGET, routePath: '/ext/server-token-b/' } })
    expect((await request(`${origin}/ext/server-token-a/__kit/react.js`)).status).toBe(404)
    expect((await request(`${origin}/ext/server-token-b/__kit/react.js`)).status).toBe(200)
    releaseJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1' })
    expect((await request(`${origin}/ext/server-token-b/__kit/react.js`)).status).toBe(404)
    catalogUntouched()
  })
})

// Remote Window Loading: what the window shows while the server's page loads, and a file the link dropped.
describe('a joined page\'s files on a poor link', () => {
  const files: Record<string, { type: string; body: string }> = {
    '': { type: 'text/html', body: '<script src="/ext/server-token-a/__kit/tailwind.js"></script><script type="module" src="./main.jsx"></script>' },
    'main.jsx': { type: 'text/javascript', body: 'import "/ext/server-token-a/__kit/modules/react.js"; import "./chart.js"' },
    'chart.js': { type: 'text/javascript', body: 'export const chart = 1' },
    '__kit/tailwind.js': { type: 'text/javascript', body: 'tailwind()' },
    '__kit/modules/react.js': { type: 'text/javascript', body: 'export default {}' },
  }
  let server: http.Server
  let cutShort: string[]
  let posts: number
  let seen: http.IncomingHttpHeaders[]
  let origin: string
  let route: string
  const PAGE = 41
  const progress = (page = PAGE) => loadProgress(page)
  /** A file, asked for by the page of a window. */
  const ask = (url: string, type = 'script', page = PAGE) => request(url, { headers: { [PAGE_HEADER]: `${page} ${type}` } })

  beforeEach(async () => {
    cutShort = []
    posts = 0
    seen = []
    h.tunnelFails = false
    h.tunnelFailures = 0
    h.tunnelOpens = []
    server = http.createServer((req, res) => {
      const tail = new URL(req.url!, 'http://x').pathname.replace('/ext/server-token-a/', '')
      seen.push(req.headers)
      if (req.method === 'POST') { posts++; res.end('saved'); return }
      const file = files[tail]
      if (!file) { res.writeHead(404).end('none'); return }
      res.writeHead(200, { 'content-type': file.type, 'content-length': Buffer.byteLength(file.body) })
      if (cutShort[0] === tail) { cutShort.shift(); res.write(file.body.slice(0, 5)); setTimeout(() => res.destroy(), 20); return }
      res.end(file.body)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    h.serverPort = (server.address() as AddressInfo).port
    const url = new URL((await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p1', target: TARGET })).url)
    origin = url.origin
    route = url.origin + url.pathname
  })
  afterEach(async () => {
    releaseJoinedRoutes('rt-join')
    for (const page of [PAGE, 42]) forgetPage(page)
    await new Promise(resolve => server.close(resolve))
  })

  it('are counted as they arrive, the kit\'s included, with those still to come', async () => {
    await ask(route, 'mainFrame')
    expect(progress()).toMatchObject({ done: 1, total: 3 })
    await ask(`${route}main.jsx`)
    await ask(`${origin}/ext/server-token-a/__kit/modules/react.js`)
    const now = progress()!
    expect(now).toMatchObject({ done: 3, total: 5, failed: 0 })
    expect(now.files.filter(file => file.state === 'waiting').map(file => file.name)).toStrictEqual(['tailwind', 'chart.js'])
    expect(now.bytes).toBe(['', 'main.jsx', '__kit/modules/react.js'].reduce((sum, name) => sum + files[name].body.length, 0))
  })

  it('are asked for again when the link drops them, before or part-way, and reach the page whole', async () => {
    h.tunnelFailures = 1
    await expect(ask(`${route}chart.js`)).resolves.toMatchObject({ status: 200, body: files['chart.js'].body })
    cutShort = ['main.jsx']
    await expect(ask(`${route}main.jsx`)).resolves.toMatchObject({ status: 200, body: files['main.jsx'].body })
    cutShort = ['']
    await expect(ask(route, 'image')).resolves.toMatchObject({ status: 200, body: files[''].body })
    expect(progress()).toMatchObject({ failed: 0, done: 3 })
  })

  it('are given up on after three tries: 502, and counted as failed', async () => {
    h.tunnelFails = true
    expect((await ask(`${route}chart.js`)).status).toBe(502)
    expect(h.tunnelOpens).toHaveLength(3)
    expect(progress()).toMatchObject({ failed: 1, files: [{ name: 'chart.js', state: 'failed' }] })
  })

  it('one window\'s lost file stays its own while another window of the extension loads', async () => {
    h.tunnelFails = true
    await ask(`${route}chart.js`)
    h.tunnelFails = false
    await registerJoinedRoute({ extensionId: 'notes', workspaceId: 'ws-1', panelId: 'p2', target: TARGET })
    await ask(route, 'mainFrame', 42)
    await ask(`${route}chart.js`, 'script', 42)
    expect(progress()).toMatchObject({ failed: 1, total: 1 })
    expect(progress(42)).toMatchObject({ failed: 0, done: 2 })
  })

  it('reach the server without the mark that says whose they are', async () => {
    await ask(`${route}chart.js`)
    await request(`${route}api/save`, { method: 'POST', body: '{}', headers: { [PAGE_HEADER]: `${PAGE} xhr` } })
    expect(seen).toHaveLength(2)
    for (const headers of seen) expect(headers).not.toHaveProperty(PAGE_HEADER)
  })

  it('a change the page sends is never sent twice', async () => {
    h.tunnelFailures = 1
    expect((await request(`${route}api/save`, { method: 'POST', body: '{}' })).status).toBe(502)
    expect(h.tunnelOpens).toHaveLength(1)
    expect(posts).toBe(0)
  })

  it('a file the server hasn\'t is an answer, not a failure', async () => {
    expect((await ask(`${route}nope.js`)).status).toBe(404)
    expect(progress()).toMatchObject({ failed: 0 })
  })

})
