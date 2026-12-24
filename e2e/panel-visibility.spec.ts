// Authenticated-panel visibility — a browser the user opened (the authenticated jar) is hidden from agents: absent from their listings and "panel not found" to their reads, while the user still sees and reads it — Phase 2.4 (REQ-039)
// Test Plan: phase-2-actors-and-ownership §4.4
// One app per test, closed in afterEach. The user's panel `auth-1` is created through the
// renderer harness (the human path, per the plan's D-01); the agent is an actor terminal
// running the real `cooperate` CLI. T-E-2.4.03 is a unit test (`extensionHostReverse.test.ts`).

import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp } from './fixtures/electron-app'
import { cate, readyActorTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let userDataDir = ''
let workspace = ''
let agentTerminal = ''
let authPanel = ''

async function openWorkspace(): Promise<void> {
  const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  const trust = page.getByRole('button', { name: 'Trust and open' })
  await trust.click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function waitForAuthPanel(): Promise<void> {
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.browserReady(id), authPanel),
    { timeout: 30_000 },
  ).toBe(true)
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.browserText(id, 'h1'), authPanel),
    { timeout: 30_000 },
  ).toBe('human secret')
}

test.beforeEach(async () => {
  userDataDir = makeTestTemp('panel-visibility-userdata-')
  workspace = realpathSync(makeTestTemp('panel-visibility-workspace-'))
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir,
    env: { CATE_E2E_AGENT_SHELL: '1', ZDOTDIR: '/tmp/emptyzdot' },
  }))
  await openWorkspace()
  await page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  agentTerminal = await readyActorTerminal(page, { x: 120, y: 120 })
  authPanel = await page.evaluate(() => {
    const panelId = window.__cateE2E!.createBrowser(
      { x: 700, y: 120 },
      'data:text/html,%3Ch1%3Ehuman%20secret%3C%2Fh1%3E',
    )
    window.__cateE2E!.namePanel(panelId, 'auth-1')
    return panelId
  })
  await waitForAuthPanel()
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

test('T-E-2.4.01 auth-1 is absent from agent listings and present in the human UI inventory', async () => {
  // A research browser the agent opens is its positive control: the listing does list panels.
  const created = await runInCateTerminal(page, agentTerminal, cate('panel', 'create', 'browser', 'data:text/html,<h1>agent page</h1>', '--json'))
  expect(created.code, created.output).toBe(0)
  const agentPanel = String((JSON.parse(created.output) as { panelId: string }).panelId)
  const listedIds = async (): Promise<string[]> => {
    const listed = await runInCateTerminal(page, agentTerminal, cate('panel', 'list', '--json'))
    expect(listed.code, listed.output).toBe(0)
    return (JSON.parse(listed.output) as Array<{ panelId: string }>).map((row) => row.panelId)
  }
  // The new panel reaches the main-side registry after a short debounce.
  await expect.poll(listedIds, { timeout: 15_000 }).toContain(agentPanel)
  expect(await listedIds()).not.toContain(authPanel)

  const humanPanels = await page.evaluate(() => window.__cateE2E!.nodes().map((node) => node.panelId))
  expect(humanPanels).toContain(authPanel)
})

test('T-E-2.4.02 agent browser read gets panel not found while the human seam reads the page', async () => {
  const read = await runInCateTerminal(
    page,
    agentTerminal,
    cate('browser', 'read', '--panel', authPanel),
  )
  expect(read.code).not.toBe(0)
  expect(read.output.toLowerCase()).toContain('panel not found')
  expect(read.output.toLowerCase()).not.toContain('denied')
  expect(await page.evaluate((id) => window.__cateE2E!.browserText(id, 'h1'), authPanel))
    .toBe('human secret')
})
