// Team-scale Interrupts — duplicate login asks merge, one actor's many asks collapse, and a passive notify is held while another agent works — Phase 5.3 (REQ-042, REQ-043, REQ-044)
// Test Plan: phase-5-multi-agent-research §4.3
// Each test launches its own app and profile with two agent terminals (CATE_E2E_AGENT_SHELL)
// that run the real `cooperate` CLI. The login-wall fixture serves the gated page; its human
// helper logs in through one guest page and counts login posts. Interrupt records are
// read from userData/agent/interrupts.json; the Needs Input list and the floating
// banner are checked in the window. T-E-5.3.01, .04 and .05 are in other specs.

import { settleCamera } from './fixtures/camera'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import type { TestInfo } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Interrupt, NotificationAction } from '../src/shared/types'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'
import { cate, readyActorTerminal, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { LoginWallFixture, LOGIN_WALL_MARKER } from './fixtures/login-wall'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let userDataDir: string
let workspace: string
let terminal: string
const loginWall = new LoginWallFixture()

test.beforeAll(async () => { await loginWall.start() })

test.afterAll(async () => { await loginWall.close() })


async function launch(): Promise<void> {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir, env: { CATE_E2E_AGENT_SHELL: '1' } }))
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
}

test.beforeEach(async () => {
  loginWall.reset()
  userDataDir = makeTestTemp('ask-userdata-')
  workspace = realpathSync(makeTestTemp('ask-workspace-'))
  await launch()
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  terminal = await readyActorTerminal(page, { x: 360, y: 180 })
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  for (const directory of [userDataDir, workspace]) if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const list = () => page.getByRole('region', { name: 'Needs Input', exact: true })
const row = (question: string) => list().locator('[data-interrupt-id]').filter({ hasText: question })
const form = (question: string) => page.getByRole('dialog').filter({ hasText: question })
const records = (): Interrupt[] => JSON.parse(readFileSync(path.join(userDataDir, 'agent/interrupts.json'), 'utf8'))
function startAsk(question: string, ...flags: string[]) {
  const result = runInCateTerminal(page, terminal, cate('ask', question, ...flags), 100_000)
  // Preserve the failure for the eventual await without an unhandled rejection
  // if a preceding DOM assertion fails and the app is torn down.
  void result.catch(() => undefined)
  return result
}
async function answer(question: string, text: string): Promise<void> {
  await row(question).getByRole('button', { name: /Reveal/ }).click()
  await form(question).getByRole('textbox', { name: `Answer: ${question}`, exact: true }).fill(text)
  await form(question).getByRole('button', { name: 'Send', exact: true }).click()
}
async function notifications() {
  return app.evaluate(() => (globalThis as unknown as {
    __cateE2E: { notifications(): Array<{ title: string; body: string; action?: NotificationAction }> }
  }).__cateE2E.notifications())
}

async function agentBrowser(): Promise<{ panelId: string }> {
  const opened = JSON.parse(await runCate(page, terminal, 'browser', 'new-panel', loginWall.gatedUrl, '--json')) as { panelId: string }
  const panelId = opened.panelId
  await runCate(page, terminal, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)?.id ?? '', panelId), { timeout: 15_000 }).not.toBe('')
  return { panelId }
}

async function attachLoginEvidence(testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, { body: JSON.stringify(loginWall.snapshot(), null, 2), contentType: 'application/json' })
}

function persistedInterruptText(): string {
  const files = ['interrupts.json', 'interrupts.log.jsonl']
  return files.map(file => readFileSync(path.join(userDataDir, 'agent', file), 'utf8')).join('\n')
}

// eslint-disable-next-line no-empty-pattern -- Electron fixture supplied above.
test('T-E-5.3.02 two terminal Acquire asks for the same login merge into one row, and one login answers both', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const secondTerminal = await readyActorTerminal(page, { x: 900, y: 180 })
  const firstPanel = await agentBrowser()
  const secondPanel = JSON.parse(await runCate(page, secondTerminal, 'browser', 'new-panel', loginWall.gatedUrl, '--json')) as { panelId: string }
  await runCate(page, secondTerminal, 'browser', 'wait', '--load', 'load', '--panel', secondPanel.panelId)
  const firstResult = startAsk('Log in to the archive', '--reason', 'acquire', '--panel', firstPanel.panelId)
  let secondResult: ReturnType<typeof runInCateTerminal> | undefined

  const pending = await test.step('both terminals ask for the login; the second merges into the first', async () => {
    await expect.poll(() => records().filter(record => record.state === 'pending').length).toBe(1)
    secondResult = runInCateTerminal(page, secondTerminal, cate('ask', 'Log in to the archive', '--reason', 'acquire', '--panel', secondPanel.panelId), 100_000)
    void secondResult.catch(() => undefined)
    await expect.poll(() => records().filter(record => record.state === 'pending').length).toBe(2)
    const merged = records().filter(record => record.state === 'pending')
    expect(merged[1].mergedInto).toBe(merged[0].id)
    return merged
  })

  await test.step('Needs Input shows one row naming the other asker, and one banner', async () => {
    await expect(list().locator('[data-interrupt-id]')).toHaveCount(1)
    await expect(list()).toContainText('(also asked by')
    await expect(list().locator('[data-actor-dot]')).toHaveCount(2)
    await expect(page.locator('[data-interrupt-floating]')).toHaveCount(1)
  })

  await test.step('the human logs in once and clicks Done; both terminals get accept with mergedWith', async () => {
    await loginWall.loginThroughGuest(app)
    // The human fixture logs into whichever guest Electron enumerates first.
    await expect.poll(() => page.evaluate(ids => Promise.all(ids.map(id => window.__cateE2E!.browserText(id, 'h1'))), [firstPanel.panelId, secondPanel.panelId])).toContain(LOGIN_WALL_MARKER)
    // The two browsers share a URL, so the question can be on either one.
    // Reveal brings its actual host into view without guessing a free canvas position.
    await list().getByRole('button', { name: /Reveal/ }).click()
    await settleCamera(page)
    const done = page.getByTestId('question-primary-action')
    const button = (await done.boundingBox())!
    await page.evaluate(({x,y}) => {
      const h = window.__cateE2E!
      const { offset } = h.viewport()
      h.setViewport({ x: offset.x + 800 - x, y: offset.y + 440 - y })
    }, { x: button.x, y: button.y })
    await done.click()
    const [first, second] = await Promise.all([firstResult, secondResult!])
    expect(first.code, first.output).toBe(0)
    expect(JSON.parse(first.output)).toEqual({ resolution: 'accept', mergedWith: [pending[1].id] })
    expect(second.code, second.output).toBe(0)
    expect(JSON.parse(second.output)).toEqual({ resolution: 'accept', mergedWith: [pending[0].id] })
    await expect(page.locator('[data-interrupt-floating]')).toHaveCount(0)
    expect(loginWall.snapshot().loginPosts).toBe(1)
  })

  await attachLoginEvidence(testInfo, 'T-E-5.3.02-login-evidence.json')
})

// eslint-disable-next-line no-empty-pattern -- Electron fixture supplied above.
test('T-E-5.3.03 four asks from one terminal collapse into one row until three remain, and a notify while another agent works is held', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const secondTerminal = await readyActorTerminal(page, { x: 900, y: 180 })
  const hook = await runInCateTerminal(page, terminal, `printf '%s|%s|%s\\n' "$COOPERATE_HOOK_ENDPOINT" "$COOPERATE_HOOK_TOKEN" "$COOPERATE_TERMINAL_ID"`)
  const match = /(http:\/\/127\.0\.0\.1:\d+)\|([^|\s]+)\|([^\s]+)/.exec(hook.output)
  expect(match, 'terminal must expose its hook environment').not.toBeNull()
  // Four real CLI processes share one actor and write their results into the terminal.
  const command = [1, 2, 3, 4].map(n => `${cate('ask', `Question ${n}`)} &`).join(' ') + ' wait'
  const result = runInCateTerminal(page, terminal, command, 100_000)
  void result.catch(() => undefined)
  const group = list().locator('[data-pending-actor-group]')

  await test.step('four asks show as one "has 4 pending" row that expands to four', async () => {
    await expect.poll(() => records().filter(record => record.state === 'pending').length).toBe(4)
    await expect(group).toContainText('has 4 pending')
    await expect(list().locator('[data-interrupt-id]')).toHaveCount(0)
    await group.click()
    await expect(list().locator('[data-interrupt-id]')).toHaveCount(4)
  })

  await test.step('answering one leaves three rows shown one by one', async () => {
    await answer('Question 1', 'Continue')
    await expect(group).toHaveCount(0)
    await expect(list().locator('[data-interrupt-id]')).toHaveCount(3)
  })

  await test.step('with the first agent working, a notify from the second is suppressed and raises no banner', async () => {
    const response = await fetch(`${match![1]}/hook`, { method: 'POST', headers: { authorization: `Bearer ${match![2]}`, 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude-code', terminalId: match![3], payload: { hook_event_name: 'UserPromptSubmit' } }) })
    expect(response.status).toBe(204)
    const before = (await notifications()).length
    await runCate(page, secondTerminal, 'notify', 'Passive team update')
    await expect.poll(() => records().find(record => record.source === 'notify')?.suppressed).toBe(true)
    expect(await notifications()).toHaveLength(before)
  })

  await test.step('the last three answers end the four asks', async () => {
    for (const n of [2, 3, 4]) await answer(`Question ${n}`, 'Continue')
    expect((await result).code).toBe(0)
  })

  await testInfo.attach('T-E-5.3.03-interrupts.json', { body: JSON.stringify(records(), null, 2), contentType: 'application/json' })
})
