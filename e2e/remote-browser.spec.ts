// Remote Connection — a remote workspace's browser reaches what its server reaches, with its own sign-ins and no direct fallback — Phase 23, sub-phase 1 (REQ-015, REQ-016, REQ-017)
// Test Plan: remote-connection §4.6.1, §4.6.2, §4.6.3
// One app per test (fixtures/remote-connection.ts: a fresh profile and home), with the
// E2E loopback server (`e2e@cate-e2e-loopback`): a second server program on this Mac,
// reached without SSH, so the route is proved for a non-SSH connection kind (INV-10).
// A test HTTP server on 127.0.0.1:<port> stands for a web server on the server's own
// loopback. Because the loopback server IS this Mac, a direct load would succeed too: what
// proves the route is the main hook's count of route connections the server program
// opened (`runtimeE2eFault` `routeStats`), and the test server's own request count when
// the server can't be reached. Every page is `no-store`, so nothing comes from a cache.
// Chromium keeps a route connection alive and reuses it, so a check that a load opened a
// new route connection loads from an origin the panel never used (`servePages` again).
import { test, expect } from '@playwright/test'
import http from 'node:http'
import { connectLoopback, launchRemoteFixture, runtimeIdOf, SERVER_LABEL, text, type RemoteFixture } from './fixtures/remote-connection'
import { openInNewWindow, openInstead } from './fixtures/workspace-switch'
import panels from '../src/shared/i18n/locales/en/panels.json'
import { BRAND } from '../src/shared/brand'

let f: RemoteFixture
let servers: http.Server[] = []
let origin = ''
/** Requests the test server answered, by path. */
let hits: string[] = []

const PAGE_TITLE = 'Served on the server'
/** The agent, as its `cooperate browser` commands reach the browser driver. */
const AGENT = { id: 'agent:e2e-route', displayName: 'Agent', kind: 'agent', color: '#7c6cf0' } as const
const COOKIE = 'remote_jar'

// /page: a page with a known title. /login?user=X: sets a persistent cookie.
// /whoami: renders the cookie the browser sent, or "anonymous". Every server this
// test starts logs into `hits`; the origin it answers on is returned.
function servePages(): Promise<string> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    hits.push(url.pathname + url.search)
    const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`
    const headers: http.OutgoingHttpHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    if (url.pathname === '/login') {
      headers['Set-Cookie'] = `${COOKIE}=${url.searchParams.get('user')}; Path=/; Max-Age=3600`
      res.writeHead(200, headers)
      res.end(html('signed in', `<h1>signed in as ${url.searchParams.get('user')}</h1>`))
      return
    }
    if (url.pathname === '/whoami') {
      const who = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`).exec(req.headers.cookie ?? '')?.[1]
      res.writeHead(200, headers)
      res.end(html('whoami', `<h1>session: ${who ?? 'anonymous'}</h1>`))
      return
    }
    res.writeHead(200, headers)
    res.end(html(PAGE_TITLE, `<h1>${PAGE_TITLE}</h1>`))
  })
  servers.push(server)
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)
  }))
}

test.beforeEach(async () => {
  hits = []
  origin = await servePages()
  f = await launchRemoteFixture()
})

test.afterEach(async () => {
  await f?.close()
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  servers = []
})

/** Route connections the server program opened for this runtime's server. */
function routeConnections(runtimeId: string): Promise<number> {
  return f.page.evaluate(async id => (await window.electronAPI.runtimeE2eFault({ action: 'routeStats', runtimeId: id })).routeConnections ?? -1, runtimeId)
}

/** Route connections opened for every remote workspace open in the app: the route
 *  takes any connected workspace of the server, so a restored one may carry it. */
async function allRouteConnections(): Promise<number> {
  const roots = await f.page.evaluate(() => window.__cateE2E!.workspaceList().map(item => item.rootPath))
  let total = 0
  for (const root of roots.filter(root => root.startsWith(`${BRAND.pinned.runtimeLocatorScheme}://`))) total += await routeConnections(runtimeIdOf(root))
  return total
}

/** The route count once it has stopped changing: whatever the panel still had in
 *  flight (a reload, its icon) has gone through. Two reads a second apart, because
 *  the app has no signal for "no more route connections are coming". */
async function settledRouteConnections(runtimeId: string): Promise<number> {
  let last = -2
  await expect.poll(async () => {
    const previous = last
    last = await routeConnections(runtimeId)
    return last === previous
  }, { timeout: 20_000, intervals: [1_000] }).toBe(true)
  return last
}

/** Make the app's first workspace a local folder (trusting it), and return its id. */
async function openLocalWorkspace(root = f.serverFolder()): Promise<string> {
  return test.step('open a local folder in the first workspace', async () => {
    const opening = f.page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), root)
    await f.page.getByRole('button', { name: text.trust.trustAndOpen }).click({ timeout: 15_000 })
    expect(await opening).toBe(true)
    return f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  }, { box: true })
}

/** Open a browser panel in the selected workspace, as the canvas does, and wait for its page. */
async function openPanel(url: string, page = f.page): Promise<string> {
  return test.step(`open a browser panel on ${new URL(url).pathname}`, async () => {
    const panelId = await page.evaluate(target => window.__cateE2E!.createBrowser({ x: 520, y: 140 }, target), url)
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserReady(id), panelId), { timeout: 20_000 }).toBe(true)
    return panelId
  }, { box: true })
}

/** The page's own heading, read from the page in the panel. */
function heading(panelId: string, page = f.page): Promise<string | null> {
  return page.evaluate(id => window.__cateE2E!.browserText(id, 'h1'), panelId)
}

/** Load `url` in a panel, as the address bar does, and wait for its heading. */
async function load(panelId: string, url: string, expected: string, page = f.page): Promise<void> {
  await test.step(`load ${new URL(url).pathname}${new URL(url).search}`, async () => {
    await page.evaluate(({ id, target }) => window.__cateE2E!.navigateBrowser(id, target), { id: panelId, target: url })
    await expect.poll(() => heading(panelId, page), { timeout: 20_000 }).toBe(expected)
  }, { box: true })
}

test('T-E-23.1.11 a page on the server\'s 127.0.0.1 loads in a remote workspace\'s browser through the server, and the agent\'s browser commands use the same route', async () => {
  const { runtimeId } = await connectLoopback(f.page, f.serverFolder())
  expect(await routeConnections(runtimeId)).toBe(0)

  await test.step('a browser panel in the remote workspace opens the page: it loads, through the server program', async () => {
    const panelId = await openPanel(`${origin}/page`)
    await expect.poll(() => heading(panelId)).toBe(PAGE_TITLE)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserTabs(id).tabs[0]?.title, panelId)).toBe(PAGE_TITLE)
    expect(await routeConnections(runtimeId)).toBeGreaterThan(0)
    expect(hits).toContain('/page')
  })

  await test.step('the agent opens a page in a new panel and reads it with its browser commands, through the same route', async () => {
    const before = await routeConnections(runtimeId)
    const opened = await f.page.evaluate(({ url, actor }) => window.__cateE2E!.driveBrowserWithActor(
      undefined as unknown as string, 'cate.browser.open', { url, newPanel: true }, actor,
    ), { url: `${origin}/page?by=agent`, actor: AGENT })
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true })
    const agentPanel = (opened.result as { panelId: string }).panelId
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), agentPanel), { timeout: 20_000 }).toBe(true)
    const title = await f.page.evaluate(({ id, actor }) => window.__cateE2E!.driveBrowserWithActor(
      id, 'cate.browser.command', { command: ['get', 'title'] }, actor,
    ), { id: agentPanel, actor: AGENT })
    expect(JSON.stringify(title.result)).toContain(PAGE_TITLE)
    expect(hits).toContain('/page?by=agent')
    expect(await routeConnections(runtimeId)).toBeGreaterThan(before)
  })
})

test('T-E-23.1.12 a remote workspace\'s browser has its own sign-ins: a local sign-in is absent there, and a sign-in there is shared by another workspace on the same server only', async () => {
  // Arrange: the app's own local workspace, then two workspaces on the loopback server.
  const localRoot = f.serverFolder()
  const localId = await openLocalWorkspace(localRoot)

  await test.step('sign in to the site in the local workspace', async () => {
    const local = await openPanel(`${origin}/login?user=local`)
    await expect.poll(() => heading(local)).toBe('signed in as local')
    await load(local, `${origin}/whoami`, 'session: local')
  })

  const remoteA = await connectLoopback(f.page, f.serverFolder())

  await test.step('the remote workspace shows the site signed out; signing in there works', async () => {
    const remote = await openPanel(`${origin}/whoami`)
    await expect.poll(() => heading(remote)).toBe('session: anonymous')
    await load(remote, `${origin}/login?user=remote`, 'signed in as remote')
    await load(remote, `${origin}/whoami`, 'session: remote')
  })

  await test.step('a second workspace on the same server shares the remote sign-in', async () => {
    const remoteB = await connectLoopback(f.page, f.serverFolder())
    expect(remoteB.runtimeId).not.toBe(remoteA.runtimeId)
    const second = await openPanel(`${origin}/whoami`)
    await expect.poll(() => heading(second)).toBe('session: remote')
  })

  await test.step('the local workspace still has its own sign-in, not the remote one', async () => {
    await openInstead(f.page, localRoot, { id: localId })
    const local = await openPanel(`${origin}/whoami`)
    await expect.poll(() => heading(local)).toBe('session: local')
  })
})

test('T-E-23.1.12 a sign-in in a remote workspace\'s browser survives a restart of the app', async () => {
  test.setTimeout(120_000)
  await connectLoopback(f.page, f.serverFolder())

  await test.step('sign in to the site in the remote workspace', async () => {
    const remote = await openPanel(`${origin}/login?user=remote`)
    await expect.poll(() => heading(remote)).toBe('signed in as remote')
    await load(remote, `${origin}/whoami`, 'session: remote')
  })

  await f.restart()

  await test.step('after the restart, a workspace on the same server is still signed in, through the server', async () => {
    await connectLoopback(f.page, f.serverFolder())
    const before = hits.length
    const remote = await openPanel(`${origin}/whoami`)
    await expect.poll(() => heading(remote)).toBe('session: remote')
    expect(hits.slice(before)).toContain('/whoami')
    expect(await allRouteConnections()).toBeGreaterThan(0)
  })
})

test('T-E-23.1.13 when the server can\'t be reached the remote browser loads nothing and never goes direct, while a local workspace\'s browser loads the same page', async () => {
  test.setTimeout(120_000)
  // Arrange: a page open in a local workspace and in a remote one, each in its window.
  const localPage = await openInNewWindow(f.app, f.page, f.serverFolder())
  const local = await openPanel(`${origin}/page?in=local`, localPage)
  const { workspaceId, runtimeId } = await connectLoopback(f.page, f.serverFolder())
  const remote = await openPanel(`${origin}/page?in=remote`)
  await expect.poll(() => heading(remote)).toBe(PAGE_TITLE)
  const reason = panels.browser.loadError.remoteRoute.replace('{{server}}', SERVER_LABEL)

  await test.step('the server becomes unreachable: the remote page\'s next load shows the load error naming the server, and no request reaches the page directly', async () => {
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'unreachable' }), runtimeId)).toEqual({ ok: true })
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).not.toBe('connected')
    const before = hits.length
    // Start the load as the agent's `open` does; it never finishes, so it isn't awaited.
    await f.page.evaluate(({ id, target }) => { void window.__cateE2E!.navigateBrowser(id, target).catch(() => undefined) }, { id: remote, target: `${origin}/page?while=away` })
    const remoteNode = f.page.locator(`[data-node-id="${await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), remote)}"]`)
    await expect(remoteNode.getByText(reason, { exact: true })).toBeVisible({ timeout: 20_000 })
    expect(hits.slice(before)).toEqual([])
  })

  await test.step('the local workspace\'s browser still loads the same page directly', async () => {
    await load(local, `${origin}/page?in=local&again=1`, PAGE_TITLE, localPage)
    expect(hits).toContain('/page?in=local&again=1')
    expect(hits).not.toContain('/page?while=away')
  })

  await test.step('once the server is back, the remote panel\'s next load goes through it without reopening the panel', async () => {
    expect(await f.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'clear', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 45_000 }).toBe('connected')
    // Reconnecting may reload the panel, through a route connection Chromium
    // then keeps alive; a later load from that origin may reuse it. So: wait for that
    // reload to settle, then load from an origin the panel never used, which needs a
    // connection of its own: the route opens one only if the load went through it.
    const before = await settledRouteConnections(runtimeId)
    const fresh = await servePages()
    // The failed load left the earlier page in place, so the heading alone proves
    // nothing here: the test server must see the new request, through the route.
    await load(remote, `${fresh}/page?after=reconnect`, PAGE_TITLE)
    await expect.poll(() => hits, { timeout: 20_000 }).toContain('/page?after=reconnect')
    expect(await routeConnections(runtimeId)).toBeGreaterThan(before)
  })
})
