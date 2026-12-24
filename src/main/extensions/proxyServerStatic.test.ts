// The real extension proxy serving a temporary frontend-only extension.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import http from 'http'
import path from 'path'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import os from 'os'
import { readFile } from 'fs/promises'

const EXT_ID = 'cooperate.static-test'
const WS = 'ws-1'

// ExtensionManager is the only collaborator the frontend-only path uses. The
// other top-level imports (server manager, tunnel) are stubbed so importing
// proxyServer doesn't drag in the daemon machinery.
const state = vi.hoisted(() => ({ enabled: true, localRoot: '' }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    isKnown: (id: string) => id === EXT_ID,
    isEnabled: () => state.enabled,
    getManifest: () => ({
      id: EXT_ID,
      name: 'CoOperate test panel',
      frontend: 'index.html',
      panels: [{ id: 'main', label: 'CoOperate test panel' }],
    }),
    // Provisioning now returns the host root dir; the LOCAL host shares the fs,
    // so it's the on-disk extension dir read through the runtime below.
    ensureProvisioned: async () => state.localRoot,
  },
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: {} }))
// UI-kit serving is covered by proxyServerKit.test.ts.
vi.mock('./installedExtensions', () => ({ installedExtensions: () => ({ installed: () => undefined }) }))
vi.mock('./serverTunnel', () => ({ openTunnelDuplex: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
// Static assets are now read through the workspace's runtime. Resolve LOCAL to a
// fake runtime whose file.readBinary reads straight off disk (LOCAL == host).
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.localRoot }) }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: { resolve: () => ({ id: 'local', file: { readBinary: (p: string) => readFile(p) } }) },
}))

import { ensureProxyServer, getProxyUrlFor } from './proxyServer'

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

/** Raw GET against the proxy at an exact (already-encoded) path — no client-side
 *  normalization, so a traversal payload reaches the server as written. */
function get(port: number, rawPath: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
      )
    })
    req.on('error', reject)
    req.end()
  })
}

describe('proxyServer — frontend-only static serving', () => {
  let port: number
  let token: string
  let root: string

  beforeAll(async () => {
    port = await ensureProxyServer()
    // Resolve a URL for the frontend-only panel: with no `sender`, this skips the
    // server-join path entirely and just registers a route + returns the URL.
    const resolved = await getProxyUrlFor({ extensionId: EXT_ID, workspaceId: WS, panelId: 'main' })
    expect(resolved && 'url' in resolved).toBe(true)
    token = /\/ext\/([^/]+)\//.exec((resolved as { url: string }).url)![1]
  })

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'cooperate-proxy-static-'))
    state.localRoot = root
    writeFileSync(path.join(root, 'index.html'), '<title>CoOperate test panel</title><script src="app.js"></script>')
    writeFileSync(path.join(root, 'app.js'), 'window.version = 1')
  })

  afterEach(() => {
    state.enabled = true
    rmSync(root, { recursive: true, force: true })
  })

  it('serves index.html (the frontend entry) with the guest CSP', async () => {
    const r = await get(port, `/ext/${token}/`)
    expect(r.status).toBe(200)
    expect(String(r.headers['content-type'])).toContain('text/html')
    expect(String(r.headers['content-security-policy'])).toContain("script-src 'self'")
    expect(r.body).toContain('CoOperate test panel')
    expect(r.body).toContain('app.js')
  })

  it('serves the panel script with a javascript content-type', async () => {
    const r = await get(port, `/ext/${token}/app.js`)
    expect(r.status).toBe(200)
    expect(String(r.headers['content-type'])).toContain('javascript')
    expect(r.body).toBe('window.version = 1')
  })

  it('refuses path traversal out of the extension root (403)', async () => {
    const r = await get(port, `/ext/${token}/..%2f..%2f..%2fpackage.json`)
    expect(r.status).toBe(403)
  })

  it('refuses backslash-delimited traversal (Windows-separator payload) (403)', async () => {
    // %5c is a backslash: decoded to '..\..\..\package.json' this is ONE segment
    // (split is on '/'), so a bare '..'-only check misses it. The host-native
    // join (path.win32 on Windows) would treat the backslashes as separators and
    // escape rootDir — the separator-in-segment check must reject it.
    const r = await get(port, `/ext/${token}/..%5c..%5c..%5cpackage.json`)
    expect(r.status).toBe(403)
  })

  it('404s an unknown route token', async () => {
    const r = await get(port, `/ext/deadbeefdeadbeef/index.html`)
    expect(r.status).toBe(404)
  })

  it('refuses to serve an extension after removal (403)', async () => {
    state.enabled = false
    const r = await get(port, `/ext/${token}/`)
    expect(r.status).toBe(403)
  })
  it('T-U-058 a file changed after it was served is served fresh, not from the cache', async () => {
    expect((await get(port, `/ext/${token}/app.js`)).body).toBe('window.version = 1')
    expect((await get(port, `/ext/${token}/app.js`)).body).toBe('window.version = 1')

    writeFileSync(path.join(root, 'app.js'), 'window.version = 22')
    expect((await get(port, `/ext/${token}/app.js`)).body).toBe('window.version = 22')

    // Same size, written within the same moment: the modification time still tells them apart.
    writeFileSync(path.join(root, 'app.js'), 'window.version = 33')
    utimesSync(path.join(root, 'app.js'), new Date(), new Date(Date.now() + 2000))
    expect((await get(port, `/ext/${token}/app.js`)).body).toBe('window.version = 33')

    writeFileSync(path.join(root, 'index.html'), '<title>two</title>')
    expect((await get(port, `/ext/${token}/`)).body).toBe('<title>two</title>')
  })

  it('T-U-058 a file deleted after it was served is gone, and a new file is found', async () => {
    writeFileSync(path.join(root, 'gone.css'), 'a{}')
    expect((await get(port, `/ext/${token}/gone.css`)).status).toBe(200)
    rmSync(path.join(root, 'gone.css'))
    expect((await get(port, `/ext/${token}/gone.css`)).status).toBe(404)
    writeFileSync(path.join(root, 'new.css'), 'b{}')
    expect((await get(port, `/ext/${token}/new.css`)).body).toBe('b{}')
  })
})
