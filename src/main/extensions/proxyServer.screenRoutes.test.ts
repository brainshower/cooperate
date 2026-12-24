// Always-On Server REQ-030 (run log "Plan: extension mirroring", build step 1): a joined
// screen's route on the server's own extension proxy. Its own token per screen, served as
// the window's routes are, gone when the screen closes its last panel of the extension or
// leaves, and never another screen's or the window's.
// Test Plan: always-on-server §4.11.1
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import http from 'http'
import path from 'path'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import { readFile } from 'fs/promises'

const EXT_ID = 'cooperate.screen-route-test'
const WS = 'ws-1'

const state = vi.hoisted(() => ({ localRoot: '', programPort: 0, serverBacked: false, joinPanel: vi.fn() }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    isKnown: (id: string) => id === 'cooperate.screen-route-test',
    isEnabled: () => true,
    getManifest: () => ({
      id: 'cooperate.screen-route-test', name: 'Screen route', frontend: 'index.html', panels: [{ id: 'main', label: 'Screen route' }],
      ...(state.serverBacked ? { server: { command: 'node server.js', readyPath: '/health', portEnv: 'PORT' } } : {}),
    }),
    ensureProvisioned: async () => state.localRoot,
  },
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: {
  ensureServer: async () => ({ token: 'program-token', port: state.programPort, runtime: { id: 'local' } }),
  joinPanel: (...args: unknown[]) => state.joinPanel(...args),
} }))
vi.mock('./installedExtensions', () => ({ installedExtensions: () => ({ installed: () => undefined }) }))
vi.mock('./serverTunnel', () => ({
  // The program's port, reached directly (the tunnel of the server's local runtime).
  openTunnelDuplex: async () => {
    const net = await import('net')
    const socket = net.connect(state.programPort, '127.0.0.1')
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    return socket
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.localRoot }) }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: { resolve: () => ({ id: 'local', file: { readBinary: (p: string) => readFile(p) } }) },
}))

import { getProxyUrlFor, NOT_IN_CONTROL_HEADER, registerScreenRoute, releaseScreenPanel, releaseScreenRoutes, routeServed } from './proxyServer'

function send(port: number, method: string, rawPath: string, body = ''): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers: { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) } }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

function get(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

const route = (screenId: string, panelId: string) =>
  registerScreenRoute({ extensionId: EXT_ID, workspaceId: WS, screenId, holdKey: `screen:${screenId}/${panelId}` })

describe('REQ-030 a screen\'s routes on the server\'s extension proxy', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cooperate-screen-route-'))
    state.localRoot = root
    writeFileSync(path.join(root, 'index.html'), '<title>Screen route page</title>')
  })
  afterEach(() => {
    releaseScreenRoutes('a')
    releaseScreenRoutes('b')
    rmSync(root, { recursive: true, force: true })
  })

  it('serves the server\'s install on a route of the screen\'s own, apart from the window\'s and another screen\'s', async () => {
    const own = await getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main' })
    const windowPath = new URL((own as { url: string }).url).pathname
    const a = await route('a', 'p1')
    const b = await route('b', 'p1')
    expect(a.routePath).toMatch(/^\/ext\/[0-9a-f]+\/$/)
    expect(new Set([windowPath, a.routePath, b.routePath]).size).toBe(3)
    // The same screen's second panel of the extension shares its route.
    expect((await route('a', 'p2')).routePath).toBe(a.routePath)
    const page = await get(a.proxyPort, a.routePath)
    expect(page.status).toBe(200)
    expect(page.body).toContain('Screen route page')
  })

  it('drops a screen\'s route with its last panel, and only that screen\'s', async () => {
    const a = await route('a', 'p1')
    await route('a', 'p2')
    const b = await route('b', 'p1')
    releaseScreenPanel({ extensionId: EXT_ID, workspaceId: WS, screenId: 'a', holdKey: 'screen:a/p1' })
    expect(routeServed(a.routePath)).toBe(true)
    releaseScreenPanel({ extensionId: EXT_ID, workspaceId: WS, screenId: 'a', holdKey: 'screen:a/p2' })
    expect(routeServed(a.routePath)).toBe(false)
    expect((await get(a.proxyPort, a.routePath)).status).toBe(404)
    expect(routeServed(b.routePath)).toBe(true)
  })

  it('drops every route of a screen that left, and keeps the others\'', async () => {
    const a = await route('a', 'p1')
    const b = await route('b', 'p1')
    const own = await getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main' })
    releaseScreenRoutes('a')
    expect(routeServed(a.routePath)).toBe(false)
    expect(routeServed(b.routePath)).toBe(true)
    expect(routeServed(new URL((own as { url: string }).url).pathname)).toBe(true)
    // Joining again gives a new address, never the old one.
    expect((await route('a', 'p1')).routePath).not.toBe(a.routePath)
  })
})

describe('T-U-23.2.35 the server\'s proxy refuses a watching screen\'s writes (REQ-030 AC9)', () => {
  let root: string
  let program: http.Server
  let programGot: string[]
  let inControl: boolean
  beforeEach(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cooperate-screen-route-'))
    state.localRoot = root
    state.serverBacked = true
    inControl = false
    programGot = []
    program = http.createServer((req, res) => {
      programGot.push(`${req.method} ${req.url}`)
      // A program that answers 409 with the proxy's own header: never taken as the proxy's refusal.
      if (req.url?.includes('conflict')) { res.writeHead(409, { [NOT_IN_CONTROL_HEADER]: '1' }).end('program conflict'); return }
      res.end(`program: ${req.method}`)
    })
    await new Promise<void>(resolve => program.listen(0, '127.0.0.1', resolve))
    state.programPort = (program.address() as { port: number }).port
  })
  afterEach(async () => {
    state.serverBacked = false
    releaseScreenRoutes('a')
    await new Promise(resolve => program.close(resolve))
    rmSync(root, { recursive: true, force: true })
  })
  const watched = () => registerScreenRoute({ extensionId: EXT_ID, workspaceId: WS, screenId: 'a', holdKey: 'screen:a/p1', mayChange: () => inControl })

  it('POST, PUT, PATCH and DELETE from a screen not in control: 409 with the message, and nothing reaches the program', async () => {
    const a = await watched()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = await send(a.proxyPort, method, `${a.routePath}api/save`, '{"v":1}')
      expect(answer.status).toBe(409)
      expect(answer.headers[NOT_IN_CONTROL_HEADER]).toBe('1')
      expect(JSON.parse(answer.body)).toStrictEqual({ ok: false, code: 'not-in-control', message: 'Only the screen in control can change this.' })
    }
    expect(programGot).toStrictEqual([])
    // Looking still works.
    await expect(send(a.proxyPort, 'GET', `${a.routePath}api/list`)).resolves.toMatchObject({ status: 200, body: 'program: GET' })
    expect(programGot).toStrictEqual(['GET /api/list'])
  })

  it('in control, the same POST reaches the program; the window\'s own route is never refused; a program\'s own 409 carries no refusal mark', async () => {
    const a = await watched()
    inControl = true
    await expect(send(a.proxyPort, 'POST', `${a.routePath}api/save`, '{"v":1}')).resolves.toMatchObject({ status: 200, body: 'program: POST' })
    inControl = false
    const own = await getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main' })
    const ownPath = new URL((own as { url: string }).url).pathname
    await expect(send(a.proxyPort, 'POST', `${ownPath}api/save`, '{"v":2}')).resolves.toMatchObject({ status: 200, body: 'program: POST' })
    inControl = true
    const conflict = await send(a.proxyPort, 'POST', `${a.routePath}api/conflict`)
    expect(conflict).toMatchObject({ status: 409, body: 'program conflict' })
    expect(conflict.headers[NOT_IN_CONTROL_HEADER]).toBeUndefined()
  })
})

describe('GAP-057 the server window\'s own panel of a program given up on', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cooperate-screen-route-'))
    state.localRoot = root
    state.serverBacked = true
    state.joinPanel.mockReset()
  })
  afterEach(() => {
    state.serverBacked = false
    rmSync(root, { recursive: true, force: true })
  })

  it('asks to keep the server\'s error, so a panel loading again after the give-up shows it and starts nothing; its Reload restarts the program', async () => {
    const sender = { id: 7 } as unknown as Electron.WebContents
    state.joinPanel.mockRejectedValueOnce(new Error('Server crashed repeatedly; giving up.'))
    await expect(getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main', sender })).resolves.toStrictEqual({ error: 'Server crashed repeatedly; giving up.' })
    expect(state.joinPanel).toHaveBeenCalledWith(EXT_ID, WS, 'main', sender, { keepError: true })
  })

  it('T-U-23.2.33 an open carries its mount, send order and closed check to the hold; a mount closed while it waited gets no address (GAP-070)', async () => {
    const sender = { id: 7 } as unknown as Electron.WebContents
    const closed = () => true
    state.joinPanel.mockResolvedValueOnce(null)
    await expect(getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main', sender, mountId: 'mount-a', order: 4, closed })).resolves.toBeNull()
    expect(state.joinPanel).toHaveBeenCalledWith(EXT_ID, WS, 'main', sender, { keepError: true, mount: 'mount-a', order: 4, closed })
  })
})
