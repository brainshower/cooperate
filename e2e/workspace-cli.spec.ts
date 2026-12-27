// Cate CLI — the `cooperate` CLI driven from a real Cate terminal: browser read, the
// Control-off posture, the permission matrix and search — Phase 1 (REQ-001, REQ-003–REQ-008,
// REQ-011–REQ-013, REQ-016–REQ-017, REQ-020, REQ-022, REQ-024) and Phase 5.2 (REQ-027), and Phase 24 (REQ-039, REQ-063, REQ-064)
// Test Plans: phase-1-reading-and-search §5, phase-5-multi-agent-research §4.2, optimization-capture §4.10.0
// Real Cate CLI E2E. Unlike src/cli/workspaceCli.integration.test.ts (scripted HTTP), this launches
// Electron, provisions Cate's runtime, types commands into a real Cate terminal, and drives a
// real BrowserPanel webview through COOPERATE_API. A local fixture server serves the Phase 1
// extraction corpus and the stubbed search endpoints (§5.4). Each test gets its own workspace,
// app instance and key-check stub; the core-workflow test predates any plan case and carries
// an AUX id.
import { execFileSync } from 'node:child_process'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import {keyCheckFake} from './fixtures/keyCheckFakes'
import { BRAND } from '../src/shared/brand'

import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeApp, launchApp, roomForChat, seedTerminal } from './fixtures/electron-app'
import { readyTerminal } from './fixtures/workspace-cli-terminal'
import { EXTRACTION_FIXTURES } from '../src/renderer/lib/browser/extraction/fixtures/corpus'
import { DEFAULT_SEARCH_PROVIDER } from '../src/shared/search/providers'
import { CLI_PERMISSIONS } from '../src/shared/cliPermissions'
import {
  RECORDED_PROVIDER_RESPONSES,
  recordedResponseFor,
} from '../src/shared/search/providers/fixtures'
import { makeTestTemp } from '../src/test/testTempFolder'

let keyChecks:Awaited<ReturnType<typeof keyCheckFake>>
let app: ElectronApplication
let page: Page
let server: http.Server
let baseUrl = ''
let fixtureOrigin = ''
let workspace = ''
/** Every request the stubbed search endpoints served this test, with the Cookie
 *  header it arrived with. T-E-025 turns on that header being absent. */
let searchRequests: Array<{ cookie?: string }> = []
/** Every request to T-E-025's cookie-plant route, in order. The FIRST one
 *  proves the cookie did not pre-exist; the last proves the panel sends it. */
let probeRequests: Array<{ cookie?: string }> = []

const FORM_HTML = `<!doctype html>
<html>
  <head><title>Form Ready</title></head>
  <body style="min-height: 1200px">
    <h1>Cate CLI browser fixture</h1>
    <form id="form">
      <label for="query">Query</label>
      <input id="query" type="search" />
      <label for="password">Password</label>
      <input id="password" type="password" value="never-expose-me" />
      <button id="submit" type="submit">Submit query</button>
      <button id="click" type="button">Click me</button>
      <div id="status">Loading</div>
    </form>
    <script>
      document.querySelector('#click').addEventListener('click', () => {
        document.title = 'Clicked'
        setTimeout(() => { document.querySelector('#status').textContent = 'Saved' }, 100)
      })
      document.querySelector('#form').addEventListener('submit', (event) => {
        event.preventDefault()
        document.title = 'Submitted:' + document.querySelector('#query').value
      })
    </script>
  </body>
</html>`

// Extraction fixtures are served from the Phase 1 corpus so the E2E cases read
// exactly the pages the unit cases do. `/fixture/<id>` → that fixture's HTML.
const FIXTURE_DIR = path.join(__dirname, '..', 'src', 'renderer', 'lib', 'browser', 'extraction', 'fixtures')

/** Planted in a browser panel's session jar by T-E-025, then looked for on the
 *  search request. A search issued from a panel guest would carry it. */
const JAR_COOKIE = 'jarmark=browser-session-only'

function startFixtureServer(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      // Stubbed provider endpoints (Test Plan §5.4). Routes and bodies come from
      // the adapters' own recorded fixtures, so no case here names a provider
      // and none of them touches a live account.
      const recorded = RECORDED_PROVIDER_RESPONSES.find((r) => (req.url ?? '').startsWith(r.path))
      if (recorded) {
        searchRequests.push({ cookie: req.headers.cookie })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(recorded.body))
        return
      }
      // T-E-025's cookie plant. Sets a session cookie for this origin and puts
      // whatever cookie the request arrived with into the TITLE, so a Read-tier
      // `snapshot` can read it back out of a browser panel.
      if ((req.url ?? '').startsWith('/cookie-probe')) {
        probeRequests.push({ cookie: req.headers.cookie })
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': `${JAR_COOKIE}; Path=/`,
        })
        res.end(`<!doctype html><title>cookie:${req.headers.cookie ?? 'none'}</title><h1>probe</h1>`)
        return
      }
      const fixture = /^\/fixture\/([a-z-]+)$/.exec(req.url ?? '')?.[1]
      if (fixture) {
        const file = path.join(FIXTURE_DIR, `${fixture}.html`)
        if (existsSync(file)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(readFileSync(file, 'utf-8'))
          return
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('no such fixture')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(FORM_HTML)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      fixtureOrigin = `http://127.0.0.1:${port}`
      baseUrl = `${fixtureOrigin}/form`
      resolve()
    })
  })
}

function shellQuote(value: string): string {
  if (process.platform === 'win32') return `'${value.replace(/'/g, "''")}'`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function cate(...args: string[]): string {
  return `cooperate ${args.map(shellQuote).join(' ')}`
}

let commandSequence = 0

async function runInCateTerminal(
  nodeId: string,
  command: string,
  timeout = 20_000,
): Promise<{ code: number; output: string }> {
  const sequence = ++commandSequence
  const begin = `__CATE_BEGIN_${sequence}__`
  const end = `__CATE_END_${sequence}__`
  const wrapped = process.platform === 'win32'
    ? `Write-Output ("__CATE_{0}_${sequence}__" -f "BEGIN"); ${command}; $cateStatus=$LASTEXITCODE; Write-Output ("__CATE_{0}_${sequence}__:{1}" -f "END",$cateStatus)\r`
    : `printf '\\n__CATE_%s_${sequence}__\\n' BEGIN; ${command}; cate_status=$?; printf '\\n__CATE_%s_${sequence}__:%s\\n' END "$cate_status"\r`

  const accepted = await page.evaluate(
    ({ id, data }) => window.__cateE2E!.writeTerminal(id, data),
    { id: nodeId, data: wrapped },
  )
  expect(accepted).toBe(true)

  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId),
    { timeout },
  ).toContain(`${end}:`)

  const screen = await page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId)
  const endMatch = screen?.match(new RegExp(`${end}:(\\d+)`))
  expect(endMatch, screen ?? 'terminal unavailable').not.toBeNull()
  const endAt = screen!.lastIndexOf(endMatch![0])
  const beginAt = screen!.lastIndexOf(begin, endAt)
  expect(beginAt, screen ?? '').toBeGreaterThanOrEqual(0)
  return {
    code: Number(endMatch![1]),
    output: screen!.slice(beginAt + begin.length, endAt).trim(),
  }
}

async function runCate(nodeId: string, ...args: string[]): Promise<string> {
  const result = await runInCateTerminal(nodeId, cate(...args))
  expect(result.code, `${args.join(' ')}\n${result.output}`).toBe(0)
  return result.output
}

async function seedActorTerminal(point: { x: number; y: number }): Promise<string> {
  return readyTerminal(
    page,
    async (target, targetPoint) => target.evaluate(
      (p) => window.__cateE2E!.createCodingAgentTerminal(p),
      targetPoint,
    ),
    point,
  )
}

async function nodeForPanel(shortPanelId: string): Promise<string> {
  return expect.poll(
    async () => page.evaluate(
      (prefix) => window.__cateE2E!.nodes().find((node) => node.panelId.startsWith(prefix))?.id ?? '',
      shortPanelId,
    ),
    { timeout: 15_000 },
  ).not.toBe('').then(async () => page.evaluate(
    (prefix) => window.__cateE2E!.nodes().find((node) => node.panelId.startsWith(prefix))!.id,
    shortPanelId,
  ))
}

// The worker writes a marker file and reads it back; the shell syntax is
// platform-specific, so the choice lives outside the test body.
function workerOutputCommand(): string {
  return process.platform === 'win32'
    ? 'Set-Content -NoNewline cli-worker.out CLI_TARGET_OK; Get-Content cli-worker.out'
    : 'printf CLI_TARGET_OK > cli-worker.out; cat cli-worker.out'
}

test.beforeAll(async () => {
  await startFixtureServer()
  keyChecks=await keyCheckFake()
})

test.beforeEach(async () => {
  // Match workspaceManager's canonical root (`/private/var/...` on macOS;
  // tmpdir() itself may spell the same directory through the `/var` symlink).
  workspace = realpathSync(makeTestTemp('cli-e2e-'))
  writeFileSync(path.join(workspace, 'cli-fixture.ts'), 'export const e2e = true\n')
  searchRequests = []
  probeRequests = []
  // Point the search adapters at this spec's stub server (REQ-011's outbound
  // call is real; only its destination is local).
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    env: {
      CATE_E2E_SEARCH_ENDPOINT: fixtureOrigin,
      CATE_E2E_JOURNAL_ROOT: workspace,
      CATE_E2E_COMPUTER_NAME: 'Synthetic computer',
      CATE_E2E_KEY_CHECK_ENDPOINT:keyChecks.endpoint,
      CATE_E2E_AUTH_FILE:'',
      CATE_E2E_AGENT_SHELL: '1',
      ZDOTDIR: '/tmp/emptyzdot',
    },
  }))
  const openWorkspace = page.evaluate(
    (root) => window.__cateE2E!.setWorkspaceRoot(root),
    workspace,
  )
  await page.getByRole('button', { name: 'Trust and open' }).click()
  expect(await openWorkspace).toBe(true)
  // Terminal input is the only CLI permission disabled by default. Enable it
  // through the real settings IPC so terminal type/press can be exercised.
  await page.evaluate(() => window.electronAPI.settingsSet('cliTerminalInputEnabled', true))
  // Browser Control is off by default from Phase C (REQ-021). Specs that drive
  // acting verbs turn it on explicitly; the read-only-posture specs turn it back
  // off for themselves.
  await page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(workspace, { recursive: true, force: true })
})

test.afterAll(async () => {
  await keyChecks?.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

test('T-E-5.2.01 terminal spawn mounts an unfocused terminal with the requested actor name', async () => {
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })
  const actor = JSON.parse(await runCate(controlNode, 'agent', 'whoami', '--json')) as { id: string }
  await page.evaluate((id) => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actor.id)
  const before = await page.evaluate(() => window.__cateE2E!.nodes().map((node) => node.id))

  const spawned = JSON.parse(await runCate(controlNode, 'terminal', 'spawn', '--agent-name', 'Worker1', '--json')) as { panelId: string }
  const workerNode = await nodeForPanel(spawned.panelId)
  expect(before).not.toContain(workerNode)
  await expect(page.locator(`[data-node-id="${workerNode}"]`)).toHaveAttribute('data-node-active', 'false')
  await expect(page.locator(`[data-node-id="${controlNode}"]`)).toHaveAttribute('data-node-active', 'true')
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalStartupState(id), workerNode),
    { timeout: 30_000 },
  ).toMatchObject({ ready: true })
  const worker = JSON.parse(await runCate(workerNode, 'agent', 'whoami', '--json')) as { displayName: string }
  expect(worker.displayName).toBe('Worker1')
})

test('AUX-cate-cli-core-workflow the core cooperate CLI workflow works from a real Cate terminal', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  // Process/transport basics.
  expect(await runCate(controlNode, '--version')).toMatch(/^cooperate cli \d+$/)
  expect(await runCate(controlNode, '--help')).toContain('cooperate browser <agent-browser-command>')
  expect(await runCate(controlNode, 'version')).toBe('9') // v9: cate.context.get (Context Service REQ-029 AC7)
  expect(await runCate(controlNode, 'panel', 'list')).toContain('terminal')

  // Editor + panel verbs.
  const editorId = await runCate(controlNode, 'editor', 'open', `${path.join(workspace, 'cli-fixture.ts')}:1:8`)
  expect(editorId).toMatch(/^[a-z0-9-]{8}$/i)
  // Editor creation and the main routing registry use separate IPCs. Wait for
  // discovery's acknowledgement before exercising the claim/permission path.
  const ownerWindow = await app.browserWindow(page)
  const ownerWindowId = await ownerWindow.evaluate((win) => win.id)
  await expect.poll(() => page.evaluate(({ prefix, owner }) =>
    window.__cateE2E!.windowPanelRoutes().some((panel) => panel.panelId.startsWith(prefix) && panel.ownerWindowId === owner),
  { prefix: editorId, owner: ownerWindowId })).toBe(true)
  // An agent's `editor open` claims the window it creates (E2E-086), so it is listed as held.
  expect(await runCate(controlNode, 'panel', 'claims')).toContain(editorId)
  expect(await runCate(controlNode, 'panel', 'list')).toContain('cli-fixture.ts')

  // Browser verbs against a real Electron webview and local HTTP page.
  const freshDataOne = `data:text/html,${encodeURIComponent('<title>Fresh One</title>')}`
  const freshDataTwo = `data:text/html,${encodeURIComponent('<title>Fresh Two</title>')}`
  const freshOpen = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', freshDataOne, '--json'))
  const freshBrowserId = freshOpen.panelId as string
  expect(await runCate(controlNode, 'browser', 'open', freshDataTwo, '--panel', freshBrowserId)).toBe(freshDataTwo)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', freshBrowserId)
  const freshTabs = await runCate(controlNode, 'browser', 'tabs', '--panel', freshBrowserId)
  expect(freshTabs).toContain(freshDataOne)
  expect(freshTabs).toContain(freshDataTwo)
  expect(await runCate(controlNode, 'panel', 'close', freshBrowserId)).toBe('ok')

  const opened = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', baseUrl, '--json'))
  const browserId = opened.panelId as string
  expect(browserId).toMatch(/^[a-z0-9-]+$/i)
  expect(await runCate(controlNode, 'browser', 'navigate', `${baseUrl}?opened=1`, '--panel', browserId)).toBe(`${baseUrl}?opened=1`)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  const firstDataUrl = `data:text/html,${encodeURIComponent('<title>Data One</title><h1>Data One</h1>')}`
  const secondDataUrl = `data:text/html,${encodeURIComponent('<title>Data Two</title><h1>Data Two</h1>')}`
  expect(await runCate(controlNode, 'browser', 'navigate', firstDataUrl, '--panel', browserId)).toBe(firstDataUrl)
  expect(await runCate(controlNode, 'browser', 'navigate', secondDataUrl, '--panel', browserId)).toBe(secondDataUrl)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)
  expect(await runCate(controlNode, 'panel', 'list')).toContain(secondDataUrl)
  await runCate(controlNode, 'browser', 'back', '--panel', browserId)
  await runCate(controlNode, 'browser', 'back', '--panel', browserId)

  const snapshot = await runCate(controlNode, 'browser', 'snapshot', '-i', '--panel', browserId)
  expect(snapshot).toContain('title: Form Ready')
  expect(snapshot).toContain('••••••••')
  expect(snapshot).not.toContain('never-expose-me')
  let queryRef = snapshot.match(/(?:textbox|searchbox) "Query".*\[ref=(s\d+e\d+)\]/)?.[1]
  const clickRef = snapshot.match(/button "Click me".*\[ref=(s\d+e\d+)\]/)?.[1]
  expect(queryRef).toBeTruthy()
  expect(clickRef).toBeTruthy()
  queryRef = `@${queryRef}`

  await runCate(controlNode, 'browser', 'fill', queryRef!, 'hello', '--panel', browserId)
  await runCate(controlNode, 'browser', 'type', queryRef!, ' cate', '--panel', browserId)
  expect(await runCate(controlNode, 'browser', 'get', 'value', queryRef!, '--panel', browserId)).toContain('hello cate')
  await runCate(controlNode, 'browser', 'click', `@${clickRef}`, '--panel', browserId)
  await runCate(controlNode, 'browser', 'wait', '--text', 'Saved', '--timeout', '3000', '--panel', browserId)
  const savedObservation = await runCate(controlNode, 'browser', 'snapshot', '-i', '--panel', browserId)
  expect(savedObservation).toContain('title: Clicked')
  queryRef = savedObservation.match(/(?:textbox|searchbox) "Query".*\[ref=(s\d+e\d+)\]/)?.[1]
  expect(queryRef).toBeTruthy()
  queryRef = `@${queryRef}`
  await runCate(controlNode, 'browser', 'wait', queryRef, '--state', 'visible', '--timeout', '3000', '--panel', browserId)
  await runCate(controlNode, 'browser', 'focus', queryRef, '--panel', browserId)
  await runCate(controlNode, 'browser', 'press', 'Enter', '--panel', browserId)
  expect(await runCate(controlNode, 'browser', 'snapshot', '--panel', browserId)).toContain('title: Submitted:hello cate')
  await runCate(controlNode, 'browser', 'press', 'PageDown', '--panel', browserId)

  // CATE_E2E creates an initially-hidden Chromium surface, for which Electron's
  // viewport capture never resolves. Screenshot output and composition are
  // covered by the capture IPC + bitmap regression tests instead.
  await runCate(controlNode, 'browser', 'reload', '--panel', browserId)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  // A second real terminal proves terminal type/press/read, not just the shell
  // hosting this test's CLI process. Agents do not receive spawn by default;
  // this is the authorized success path (the denied path is AUX-2.3.14).
  const controlActor = JSON.parse(await runCate(controlNode, 'agent', 'whoami', '--json')) as { id: string }
  await page.evaluate(
    (actorId) => window.__cateE2E!.actorCapabilityGrant(actorId, 'spawn'),
    controlActor.id,
  )
  const workerId = await runCate(controlNode, 'panel', 'create', 'terminal')
  await runCate(controlNode, 'panel', 'claim', workerId)
  const workerNode = await nodeForPanel(workerId)
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalStartupState(id), workerNode),
    { timeout: 30_000 },
  ).toMatchObject({ ready: true })
  const workerOutput = path.join(workspace, 'cli-worker.out')
  const workerCommand = workerOutputCommand()
  expect(await runCate(controlNode, 'terminal', 'type', workerCommand, '--panel', workerId)).toBe('ok')
  expect(await runCate(controlNode, 'terminal', 'press', 'enter', '--panel', workerId)).toBe('ok')
  await expect.poll(
    () => existsSync(workerOutput) ? readFileSync(workerOutput, 'utf8') : '',
    { timeout: 10_000 },
  ).toBe('CLI_TARGET_OK')
  expect(await runCate(controlNode, 'terminal', 'read', '--panel', workerId)).toContain('CLI_TARGET_OK')

  // Close verifies immediate list consistency for several panel types.
  expect(await runCate(controlNode, 'panel', 'close', workerId)).toBe('ok')
  expect(await runCate(controlNode, 'panel', 'close', browserId)).toBe('ok')
  expect(await runCate(controlNode, 'panel', 'close', editorId)).toBe('ok')
  const finalPanels = await runCate(controlNode, 'panel', 'list')
  expect(finalPanels).not.toContain(workerId)
  expect(finalPanels).not.toContain(browserId)
  expect(finalPanels).not.toContain(editorId)
})

// --- Reading a real page (Test Plan §5.1) ------------------------------------

test('T-E-001 cooperate browser read extracts a real guest page as Markdown',
  { annotation: { type: 'covers', description: 'T-E-002, T-E-003, T-E-004' } },
  async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  const articleUrl = `${fixtureOrigin}/fixture/clean-article`
  const opened = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', articleUrl, '--json'))
  const browserId: string = String(opened.panelId).slice(0, 8)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  // T-E-001 — real panel, real guest DOM, Markdown out.
  const read = await runCate(controlNode, 'browser', 'read', '--panel', browserId)
  expect(read).toContain('# Observability That Earns Its Keep')
  expect(read).toContain('## The cost is not the invoice')
  expect(read).toContain('### What this looks like in practice')
  expect(read).toContain('Of 214 pages, 189 required no action.')
  // Site chrome the fixture manifest excludes.
  expect(read).not.toContain('Ship faster with Quantumdeploy')
  expect(read).not.toContain('Related posts')
  expect(read).not.toContain('42 Comments')
  // Size report, separable from the body (REQ-006).
  expect(read).toMatch(/^chars: \d+/m)
  expect(read).toMatch(/^tokens: \d+/m)

  // T-E-002 — --selector scopes against the real guest.
  const scoped = await runCate(controlNode, 'browser', 'read', '--selector', '#chapter-close', '--panel', browserId)
  expect(scoped).toContain('What earning its keep means')
  expect(scoped).not.toContain('The cost is not the invoice')

  // T-E-004 — read changed nothing about the rendered page.
  // A full snapshot is the structural digest: if extraction had mutated the
  // live DOM, the accessibility tree would differ. Refs and the snapshot id are
  // minted fresh on every call, so they are normalised out — they say nothing
  // about whether the page changed.
  const structure = (tree: string): string =>
    tree.replace(/s\d+e\d+/g, '@ref').replace(/^snapshot: .*$/m, 'snapshot: <id>')
  const treeBefore = await runCate(controlNode, 'browser', 'snapshot', '--panel', browserId)
  const headingBefore = await runCate(controlNode, 'browser', 'get', 'text', 'h1', '--panel', browserId)
  await runCate(controlNode, 'browser', 'read', '--panel', browserId)
  await runCate(controlNode, 'browser', 'read', '--selector', '.chapter', '--panel', browserId)
  expect(structure(await runCate(controlNode, 'browser', 'snapshot', '--panel', browserId)))
    .toBe(structure(treeBefore))
  expect(await runCate(controlNode, 'browser', 'get', 'text', 'h1', '--panel', browserId)).toBe(headingBefore)

  // T-E-003 — a page with nothing to extract reports the empty result, and the
  // exit code distinguishes it from success.
  const shellUrl = `${fixtureOrigin}/fixture/js-shell`
  expect(await runCate(controlNode, 'browser', 'navigate', shellUrl, '--panel', browserId)).toBe(shellUrl)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)
  const empty = await runInCateTerminal(controlNode, cate('browser', 'read', '--panel', browserId))
  expect(empty.output).toContain('empty: no-content')
  expect(empty.code).toBe(4)
})

// T-E-023 — token measurement (Test Plan §3.2, moved to E2E by amendment A-1;
// basis corrected from `snapshot -i` to the full snapshot by amendment A-2).
//
// Both sides must be whole-page representations of the same content for the
// ratio to mean anything. `snapshot -i` is the interactive subset — buttons,
// links and inputs only — so on a prose page it is smaller than the article
// text by construction, and the comparison inverts: better extraction scores
// worse. The full snapshot is the like-for-like basis.
test('T-E-023 read output is materially smaller than the snapshot channel', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  // Two exclusions, both recorded rather than silent.
  //
  // `large-page`: at ~254 KB its output scrolls the harness's own begin-marker
  // out of the terminal scrollback, so the measurement would be of the terminal
  // buffer rather than of extraction. No-truncation for that fixture is covered
  // by T-U-017 and T-I-003 instead.
  //
  // The table fixtures (amendment A-4): REQ-004 requires tables to become
  // Markdown pipe tables with no carve-out, and a pipe table is verbose — every
  // cell plus its delimiters — while the accessibility snapshot of the same
  // table is compact. On a page that is mostly table the two channels converge
  // and the 50% ceiling stops holding: `headerless-table` measures 0.572. That
  // is REQ-004 working, not extraction regressing. Excluded by category rather
  // than by which one happened to fail — `data-table` passes at 0.388 and is
  // excluded too, because fitting the rule to the observation is exactly what
  // A-4 rejected when it rejected raising the ceiling.
  //
  // `spacer-row-table` joins them under the same category rule
  // (amendment A-9). It is a link-aggregator listing — almost entirely table —
  // and measures **0.513**. Worth noting why it rose above the ceiling: before
  // tables were emitted with a header, its rows were orphaned pipe paragraphs with no header or
  // delimiter row, which is *smaller* output than a correct table. Emitting the
  // header and delimiter REQ-004 requires is what pushed it over. Again: the
  // requirement working, not extraction regressing.
  const EXCLUDED_FIXTURES = new Set([
    'large-page', 'headerless-table', 'data-table', 'spacer-row-table',
  ])
  const contentFixtures = EXTRACTION_FIXTURES.filter(
    (fixture) => fixture.expect === 'content' && !EXCLUDED_FIXTURES.has(fixture.id),
  )
  expect(contentFixtures.length).toBeGreaterThan(0)

  const opened = JSON.parse(await runCate(
    controlNode, 'browser', 'new-panel', `${fixtureOrigin}/fixture/${contentFixtures[0].id}`, '--json',
  ))
  const browserId: string = String(opened.panelId).slice(0, 8)

  const measurements: Array<{ id: string; read: number; snapshot: number; ratio: number }> = []
  for (const fixture of contentFixtures) {
    const url = `${fixtureOrigin}/fixture/${fixture.id}`
    expect(await runCate(controlNode, 'browser', 'navigate', url, '--panel', browserId)).toBe(url)
    await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

    // Drop the two-line size report; the body is what a model would consume.
    const read = (await runCate(controlNode, 'browser', 'read', '--panel', browserId))
      .split('\n').slice(2).join('\n')
    const snapshot = await runCate(controlNode, 'browser', 'snapshot', '--panel', browserId)

    expect(read.length, `${fixture.id}: read produced nothing`).toBeGreaterThan(0)
    expect(snapshot.length, `${fixture.id}: snapshot produced nothing`).toBeGreaterThan(0)
    measurements.push({
      id: fixture.id,
      read: read.length,
      snapshot: snapshot.length,
      ratio: read.length / snapshot.length,
    })
  }

  // Recorded, not a prose claim.
  // eslint-disable-next-line no-console
  console.log(`T-E-023 measurements:\n${measurements
    .map((m) => `  ${m.id.padEnd(20)} read=${String(m.read).padStart(7)} snapshot=${String(m.snapshot).padStart(7)} ratio=${m.ratio.toFixed(3)}`)
    .join('\n')}`)

  for (const m of measurements) {
    expect(m.ratio, `${m.id}: read ${m.read} vs snapshot ${m.snapshot}`).toBeLessThanOrEqual(0.5)
  }
})

// --- Read-only posture end to end (Test Plan §5.2) ---------------------------

/** Requirements §4 REQ-018 Group A Control cell, enumerated. T-E-007 asserts
 *  every one of these is denied with Control off, by BOTH routes. */
const GROUP_A_CONTROL = [
  'click', 'dblclick', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'drag',
  'hover', 'focus', 'scroll', 'scrollintoview', 'keyboard', 'mouse', 'eval', 'cookies',
  'storage', 'clipboard', 'dialog', 'pushstate', 'highlight', 'find', 'network',
]

async function setBrowserCells(
  cells: { read?: boolean; navigate?: boolean; control?: boolean },
): Promise<void> {
  await page.evaluate(async (c) => {
    if (c.read !== undefined) await window.electronAPI.settingsSet('cliBrowserReadEnabled', c.read)
    if (c.navigate !== undefined) await window.electronAPI.settingsSet('cliBrowserNavigateEnabled', c.navigate)
    if (c.control !== undefined) await window.electronAPI.settingsSet('cliBrowserControlEnabled', c.control)
  }, cells)
}

/**
 * The running app's first-party COOPERATE_API endpoint, read out of a real Cate
 * terminal's own environment (main/ipc/terminal.ts injects COOPERATE_API/COOPERATE_TOKEN
 * per terminal). T-E-007's second route needs to post at the dispatch core
 * itself: the CLI picks its envelope by tier, so a Control verb typed at a
 * shell can only ever travel `cate.browser.command`, and the read-envelope
 * bypass the gate exists to refuse is unreachable through the CLI parser.
 */
async function readCateApiEnv(nodeId: string): Promise<{ api: string; token: string }> {
  const echo = process.platform === 'win32'
    ? 'Write-Output "$env:COOPERATE_API|$env:COOPERATE_TOKEN"'
    : `printf '%s|%s\\n' "$COOPERATE_API" "$COOPERATE_TOKEN"`
  const r = await runInCateTerminal(nodeId, echo)
  const match = /(http:\/\/127\.0\.0\.1:\d+)\|(\S+)/.exec(r.output)
  // Deliberately not interpolating r.output — it carries the bearer token.
  expect(match, 'terminal exposes no COOPERATE_API/COOPERATE_TOKEN pair').not.toBeNull()
  return { api: match![1], token: match![2] }
}

/** POST a raw first-party COOPERATE_API request, bypassing the CLI entirely. */
async function invokeCateApi(
  env: { api: string; token: string },
  method: string,
  args: Record<string, unknown>,
): Promise<{ status: number; error: string | null }> {
  const res = await fetch(env.api, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args }),
  })
  const body = await res.json() as { result?: { error?: unknown } }
  const error = typeof body?.result?.error === 'string' ? body.result.error : null
  return { status: res.status, error }
}

test('T-E-005 with Control off, the read-only research posture works end to end',
  { annotation: { type: 'covers', description: 'T-E-006' } },
  async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  await setBrowserCells({ read: true, navigate: true, control: false })

  const articleUrl = `${fixtureOrigin}/fixture/clean-article`
  const docsUrl = `${fixtureOrigin}/fixture/documentation-page`

  // T-E-005 — open → read → navigate → back all succeed with Control off.
  const opened = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', articleUrl, '--json'))
  const browserId: string = String(opened.panelId).slice(0, 8)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  expect(await runCate(controlNode, 'browser', 'read', '--panel', browserId))
    .toContain('Observability That Earns Its Keep')
  expect(await runCate(controlNode, 'browser', 'navigate', docsUrl, '--panel', browserId)).toBe(docsUrl)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)
  expect(await runCate(controlNode, 'browser', 'read', '--panel', browserId)).toContain('Retry policies')

  const back = await runInCateTerminal(controlNode, cate('browser', 'back', '--panel', browserId))
  expect(back.code, `back must succeed with Control off: ${back.output}`).toBe(0)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)
  expect(await runCate(controlNode, 'browser', 'tabs', '--panel', browserId)).toBeTruthy()

  // T-E-006 — the named acting verbs are each denied against a real panel.
  // The argv per verb is pre-arranged (eval takes an expression, the others a
  // snapshot ref plus a value), so the loop carries no branch of its own.
  const deniedVerbs: string[][] = [
    ['browser', 'click', '@s1e1', 'x'],
    ['browser', 'fill', '@s1e1', 'x'],
    ['browser', 'type', '@s1e1', 'x'],
    ['browser', 'press', '@s1e1', 'x'],
    ['browser', 'eval', '1+1'],
  ]
  for (const args of deniedVerbs) {
    const verb = args[1]
    const r = await runInCateTerminal(controlNode, cate(...args, '--panel', browserId))
    expect(r.code, `${verb} must be denied`).not.toBe(0)
    expect(r.output, `${verb} denial must name the cell`).toContain('browser-control-disabled')
  }
})

// T-E-007 — the security boundary for the phase. Enumerated over the whole
// Group A Control cell, through BOTH the direct method path and the
// readCommand argv-envelope path. Treated as blocking.
test('T-E-007 with Control off, every Group A Control verb is denied by both routes', async () => {
  test.setTimeout(300_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  await setBrowserCells({ read: true, navigate: true, control: false })

  const opened = JSON.parse(await runCate(
    controlNode, 'browser', 'new-panel', `${fixtureOrigin}/fixture/clean-article`, '--json',
  ))
  const fullPanelId = String(opened.panelId)
  const browserId: string = fullPanelId.slice(0, 8)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  expect(GROUP_A_CONTROL).toHaveLength(24)

  // Route 1 — the direct method path, through the real CLI and host gate.
  const denials: string[] = []
  for (const verb of GROUP_A_CONTROL) {
    const r = await runInCateTerminal(controlNode, cate('browser', verb, '--panel', browserId))
    expect(r.code, `${verb}: expected denial, got exit 0`).not.toBe(0)
    expect(r.output, `${verb}: denial must name Browser → Control`)
      .toContain('browser-control-disabled')
    denials.push(verb)
  }
  expect(denials).toEqual(GROUP_A_CONTROL)

  // Route 2 — the readCommand argv envelope, posted straight at the running
  // app's first-party COOPERATE_API. This is the smuggling attempt: acting argv
  // placed inside the *read* envelope, whose nominal tier is Read. The gate
  // has to inspect argv and force Control rather than trusting the envelope.
  const api = await readCateApiEnv(controlNode)

  // Positive control, first. Without it every denial below could pass for the
  // wrong reason — a dead endpoint, a rejected token, or a malformed body
  // would deny just as loudly as the permission gate does. This proves the
  // read envelope is live and really does serve Read-tier work right now.
  const allowed = await invokeCateApi(api, 'cate.browser.readCommand', {
    command: ['snapshot'], panelId: fullPanelId,
  })
  expect(allowed.status, 'the read envelope must be reachable').toBe(200)
  expect(allowed.error, 'a Read-tier command must NOT be denied with Read on').toBeNull()

  const envelopeDenials: string[] = []
  for (const verb of GROUP_A_CONTROL) {
    const r = await invokeCateApi(api, 'cate.browser.readCommand', {
      command: [verb, '@s1e1'], panelId: fullPanelId,
    })
    expect(r.status, `${verb} via read envelope: transport`).toBe(200)
    expect(r.error, `${verb} via read envelope: expected a Control denial, got ${r.error}`)
      .toContain('browser-control-disabled')
    expect(r.error, `${verb} via read envelope: denial must name Browser → Control`)
      .toContain('Browser → Control')
    envelopeDenials.push(verb)
  }
  expect(envelopeDenials).toEqual(GROUP_A_CONTROL)
})

// --- Settings UI: the permission matrix (Test Plan §5.5) ---------------------

async function openCliSettings(): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'terminal-agents' }))
  await expect(page.locator('[data-cli-permission]').first()).toBeVisible({ timeout: 15_000 })
}

test('T-E-018 the permission matrix renders three derived columns', async () => {
  test.setTimeout(120_000)
  await openCliSettings()

  // T-E-018 — three columns, derived from CLI_PERMISSIONS rather than hard-coded.
  const headers = await page.locator('table thead th').allTextContents()
  expect(headers.map((h) => h.trim())).toEqual(['Area', 'Read', 'Navigate', 'Control'])

  // Every surface renders a row, and every row has exactly three cells — either
  // a checkbox or the em-dash placeholder, never a blank.
  const rows = page.locator('table tbody tr')
  // One row per surface in CLI_PERMISSIONS, the list the main-process gate reads: a surface
  // added there (Search in Phase E, External tools in Phase 21) must show up here.
  await expect(rows).toHaveCount(CLI_PERMISSIONS.length)
  const rowCount = await rows.count()

  for (let index = 0; index < rowCount; index += 1) {
    const row = rows.nth(index)
    const label = (await row.locator('td').first().textContent())?.trim()
    const filled = await row.locator('[data-cli-permission]').count()
    const empty = await row.locator('[data-cli-permission-empty]').count()
    expect(filled + empty, `${label} must render 3 cells`).toBe(3)
  }

  // The Browser row is the only one with all three; Notifications is the
  // awkward case the spec calls out — no read cell, and it must still render.
  const browserRow = rows.filter({ hasText: 'Browser' }).first()
  await expect(browserRow.locator('[data-cli-permission]')).toHaveCount(3)
  const notificationsRow = rows.filter({ hasText: 'Notifications' }).first()
  await expect(notificationsRow.locator('[data-cli-permission]')).toHaveCount(1)
  await expect(notificationsRow.locator('[data-cli-permission-empty]')).toHaveCount(2)
  // Search is the other single-cell surface, and it is NOT a Browser cell.
  const searchRow = rows.filter({ has: page.locator('[data-cli-permission="cliSearchEnabled"]') }).first()
  await expect(searchRow.locator('[data-cli-permission="cliSearchEnabled"]')).toHaveCount(1)
  await expect(searchRow.locator('[data-cli-permission-empty]')).toHaveCount(2)
})

test('T-E-020 each matrix cell exposes its detail as a tooltip', async () => {
  test.setTimeout(120_000)
  await openCliSettings()

  // T-E-020 — every cell carries a non-empty tooltip from its `detail` field.
  // The tooltip is the app's portal Tooltip (shown on hover or keyboard
  // focus), not a native title attribute, so each cell is focused and the
  // tooltip it describes itself with is read.
  const cells = page.locator('[data-cli-permission]')
  const count = await cells.count()
  expect(count).toBeGreaterThan(0)

  const tooltipFor = async (cell: ReturnType<Page['locator']>): Promise<string> => {
    await cell.focus()
    const tooltip = page.getByRole('tooltip')
    await expect(tooltip).toBeVisible()
    const tooltipId = await tooltip.getAttribute('id')
    expect(tooltipId, 'the tooltip must carry an id for the cell to reference').not.toBeNull()
    await expect(cell).toHaveAttribute('aria-describedby', tooltipId ?? '')
    const text = (await tooltip.innerText()).trim()
    await cell.blur()
    await expect(tooltip).toHaveCount(0)
    return text
  }

  for (let index = 0; index < count; index += 1) {
    const cell = cells.nth(index)
    const key = await cell.getAttribute('data-cli-permission')
    const text = await tooltipFor(cell)
    expect(text, `${key} must have a tooltip`).toBeTruthy()
    expect(text.length, `${key} tooltip must be substantive`).toBeGreaterThan(20)
  }

  // The Navigate cell's tooltip must describe navigation and disclaim acting,
  // since that distinction is the whole point of the new tier.
  const navigate = page.locator('[data-cli-permission="cliBrowserNavigateEnabled"]')
  const navTitle = await tooltipFor(navigate)
  expect(navTitle).toContain('navigate')
  expect(navTitle).toContain('Cannot click')
})

test('T-E-019 toggling a matrix cell changes the enforced CLI behaviour', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  const url = `${fixtureOrigin}/fixture/clean-article`
  const opened = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', url, '--json'))
  const browserId: string = String(opened.panelId).slice(0, 8)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', browserId)

  // T-E-019 — drive the real UI, then assert the CLI gate followed it.
  await openCliSettings()
  const navigateCell = page.locator('[data-cli-permission="cliBrowserNavigateEnabled"]')
  await expect(navigateCell).toHaveAttribute('data-cli-permission-checked', 'true')

  // Turn Navigate OFF through the UI.
  await navigateCell.click()
  await expect.poll(async () => navigateCell.getAttribute('data-cli-permission-checked')).toBe('false')
  await page.evaluate(() => window.__cateE2E!.closeSettings())

  const denied = await runInCateTerminal(controlNode, cate('browser', 'navigate', url, '--panel', browserId))
  expect(denied.code, 'navigate must be denied once Navigate is off').not.toBe(0)
  expect(denied.output).toContain('browser-navigate-disabled')

  // Turn it back ON through the UI, and the same verb succeeds.
  await openCliSettings()
  await navigateCell.click()
  await expect.poll(async () => navigateCell.getAttribute('data-cli-permission-checked')).toBe('true')
  await page.evaluate(() => window.__cateE2E!.closeSettings())

  const allowed = await runInCateTerminal(controlNode, cate('browser', 'navigate', url, '--panel', browserId))
  expect(allowed.code, `navigate must succeed again: ${allowed.output}`).toBe(0)
})

// --- Search in the running app (Test Plan §5.4) ------------------------------

/** Store a key for the configured default provider through the real IPC. */
async function storeSearchKey(key: string): Promise<void> {
  const error = await page.evaluate(
    ({ providerId, value }) => window.electronAPI.searchKeySet({ id: providerId, key: value, skipCheck:true }),
    { providerId: DEFAULT_SEARCH_PROVIDER, value: key },
  )
  expect(error, 'the isolated key store must accept the fixture key').toMatchObject({result:'saved'})
}

async function clearSearchKey(): Promise<void> {
  await page.evaluate(
    (providerId) => window.electronAPI.searchKeyClear(providerId),
    DEFAULT_SEARCH_PROVIDER,
  )
}

/** Whitespace-insensitive containment — a terminal hard-wraps long lines, which
 *  can split a phrase anywhere including mid-word. */
function terminalContains(output: string, phrase: string): boolean {
  return output.replace(/\s+/g, '').includes(phrase.replace(/\s+/g, ''))
}

test('T-E-015 cooperate search returns results from a stubbed provider endpoint', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedTerminal(page, { x: 120, y: 120 })
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalStartupState(id), controlNode),
    { timeout: 60_000 },
  ).toMatchObject({ ready: true })

  await storeSearchKey('e2e-search-key-NEVER-PRINTED')
  const recorded = recordedResponseFor(DEFAULT_SEARCH_PROVIDER)

  // T-E-015 — a real CLI process, the real main-process gate, the real adapter,
  // and one real HTTP round trip to the stub.
  const first = await runCate(controlNode, 'search', 'how rope is made')
  expect(searchRequests, 'exactly one outbound request per query').toHaveLength(1)
  for (const expected of recorded.expected) {
    expect(first).toContain(expected.title)
  }
  expect(first).toContain('queries: 1')
  // REQ-015: the counter is per CLI session, so the same terminal advances it.
  const second = await runCate(controlNode, 'search', 'knots')
  expect(second).toContain('queries: 2')
  expect(searchRequests).toHaveLength(2)

  // REQ-009 — search opened nothing. Compare the panel set either side.
  const panelsBefore = await runCate(controlNode, 'panel', 'list')
  await runCate(controlNode, 'search', 'rope')
  const panelsAfter = await runCate(controlNode, 'panel', 'list')
  expect(panelsAfter).toBe(panelsBefore)

  // --json carries the whole normalised result, including page content where
  // the provider returned it in the same call.
  const raw = await runCate(controlNode, 'search', 'rope', '--json')
  const parsed = JSON.parse(raw) as { provider: string; results: Array<Record<string, unknown>> }
  expect(parsed.provider).toBe(DEFAULT_SEARCH_PROVIDER)
  expect(parsed.results).toEqual(recorded.expected)
  // The key never appears in any output the agent sees.
  expect(raw + first + second).not.toContain('e2e-search-key-NEVER-PRINTED')
})

test('T-E-016 with no key configured, the search error names the settings location', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedTerminal(page, { x: 120, y: 120 })
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalStartupState(id), controlNode),
    { timeout: 60_000 },
  ).toMatchObject({ ready: true })

  await clearSearchKey()

  // T-E-016 — REQ-016 + REQ-013: distinguishable code, and where to go to fix it.
  const denied = await runInCateTerminal(controlNode, cate('search', 'how rope is made'))
  expect(denied.code, 'a missing key must not look like success').not.toBe(0)
  expect(denied.output).toContain('missing-key')
  expect(
    terminalContains(denied.output, `${BRAND.name} Global Settings → External tools`),
    `error must name the settings location, got: ${denied.output}`,
  ).toBe(true)
  // Not an empty result set, and no request was ever made.
  expect(denied.output).not.toContain('no results')
  expect(searchRequests, 'no key means no outbound call').toHaveLength(0)

  // Positive control: with a key, the very same command succeeds — so the case
  // above is measuring the missing key and not a broken search path.
  await storeSearchKey('e2e-search-key')
  const allowed = await runInCateTerminal(controlNode, cate('search', 'how rope is made'))
  expect(allowed.code, allowed.output).toBe(0)
  expect(allowed.output).toContain('queries: 1')
})

// T-E-017 — REQ-013 + REQ-012 (earlier phase). The web search keys moved to
// External tools › Built in (External tools REQ-011 AC2).
test('T-E-017 the Built in search row in External tools checks and saves a key without displaying the saved secret',async()=>{
  const key='e2e-visible-key-0123456789'
  await clearSearchKey()
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'external-tools',anchor:'built-in-tools'}))
  const row=page.locator(`[data-section-id="external-tools"] [data-anchor="built-in-tools"] [data-anchor="${DEFAULT_SEARCH_PROVIDER}"]`)
  await row.getByRole('button',{name:'Add key',exact:true}).click()
  await row.locator('input[type="password"]').fill(key)
  await row.getByRole('button',{name:'Save',exact:true}).click()
  await expect(row).toContainText('Key saved')
  await expect(row.locator('input')).toHaveCount(0)
  expect(await row.innerHTML()).not.toContain(key)
  expect(await page.evaluate(id=>window.electronAPI.searchKeyStatus(id),DEFAULT_SEARCH_PROVIDER)).toEqual({providerId:DEFAULT_SEARCH_PROVIDER,stored:true})
  await row.getByRole('button',{name:'Remove key',exact:true}).click()
  await expect(row.getByRole('button',{name:'Add key',exact:true})).toBeVisible()
  expect(await page.evaluate(id=>window.electronAPI.searchKeyStatus(id),DEFAULT_SEARCH_PROVIDER)).toMatchObject({stored:false})
})

// T-E-022 — REQ-013's discoverability clause (earlier phase). The keys are found under
// External tools › Built in (External tools REQ-011 AC2), no longer under Connections.
test('T-E-022 web search keys are discoverable through settings search, under External tools › Built in',async()=>{
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'connections'}))
  const box=page.getByPlaceholder('Search settings…')
  await box.fill('web search')
  const builtIn=page.locator('[data-section-id="external-tools"] [data-anchor="built-in-tools"]')
  await expect(builtIn.locator(`[data-anchor="${DEFAULT_SEARCH_PROVIDER}"]`)).toBeVisible()
  await expect(page.locator('.settings-nav button').filter({hasText:/^External tools$/})).toBeVisible()
  await expect(page.locator('.settings-nav button').filter({hasText:/^Connections$/})).toHaveCount(0)
  await expect(page.locator('.settings-nav button').filter({hasText:/^Browser$/})).toHaveCount(0)
  await box.fill('zzz-no-such-setting')
  await expect(page.locator('[data-anchor="built-in-tools"]')).toHaveCount(0)
})

test('T-E-025 search requests do not come from a browser panel session', async () => {
  test.setTimeout(180_000)
  const controlNode = await seedActorTerminal({ x: 120, y: 120 })

  await storeSearchKey('e2e-search-key')
  const recorded = recordedResponseFor(DEFAULT_SEARCH_PROVIDER)

  // T-E-025 — REQ-011: "Search requests MUST originate from the main process.
  // They MUST NOT be issued from a browser panel guest, which would place them
  // in the shared browsing session."
  //
  // The stub server and the search endpoint share an origin, so a cookie in a
  // panel's jar is the discriminator: a guest-issued request carries it, a
  // main-process fetch has no cookie jar at all.

  // 1. Plant the cookie in a panel's jar, and prove the panel really sends it.
  const probe = `${fixtureOrigin}/cookie-probe`
  const opened = JSON.parse(await runCate(controlNode, 'browser', 'new-panel', probe, '--json'))
  const panelId: string = String(opened.panelId).slice(0, 8)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  // Asserted at the server, not in the page: a panel may load its URL more than
  // once, so the FIRST request the server ever saw is the precise statement that
  // this test planted the cookie rather than inheriting one.
  expect(probeRequests.length, 'the panel must have reached the probe').toBeGreaterThan(0)
  expect(probeRequests[0].cookie, 'the cookie cannot have pre-existed in a fresh jar')
    .toBeUndefined()

  await runCate(controlNode, 'browser', 'navigate', probe, '--panel', panelId)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  expect(probeRequests[probeRequests.length - 1].cookie, 'the panel must now be sending the jar cookie')
    .toContain(JAR_COOKIE)
  // And the guest genuinely sees what the server saw.
  const secondVisit = await runCate(controlNode, 'browser', 'snapshot', '--panel', panelId)
  expect(secondVisit).toContain(`title: cookie:${JAR_COOKIE}`)

  // 2. The control that makes the assertion below mean something: drive the
  //    panel at the SEARCH ENDPOINT ITSELF. If a search were issued from a
  //    guest, this is the request the provider would see.
  searchRequests = []
  await runCate(controlNode, 'browser', 'navigate', `${fixtureOrigin}${recorded.path}`, '--panel', panelId)
  await runCate(controlNode, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  expect(searchRequests, 'the guest must have reached the search endpoint').toHaveLength(1)
  expect(searchRequests[0].cookie, 'a guest-issued request DOES carry the session cookie')
    .toContain(JAR_COOKIE)

  // 3. The same endpoint, reached by `cooperate search` — no session cookie, because
  //    the request never left the main process.
  searchRequests = []
  await runCate(controlNode, 'browser', 'wait', '500', '--panel', panelId)
  const results = await runCate(controlNode, 'search', 'how rope is made')
  expect(results).toContain(recorded.expected[0].title)
  expect(searchRequests, 'the search made exactly one request').toHaveLength(1)
  expect(searchRequests[0].cookie ?? '', 'a CLI search must carry no browsing-session cookie')
    .not.toContain('jarmark')
})

test('T-E-24.1.14 a human terminal flags the moment only while capture is enabled', async () => {
  const journal = path.join(workspace, 'synthetic-journal')
  mkdirSync(journal)
  const terminal = await readyTerminal(page, seedTerminal, { x: 120, y: 120 })
  const panel = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, terminal)
  const command = cate('flag', 'made-up note')

  await test.step('Record the flag from the human terminal while capture is on', async () => {
    await page.evaluate(folder => window.electronAPI.settingsSet('optimizationCapture', { enabled: true, folder, retentionDays: 30, sizeCapBytes: 1_000_000_000 }), journal)
    await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
    const result = await runInCateTerminal(terminal, command)
    expect(result).toMatchObject({ code: 0, output: 'Flag saved to the journal' })
    const root = path.join(journal, 'runs')
    const read = () => readdirSync(root).flatMap(date => {
      const dir = path.join(root, date)
      return readdirSync(dir).flatMap(file => readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as unknown))
    })
    await expect.poll(read).toContainEqual(expect.objectContaining({
      kind: 'user.flag', panel, src: 'user', data: expect.objectContaining({ note: 'made-up note', via: 'cli' }),
    }))
  })

  await test.step('Refuse the same command after capture is turned off', async () => {
    await page.evaluate(async () => {
      const settings = await window.electronAPI.settingsGet('optimizationCapture')
      await window.electronAPI.settingsSet('optimizationCapture', { ...settings, enabled: false })
    })
    await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('off')
    const result = await runInCateTerminal(terminal, command)
    expect(result.code).not.toBe(0)
    expect(result.output).toContain('Optimization capture is off.')
  })
})


test('T-E-24.2.02 an agent asks before reading a journal, also before writing a report from it to the folder it names, and a human’s terminal reads it immediately', async () => {
  test.setTimeout(160_000)
  await roomForChat(app, page)
  const capture = path.join(workspace, 'recording')
  mkdirSync(capture)
  const synthetic = path.join(workspace, 'journal fixture')
  execFileSync(process.execPath, [path.resolve('scripts/harness-journal-fixture.mjs'), '--out', synthetic])
  const source = path.join(synthetic, 'laptop')
  // The agent's bash runs in the workspace, so the relative --out and --since-mark of the
  // report runs name these (REQ-064 AC1: the card shows them absolute).
  const report = { out: path.join(workspace, 'report'), sinceMark: path.join(workspace, 'review.mark') }
  const declined = { out: path.join(workspace, 'declined-report'), sinceMark: path.join(workspace, 'declined.mark') }
  await page.evaluate(folder => window.electronAPI.settingsSet('optimizationCapture',
    { enabled: true, folder, retentionDays: 30, sizeCapBytes: 1_000_000_000 }), capture)
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
  const fixture = { app, page, workspace, userData: path.join(workspace, 'fixture-provider') }
  // One scripted model for every chat: a prompt asking for a report runs `show` with a
  // relative output folder and mark file; any other prompt runs `summary`.
  await installFauxResponder(fixture, `context => {
    const prompt = JSON.stringify(context.messages.filter(message => message.role === 'user'))
    const command = prompt.includes('declined synthetic report') ? ${JSON.stringify(`cooperate dev journal show ${JSON.stringify(source)} --out declined-report --since-mark declined.mark`)}
      : prompt.includes('synthetic report') ? ${JSON.stringify(`cooperate dev journal show ${JSON.stringify(source)} --out report --since-mark review.mark`)}
      : ${JSON.stringify(`cooperate dev journal summary ${JSON.stringify(source)}`)}
    const result = context.messages.filter(message => message.role === 'toolResult').at(-1)
    if (!result) return fauxAssistantMessage([fauxToolCall('bash', { command }, { id: 'fixture-journal-read' })])
    const output = JSON.stringify(result)
    // A report run's output names the journal too (its notes): check it first.
    if (output.includes('Wrote 1 chunk')) return fauxAssistantMessage('The synthetic report was written.')
    if (output.includes('Travel Laptop')) return fauxAssistantMessage('The synthetic summary arrived.')
    if (output.includes('Nothing was read.')) return fauxAssistantMessage('The approval was refused and no summary arrived.')
    return fauxAssistantMessage('Unexpected journal tool result: ' + output.slice(0, 450))
  }`)

  await test.step('An agent waits for Allow this once, then receives the summary', async () => {
    const chat = await startPiPanel(fixture, { x: 260, y: 145 }, 'Read the generated synthetic journal')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('heading', { name: 'Read the optimization journal?' })).toBeVisible({ timeout: 30_000 })
    await expect(card.getByText('It covers every workspace on this computer.', { exact: true })).toBeVisible()
    await expect(chat.surface.getByText('The synthetic summary arrived.', { exact: true })).toHaveCount(0)
    await card.getByRole('button', { name: 'Allow this once' }).click()
    await expect(chat.surface.getByText('The synthetic summary arrived.', { exact: true })).toBeVisible()
  })

  await test.step('A second run requires a decision again and reports only the refusal', async () => {
    const chat = await startPiPanel(fixture, { x: 190, y: 85 }, 'Read the generated synthetic journal again')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('heading', { name: 'Read the optimization journal?' })).toBeVisible({ timeout: 30_000 })
    await card.getByRole('button', { name: "Don't allow" }).click()
    await expect(chat.surface.getByText('The approval was refused and no summary arrived.', { exact: true })).toBeVisible()
    await expect(chat.surface.getByText('The synthetic summary arrived.', { exact: true })).toHaveCount(0)
  })

  await test.step('A run writing a report with a relative --out and --since-mark asks first; the review shows both absolute, and Allow writes them there', async () => {
    const chat = await startPiPanel(fixture, { x: 330, y: 205 }, 'Write a synthetic report')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('heading', { name: 'Read the optimization journal?' })).toBeVisible({ timeout: 30_000 })
    // Nothing is written while the card waits.
    expect(existsSync(report.out)).toBe(false)
    expect(existsSync(report.sinceMark)).toBe(false)
    await card.getByRole('button', { name: 'Review…' }).click()
    const review = page.getByRole('dialog', { name: 'Review external tool action' })
    const details = review.locator('[data-review-group="details"]')
    await expect(details).toContainText(report.out)
    await expect(details).toContainText(report.sinceMark)
    const exactToggle = review.getByRole('button', { name: /^Exactly what will run/ })
    await exactToggle.click()
    // The expander's request is the `pre` that follows its toggle (ReviewBody has no role or
    // contract attribute for it); wait until it shows the filters, then parse it.
    const exactBlock = exactToggle.locator('xpath=following-sibling::pre[1]')
    await expect(exactBlock).toContainText('"filters"')
    const exact = JSON.parse(await exactBlock.textContent() ?? '{}') as { filters?: Record<string, unknown> }
    expect(exact.filters).toMatchObject(report)
    await review.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(chat.surface.getByText('The synthetic report was written.', { exact: true })).toBeVisible({ timeout: 30_000 })
    expect(readdirSync(report.out)).toContain('journal.md')
    expect(JSON.parse(readFileSync(report.sinceMark, 'utf8'))).toMatchObject({ end: expect.any(String) })
  })

  await test.step('The same kind of run, declined on its card, writes no report and no mark', async () => {
    const chat = await startPiPanel(fixture, { x: 400, y: 265 }, 'Write a declined synthetic report')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('heading', { name: 'Read the optimization journal?' })).toBeVisible({ timeout: 30_000 })
    await card.getByRole('button', { name: "Don't allow" }).click()
    await expect(chat.surface.getByText('The approval was refused and no summary arrived.', { exact: true })).toBeVisible()
    expect(existsSync(declined.out)).toBe(false)
    expect(existsSync(declined.sinceMark)).toBe(false)
  })

  await test.step('The human terminal reads without a card and every decision is recorded', async () => {
    const terminal = await readyTerminal(page, seedTerminal, { x: 180, y: 120 })
    expect(await runInCateTerminal(terminal, cate('dev', 'journal', 'summary', source)))
      .toMatchObject({ code: 0, output: expect.stringContaining('Travel Laptop') })
    await expect(page.locator('[data-tool-approval]')).toHaveCount(0)
    const runs = path.join(capture, 'runs')
    const read = () => readdirSync(runs).flatMap(date => {
      const folder = path.join(runs, date)
      return readdirSync(folder).flatMap(file => readFileSync(path.join(folder, file), 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)))
    })
    await expect.poll(() => read().filter(event => event.kind === 'cli.call' && event.data?.method === 'journal.run')
      .map(event => event.data.journalRun.approval)).toEqual(['allow-once', 'declined', 'allow-once', 'declined', 'not-asked'])
    expect(read().filter(event => event.kind === 'cli.call' && event.data?.method === 'journal.run' && event.data.journalRun.filters.out)
      .map(event => [event.data.journalRun.filters.out, event.data.journalRun.filters.sinceMark, event.data.journalRun.approval]))
      .toEqual([[report.out, report.sinceMark, 'allow-once'], [declined.out, declined.sinceMark, 'declined']])
    expect(read()).toContainEqual(expect.objectContaining({
      kind: 'agent.tool.call', data: expect.objectContaining({ shell: expect.objectContaining({ exitCode: 2 }) })
    }))
  })
})
