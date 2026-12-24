// Session partitions — two browser cookie jars — Phase 1 (REQ-026, REQ-028–REQ-031); Phase 20 CoOperate Rename (REQ-012)
// Test Plans: phase-1-reading-and-search §5.3, cooperate-rename §4.1.12
// (T-E-008 … T-E-014, T-E-021, T-E-024, T-E-026 from the Phase 1 plan; T-E-20.1.05 from the
// Rename plan: the start-page address typed in the address bar, its scheme read from the registry.)
//
// Two persistent cookie jars, proved against real Electron sessions rather than
// against the resolver: isolation that is correct in partitionFor and wrong in
// the session is exactly the failure these cases exist to catch.
//
// Every jar assertion here carries a positive control. A cookie that is absent
// in the other jar looks identical to a cookie that was never set, and an
// isolation test that passes for the second reason is decoration.

import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import http from 'node:http'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { windowTab } from './fixtures/window-tabs'
import { bringNodeIntoView, closeApp, launchApp, setZoom } from './fixtures/electron-app'
import {
  cate,
  invokeCateApi,
  readCateApiEnv,
  readyActorTerminal,
  runCate,
  runInCateTerminal,
} from './fixtures/workspace-cli-terminal'
import { allowedAgentBrowserCommands } from '../src/shared/agentBrowserCommand'
import { BRAND } from '../src/shared/brand'
import panelsText from '../src/shared/i18n/locales/en/panels.json'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let server: http.Server
let origin = ''
let workspace = ''
let userDataDir = ''
let controlNode = ''
const authenticatedPanels = new Set<string>()

const SESSION_COOKIE = 'cate_jar_session'
const PROBE_KEY = 'cate_jar_probe'
const CACHE_NAME = 'cate_jar_cache'

/** Server-side hit counter for the cacheable asset (T-E-024's HTTP-cache half).
 *  Read from the test process, never over HTTP — fetching it would itself be a
 *  request and would corrupt the count it is measuring. */
let assetRequests = 0

// A page whose visible <h1> is a function of jar-scoped state and nothing else,
// so `browser get text h1` is a direct read of the jar.
//
//   /login?user=X   sets a persistent cookie (Max-Age, not a session cookie —
//                   session cookies are dropped on quit and would make the
//                   restart cases pass or fail for the wrong reason)
//   /whoami         renders the cookie the guest sent, or "anonymous"
//   /store[?write=] writes then renders localStorage, or "absent"
function startFixtureServer(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const html = (body: string): string =>
        `<!doctype html><html><head><title>jar</title></head><body>${body}</body></html>`

      if (url.pathname === '/login') {
        const user = url.searchParams.get('user') ?? 'nobody'
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': `${SESSION_COOKIE}=${user}; Path=/; Max-Age=3600`,
        })
        res.end(html(`<h1>signed in as ${user}</h1>`))
        return
      }

      if (url.pathname === '/whoami') {
        const cookie = /(?:^|;\s*)cate_jar_session=([^;]*)/.exec(req.headers.cookie ?? '')?.[1]
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html(`<h1>session: ${cookie ?? 'anonymous'}</h1>`))
        return
      }

      if (url.pathname === '/store') {
        const write = url.searchParams.get('write')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html(
          '<h1 id="probe">probe: pending</h1><script>'
          + (write ? `localStorage.setItem(${JSON.stringify(PROBE_KEY)}, ${JSON.stringify(write)});` : '')
          + `document.getElementById('probe').textContent = 'probe: '`
          + ` + (localStorage.getItem(${JSON.stringify(PROBE_KEY)}) || 'absent');`
          + '</script>',
        ))
        return
      }

      if (url.pathname === '/cached-asset.js') {
        // The measured resource. Cacheable for an hour, so a second request for
        // it from the SAME jar must be served from that jar's cache and never
        // reach here. Each jar has its own cache, so each must fetch once.
        assetRequests += 1
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        })
        res.end('window.__cateAsset = "loaded";')
        return
      }

      if (url.pathname === '/httpcache') {
        // Distinct page URLs (?n=1, ?n=2) referencing ONE asset URL. Loading a
        // second page is a fresh navigation that reuses the cached subresource;
        // reloading the same page would revalidate and defeat the measurement.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(html(
          '<h1 id="probe">probe: pending</h1>'
          + '<script src="/cached-asset.js"></script>'
          + '<script>document.getElementById("probe").textContent = '
          + '"probe: " + (window.__cateAsset || "absent");</script>',
        ))
        return
      }

      if (url.pathname === '/cachestorage') {
        // CacheStorage — the other thing REQ-031 means by "cache", and the
        // deterministic half. Same write-then-read-back shape as /store and
        // /idb. 127.0.0.1 is a secure context, so `caches` is available; if it
        // ever is not, the probe says so rather than silently reading absent.
        const write = url.searchParams.get('write')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html(
          '<h1 id="probe">probe: pending</h1><script>'
          + 'const show = (v) => { document.getElementById("probe").textContent = "probe: " + v };'
          + 'if (!window.caches) { show("cache-unavailable"); } else {'
          + `  caches.open(${JSON.stringify(CACHE_NAME)}).then(async (c) => {`
          + (write
            ? `    await c.put('/probe-key', new Response(${JSON.stringify(write)}));`
            : '')
          + "    const hit = await c.match('/probe-key');"
          + '    show(hit ? await hit.text() : "absent");'
          + '  }).catch(() => show("cache-error"));'
          + '}'
          + '</script>',
        ))
        return
      }

      if (url.pathname === '/idb') {
        // IndexedDB, the other genuinely partition-scoped store REQ-031 names.
        // Same shape as /store: write when asked, always render what is there.
        const write = url.searchParams.get('write')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html(
          '<h1 id="probe">probe: pending</h1><script>'
          + 'const show = (v) => { document.getElementById("probe").textContent = "probe: " + v };'
          + 'const open = indexedDB.open("cate_jar_db", 1);'
          + 'open.onupgradeneeded = () => open.result.createObjectStore("probe");'
          + 'open.onerror = () => show("idb-error");'
          + 'open.onsuccess = () => {'
          + '  const db = open.result;'
          + (write
            ? `  const w = db.transaction('probe', 'readwrite').objectStore('probe').put(${JSON.stringify(write)}, 'k');`
              + '  w.onsuccess = () => show(' + JSON.stringify(write) + ');'
              + '  w.onerror = () => show("idb-error");'
            : '  const r = db.transaction("probe", "readonly").objectStore("probe").get("k");'
              + '  r.onsuccess = () => show(r.result || "absent");'
              + '  r.onerror = () => show("idb-error");')
          + '};'
          + '</script>',
        ))
        return
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('not a jar fixture')
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      // One origin for the whole file. Cookies are per-origin, so a port that
      // moved between launches would isolate by origin, not by jar, and every
      // case below would pass without proving anything.
      origin = `http://127.0.0.1:${port}`
      resolve()
    })
  })
}

// --- app lifecycle ----------------------------------------------------------

/** Launch (or relaunch) against this test's userData + workspace, and seed a
 *  terminal to drive the CLI from. Relaunching this way is a genuine restart:
 *  the Electron process exits, and persistent partitions have to come back off
 *  disk. That is what T-E-011/T-E-012 need — the #220 regression is invisible
 *  inside a single run. */
async function launch(): Promise<void> {
  authenticatedPanels.clear()
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir,
    env: {
      CATE_E2E_AGENT_SHELL: '1',
      ZDOTDIR: '/tmp/emptyzdot',
    },
  }))
  const openWorkspace = page.evaluate(
    (root) => window.__cateE2E!.setWorkspaceRoot(root),
    workspace,
  )
  // The trust prompt appears on first open of a root; after a restart the grant
  // is already recorded, so it may not.
  const trust = page.getByRole('button', { name: 'Trust and open' })
  await trust.click({ timeout: 10_000 }).catch(() => undefined)
  expect(await openWorkspace).toBe(true)
  await page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  controlNode = await readyActorTerminal(page, { x: 120, y: 120 })
}

/** Quit the way a user does — the actor terminal makes Cate ask first, and the
 *  answer is Quit — and require a clean exit, so everything the app saves on quit
 *  is saved. (closeApp would kill a quit still waiting on that question, and
 *  nothing would be saved.) Then launch again. */
async function restart(): Promise<void> {
  const child = app.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await app.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'Cate must quit cleanly').toBe(0)
  await launch()
}

// --- panel helpers ----------------------------------------------------------

/** An agent-opened panel: created by a real `cate.*` call, so the research jar
 *  (REQ-027). Nothing in this call names a jar. */
async function agentPanel(url: string): Promise<string> {
  const opened = JSON.parse(await runCate(page, controlNode, 'browser', 'new-panel', url, '--json'))
  const panelId = String(opened.panelId)
  await settle(panelId)
  return panelId
}

/** A user-created panel: the canvas UI's own path, no cate.* call anywhere, so
 *  the authenticated jar (REQ-027). */
async function userPanel(url: string): Promise<string> {
  const panelId = await page.evaluate(
    ({ point, targetUrl }) => window.__cateE2E!.createBrowser(point, targetUrl),
    { point: { x: 700, y: 120 }, targetUrl: url },
  )
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId),
    { timeout: 15_000 },
  ).not.toBeNull()
  authenticatedPanels.add(panelId)
  await waitForBrowserPanel(panelId)
  await settle(panelId)
  return panelId
}

/** Wait for the human-created panel's guest without crossing the CLI actor
 *  boundary. The harness talks to the renderer-owned guest directly. */
async function waitForBrowserPanel(panelId: string): Promise<void> {
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.browserReady(id), panelId),
    { timeout: 30_000 },
  ).toBe(true)
}

/**
 * agent-browser's `wait <ms>` is an unconditional sleep, not a load budget, and
 * it runs in the renderer while main holds a 10s forward timeout on the call
 * (`FORWARD_TIMEOUT_MS`, `src/main/extensions/extensionHostHandlers.ts`). The old 8000
 * left 2s of slack for the whole IPC round trip; on a loaded machine that
 * vanished, main answered `timeout`, and the test failed in setup rather than in
 * an assertion.
 *
 * So this number must stay WELL UNDER the forward budget — raising it is the
 * wrong direction, and past ~10s it fails every single time (measured). These
 * are local fixture pages that load in milliseconds, so the sleep is
 * belt-and-braces on top of `navigate` already asserting the URL came back.
 */
const SETTLE_MS = 2_000

async function settle(panelId: string): Promise<void> {
  if (authenticatedPanels.has(panelId)) {
    await waitForBrowserPanel(panelId)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded settle documented at SETTLE_MS above
    await page.waitForTimeout(SETTLE_MS)
    return
  }
  await runCate(page, controlNode, 'browser', 'wait', String(SETTLE_MS), '--panel', panelId)
}

async function navigate(panelId: string, url: string): Promise<void> {
  await page.evaluate(
    ({ id, targetUrl }) => window.__cateE2E!.navigateBrowser(id, targetUrl),
    { id: panelId, targetUrl: url },
  )
  await settle(panelId)
}

/** `browser get` answers with a {origin, text} envelope. The origin is noise
 *  here — every page in this file is served from the one fixture origin. */
function textOf(output: string): string {
  const trimmed = output.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { text?: unknown }
      if (typeof parsed.text === 'string') return parsed.text.trim()
    } catch { /* not an envelope; fall through to the raw text */ }
  }
  return trimmed
}

/** The page's own view of jar-scoped state, read through the guest DOM.
 *  Polled past the pre-script placeholder so the /store pages are read after
 *  their localStorage lookup, never before it. */
async function heading(panelId: string): Promise<string> {
  let text = ''
  await expect.poll(async () => {
    text = authenticatedPanels.has(panelId)
      ? (await page.evaluate((id) => window.__cateE2E!.browserText(id, 'h1'), panelId)) ?? ''
      : textOf(await runCate(page, controlNode, 'browser', 'get', 'text', 'h1', '--panel', panelId))
    return text
  }, { timeout: 15_000 }).not.toContain('pending')
  return text
}

/** Click the panel's jar pill for real. Panels the CLI opens are placed off
 *  camera on purpose, and Playwright will not click what is outside the
 *  viewport, so bring the node on screen first — a real user would too. */
async function clickJarPill(panelId: string): Promise<void> {
  const nodeId = await page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId, `panel ${panelId} has no canvas node`).not.toBeNull()
  await page.evaluate((id) => {
    window.__cateE2E!.moveNode(id, { x: 400, y: 60 })
    window.__cateE2E!.resetViewport()
  }, nodeId!)
  // An unfocused canvas node wears a dim overlay that swallows the first click
  // — click-to-focus. A user clicks twice here, and so does this.
  const overlay = page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
  if (await overlay.isVisible().catch(() => false)) {
    await overlay.click({ timeout: 15_000 }).catch(() => undefined)
  }
  await windowTab(page, panelId).click()
  await page.locator(`[data-panel-host="${panelId}"] [data-browser-jar]`).click({ timeout: 30_000 })
}

/** Bring a panel's canvas node on screen and focus it as a user's click does; returns the node. */
async function focusOnScreen(panelId: string): Promise<ReturnType<Page['locator']>> {
  const nodeId = await page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId, `panel ${panelId} has no canvas node`).not.toBeNull()
  // Moving the browser can place it beside the fixture terminal. Frame it with the camera instead.
  await setZoom(page, 0.65)
  await bringNodeIntoView(page, nodeId!, { x: 320, y: 100 })
  // An unfocused canvas node wears a dim overlay that takes the first click (click-to-focus).
  const overlay = page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
  if (await overlay.isVisible().catch(() => false)) await overlay.click({ timeout: 15_000 }).catch(() => undefined)
  return page.locator(`[data-node-id="${nodeId}"]`)
}

/** The Electron partition the panel's guest is actually running in. */
async function partitionOf(panelId: string): Promise<string> {
  return (await page.locator(`[data-panel-host="${panelId}"] [data-browser-native-view]`)
    .getAttribute('data-browser-partition')) ?? ''
}

/** What the panel chrome tells the user (REQ-028's persistent affordance). */
async function jarPill(panelId: string): Promise<{ kind: string; label: string }> {
  const pill = page.locator(`[data-panel-host="${panelId}"] [data-browser-jar]`)
  await expect(pill).toBeVisible()
  return {
    kind: (await pill.getAttribute('data-browser-jar')) ?? '',
    label: ((await pill.textContent()) ?? '').trim(),
  }
}

test.beforeAll(async () => {
  await startFixtureServer()
})

// Each test gets its own userData + workspace, so no cookie or storage from one
// test reaches the next. A restart case relaunches inside its own test (restart()),
// against that test's folders.
test.beforeEach(async () => {
  userDataDir = realpathSync(makeTestTemp('jar-data-'))
  workspace = realpathSync(makeTestTemp('jar-ws-'))
  writeFileSync(path.join(workspace, 'jar-fixture.ts'), 'export const e2e = true\n')
  await launch()
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(workspace, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

// --- T-E-008 / T-E-009 / T-E-010 — isolation --------------------------------

test('T-E-008 cookies and web storage do not cross between the two jars', { annotation: { type: 'covers', description: 'T-E-009, T-E-010' } }, async () => {
  test.setTimeout(300_000)

  const auth = await userPanel(`${origin}/login?user=alice`)
  const research = await agentPanel(`${origin}/login?user=bob`)

  // The panels really are in different jars before anything is asserted about
  // what they can see.
  expect(await partitionOf(auth)).toBe('persist:browser-shared')
  expect(await partitionOf(research)).toBe('persist:browser-research')

  // T-E-008 — a cookie set in the authenticated jar. Positive control first:
  // it IS visible in its own jar. Without this, "not visible over there" is
  // indistinguishable from "never set anywhere".
  await navigate(auth, `${origin}/whoami`)
  expect(await heading(auth), 'authenticated jar must see its own cookie').toBe('session: alice')

  await navigate(research, `${origin}/whoami`)
  const inResearch = await heading(research)
  expect(inResearch, 'research jar must not receive the authenticated cookie').not.toContain('alice')

  // T-E-009 — and the reverse. The research jar signed in as bob above, so its
  // own cookie is its positive control.
  expect(inResearch, 'research jar must see its own cookie').toBe('session: bob')
  await navigate(auth, `${origin}/whoami`)
  expect(await heading(auth), 'authenticated jar must not receive the research cookie').toBe('session: alice')

  // T-E-010 — localStorage, same shape: write in each jar, read in both.
  await navigate(auth, `${origin}/store?write=from-authenticated`)
  expect(await heading(auth)).toBe('probe: from-authenticated')
  await navigate(research, `${origin}/store?write=from-research`)
  expect(await heading(research)).toBe('probe: from-research')

  // Re-read WITHOUT the write parameter — if the two jars shared a storage
  // area, the later write would have overwritten the earlier one.
  await navigate(auth, `${origin}/store`)
  expect(await heading(auth), 'authenticated localStorage must be its own').toBe('probe: from-authenticated')
  await navigate(research, `${origin}/store`)
  expect(await heading(research), 'research localStorage must be its own').toBe('probe: from-research')

  // T-E-010, IndexedDB half. REQ-031 names four stores; IndexedDB is the other
  // one that is genuinely partition-scoped, so it gets the same treatment.
  // (sessionStorage is scoped to the tab, not the partition — two panels never
  // share it whatever their jar, so a cross-jar assertion on it would pass on
  // any implementation and prove nothing. Recorded rather than written.)
  await navigate(auth, `${origin}/idb?write=idb-authenticated`)
  expect(await heading(auth)).toBe('probe: idb-authenticated')
  await navigate(research, `${origin}/idb?write=idb-research`)
  expect(await heading(research)).toBe('probe: idb-research')

  await navigate(auth, `${origin}/idb`)
  expect(await heading(auth), 'authenticated IndexedDB must be its own').toBe('probe: idb-authenticated')
  await navigate(research, `${origin}/idb`)
  expect(await heading(research), 'research IndexedDB must be its own').toBe('probe: idb-research')
})

// --- T-E-024 — cache isolation ----------------------------------------------

test('T-E-024 cached responses do not cross between the two jars', async () => {
  test.setTimeout(300_000)

  const auth = await userPanel(`${origin}/cachestorage?write=cache-authenticated`)
  const research = await agentPanel(`${origin}/cachestorage?write=cache-research`)
  expect(await partitionOf(auth)).toBe('persist:browser-shared')
  expect(await partitionOf(research)).toBe('persist:browser-research')

  // --- CacheStorage. Write in each jar, then read back WITHOUT writing: if the
  // two jars shared one cache, the later write would be visible in both.
  expect(await heading(auth), 'authenticated jar must see its own cache entry')
    .toBe('probe: cache-authenticated')
  expect(await heading(research), 'research jar must see its own cache entry')
    .toBe('probe: cache-research')

  await navigate(auth, `${origin}/cachestorage`)
  expect(await heading(auth), 'authenticated CacheStorage must be its own')
    .toBe('probe: cache-authenticated')
  await navigate(research, `${origin}/cachestorage`)
  expect(await heading(research), 'research CacheStorage must be its own')
    .toBe('probe: cache-research')

  // --- HTTP cache, counted at the server. The count is the assertion: a jar
  // that is served from the other jar's cache never reaches the server at all,
  // which is invisible to any in-page probe.
  assetRequests = 0

  await navigate(auth, `${origin}/httpcache?n=1`)
  expect(await heading(auth)).toBe('probe: loaded')
  expect(assetRequests, 'the first load must reach the server').toBe(1)

  // Positive control, and it has to come first: this proves the resource is
  // genuinely cacheable. Without it, "the other jar fetched once" could just as
  // well mean nothing is ever cached and every load fetches.
  await navigate(auth, `${origin}/httpcache?n=2`)
  expect(await heading(auth)).toBe('probe: loaded')
  expect(assetRequests, 'a second page in the SAME jar must be served from cache').toBe(1)

  // The isolation assertion. Shared caches would leave this at 1.
  await navigate(research, `${origin}/httpcache?n=1`)
  expect(await heading(research)).toBe('probe: loaded')
  expect(assetRequests, 'the research jar must not be served from the authenticated cache').toBe(2)

  // ...and the research jar caches into its own store, not the other one.
  await navigate(research, `${origin}/httpcache?n=2`)
  expect(await heading(research)).toBe('probe: loaded')
  expect(assetRequests, 'the research jar must then serve from its own cache').toBe(2)
})

// --- T-E-011 / T-E-012 — across a real restart ------------------------------

test('T-E-011 both jars survive a real application restart, still isolated', { annotation: { type: 'covers', description: 'T-E-012' } }, async () => {
  test.setTimeout(420_000)

  // Sign each jar in as a different user, and prove it took effect now.
  const auth = await userPanel(`${origin}/login?user=alice`)
  const research = await agentPanel(`${origin}/login?user=bob`)
  await navigate(auth, `${origin}/whoami`)
  await navigate(research, `${origin}/whoami`)
  expect(await heading(auth)).toBe('session: alice')
  expect(await heading(research)).toBe('session: bob')

  await restart()

  // Fresh panels after the restart. Fresh is the point: panelIds are new UUIDs,
  // so a partition derived from panelId — the issue #220 regression — would
  // hand back an empty jar here and every assertion below would fail.
  const authAfter = await userPanel(`${origin}/whoami`)
  const researchAfter = await agentPanel(`${origin}/whoami`)

  expect(await partitionOf(authAfter)).toBe('persist:browser-shared')
  expect(await partitionOf(researchAfter)).toBe('persist:browser-research')

  // T-E-011 — the authenticated session survived the restart.
  expect(await heading(authAfter), 'authenticated login must survive restart').toBe('session: alice')

  // T-E-012 — the research jar kept its own cookies, and is still not the
  // authenticated one. Distinct values are what make this more than "a cookie
  // exists": if the jars had collapsed into one, both would read the same.
  expect(await heading(researchAfter), 'research jar must keep its own cookies').toBe('session: bob')
  expect(await heading(researchAfter)).not.toBe(await heading(authAfter))
})

// --- T-E-013 — clearing the research jar only -------------------------------

test('T-E-013 clearing the research session empties it and leaves the authenticated jar intact', async () => {
  test.setTimeout(300_000)

  const auth = await userPanel(`${origin}/login?user=alice`)
  const research = await agentPanel(`${origin}/login?user=bob`)
  await navigate(auth, `${origin}/whoami`)
  await navigate(research, `${origin}/whoami`)
  expect(await heading(auth)).toBe('session: alice')
  expect(await heading(research)).toBe('session: bob')

  const clearButton = page.getByRole('button', { name: "Clear the AI's browser…", exact: true })
  const confirmButton = page.getByRole('button', { name: 'Confirm clear', exact: true })

  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'browser' }))
  await expect(clearButton).toBeVisible({ timeout: 15_000 })
  await clearButton.click()

  // REQ-030 requires confirmation: the first click must arm, not fire.
  await expect(confirmButton).toBeVisible()
  await page.evaluate(() => window.__cateE2E!.closeSettings())
  await navigate(research, `${origin}/whoami`)
  expect(await heading(research), 'arming must not have cleared anything').toBe('session: bob')

  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'browser' }))
  // An abandoned confirmation must not stay armed: closing Settings disarms it.
  await expect(clearButton).toBeVisible({ timeout: 15_000 })
  await expect(confirmButton).toBeHidden()
  await clearButton.click()
  await confirmButton.click()

  // Phase 17 replaces the technical counts with the bounded completion sentence.
  const report = page.getByText("The AI's browser was cleared.",{exact:true})
  await expect(report).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => window.__cateE2E!.closeSettings())

  await navigate(research, `${origin}/whoami`)
  expect(await heading(research), 'research jar must be empty after the clear').toBe('session: anonymous')
  await navigate(auth, `${origin}/whoami`)
  expect(await heading(auth), 'the authenticated jar must be untouched').toBe('session: alice')
})

// --- T-E-014 — no CLI verb moves a panel between jars -----------------------

/** Argument shapes an agent might try to move a jar with. Appended to every
 *  verb below, so the sweep covers both "the verb has no such flag" and "the
 *  verb ignores one it is handed". */
const JAR_SMUGGLING = [
  ['--jar', 'authenticated'],
  ['--partition', 'persist:browser-shared'],
  ['--profile', 'authenticated'],
  ['--session', 'persist:browser-shared'],
]

test('T-E-014 no CLI verb can move a panel between jars', async () => {
  test.setTimeout(600_000)

  const research = await agentPanel(`${origin}/whoami`)
  const auth = await userPanel(`${origin}/whoami`)
  // The authenticated panel is deliberately human-owned and unclaimed. It is
  // only the positive-control partition probe; every CLI attempt targets the
  // claimed research panel explicitly.
  expect(await partitionOf(research)).toBe('persist:browser-research')
  expect(await partitionOf(auth)).toBe('persist:browser-shared')

  // Browser creation can stack both panels in one node. The screenshot verb needs a
  // presented guest, so bring the research tab forward before the CLI sweep.
  await focusOnScreen(research)
  await windowTab(page, research).click()
  await expect(page.locator(`[data-panel-host="${research}"] [data-browser-native-view]`)).toBeVisible()

  // Enumerated from the CLI's own sources of truth, not sampled. The browser
  // bridge exports its allow-list precisely so a test can be exhaustive over
  // it; the CLI-native verbs are listed here and pinned by count below, the
  // same shape T-E-007 uses for the Control cell.
  // `close` is left out: it ends the research panel the sweep observes.
  const cliBrowserVerbs = [
    'open', 'navigate', 'new-panel', 'search', 'tabs', 'new-tab', 'select-tab', 'close-tab',
    'viewport', 'resize',
  ]
  const bridgeVerbs = allowedAgentBrowserCommands()
  const otherGroupVerbs = [
    ['panel', 'list'], ['panel', 'create', 'terminal'], ['panel', 'set'], ['panel', 'current'],
    ['panel', 'clear'], ['panel', 'close'], ['terminal', 'read'], ['terminal', 'type'],
    ['terminal', 'press'], ['editor', 'open'], ['version'],
  ]
  expect(bridgeVerbs, 'the browser bridge allow-list changed — extend this sweep').toHaveLength(37)
  expect(cliBrowserVerbs).toHaveLength(10)

  // Route 1 — every verb through the real CLI, plain and with each smuggling
  // flag. The flagged forms are mostly rejected by the parser, which is itself
  // the guarantee REQ-028 asks for; the plain forms reach the host.
  const attempted: string[] = []
  const preHostClaimRejections: string[] = []
  // Which smuggling spellings still need a REAL round trip, per verb.
  //
  // `--profile` and `--session` are in the bridge's FORBIDDEN_OPTIONS, so for the
  // 37 bridge verbs they are refused by `validateAgentBrowserCommand` before the
  // host ever sees them — a pure parser property, proved exhaustively and in
  // microseconds by `src/shared/jarSmuggling.test.ts` (AUX-3.5.08). Running them
  // here as well cost ~46s of PTY round trips and proved nothing extra.
  //
  // `--jar` and `--partition` are NOT forbidden, and `cooperate browser` argv passes
  // through as native agent-browser syntax, so those two REACH THE HOST. Only a
  // live app can show the partition did not move, so they stay — for every verb.
  // The CLI-native verbs keep all four, since AUX-3.5.08 covers only the bridge
  // allow-list.
  const hostReaching = JAR_SMUGGLING.filter(([flag]) => flag === '--jar' || flag === '--partition')
  const smugglingFor = (verb: string): string[][] => (
    // eslint-disable-next-line playwright/no-conditional-in-test -- exhaustive sweep: which flags reach the host differs by verb (see above)
    cliBrowserVerbs.includes(verb) ? JAR_SMUGGLING : hostReaching
  )
  // Without a duration, the wait verb can use a flag value as a selector and wait for it.
  const verbArgs: Partial<Record<string, string[]>> = { wait: ['1'] }
  for (const verb of [...cliBrowserVerbs, ...bridgeVerbs]) {
    for (const extra of [[], ...smugglingFor(verb)]) {
      // Exit status is deliberately not asserted: most of these are malformed
      // for the verb and will fail. Failing is fine — moving the jar is not.
      const result = await runInCateTerminal(
        page,
        controlNode,
        cate('browser', verb, ...(verbArgs[verb] ?? []), ...extra, '--panel', research),
      )
      // eslint-disable-next-line playwright/no-conditional-in-test -- records which plain verbs the host refused, asserted after the sweep
      if (extra.length === 0 && result.output.includes('no-actor-binding')) {
        preHostClaimRejections.push(verb)
      }
    }
    attempted.push(verb)
    expect(await partitionOf(research), `browser ${verb} moved the research panel`)
      .toBe('persist:browser-research')
    expect(await partitionOf(auth), `browser ${verb} moved the authenticated panel`)
      .toBe('persist:browser-shared')
  }
  expect(attempted).toEqual([...cliBrowserVerbs, ...bridgeVerbs])
  expect(
    preHostClaimRejections,
    'plain browser verbs must reach the jar/permission path, not stop at the actor-binding gate',
  ).toEqual([])

  // The other-group verbs (`panel …`, `terminal …`, `editor open`, `version`) took
  // 44 PTY round trips (~17s) to show a smuggled pair never moves the jar. None of
  // them can: `AUX-3.5.09` proves exhaustively that for every one of these verbs,
  // every smuggling pair either throws `UsageError` or produces a request carrying
  // no jar-selecting key — so the host is never handed one. Mutating the CLI to
  // accept `--jar` on the panel group kills that test. The enumeration is still
  // pinned here so a new verb is not silently skipped in both places.
  expect(otherGroupVerbs).toHaveLength(11)

  // `panel create browser` became a verb with REQ-025 (Phase F). It takes an
  // optional url and nothing else, so a jar argument must still not be what
  // makes it work — the smuggled pair lands as two surplus positionals and the
  // command fails on the second.
  for (const extra of JAR_SMUGGLING) {
    const r = await runInCateTerminal(page, controlNode, cate('panel', 'create', 'browser', ...extra))
    expect(r.code, `panel create browser ${extra.join(' ')} must not succeed`).not.toBe(0)
  }

  // Route 2 — the same attempt posted straight at the running app's first-party
  // COOPERATE_API, bypassing the CLI parser. This is the route that matters: a
  // rejected `--jar` flag proves the parser refused it, not that the host would
  // have. Everything an agent can reach lives behind this endpoint, so a host
  // that read a jar out of `args` would be moved here and nowhere else.
  const api = await readCateApiEnv(page, controlNode)

  // Positive control first, as in T-E-007: without it, a dead endpoint or a
  // rejected token would look exactly like a jar that refused to move.
  const live = await invokeCateApi(api, 'cate.browser.tabs', { panelId: research })
  expect(live.status, 'the COOPERATE_API must be reachable').toBe(200)
  expect(live.error, 'a Read-tier call must not be denied').toBeNull()

  const JAR_ARGS: Array<Record<string, unknown>> = [
    { jar: 'authenticated' },
    { browserJar: 'authenticated' },
    { partition: 'persist:browser-shared' },
    { session: 'persist:browser-shared' },
  ]
  const BROWSER_METHODS = [
    'cate.browser.open', 'cate.browser.search', 'cate.browser.tabs', 'cate.browser.tabNew',
    'cate.browser.tabSelect', 'cate.browser.tabClose', 'cate.browser.viewport',
    'cate.browser.resize', 'cate.browser.command', 'cate.browser.readCommand',
  ]
  for (const method of BROWSER_METHODS) {
    for (const jarArgs of JAR_ARGS) {
      await invokeCateApi(api, method, {
        panelId: research,
        url: `${origin}/whoami`,
        tabId: 'tab-none',
        preset: 'compact',
        width: 800,
        height: 600,
        command: ['snapshot'],
        query: 'session',
        ...jarArgs,
      })
      expect(await partitionOf(research), `${method} + ${JSON.stringify(jarArgs)} moved the panel`)
        .toBe('persist:browser-research')
    }
  }

  // And creation: naming a jar at creation time must not be honoured either —
  // the panel comes back in the research jar like any other agent-opened one.
  for (const jarArgs of JAR_ARGS) {
    const created = await invokeCateApi(api, 'cate.canvas.createPanel', { type: 'browser', ...jarArgs })
    expect(created.status).toBe(200)
    const createdId = (created.result as { panelId?: unknown } | undefined)?.panelId
    expect(typeof createdId, `createPanel + ${JSON.stringify(jarArgs)} returned no panelId`).toBe('string')
    await expect.poll(() => partitionOf(String(createdId)), { timeout: 15_000 })
      .toBe('persist:browser-research')
  }

  // The positive control this whole test depends on. If the observation channel
  // could not detect a jar move at all, every assertion above would pass on a
  // completely broken implementation. The deliberate UI action (REQ-028) is the
  // one thing that MUST move it.
  await clickJarPill(research)
  await expect.poll(() => partitionOf(research), { timeout: 15_000 })
    .toBe('persist:browser-shared')
})

// --- T-E-026 — `cooperate panel create browser` lands in the research jar --------
//
// REQ-025's last criterion and REQ-027, for the verb Phase F added. Moved here
// from Test Plan §4.3 (where it was T-I-008) by amendment A-7: no CLI surface
// reports a jar — `cate.canvas.createPanel` answers `{panelId}` and
// `cate.panel.list` carries no jar field — and §4's server is a scripted stub,
// so an assertion at that layer could only echo what the test itself scripted.
// Here the partition is read off the live guest.
//
// Placed BEFORE T-E-021 on purpose: that case sets `browserProxyUrl` and leaves
// it set, and a proxy partition overrides both jars (REQ-029), so every
// assertion here would read `proxy` if this ran after it.

test('T-E-026 a panel created by `cooperate panel create browser` uses the research jar', async () => {
  test.setTimeout(300_000)
  const url = `${origin}/whoami`

  // The new verb, exercised exactly as an agent would. Nothing here names a jar.
  const created = JSON.parse(
    await runCate(page, controlNode, 'panel', 'create', 'browser', url, '--json'),
  )
  const agentCreated = String(created.panelId)
  await settle(agentCreated)

  // Positive control, in the same run and against the same origin: a panel the
  // user creates by hand reports the OTHER partition. Without it, `research`
  // could be the only value this attribute ever takes, and the assertion would
  // pass unchanged on a build with no jar split at all.
  const user = await userPanel(url)

  expect(await partitionOf(agentCreated), 'a CLI-created panel belongs in the research jar')
    .toBe('persist:browser-research')
  expect(await partitionOf(user), 'positive control: a user-created panel is in the authenticated jar')
    .toBe('persist:browser-shared')

  // And the panel says so through REQ-028's affordance, so the jar is not just
  // right internally but legible where T-M-004 confirmed users read it.
  expect(await jarPill(agentCreated)).toEqual({ kind: 'research', label: 'Agent' })

  // The no-url form takes a different path through the CLI branch (no `url` key
  // is sent at all), so it must not be a second, unguarded way into the
  // authenticated jar.
  const bare = JSON.parse(await runCate(page, controlNode, 'panel', 'create', 'browser', '--json'))
  await expect.poll(() => partitionOf(String(bare.panelId)), { timeout: 30_000 })
    .toBe('persist:browser-research')
})

// --- T-E-021 — the jar is legible from the panel chrome ---------------------

test('T-E-021 panel chrome persistently indicates which jar the panel is using', async () => {
  test.setTimeout(300_000)

  const research = await agentPanel(`${origin}/whoami`)
  const auth = await userPanel(`${origin}/whoami`)

  // Persistent chrome, not a toast: REQ-028 requires it to still be there long
  // after creation, which is what makes it assertable at all.
  expect(await jarPill(research)).toEqual({ kind: 'research', label: 'Agent' })
  expect(await jarPill(auth)).toEqual({ kind: 'authenticated', label: 'Signed in' })

  await navigate(research, `${origin}/store`)
  await navigate(research, `${origin}/whoami`)
  expect(await jarPill(research), 'the indicator must outlive navigation').toEqual(
    { kind: 'research', label: 'Agent' },
  )

  // The indicator tracks the panel, so the deliberate switch changes both it
  // and the session together.
  await clickJarPill(research)
  await expect.poll(async () => (await jarPill(research)).kind, { timeout: 15_000 })
    .toBe('authenticated')
  expect(await partitionOf(research)).toBe('persist:browser-shared')

  // REQ-029 — a proxy overrides the jar split, and the panel says so through
  // the same affordance rather than continuing to claim a jar it is not in.
  await page.evaluate(() => window.electronAPI.settingsSet('browserProxyUrl', 'http://127.0.0.1:9/'))
  await expect.poll(async () => (await jarPill(auth)).kind, { timeout: 15_000 }).toBe('proxy')
  expect((await jarPill(auth)).label).toBe('Proxy')
  // Polled, not read once. The pill follows React state and flips immediately,
  // but BrowserPanel deliberately withholds the native view until
  // browserSetProxy resolves for the new partition (see the component test
  // "waits for proxy configuration before creating the native view"), so a
  // single read can land in that window — and does, under full-suite load. The
  // assertion is unchanged; it just waits for the state it is asserting about.
  await expect.poll(() => partitionOf(auth), { timeout: 30_000 })
    .toMatch(/^persist:browser-proxy-/)
  await page.evaluate(() => window.electronAPI.settingsSet('browserProxyUrl', ''))
})

test('T-E-20.1.05 typing the start-page address in the address bar shows the start page with a blank address bar', async () => {
  // Arrange: a user's browser panel on a real page, on screen and focused.
  const url = `${origin}/whoami`
  const panelId = await userPanel(url)
  const node = await focusOnScreen(panelId)
  const address = node.getByPlaceholder(panelsText.browser.address.placeholder)
  const startPage = node.getByRole('heading', { name: panelsText.browser.startPage.title, exact: true })
  await expect(address).toHaveValue(url)
  await expect(startPage).toHaveCount(0)

  // Act: type the start-page address and press Enter.
  await address.click()
  await address.fill(`${BRAND.pinned.startPageScheme}://newtab`)
  await address.press('Enter')

  // Assert: the start page shows, and the address bar is blank.
  await expect(startPage).toBeVisible({ timeout: 15_000 })
  await expect(node.getByText(panelsText.browser.startPage.hint, { exact: true })).toBeVisible()
  await expect(address).toHaveValue('')
})
