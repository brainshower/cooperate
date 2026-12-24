// Panel claims and naming — the window chrome shows a claimed panel's name, a rename shows at once, the name and creator survive a restart, and a detached panel stays routable — Phase 2.2 (REQ-014, REQ-017, REQ-018, REQ-022, REQ-025)
// Test Plan: phase-2-actors-and-ownership §4.2
// One app per test, closed in afterEach. A coding-agent terminal (a fake `claude`
// that execs POSIX sh) is the agent; it claims and names browser panels with the real
// `cooperate` CLI. T-E-2.2.03 quits the way a user does and relaunches on the same folders.

import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { cate, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { makeTestTemp } from '../src/test/testTempFolder'

interface Fixture {
  app: ElectronApplication
  page: Page
  terminalNode: string
  userData: string
  workspace: string
}

function cleanup(pathname: string): void {
  rmSync(pathname, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

let fixture: Fixture | undefined

test.afterEach(async () => {
  if (fixture) {
    await closeApp(fixture.app)
    cleanup(fixture.userData)
    cleanup(fixture.workspace)
  }
  fixture = undefined
})

/** Quit as a user does: the quit question answered Quit, then a clean exit. */
async function quitCleanly(running: ElectronApplication): Promise<void> {
  await test.step('quit Cate the way a user does', async () => {
    const child = running.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await running.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
  }, { box: true })
}

async function openWorkspace(page: Page, workspace: string): Promise<void> {
  const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function launchFixture(userData?: string, workspace?: string): Promise<Fixture> {
  const data = userData ?? makeTestTemp('panel-owner-userdata-')
  const root = workspace ?? realpathSync(makeTestTemp('panel-owner-workspace-'))
  const fakeBin = path.join(root, '.e2e-bin')
  mkdirSync(fakeBin, { recursive: true })
  const fakeClaude = path.join(fakeBin, 'claude')
  writeFileSync(fakeClaude, '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(fakeClaude, 0o755)
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: data,
    env: {
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
      ZDOTDIR: '/tmp/emptyzdot',
      CATE_E2E_AGENT_SHELL: '1',
    },
  })
  try {
    await expect.poll(
      () => page.evaluate(() => window.electronAPI.runtimeLocalStatus()),
      { timeout: 60_000 },
    ).toMatchObject({ phase: 'connected' })
    await openWorkspace(page, root)
    await page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
    const terminalNode = await readyTerminal(
      page,
      async (target, point) => target.evaluate((p) => window.__cateE2E!.createCodingAgentTerminal(p), point),
      { x: 120, y: 120 },
    )
    return { app, page, terminalNode, userData: data, workspace: root }
  } catch (error) {
    await closeApp(app)
    // Folders handed in belong to the caller, which removes them.
    if (!userData) cleanup(data)
    if (!workspace) cleanup(root)
    throw error
  }
}

async function createBrowser(target: Fixture): Promise<string> {
  const output = await runCate(
    target.page, target.terminalNode,
    'panel', 'create', 'browser', 'data:text/html,<title>Docs</title><main>research text</main>', '--json',
  )
  const panelId = String((JSON.parse(output) as { panelId: string }).panelId)
  await expect.poll(() => target.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId))
    .not.toBeNull()
  return panelId
}

async function nodeChrome(page: Page, panelId: string): Promise<string> {
  const nodeId = await page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId).not.toBeNull()
  // `.dock-tab-bar` is the window's tab strip, where the panel's chrome title is drawn
  // (no role or test id). textContent: the tab lays name, separator and title out as
  // separate pieces, which innerText splits across lines.
  return (await page.locator(`[data-node-id="${nodeId}"] .dock-tab-bar`).textContent()) ?? ''
}

test('T-E-2.2.01 panel chrome renders name and page title, while unnamed chrome renders only title', async () => {
  const f = fixture = await launchFixture()
  const named = await createBrowser(f)
  const unnamed = await createBrowser(f)
  await runCate(f.page, f.terminalNode, 'panel', 'claim', named, '--name', 'research')
  const namedState = await f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id), named)
  const unnamedState = await f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id), unnamed)
  await expect.poll(() => nodeChrome(f.page, named)).toContain(`research · ${namedState!.title}`)
  await expect.poll(() => nodeChrome(f.page, unnamed)).toContain(unnamedState!.title)
  expect(await nodeChrome(f.page, unnamed)).not.toContain(' · ')
})

test('T-E-2.2.02 cooperate panel rename updates chrome within one animation frame', async () => {
  const f = fixture = await launchFixture()
  const panelId = await createBrowser(f)
  await runCate(f.page, f.terminalNode, 'panel', 'claim', panelId, '--name', 'draft')
  // The old name is on screen first, so the check after the rename sees a change.
  await expect.poll(() => nodeChrome(f.page, panelId)).toContain('draft · ')
  await runCate(f.page, f.terminalNode, 'panel', 'rename', panelId, 'review')
  await f.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  expect(await nodeChrome(f.page, panelId)).toContain('review · ')
})

test('T-E-2.2.03 panel name and creatorActorId persist across a real Cate restart', async () => {
  const first = fixture = await launchFixture()
  const { userData, workspace } = first
  const panelId = await createBrowser(first)
  await runCate(first.page, first.terminalNode, 'panel', 'claim', panelId, '--name', 'persistent')
  const before = await first.page.evaluate((id) => window.__cateE2E!.panelIdentity(id), panelId)
  expect(before?.creatorActorId).toMatch(/^agent:claude-code:/)
  // Restart only once the debounced project save holds the panel identity.
  await expect.poll(() => {
    try {
      const saved = JSON.parse(readFileSync(path.join(workspace, '.cooperate', 'workspace.json'), 'utf8'))
      return saved.panels?.[panelId]
    } catch { return undefined }
  }, { timeout: 10_000 }).toMatchObject({ name: 'persistent', creatorActorId: before!.creatorActorId })
  await quitCleanly(first.app)

  const second = fixture = await launchFixture(userData, workspace)
  await expect.poll(() => second.page.evaluate((id) => window.__cateE2E!.panelIdentity(id), panelId), {
    timeout: 30_000,
  }).toMatchObject({ name: 'persistent', creatorActorId: before!.creatorActorId })
  // The restored name is what the user sees in the window chrome.
  await expect.poll(() => nodeChrome(second.page, panelId)).toContain('persistent · ')
})

test('T-E-2.2.04 a detached browser remains routable after panel set through getWindowPanels', async () => {
  const f = fixture = await launchFixture()
  const panelId = await createBrowser(f)
  await runCate(f.page, f.terminalNode, 'panel', 'claim', panelId, '--name', 'detached-1')
  const initialWindowIds = await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(win => win.id))
  expect(await f.page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  // The Page-to-webContents lookup can be unavailable during transfer.
  // Identify the new native window directly before asserting its route.
  const newWindowId = () => f.app.evaluate(({ BrowserWindow }, previous) =>
    BrowserWindow.getAllWindows().find(win => !previous.includes(win.id))?.id ?? null, initialWindowIds)
  await expect.poll(newWindowId, { timeout: 12_000 }).not.toBeNull()
  const ownerWindowId = (await newWindowId())!
  // A native window existing does not acknowledge the renderer's panel report.
  // Assert the exact destination owns the row before testing named routing.
  await expect.poll(() => f.page.evaluate(({ id, owner }) =>
    window.__cateE2E!.windowPanelRoutes().some((panel) => panel.panelId === id && panel.ownerWindowId === owner && panel.ownerWindowType === 'dock'),
  { id: panelId, owner: ownerWindowId }), { timeout: 12_000 }).toBe(true)

  await runCate(f.page, f.terminalNode, 'panel', 'set', 'detached-1')
  // The claim acquired before detaching must survive the source-first
  // cross-window transfer; a read alone would not exercise the claim gate.
  // The page has more article text than extraction's 500-character floor
  // (extract.ts CHAR_THRESHOLD), so the read names the page it reached.
  const article = '<title>Detached page</title><article><h1>Detached write survived</h1>'
    + Array.from({ length: 4 }, (_, i) => `<p>Paragraph ${i + 1} of the detached page. The agent opened this page in a browser window that had already moved to its own native window, and the claim it took before the move still lets it write here.</p>`).join('')
    + '</article>'
  await runCate(
    f.page, f.terminalNode,
    'browser', 'navigate', `data:text/html,${encodeURIComponent(article)}`, '--panel', 'detached-1', '--json',
  )
  await runCate(f.page, f.terminalNode, 'browser', 'wait', '--load', 'load', '--panel', 'detached-1')
  // runCate requires exit code 0: the read reached the page, not "panel not found" or "no content".
  const read = await runCate(f.page, f.terminalNode, 'browser', 'read', '--panel', 'detached-1')
  expect(read).toContain('the claim it took before the move still lets it write here')
})
