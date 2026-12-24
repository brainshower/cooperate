// =============================================================================
// proxyServer — the UI kit for an extension the agent built (Extensions
// REQ-022). The real proxy http.Server serves a temp extension folder of plain
// source files and a small stand-in for the built kit folder; the browser-level
// proof against the real built kit is src/extension-kit/kitBrowser.test.ts.
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import http from 'http'
import path from 'path'
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { BRAND } from '../../shared/brand'

const WS = 'ws-1'
const state = vi.hoisted(() => ({ roots: {} as Record<string, string>, missing: new Set<string>() }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    isKnown: (id: string) => id in state.roots,
    isEnabled: () => true,
    getManifest: (id: string) => ({ id, name: id, frontend: 'index.html', panels: [{ id: 'main', label: id }] }),
    ensureProvisioned: async (id: string) => state.roots[id],
  },
}))
vi.mock('./installedExtensions', () => ({
  installedExtensions: () => ({
    installed: (id: string) => ({ id, origin: id === 'built' ? 'agent' : 'legacy' }),
    filesMissing: async (entry: { id: string }) => state.missing.has(entry.id),
  }),
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: {} }))
vi.mock('./serverTunnel', () => ({ openTunnelDuplex: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/tmp' }) }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: { resolve: () => ({ id: 'local', file: { readBinary: (p: string) => readFile(p) } }) },
}))

import { ensureProxyServer, getExtensionKitDir, getProxyUrlFor, useExtensionKit } from './proxyServer'
import { loadExtensionKit } from './extensionKitServing'
import { makeTestTemp } from '../../test/testTempFolder'

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }
function get(port: number, rawPath: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

const PAGE = '<!doctype html><html><head><title>Panel</title></head><body><div id="root"></div><script type="module" src="./main.jsx"></script></body></html>'
const MAIN = `import { createRoot } from 'react-dom/client'\nimport { Chart } from './parts/Chart'\nimport * as d3 from 'd3'\nimport './panel.css'\ncreateRoot(document.getElementById('root')).render(<Chart scale={d3.scaleLinear()} />)\n`

describe('proxyServer — the UI kit for an extension the agent built', () => {
  let port: number
  let tmp: string
  let root: string
  let kitDir: string
  const tokens: Record<string, string> = {}
  const url = (id: string, tail: string): string => `/ext/${tokens[id]}/${tail}`

  beforeAll(async () => {
    tmp = makeTestTemp('proxy-kit-')
    kitDir = path.join(tmp, 'extension-kit')
    mkdirSync(path.join(kitDir, 'modules'), { recursive: true })
    writeFileSync(path.join(kitDir, 'kit.json'), JSON.stringify({
      modules: { react: 'modules/react.js', 'react/jsx-runtime': 'modules/react.jsx-runtime.js', 'react-dom/client': 'modules/react-dom.client.js' },
      tailwind: 'tailwind.js', theme: 'theme.css',
    }))
    writeFileSync(path.join(kitDir, 'modules/react.js'), 'export default "react"')
    writeFileSync(path.join(kitDir, 'tailwind.js'), '/* tailwind */')
    writeFileSync(path.join(kitDir, 'theme.css'), '@theme inline { --color-primary: var(--primary); }')
    writeFileSync(path.join(tmp, 'outside.js'), 'outside')

    for (const id of ['built', 'legacy']) {
      root = path.join(tmp, id)
      mkdirSync(path.join(root, 'parts'), { recursive: true })
      writeFileSync(path.join(root, 'index.html'), PAGE)
      writeFileSync(path.join(root, 'main.jsx'), MAIN)
      writeFileSync(path.join(root, 'parts/Chart.tsx'), `export function Chart({ n = 1 }: { n?: number }) { return <b>{n}</b> }\n`)
      writeFileSync(path.join(root, 'panel.css'), 'b { color: var(--primary) }')
      writeFileSync(path.join(root, 'plain.js'), `import React from 'react'\nwindow.plain = React\n`)
      state.roots[id] = root
    }
    root = state.roots.built
    port = await ensureProxyServer()
    useExtensionKit(loadExtensionKit(kitDir))
    for (const id of ['built', 'legacy']) {
      const resolved = await getProxyUrlFor({ extensionId: id, workspaceId: WS, panelId: 'main' })
      tokens[id] = /\/ext\/([^/]+)\//.exec((resolved as { url: string }).url)![1]
    }
  })
  afterAll(() => {
    useExtensionKit(null)
    rmSync(tmp, { recursive: true, force: true })
  })

  it('T-I-003 the entry page gets the kit head first in <head>, under the same CSP as any panel', async () => {
    const r = await get(port, url('built', '?cooperateExt=built'))
    expect(r.status).toBe(200)
    const kit = `/ext/${tokens.built}/__kit/`
    expect(r.body).toContain(`<head><style>html, body {`)
    expect(r.body).toContain(`<script src="${kit}tailwind.js"></script><style type="text/tailwindcss">\n@theme inline { --color-primary: var(--primary); }\n</style><title>Panel</title>`)
    expect(r.body).toContain('<script type="module" src="./main.jsx"></script>')
    const csp = String(r.headers['content-security-policy'])
    expect(csp).toBe("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors *")
    expect(csp).not.toContain('unsafe-eval')
  })

  it('T-I-003 a .jsx file is compiled, served as JavaScript, with kit names pointed at the kit', async () => {
    const r = await get(port, url('built', 'main.jsx'))
    expect(r.status).toBe(200)
    expect(String(r.headers['content-type'])).toBe('text/javascript; charset=utf-8')
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    const kit = `/ext/${tokens.built}/__kit/`
    expect(r.body).toContain(`import { createRoot } from '${kit}modules/react-dom.client.js'`)
    expect(r.body).toContain(`from "${kit}modules/react.jsx-runtime.js"`)
    expect(r.body).toContain(`import { Chart } from './parts/Chart'`)
    expect(r.body).toContain(`import './panel.css?module'`)
    expect(r.body).toContain('_jsx(Chart')
    // A library outside the kit: nothing is imported from it, and loading it throws its name.
    expect(r.body).toContain(`import "${kit}unavailable.js?name=d3"`)
    const unavailable = await get(port, `${kit}unavailable.js?name=d3`)
    expect(String(unavailable.headers['content-type'])).toContain('javascript')
    expect(unavailable.body).toBe(`throw new Error("module not available: d3. Extensions can only use the libraries bundled with ${BRAND.name}.");\n`)
  })

  it('T-I-003 a relative import with no extension finds the .jsx, .tsx, .ts or .js file', async () => {
    const chart = await get(port, url('built', 'parts/Chart'))
    expect(chart.status).toBe(200)
    expect(String(chart.headers['content-type'])).toContain('javascript')
    expect(chart.body).toContain('export function Chart({ n = 1 })')
    writeFileSync(path.join(root, 'parts/Chart.jsx'), 'export const Chart = () => "jsx first"\n')
    expect((await get(port, url('built', 'parts/Chart'))).body).toContain('jsx first')
    rmSync(path.join(root, 'parts/Chart.jsx'))
    expect((await get(port, url('built', 'parts/Chart'))).body).toContain('export function Chart({ n = 1 })')
    writeFileSync(path.join(root, 'util.ts'), 'export const one: number = 1\n')
    expect((await get(port, url('built', 'util'))).body).toBe('export const one = 1\n')
    expect((await get(port, url('built', 'plain'))).body).toContain('window.plain = React')
    expect((await get(port, url('built', 'parts/Missing'))).status).toBe(404)
    expect((await get(port, url('built', 'parts'))).status).toBe(404)
    // A file asked for by its full name is never guessed at.
    expect((await get(port, url('built', 'parts/Chart.js'))).status).toBe(404)
  })

  it('T-I-003 a plain .js module keeps its code and has its bare imports pointed at the kit; a stylesheet is served both ways', async () => {
    const plain = await get(port, url('built', 'plain.js'))
    expect(plain.body).toBe(`import React from '/ext/${tokens.built}/__kit/modules/react.js'\nwindow.plain = React\n`)
    const css = await get(port, url('built', 'panel.css'))
    expect(String(css.headers['content-type'])).toContain('text/css')
    expect(css.body).toBe('b { color: var(--primary) }')
    const linked = await get(port, url('built', 'panel.css?module'))
    expect(String(linked.headers['content-type'])).toContain('javascript')
    expect(linked.body).toContain(`link.rel = 'stylesheet'`)
  })

  it('T-I-003 a changed .jsx is compiled and served fresh, not from the cache', async () => {
    const file = path.join(root, 'fresh.jsx')
    writeFileSync(file, 'export default () => <i>one</i>\n')
    expect((await get(port, url('built', 'fresh.jsx'))).body).toContain('"one"')
    expect((await get(port, url('built', 'fresh.jsx'))).body).toContain('"one"')
    writeFileSync(file, 'export default () => <i>twenty-two</i>\n')
    expect((await get(port, url('built', 'fresh.jsx'))).body).toContain('"twenty-two"')
    // Same size, written in the same moment: the modification time still tells them apart.
    writeFileSync(file, 'export default () => <i>thirty-3!!</i>\n')
    utimesSync(file, new Date(), new Date(Date.now() + 2000))
    const third = await get(port, url('built', 'fresh.jsx'))
    expect(third.body).toContain('"thirty-3!!"')
    expect(third.body).not.toContain('twenty-two')
    expect(third.headers['cache-control']).toBe('no-store')
    // By its extension-less name too, and when it stops compiling, and when it is gone.
    expect((await get(port, url('built', 'fresh'))).body).toContain('"thirty-3!!"')
    writeFileSync(file, 'export default () => <i>\n')
    const broken = await get(port, url('built', 'fresh.jsx'))
    expect(broken.status).toBe(200)
    expect(broken.body).toMatch(/^throw new Error\("fresh\.jsx:\d+: /)
    expect(broken.body).toContain('export default undefined;')
    rmSync(file)
    expect((await get(port, url('built', 'fresh.jsx'))).status).toBe(404)
  })

  it('T-I-003 a compile error in a nested file names the file by its path in the extension', async () => {
    writeFileSync(path.join(root, 'parts/Broken.tsx'), 'export const Broken = () => {\n  return <div>\n}\n')
    const r = await get(port, url('built', 'parts/Broken'))
    expect(r.body).toMatch(/^throw new Error\("parts\/Broken\.tsx:\d+: /)
    expect(r.body).toContain('export const Broken = undefined;')
  })

  it('T-I-003 kit files are served under __kit, and a path out of the kit folder is refused', async () => {
    const kit = `/ext/${tokens.built}/__kit/`
    const react = await get(port, `${kit}modules/react.js`)
    expect(react.status).toBe(200)
    expect(String(react.headers['content-type'])).toContain('javascript')
    expect(react.body).toBe('export default "react"')
    expect((await get(port, `${kit}tailwind.js`)).body).toBe('/* tailwind */')
    for (const file of ['../outside.js', '..%2foutside.js', 'modules/..%2f..%2foutside.js', '..%5coutside.js', '%2e%2e/outside.js', 'modules/../../outside.js',
      'modules/missing.js', 'modules', '']) {
      const r = await get(port, kit + file)
      expect(r.status, file).toBe(404)
      expect(r.body, file).not.toContain('outside')
    }
    // The extension's own folder is still guarded as before.
    expect((await get(port, url('built', '..%2f..%2foutside.js'))).status).toBe(403)
  })

  it('T-I-003 an extension the agent did not build is served exactly as its files are', async () => {
    const page = await get(port, url('legacy', ''))
    expect(page.body).toBe(PAGE)
    expect(String(page.headers['content-security-policy'])).toContain("script-src 'self'")
    const main = await get(port, url('legacy', 'main.jsx'))
    expect(main.body).toBe(MAIN)
    expect(String(main.headers['content-type'])).toBe('application/octet-stream')
    expect((await get(port, url('legacy', 'plain.js'))).body).toBe(`import React from 'react'\nwindow.plain = React\n`)
    expect((await get(port, url('legacy', 'parts/Chart'))).status).toBe(404)
    expect((await get(port, url('legacy', '__kit/modules/react.js'))).status).toBe(404)
    expect((await get(port, url('legacy', '__kit/unavailable.js?name=d3'))).status).toBe(404)
    expect((await get(port, url('legacy', 'panel.css?module'))).body).toBe('b { color: var(--primary) }')
  })

  it('T-I-003 without a built kit, an agent-built extension is served as its files are', async () => {
    useExtensionKit(loadExtensionKit(path.join(tmp, 'not-built')))
    try {
      expect((await get(port, url('built', ''))).body).toBe(PAGE)
      expect((await get(port, url('built', '__kit/modules/react.js'))).status).toBe(404)
    } finally {
      useExtensionKit(loadExtensionKit(kitDir))
    }
  })

  it('T-I-001 a panel of an extension whose installed files are gone is given the files-missing error, not an address', async () => {
    state.missing.add('built')
    try {
      await expect(getProxyUrlFor({ extensionId: 'built', workspaceId: 'ws-other', panelId: 'main' })).resolves.toStrictEqual({
        error: 'The extension\'s files are missing', messageRef: { key: 'extensions:states.broken.filesMissing' },
      })
      // Another extension is not affected, and this one loads again once its files are back.
      await expect(getProxyUrlFor({ extensionId: 'legacy', workspaceId: 'ws-other', panelId: 'main' })).resolves.toMatchObject({ url: expect.stringContaining('/ext/') })
    } finally { state.missing.delete('built') }
    await expect(getProxyUrlFor({ extensionId: 'built', workspaceId: 'ws-other', panelId: 'main' })).resolves.toMatchObject({ url: expect.stringContaining('/ext/') })
  })

  it('T-I-003 the built kit is looked for beside the main bundle, as the panel preload is', () => {
    expect(getExtensionKitDir()).toBe(path.resolve(__dirname, '../extension-kit'))
  })
})
