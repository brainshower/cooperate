// A joined server's own extensions, the joining app's side (Always-On Server REQ-030 AC2,
// AC3, AC6, AC10, AC11; run log "Plan: extension mirroring", build step 2). Test Plan
// §4.11: T-U-23.2.36 (which path a workspace takes), T-I-23.2.43's joining half (a panel
// opened through the server is served through this computer's proxy, with this computer's
// list and programs never reached) and T-I-23.2.47's joining half (an older server keeps
// today's path). The join channel is a stand-in `serve` host; this computer's proxy is the
// real one, and `tunnel.open` reaches a real local HTTP server standing in for the
// server's proxy.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import http from 'http'
import net from 'net'
import type { AddressInfo } from 'net'

const h = vi.hoisted(() => ({
  features: ['pty.attach', 'serve.services', 'serve.extensions'] as string[] | undefined,
  infos: {} as Record<string, { rootPath: string; connection?: unknown }>,
  serveCall: vi.fn(),
  serverPort: 0,
  disconnected: [] as Array<(id: string) => void>,
  connected: [] as Array<(id: string) => void>,
  isKnown: vi.fn(() => true),
  isEnabled: vi.fn(() => true),
  getManifest: vi.fn(() => ({ id: 'notes', name: 'Notes' })),
  ensureProvisioned: vi.fn(async () => '/never'),
  ensureServer: vi.fn(async () => { throw new Error('never') }),
  joinPanel: vi.fn(),
  leavePanel: vi.fn(),
  restart: vi.fn(),
  installed: vi.fn(() => undefined),
  /** The joined server's event handlers, by channel (joinedServer's onServedEvent). */
  served: new Map<string, (runtimeId: string, event: { channel: string; args: unknown[] }) => void>(),
  broadcast: vi.fn(),
  rootSet: [] as Array<(workspaceId: string) => void>,
  /** This computer's windows, by web contents id (electron's webContents.fromId). */
  windows: new Map<number, { isDestroyed(): boolean; send: ReturnType<typeof vi.fn> }>(),
}))

vi.mock('electron', () => ({ webContents: { fromId: (id: number) => h.windows.get(id) } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => h.infos[id] ?? null, listWorkspaces: () => Object.keys(h.infos).map(id => ({ id, ...h.infos[id] })), onWorkspaceRootSet: (cb: (id: string) => void) => { h.rootSet.push(cb) } }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: {
    backEndHello: () => (h.features ? { features: h.features } : null),
    resolve: (id: string) => ({ id }),
    onDisconnected: (cb: (id: string) => void) => { h.disconnected.push(cb); return () => {} },
    onConnected: (cb: (id: string) => void) => { h.connected.push(cb); return () => {} },
  },
}))
vi.mock('./joinedServer', () => ({
  onServedEvent: (channel: string, handler: (runtimeId: string, event: { channel: string; args: unknown[] }) => void) => { h.served.set(channel, handler) },
  joinedServeFor: (workspaceId: string) => ({ runtimeId: 'rt-join', workspaceId, serve: { call: h.serveCall } }),
  callServer: async (joined: { serve: { call: (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } }, service: string, method: string, args: unknown[]) => {
    const answer = await joined.serve.call(service, method, args)
    if (answer.ok) return answer.value
    throw new Error(answer.error?.message ?? 'failed')
  },
}))
vi.mock('../extensions/ExtensionManager', () => ({
  extensionManager: { isKnown: h.isKnown, isEnabled: h.isEnabled, getManifest: h.getManifest, ensureProvisioned: h.ensureProvisioned },
}))
vi.mock('../extensions/ExtensionServerManager', () => ({
  extensionServerManager: { ensureServer: h.ensureServer, joinPanel: h.joinPanel, leavePanel: h.leavePanel, restart: h.restart },
}))
vi.mock('../extensions/installedExtensions', () => ({ installedExtensions: () => ({ installed: h.installed, filesMissing: h.installed }) }))
vi.mock('../extensions/serverTunnel', () => ({
  openTunnelDuplex: async () => {
    const socket = net.connect(h.serverPort, '127.0.0.1')
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    return socket
  },
}))

import { answerOnServer, forwardJoinedReloadReply, closeJoinedPanel, closeJoinedPanelsOf, consentOnServer, installJoinedExtensions, invokeOnServer, isJoinedPanel, itemActionOnServer, itemOnServer, itemsOnServer, linkTargetOnServer, joinedPanelName, joinedSubscriptionCount, openJoinedPanel, pathFor, restartJoinedExtension, servedViewsFor, subscribeOnServer, unsubscribeJoinedGuest } from './joinedExtensions'
import { getProxyUrlFor, routeServed } from '../extensions/proxyServer'
import { extensionsPathOf } from './joinedExtensionsPath'

const JOINED = { rootPath: 'cooperate-runtime://rt-join/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac' } }
const OWN_BACK_END = { rootPath: 'cooperate-runtime://rt-ssh/work/repo', connection: { kind: 'ssh', host: 'box' } }
const LOCAL = { rootPath: '/Users/someone/repo' }
const VIEW = { id: 'notes', name: 'Notes', icon: null, version: 2, state: 'ready', removed: false, whenToUse: '', serverBacked: true, itemKinds: [], recordKinds: [] }

let routeN = 0
/** The server's `extensions` service: a fresh screen route per open after a restart. */
function serverAnswers(overrides: Partial<Record<string, (args: unknown[]) => unknown>> = {}): void {
  h.serveCall.mockImplementation(async (service: string, method: string, args: unknown[]) => {
    if (service !== 'extensions') return { ok: false, error: { message: 'unknown' } }
    const own = overrides[method]
    if (own) return { ok: true, value: own(args) }
    if (method === 'open') return { ok: true, value: { proxyPort: 47_001, routePath: `/ext/screen-route-${routeN}/`, view: VIEW } }
    if (method === 'restart') { routeN++; return { ok: true, value: { ok: true } } }
    return { ok: true, value: null }
  })
}

const calls = (method: string) => h.serveCall.mock.calls.filter(call => call[1] === method).map(call => call[2])

function get(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    }).on('error', reject)
  })
}

function catalogUntouched(): void {
  for (const spy of [h.isKnown, h.isEnabled, h.getManifest, h.ensureProvisioned, h.ensureServer, h.joinPanel, h.leavePanel, h.restart, h.installed]) {
    expect(spy).not.toHaveBeenCalled()
  }
}

const pathOf = (answer: unknown) => new URL((answer as { url: string }).url).pathname

let stand: http.Server
beforeEach(async () => {
  h.features = ['pty.attach', 'serve.services', 'serve.extensions']
  h.infos = { 'ws-joined': JOINED, 'ws-own': OWN_BACK_END, 'ws-local': LOCAL }
  h.serveCall.mockReset()
  routeN = 0
  serverAnswers()
  for (const spy of [h.isKnown, h.isEnabled, h.getManifest, h.ensureProvisioned, h.ensureServer, h.joinPanel, h.leavePanel, h.restart, h.installed]) spy.mockClear()
  stand = http.createServer((req, res) => {
    // The server's proxy refusing a watching screen's write, or a program's own conflict.
    if (req.method === 'POST' && req.url?.includes('refused')) { req.resume(); res.writeHead(409, { 'x-cooperate-not-in-control': '1' }).end('{"code":"not-in-control"}'); return }
    if (req.method === 'POST' && req.url?.includes('conflict')) { req.resume(); res.writeHead(409).end('conflict'); return }
    res.end(`server proxy: ${req.url}`)
  })
  await new Promise<void>(resolve => stand.listen(0, '127.0.0.1', resolve))
  h.serverPort = (stand.address() as AddressInfo).port
})
afterEach(async () => {
  for (const cb of h.disconnected) cb('rt-join')
  await new Promise(resolve => stand.close(resolve))
})
installJoinedExtensions()

describe('T-U-23.2.36 which path a workspace takes', () => {
  it('a local workspace and a back end of its own take today\'s path', async () => {
    expect(pathFor('ws-local')).toBeNull()
    expect(pathFor('ws-own')).toBeNull()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-local', panelId: 'p1' })).resolves.toBeUndefined()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-own', panelId: 'p1' })).resolves.toBeUndefined()
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('a workspace joined to a server offering serve.extensions takes the mirrored path', () => {
    expect(pathFor('ws-joined')).toMatchObject({ runtimeId: 'rt-join', workspaceId: 'ws-joined' })
  })

  it('T-I-23.2.47 a joined server without the feature: today\'s path, nothing asked of it', async () => {
    h.features = ['pty.attach', 'serve.services', 'serve.lists']
    expect(pathFor('ws-joined')).toBeNull()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toBeUndefined()
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toBeUndefined()
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).toBe(false)
    expect(extensionsPathOf('ws-joined')).toBe('own')
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('a joined server whose hello isn\'t here: the panel is refused, and neither the server nor this computer\'s list, copy or programs is asked', async () => {
    h.features = undefined
    const refused = { error: "Couldn't join the server", messageRef: { key: 'main:serve.joinFailed' } }
    expect(pathFor('ws-joined')).toBeNull()
    expect(extensionsPathOf('ws-joined')).toBe('unreachable')
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toStrictEqual(refused)
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: false, ...refused })
    // A close is the joined workspace's: this computer's programs aren't asked to let anything go.
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).toBe(true)
    // This computer's path (the proxy address the panel and the screenshot ask for) refuses too.
    await expect(getProxyUrlFor({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toStrictEqual(refused)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
    expect(h.serveCall).not.toHaveBeenCalled()
    catalogUntouched()
  })

  it('a joined server offering the feature: this computer\'s proxy address is refused (the server opens the panel)', async () => {
    expect(extensionsPathOf('ws-joined')).toBe('served')
    await expect(getProxyUrlFor({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toMatchObject({ messageRef: { key: 'main:serve.joinFailed' } })
    expect(extensionsPathOf('ws-local')).toBe('own')
    expect(extensionsPathOf('ws-own')).toBe('own')
    catalogUntouched()
  })
})

describe('T-I-23.2.43 (joining half) a joined panel is the server\'s, through this computer\'s proxy', () => {
  it('open asks the server and gives an address on this computer\'s proxy that reaches the server\'s route', async () => {
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    expect(calls('open')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(answer).toMatchObject({ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/ext\/[0-9a-f]+\/\?/) })
    const page = await get((answer as { url: string }).url)
    expect(page.body).toMatch(/^server proxy: \/ext\/screen-route-0\/\?/)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    catalogUntouched()
  })

  it('not on the server, or removed there: null, and no route', async () => {
    serverAnswers({ open: () => ({ missing: true, extensionId: 'notes' }) })
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toBeNull()
    serverAnswers({ open: () => ({ removed: true, view: { ...VIEW, removed: true } }) })
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2' })).resolves.toBeNull()
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
    expect(isJoinedPanel('ws-joined', 'p2')).toBe(false)
    catalogUntouched()
  })

  it('the server\'s error is the panel\'s; the hold it keeps is let go on close', async () => {
    serverAnswers({ open: () => ({ error: 'it crashed', messageRef: { key: 'extensions:states.broken.noPage' }, view: VIEW }) })
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves
      .toStrictEqual({ error: 'it crashed', messageRef: { key: 'extensions:states.broken.noPage' } })
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    catalogUntouched()
  })

  it('a join that fails to answer is the panel\'s error', async () => {
    h.serveCall.mockResolvedValue({ ok: false, error: { message: 'gone' } })
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).resolves.toStrictEqual({ error: 'gone' })
  })
})

describe('REQ-030 AC5, AC6 close, the window going, restart and rejoin', () => {
  it('closing a panel tells the server and its route goes; a panel not joined is left to today\'s path', async () => {
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(answer))).toBe(false)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-local', panelId: 'p9' })).toBe(false)
    // A joined workspace's panel this computer holds no record of (not on the server, or after
    // a drop): still never this computer's programs.
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p9' })).toBe(true)
    expect(calls('close')).toHaveLength(1)
    catalogUntouched()
  })

  it('a close while open waits for the program: one close once the hold lands, no route left', async () => {
    let answerOpen: (value: unknown) => void = () => {}
    serverAnswers()
    const plain = h.serveCall.getMockImplementation()!
    h.serveCall.mockImplementation((service: string, method: string, args: unknown[]) => method === 'open'
      ? new Promise(resolve => { answerOpen = resolve })
      : plain(service, method, args))
    const opening = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })).toBe(true)
    expect(calls('close')).toHaveLength(0)
    answerOpen({ ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } })
    await expect(opening).resolves.toBeNull()
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)

    // The window going while open waits does the same.
    const second = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7 })
    closeJoinedPanelsOf(7)
    answerOpen({ ok: true, value: { error: 'it crashed', view: VIEW } })
    await expect(second).resolves.toBeNull()
    expect(calls('close')).toHaveLength(2)

    // A reopen while the first open waits: the newer open holds it, so nothing is closed.
    const first = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3' })
    const firstAnswer = answerOpen
    const again = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3' })
    firstAnswer({ ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } })
    answerOpen({ ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } })
    await expect(first).resolves.toBeNull()
    await expect(again).resolves.toMatchObject({ url: expect.any(String) })
    expect(calls('close')).toHaveLength(2)
    catalogUntouched()
  })

  it('the window going closes each joined panel it showed, and only those', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7 })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3', ownerId: 8 })
    closeJoinedPanelsOf(7)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }], [{ extensionId: 'notes', panelId: 'p2' }]])
    expect(isJoinedPanel('ws-joined', 'p3')).toBe(true)
  })

  it('restart asks the server, then opens the panels again at the route it now gives', async () => {
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: true })
    expect(calls('restart')).toStrictEqual([[{ extensionId: 'notes' }]])
    expect(calls('open')).toHaveLength(2)
    expect((await get((answer as { url: string }).url)).body).toMatch(/^server proxy: \/ext\/screen-route-1\//)
    catalogUntouched()
  })

  it('a restart the server refuses opens nothing again', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    serverAnswers({ restart: () => ({ ok: false, error: 'still broken' }) })
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: false, error: 'Failed to start', messageRef: { key: 'extensions:serverProcess.startFailed' } })
    expect(calls('open')).toHaveLength(1)
  })

  it('a refused Reload is a resource, never the server\'s or the channel\'s English: the server\'s own resource, the channel failing, or the server unreachable (DGAP-035)', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    const didNotStart = { key: 'extensions:serverProcess.didNotStart', params: { name: 'Notes' } }
    serverAnswers({ restart: () => ({ ok: false, error: "Notes's program didn't start.", messageRef: didNotStart }) })
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: false, error: "Notes's program didn't start.", messageRef: didNotStart })
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'tunnel closed by peer' } }))
    const thrown = await restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })
    expect(thrown).toStrictEqual({ ok: false, error: "Couldn't join the server", messageRef: { key: 'main:serve.joinFailed' } })
    h.features = undefined
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: false, error: "Couldn't join the server", messageRef: { key: 'main:serve.joinFailed' } })
    expect(calls('open')).toHaveLength(1)
  })

  it('AC9 a Reload the server refuses because this screen isn\'t in control nudges its control strip and opens nothing again (GAP-064)', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    serverAnswers({ restart: () => ({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.' }) })
    h.broadcast.mockClear()
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: false, error: 'not-in-control', messageRef: { key: 'main:serve.notInControl' } })
    expect(h.broadcast).toHaveBeenCalledWith('control:nudge', { workspaceId: 'ws-joined' })
    expect(calls('open')).toHaveLength(1)
  })

  it('a new connection to the server (a leave and rejoin) drops the old routes too', async () => {
    const before = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    for (const cb of h.connected) cb('rt-join')
    expect(routeServed(pathOf(before))).toBe(false)
    const after = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    expect(pathOf(after)).not.toBe(pathOf(before))
  })

  it('the join dropping drops the routes without asking the server; the rejoin\'s open gets a new token', async () => {
    const before = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    for (const cb of h.disconnected) cb('rt-join')
    expect(routeServed(pathOf(before))).toBe(false)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
    expect(calls('close')).toHaveLength(0)
    const after = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    expect(pathOf(after)).not.toBe(pathOf(before))
  })
})

describe('T-U-23.2.33 (joining half) a joined panel is kept by window and mount: only the current mount\'s close lets it go (AC4, AC5)', () => {
  it('a remount: the old mount\'s late close keeps the panel, its route and the server\'s hold; the new mount\'s close lets go', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-b' })
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    expect(calls('close')).toHaveLength(0)
    expect(routeServed(pathOf(answer))).toBe(true)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-b' })).toBe(true)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(answer))).toBe(false)
    catalogUntouched()
  })

  it('the old mount\'s close while the new mount\'s open waits: the new open still answers its address, and nothing is closed', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    let answerOpen: (value: unknown) => void = () => {}
    const plain = h.serveCall.getMockImplementation()!
    h.serveCall.mockImplementation((service: string, method: string, args: unknown[]) => method === 'open'
      ? new Promise(resolve => { answerOpen = resolve })
      : plain(service, method, args))
    const reopening = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-b' })
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    answerOpen({ ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } })
    const answer = await reopening
    expect(answer).not.toBeNull()
    expect(routeServed(pathOf(answer))).toBe(true)
    expect(calls('close')).toHaveLength(0)
  })

  it('two windows show one panel: the first window\'s close, or its going, keeps it for the other; the last close sends one close', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    expect(routeServed(pathOf(answer))).toBe(true)
    // A window that doesn't show it closing it changes nothing either.
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 9, mountId: 'mount-z' })).toBe(true)
    expect(calls('close')).toHaveLength(0)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(answer))).toBe(false)
    // The first window going does the same.
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7, mountId: 'mount-d' })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 8, mountId: 'mount-e' })
    closeJoinedPanelsOf(7)
    expect(isJoinedPanel('ws-joined', 'p2')).toBe(true)
    expect(calls('close')).toHaveLength(1)
    closeJoinedPanelsOf(8)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }], [{ extensionId: 'notes', panelId: 'p2' }]])
    expect(isJoinedPanel('ws-joined', 'p2')).toBe(false)
  })
  it('two windows\' opens of one panel waiting at once: both answer the shared record\'s address; one window\'s close keeps it for the other, the last sends one close', async () => {
    const answers: Array<(value: unknown) => void> = []
    const plain = h.serveCall.getMockImplementation()!
    h.serveCall.mockImplementation((service: string, method: string, args: unknown[]) => method === 'open'
      ? new Promise(resolve => { answers.push(resolve) })
      : plain(service, method, args))
    const inSeven = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    const inEight = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })
    const route = { ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } }
    answers[0](route)
    answers[1](route)
    const [seven, eight] = await Promise.all([inSeven, inEight])
    expect(seven).toMatchObject({ url: expect.any(String) })
    expect(seven).toStrictEqual(eight)
    expect(routeServed(pathOf(seven))).toBe(true)
    expect(calls('close')).toHaveLength(0)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    expect(routeServed(pathOf(eight))).toBe(true)
    expect(calls('close')).toHaveLength(0)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(eight))).toBe(false)

    // The later open's error is the earlier window's too; an earlier window whose mount closed
    // meanwhile gets nothing (null), as before.
    answers.length = 0
    const first = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7, mountId: 'mount-d' })
    const second = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 8, mountId: 'mount-e' })
    answers[0]({ ok: true, value: { error: 'it crashed', view: VIEW } })
    answers[1]({ ok: true, value: { error: 'it crashed', view: VIEW } })
    await expect(first).resolves.toStrictEqual({ error: 'it crashed' })
    await expect(second).resolves.toStrictEqual({ error: 'it crashed' })
    answers.length = 0
    const gone = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3', ownerId: 7, mountId: 'mount-f' })
    const stays = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3', ownerId: 8, mountId: 'mount-g' })
    closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3', ownerId: 7, mountId: 'mount-f' })
    answers[0](route)
    answers[1](route)
    await expect(gone).resolves.toBeNull()
    await expect(stays).resolves.toMatchObject({ url: expect.any(String) })
  })

  /** The server's `open` fails on the join channel from now on (the next `fails` opens). */
  function openFails(fails = 1): void {
    const plain = h.serveCall.getMockImplementation()!
    let left = fails
    h.serveCall.mockImplementation((service: string, method: string, args: unknown[]) => method === 'open' && left-- > 0
      ? Promise.resolve({ ok: false, error: { message: 'channel down' } })
      : plain(service, method, args))
  }

  it('another window\'s open failing keeps the panel for the window showing it: its calls are answered, its route stays, and the last close sends one close (GAP-071)', async () => {
    serverAnswers({ invoke: () => ({ ok: true }) })
    const shown = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    openFails()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })).resolves.toStrictEqual({ error: 'channel down' })
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    expect(routeServed(pathOf(shown))).toBe(true)
    await expect(invokeOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.version', args: {} })).resolves.toStrictEqual({ ok: true })
    expect(joinedPanelName('ws-joined', 'p1')).toBe('Notes')
    // The window whose open failed doesn't hold it: its close changes nothing.
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })).toBe(true)
    expect(calls('close')).toHaveLength(0)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(shown))).toBe(false)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
  })

  it('the only window\'s new mount failing to open lets the panel go: the route goes and the server, which held the earlier mount\'s open, is told once; a first open failing sends nothing (GAP-071)', async () => {
    const shown = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    openFails()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-b' })).resolves.toStrictEqual({ error: 'channel down' })
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(false)
    expect(routeServed(pathOf(shown))).toBe(false)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    // The old mount's late close finds nothing more to let go.
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    openFails()
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7, mountId: 'mount-d' })).resolves.toStrictEqual({ error: 'channel down' })
    expect(isJoinedPanel('ws-joined', 'p2')).toBe(false)
    expect(calls('close')).toHaveLength(1)
  })

  it('a Reload whose re-open fails keeps the panel for its windows at the route it had; their last close sends one close (GAP-071)', async () => {
    const shown = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
    openFails()
    await expect(restartJoinedExtension({ extensionId: 'notes', workspaceId: 'ws-joined' })).resolves.toStrictEqual({ ok: true })
    expect(calls('open')).toHaveLength(2)
    expect(isJoinedPanel('ws-joined', 'p1')).toBe(true)
    expect(routeServed(pathOf(shown))).toBe(true)
    expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
    expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
    expect(routeServed(pathOf(shown))).toBe(false)
  })

  it('two windows\' opens waiting at once, the later one failing: the earlier window gets its own open\'s address, whichever answers first; its close sends one close (GAP-071)', async () => {
    const route = { ok: true, value: { proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW } }
    const failed = { ok: false, error: { message: 'channel down' } }
    for (const earlierFirst of [false, true]) {
      h.serveCall.mockReset()
      serverAnswers()
      const answers: Array<(value: unknown) => void> = []
      const plain = h.serveCall.getMockImplementation()!
      h.serveCall.mockImplementation((service: string, method: string, args: unknown[]) => method === 'open'
        ? new Promise(resolve => { answers.push(resolve) })
        : plain(service, method, args))
      const inSeven = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })
      const inEight = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 8, mountId: 'mount-c' })
      if (earlierFirst) { answers[0](route); await Promise.resolve(); answers[1](failed) } else { answers[1](failed); await Promise.resolve(); answers[0](route) }
      const [seven, eight] = await Promise.all([inSeven, inEight])
      expect(eight).toStrictEqual({ error: 'channel down' })
      expect(seven).toMatchObject({ url: expect.any(String) })
      expect(routeServed(pathOf(seven))).toBe(true)
      expect(calls('close')).toHaveLength(0)
      expect(closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7, mountId: 'mount-a' })).toBe(true)
      expect(calls('close')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1' }]])
      expect(routeServed(pathOf(seven))).toBe(false)
    }
  })
})

describe('T-I-23.2.45 (joining half) a joined panel\'s cate.* call is the server\'s', () => {
  it('goes to the server naming only the extension and the panel, never this computer\'s workspace or list', async () => {
    serverAnswers({ invoke: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await expect(invokeOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } })).resolves.toStrictEqual({ ok: true })
    expect(calls('invoke')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } }]])
    catalogUntouched()
  })

  it('a panel not shown here, or under another extension, is refused without asking; a server that can\'t answer refuses too', async () => {
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await expect(invokeOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p9', method: 'cate.version', args: {} })).resolves.toStrictEqual({ error: 'not-enabled', method: 'cate.version' })
    await expect(invokeOnServer({ extensionId: 'chart', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.version', args: {} })).resolves.toStrictEqual({ error: 'not-enabled', method: 'cate.version' })
    expect(calls('invoke')).toStrictEqual([])
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'channel down' } }))
    await expect(invokeOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.version', args: {} })).resolves.toStrictEqual({ error: 'unavailable', method: 'cate.version' })
    catalogUntouched()
  })
})


describe('T-I-23.2.45 (joining half) a joined panel\'s subscriptions: the server\'s events, to the guest that subscribed', () => {
  const guest = () => ({ send: vi.fn(), isDestroyed: () => false })
  /** The server sends an event of its extensions' channel over the join. */
  const fromServer = (runtimeId: string, event: { panelId: string; topic: string; payload: unknown }) =>
    h.served.get('serve:extensions')!(runtimeId, { channel: 'serve:extensions', args: [event] })
  const SUB = { extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', topic: 'storage.change' }

  it('goes to the server naming only the extension, panel and topic; its events reach the guest, by panel', async () => {
    serverAnswers({ subscribe: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2' })
    const wc = guest()
    await expect(subscribeOnServer({ ...SUB, wc })).resolves.toStrictEqual({ ok: true })
    expect(calls('subscribe')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', topic: 'storage.change' }]])
    fromServer('rt-join', { panelId: 'p1', topic: 'storage.change', payload: {} })
    expect(wc.send).toHaveBeenCalledWith('cate:event', { panelId: 'p1', topic: 'storage.change', payload: {} })
    // Another panel, topic or join: not this guest's.
    fromServer('rt-join', { panelId: 'p2', topic: 'storage.change', payload: {} })
    fromServer('rt-join', { panelId: 'p1', topic: 'data.change', payload: {} })
    fromServer('rt-other', { panelId: 'p1', topic: 'storage.change', payload: {} })
    expect(wc.send).toHaveBeenCalledTimes(1)
    catalogUntouched()
  })

  it('a refusal keeps nothing; a panel not shown here is refused without asking; a server that can\'t answer refuses too', async () => {
    serverAnswers({ subscribe: () => ({ error: 'identity-mismatch' }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    const wc = guest()
    await expect(subscribeOnServer({ ...SUB, wc })).resolves.toStrictEqual({ error: 'identity-mismatch' })
    expect(joinedSubscriptionCount()).toBe(0)
    await expect(subscribeOnServer({ ...SUB, panelId: 'p9', wc })).resolves.toStrictEqual({ error: 'not-enabled' })
    await expect(subscribeOnServer({ ...SUB, extensionId: 'chart', wc })).resolves.toStrictEqual({ error: 'not-enabled' })
    expect(calls('subscribe')).toHaveLength(1)
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'channel down' } }))
    await expect(subscribeOnServer({ ...SUB, wc })).resolves.toStrictEqual({ error: 'unavailable' })
    expect(joinedSubscriptionCount()).toBe(0)
  })

  it('unsubscribe and the guest going tell the server; after them no event reaches the guest', async () => {
    serverAnswers({ subscribe: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    const wc = guest()
    await subscribeOnServer({ ...SUB, wc })
    await subscribeOnServer({ ...SUB, topic: 'data.change', wc })
    unsubscribeJoinedGuest(wc, 'p1', 'storage.change')
    expect(calls('unsubscribe')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', topic: 'storage.change' }]])
    fromServer('rt-join', { panelId: 'p1', topic: 'storage.change', payload: {} })
    expect(wc.send).not.toHaveBeenCalled()
    // The guest went: all of its subscriptions.
    unsubscribeJoinedGuest(wc)
    expect(calls('unsubscribe')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', topic: 'storage.change' }], [{ extensionId: 'notes', panelId: 'p1', topic: 'data.change' }]])
    expect(joinedSubscriptionCount()).toBe(0)
  })

  it('the panel closing, or its window going, drops its subscriptions with its hold (no unsubscribe needed)', async () => {
    serverAnswers({ subscribe: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 9 })
    const wc = guest()
    await subscribeOnServer({ ...SUB, wc })
    await subscribeOnServer({ ...SUB, panelId: 'p2', wc })
    closeJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    closeJoinedPanelsOf(9)
    expect(joinedSubscriptionCount()).toBe(0)
    fromServer('rt-join', { panelId: 'p1', topic: 'storage.change', payload: {} })
    fromServer('rt-join', { panelId: 'p2', topic: 'storage.change', payload: {} })
    expect(wc.send).not.toHaveBeenCalled()
    expect(calls('unsubscribe')).toStrictEqual([])
  })

  it('a drop or a rejoin drops them without asking the server; the reopened panel subscribes again', async () => {
    serverAnswers({ subscribe: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    const wc = guest()
    await subscribeOnServer({ ...SUB, wc })
    for (const cb of h.disconnected) cb('rt-join')
    expect(joinedSubscriptionCount()).toBe(0)
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    fromServer('rt-join', { panelId: 'p1', topic: 'storage.change', payload: {} })
    expect(wc.send).not.toHaveBeenCalled()
    await subscribeOnServer({ ...SUB, wc })
    for (const cb of h.connected) cb('rt-join')
    expect(joinedSubscriptionCount()).toBe(0)
    expect(calls('unsubscribe')).toStrictEqual([])
  })
})

describe('T-U-23.2.35 (joining half) the server\'s proxy refusing a watching screen\'s write nudges this screen', () => {
  const post = (url: string) => new Promise<number>((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'content-length': 2 } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)) })
    req.on('error', reject)
    req.end('{}')
  })

  it('the refusal passes through to the page and the workspace\'s control strip nudges; a program\'s own 409 doesn\'t', async () => {
    h.broadcast.mockClear()
    const answer = await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' }) as { url: string }
    const base = answer.url.split('?')[0]
    await expect(post(`${base}api/refused`)).resolves.toBe(409)
    expect(h.broadcast).toHaveBeenCalledWith('control:nudge', { workspaceId: 'ws-joined' })
    h.broadcast.mockClear()
    await expect(post(`${base}api/conflict`)).resolves.toBe(409)
    expect(h.broadcast).not.toHaveBeenCalled()
  })
})

describe('T-I-23.2.45 (joining half) the screen\'s consent answer goes to the server', () => {
  const ANSWER = { extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', capability: 'agent', allow: true }

  it('only the extension, panel, capability and answer travel; the server taking it is true; the name is the server\'s', async () => {
    serverAnswers({ open: () => ({ proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: { ...VIEW, name: 'Server Notes' } }), consent: () => ({ ok: true }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    expect(joinedPanelName('ws-joined', 'p1')).toBe('Server Notes')
    expect(joinedPanelName('ws-joined', 'p9')).toBeNull()
    await expect(consentOnServer(ANSWER)).resolves.toBe(true)
    expect(calls('consent')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', capability: 'agent', allow: true }]])
    catalogUntouched()
  })

  it('a refusal or a failed channel is false; a panel not shown here is refused without asking', async () => {
    serverAnswers({ consent: () => ({ error: 'identity-mismatch' }) })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await expect(consentOnServer(ANSWER)).resolves.toBe(false)
    await expect(consentOnServer({ ...ANSWER, panelId: 'p9' })).resolves.toBe(false)
    await expect(consentOnServer({ ...ANSWER, extensionId: 'chart' })).resolves.toBe(false)
    expect(calls('consent')).toHaveLength(1)
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'channel down' } }))
    await expect(consentOnServer(ANSWER)).resolves.toBe(false)
  })
})

describe('T-I-23.2.46 (joining half) a joined workspace\'s items are the server\'s', () => {
  it('a local workspace or a back end of its own takes today\'s path: the server is never asked', async () => {
    await expect(itemOnServer('ws-local', 'itm_1')).resolves.toBeUndefined()
    await expect(itemsOnServer('ws-own')).resolves.toBeUndefined()
    await expect(itemActionOnServer({ action: 'rename', workspaceId: 'ws-local', itemId: 'itm_1', name: 'x' })).resolves.toBeUndefined()
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('item, list and action go to the server without this computer\'s workspace id; its answers come back', async () => {
    serverAnswers({ item: () => ({ id: 'itm_1', extension: 'notes' }), items: () => [{ id: 'itm_1' }], itemAction: () => ({ ok: true }) })
    await expect(itemOnServer('ws-joined', 'itm_1')).resolves.toStrictEqual({ id: 'itm_1', extension: 'notes' })
    await expect(itemsOnServer('ws-joined', 'notes')).resolves.toStrictEqual([{ id: 'itm_1' }])
    await expect(itemActionOnServer({ action: 'rename', workspaceId: 'ws-joined', itemId: 'itm_1', name: 'x' })).resolves.toStrictEqual({ ok: true })
    expect(calls('item')).toStrictEqual([[{ itemId: 'itm_1' }]])
    expect(calls('items')).toStrictEqual([[{ extensionId: 'notes' }]])
    expect(calls('itemAction')).toStrictEqual([[{ action: 'rename', itemId: 'itm_1', name: 'x' }]])
    catalogUntouched()
  })

  it('the server\'s control refusal nudges; a server that can\'t answer refuses (never this computer\'s data)', async () => {
    serverAnswers({ itemAction: () => ({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'm' }) })
    const nudge = vi.fn()
    await expect(itemActionOnServer({ action: 'delete', workspaceId: 'ws-joined', itemId: 'itm_1' }, nudge)).resolves.toMatchObject({ code: 'not-in-control' })
    expect(nudge).toHaveBeenCalledTimes(1)
    // An item's own control refusal (an agent controls it) carries no `error`: no nudge.
    serverAnswers({ itemAction: () => ({ ok: false, code: 'not-in-control', message: 'an agent' }) })
    await itemActionOnServer({ action: 'rename', workspaceId: 'ws-joined', itemId: 'itm_1', name: 'x' }, nudge)
    expect(nudge).toHaveBeenCalledTimes(1)
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'channel down' } }))
    await expect(itemActionOnServer({ action: 'rename', workspaceId: 'ws-joined', itemId: 'itm_1', name: 'x' })).resolves.toMatchObject({ ok: false, code: 'host-unavailable' })
    await expect(itemsOnServer('ws-joined')).resolves.toStrictEqual([])
    await expect(itemOnServer('ws-joined', 'itm_1')).rejects.toThrow('channel down')
    catalogUntouched()
  })

  it('while the server\'s hello isn\'t here, items fail closed: never this computer\'s data, nothing asked', async () => {
    h.features = undefined
    await expect(itemOnServer('ws-joined', 'itm_1')).rejects.toThrow()
    await expect(itemsOnServer('ws-joined')).resolves.toStrictEqual([])
    await expect(itemActionOnServer({ action: 'rename', workspaceId: 'ws-joined', itemId: 'itm_1', name: 'x' })).resolves.toMatchObject({ ok: false, code: 'host-unavailable' })
    await expect(linkTargetOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', target: 'itm_1' })).resolves.toMatchObject({ ok: false, code: 'host-unavailable' })
    expect(h.serveCall).not.toHaveBeenCalled()
    // A server whose hello lacks the feature: today's path.
    h.features = ['pty.attach', 'serve.services']
    await expect(itemsOnServer('ws-joined')).resolves.toBeUndefined()
  })

  it('the server\'s items-changed event reaches this computer\'s renderer as the joined workspace\'s own', () => {
    h.broadcast.mockClear()
    h.served.get('serve:extensions')!('rt-join', { channel: 'serve:extensions', args: [{ topic: 'items.changed', payload: { itemId: 'itm_1', kind: 'changed' } }] })
    expect(h.broadcast.mock.calls).toStrictEqual([['extension:itemsChanged', { itemId: 'itm_1', kind: 'changed', workspaceId: 'ws-joined' }]])
    // Another server's event names none of this computer's workspaces.
    h.broadcast.mockClear()
    h.served.get('serve:extensions')!('rt-other', { channel: 'serve:extensions', args: [{ topic: 'items.changed', payload: { itemId: 'itm_1', kind: 'changed' } }] })
    expect(h.broadcast).not.toHaveBeenCalled()
  })

  it('a server slow to list its extensions is waited for, not taken as unreachable', async () => {
    vi.useFakeTimers()
    try {
      h.serveCall.mockImplementation((_service: string, method: string) => new Promise(resolve => {
        setTimeout(() => resolve({ ok: true, value: method === 'views' ? [VIEW] : null }), 12_000)
      }))
      const answer = servedViewsFor('ws-joined')
      await vi.advanceTimersByTimeAsync(12_000)
      await expect(answer).resolves.toMatchObject({ kind: 'served', views: [VIEW] })
    } finally { vi.useRealTimers() }
  })

  it('step 6: a joined workspace\'s extensions are the server\'s list; unreachable while it can\'t answer; today\'s list elsewhere', async () => {
    serverAnswers({ views: () => [VIEW] })
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'served', views: [VIEW] })
    expect(calls('views')).toStrictEqual([[]])
    await expect(servedViewsFor('ws-own')).resolves.toStrictEqual({ kind: 'local' })
    await expect(servedViewsFor('ws-local')).resolves.toStrictEqual({ kind: 'local' })
    // A failed channel: never this computer's list in its place.
    h.serveCall.mockResolvedValueOnce({ ok: false, error: { message: 'gone' } })
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'unreachable' })
    // No hello now: unreachable, unasked; an older server: today's list.
    h.serveCall.mockClear()
    h.features = undefined
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'unreachable' })
    h.features = ['pty.attach', 'serve.services']
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'local' })
    expect(h.serveCall).not.toHaveBeenCalled()
    catalogUntouched()
  })

  it('step 6: the renderer reads the list again on the server\'s views.changed, a join, a drop and a workspace\'s folder', () => {
    h.broadcast.mockClear()
    h.served.get('serve:extensions')!('rt-join', { channel: 'serve:extensions', args: [{ topic: 'views.changed' }] })
    expect(h.broadcast.mock.calls).toStrictEqual([['extension:servedViewsChanged', { workspaceId: 'ws-joined' }]])
    h.broadcast.mockClear()
    h.served.get('serve:extensions')!('rt-other', { channel: 'serve:extensions', args: [{ topic: 'views.changed' }] })
    expect(h.broadcast).not.toHaveBeenCalled()
    for (const cb of h.connected) cb('rt-join')
    for (const cb of h.disconnected) cb('rt-join')
    for (const cb of h.rootSet) cb('ws-joined')
    // A join made again or dropped: only that runtime's workspace, its list forgotten first.
    expect(h.broadcast.mock.calls).toStrictEqual([
      ['extension:servedViewsChanged', { workspaceId: 'ws-joined', reset: true }],
      ['extension:servedViewsChanged', { workspaceId: 'ws-joined', reset: true }],
      ['extension:servedViewsChanged', { workspaceId: 'ws-joined' }],
    ])
  })

  it('a panel\'s record link is resolved by the server for a panel shown here; another is refused without asking', async () => {
    const target = { item: { id: 'itm_1', name: 'Board', kind: 'board', extension: 'notes' }, record: 'r1', extensionPanelId: 'main' }
    serverAnswers({ linkTarget: () => target })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' })
    await expect(linkTargetOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', target: 'itm_1', record: 'r1' })).resolves.toStrictEqual(target)
    expect(calls('linkTarget')).toStrictEqual([[{ extensionId: 'notes', panelId: 'p1', target: 'itm_1', record: 'r1' }]])
    await expect(linkTargetOnServer({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p9', target: 'itm_1' })).resolves.toMatchObject({ ok: false, code: 'not-enabled' })
    expect(calls('linkTarget')).toHaveLength(1)
    await expect(linkTargetOnServer({ extensionId: 'notes', workspaceId: 'ws-local', panelId: 'p1', target: 'itm_1' })).resolves.toBeUndefined()
  })
})

describe('GAP-057 the server\'s program restarted, given up on, or replaced: the panels shown here load again', () => {
  const reloadEvent = (runtimeId: string, payload: unknown) =>
    h.served.get('serve:extensions')!(runtimeId, { channel: 'serve:extensions', args: [{ topic: 'panels.reload', payload }] })
  const win = (id: number) => {
    const w = { isDestroyed: () => false, send: vi.fn() }
    h.windows.set(id, w)
    return w
  }
  afterEach(() => { h.windows.clear() })

  it('each window showing a named panel of that extension is asked to load those again, with follow (no restart of its own)', async () => {
    const seven = win(7)
    const eight = win(8)
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p2', ownerId: 7 })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p3', ownerId: 8 })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p4', ownerId: 8 })
    reloadEvent('rt-join', { extensionId: 'notes', panelIds: ['p1', 'p2', 'p3'] })
    expect(seven.send.mock.calls).toStrictEqual([['extension:panelReload', { extensionId: 'notes', panelIds: ['p1', 'p2'], follow: true }]])
    expect(eight.send.mock.calls).toStrictEqual([['extension:panelReload', { extensionId: 'notes', panelIds: ['p3'], follow: true }]])
  })

  it('another server\'s event, another extension, a panel not shown here, a bad payload or a closed window: nothing is reloaded', async () => {
    const seven = win(7)
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    reloadEvent('rt-other', { extensionId: 'notes', panelIds: ['p1'] })
    reloadEvent('rt-join', { extensionId: 'tasks', panelIds: ['p1'] })
    reloadEvent('rt-join', { extensionId: 'notes', panelIds: ['p9'] })
    reloadEvent('rt-join', { extensionId: 'notes' })
    expect(seven.send).not.toHaveBeenCalled()
    h.windows.set(7, { isDestroyed: () => true, send: seven.send })
    reloadEvent('rt-join', { extensionId: 'notes', panelIds: ['p1'] })
    expect(seven.send).not.toHaveBeenCalled()
  })

  it('a panel whose open still waits is asked to load again too (its answer may predate the change)', async () => {
    const seven = win(7)
    let answer: (value: unknown) => void = () => {}
    serverAnswers({ open: () => new Promise(resolve => { answer = resolve }) })
    const opening = openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    await Promise.resolve()
    reloadEvent('rt-join', { extensionId: 'notes', panelIds: ['p1'] })
    expect(seven.send).toHaveBeenCalledWith('extension:panelReload', { extensionId: 'notes', panelIds: ['p1'], follow: true })
    answer({ proxyPort: 47_001, routePath: '/ext/screen-route-0/', view: VIEW })
    await opening
  })

  it('a panel showing the server\'s error is kept, so the program coming back reloads it too', async () => {
    const seven = win(7)
    serverAnswers({ open: () => ({ error: 'Server crashed repeatedly; giving up.', view: VIEW }) })
    await expect(openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })).resolves.toStrictEqual({ error: 'Server crashed repeatedly; giving up.' })
    reloadEvent('rt-join', { extensionId: 'notes', panelIds: ['p1'] })
    expect(seven.send).toHaveBeenCalledWith('extension:panelReload', { extensionId: 'notes', panelIds: ['p1'], follow: true })
  })
})

// Always-On Server Fixes REQ-003 AC2, AC3, AC6 (Test Plan §4.1.3), the joining half of T-U-23.3.04:
// always-on-server-fixes
describe('T-U-23.3.04 (joining half) a joined card\'s requests and answers are the server\'s', () => {
  const APPROVALS = ['pty.attach', 'serve.services', 'serve.extensions', 'serve.extensionApprovals']
  const REQUEST = { requestId: 'req-1', kind: 'install', extensionId: 'notes', name: 'Notes', icon: null, installedVersion: null, newVersion: 1, accessEntries: [], createdAt: '', state: 'pending', resolvedAt: null }

  it('the list comes with the server\'s requests when it serves them; an older server\'s has none and is never asked', async () => {
    h.features = APPROVALS
    serverAnswers({ views: () => [VIEW], approvals: () => [REQUEST] })
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'served', views: [VIEW], approvals: [REQUEST] })
    h.features = ['pty.attach', 'serve.services', 'serve.extensions']
    h.serveCall.mockClear()
    await expect(servedViewsFor('ws-joined')).resolves.toStrictEqual({ kind: 'served', views: [VIEW] })
    expect(calls('approvals')).toStrictEqual([])
  })

  it('an answer goes to the server, naming only the request; the control refusal nudges this screen\'s strip once', async () => {
    h.features = APPROVALS
    serverAnswers({ answer: () => ({ ok: true, state: 'approved' }) })
    await expect(answerOnServer('ws-joined', 'req-1', 'install')).resolves.toStrictEqual({ ok: true, state: 'approved' })
    expect(calls('answer')).toStrictEqual([[{ requestId: 'req-1', answer: 'install' }]])
    h.broadcast.mockClear()
    serverAnswers({ answer: () => ({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'm' }) })
    await expect(answerOnServer('ws-joined', 'req-1', 'not-now')).resolves.toMatchObject({ code: 'not-in-control' })
    expect(h.broadcast.mock.calls).toStrictEqual([['control:nudge', { workspaceId: 'ws-joined' }]])
    catalogUntouched()
  })

  it('a local workspace, a back end of its own or an older server answers here (undefined); a server that can\'t be asked refuses, never here', async () => {
    await expect(answerOnServer('ws-local', 'req-1', 'install')).resolves.toBeUndefined()
    await expect(answerOnServer('ws-own', 'req-1', 'install')).resolves.toBeUndefined()
    await expect(answerOnServer('ws-joined', 'req-1', 'install')).resolves.toBeUndefined()
    h.features = undefined
    await expect(answerOnServer('ws-joined', 'req-1', 'install')).resolves.toMatchObject({ ok: false, code: 'host-unavailable' })
    h.features = APPROVALS
    h.serveCall.mockImplementation(async () => ({ ok: false, error: { message: 'channel down' } }))
    await expect(answerOnServer('ws-joined', 'req-1', 'install')).resolves.toMatchObject({ ok: false, code: 'host-unavailable' })
    expect(calls('answer')).toHaveLength(1)
  })
})

// Always-On Server Fixes REQ-004 AC3 (Test Plan §4.1.4), the joining half of T-U-23.3.05:
// always-on-server-fixes
describe('T-U-23.3.05 (joining half) a server\'s update reload: the panels here answer it, on the server', () => {
  const reloadEvent = (payload: unknown) =>
    h.served.get('serve:extensions')!('rt-join', { channel: 'serve:extensions', args: [{ topic: 'panels.reload', payload }] })
  afterEach(() => { h.windows.clear() })

  it('the window showing a panel is asked with the request id (no restart of its own); its answers go to the server; a panel shown nowhere here is answered deferred', async () => {
    const seven = { isDestroyed: () => false, send: vi.fn() }
    h.windows.set(7, seven)
    serverAnswers({ reloadReply: () => null })
    await openJoinedPanel({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', ownerId: 7 })
    reloadEvent({ extensionId: 'notes', panelIds: ['p1', 'p-gone'], requestId: 'req-9' })
    expect(seven.send.mock.calls).toStrictEqual([['extension:panelReload', { extensionId: 'notes', requestId: 'req-9', panelIds: ['p1'], follow: true }]])
    await vi.waitFor(() => expect(calls('reloadReply')).toStrictEqual([[{ requestId: 'req-9', panelId: 'p-gone', status: 'deferred' }]]))
    expect(forwardJoinedReloadReply({ requestId: 'req-9', panelId: 'p1', status: 'ready' })).toBe(true)
    await vi.waitFor(() => expect(calls('reloadReply')).toHaveLength(2))
    expect(calls('reloadReply')[1]).toStrictEqual([{ requestId: 'req-9', panelId: 'p1', status: 'ready' }])
    // This app's own reloads aren't the server's.
    expect(forwardJoinedReloadReply({ requestId: 'own-request', panelId: 'p1', status: 'ready' })).toBe(false)
  })
})
