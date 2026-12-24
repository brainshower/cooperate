// Ask channel — `cooperate ask` and `cooperate notify` from a real terminal, the login-wall handoff, terminal permission hooks, restart cancellation after a crash or a quit and active-banner deferral, answered through the question slideout — Phase 4 (REQ-001, REQ-007, REQ-009–REQ-014, REQ-019, REQ-020), Phase 5.3 (REQ-045, REQ-046), Phase 9.1 (REQ-009), Phase 15d (REQ-040, REQ-041)
// Test Plans: phase-4-ask-channel §4.1, §4.2, phase-5-multi-agent-research §4.3, pi-agent-panel §4.1.9, panel-consistency §4.6.11, §4.6.12
// One app per test (launchApp, own userData and workspace) with an actor terminal
// (readyActorTerminal); asks are real `cooperate ask` runs in it, and the login wall is a local
// HTTP fixture (fixtures/login-wall.ts). Short IDs shared by two of these plans name their
// plan with a `plan` annotation. AUX-4.1.70/.71/.85 are Phase 4's supplemental Electron
// cases (Phase 4 Ask Channel Gaps). Notifications are read from main's recorder
// (__cateE2E.notifications); native macOS banners are manual (T-M-4.1.03).

import { BRAND } from '../src/shared/brand'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import type { TestInfo } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Interrupt, NotificationAction } from '../src/shared/types'
import { ZOOM_MIN } from '../src/shared/types'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp, seedTerminal } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import { windowTab } from './fixtures/window-tabs'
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
  if (!await form(question).getByRole('textbox').count()) await form(question).getByRole('button', { name: '＋ Add a note', exact: true }).click()
  await form(question).getByRole('textbox').first().fill(text)
  await form(question).getByRole('button', { name: 'Send', exact: true }).click()
}
async function notifications() {
  return app.evaluate(() => (globalThis as unknown as {
    __cateE2E: { notifications(): Array<{ title: string; body: string; action?: NotificationAction }> }
  }).__cateE2E.notifications())
}

async function agentBrowser(): Promise<{ panelId: string; nodeId: string }> {
  const opened = JSON.parse(await runCate(page, terminal, 'browser', 'new-panel', loginWall.gatedUrl, '--json')) as { panelId: string }
  const panelId = opened.panelId
  await runCate(page, terminal, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)?.id ?? '', panelId), { timeout: 15_000 }).not.toBe('')
  const nodeId = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, panelId)
  // Finish the panel-opening pan before positioning the browser and its slideout.
  await settleCamera(page)
  await page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 580, height: 460 }), nodeId)
  await bringNodeIntoView(page, nodeId, { x: 310, y: 95 })
  return { panelId, nodeId }
}

async function attachLoginEvidence(testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, { body: JSON.stringify(loginWall.snapshot(), null, 2), contentType: 'application/json' })
}

function persistedInterruptText(): string {
  const files = ['interrupts.json', 'interrupts.log.jsonl']
  return files.map(file => readFileSync(path.join(userDataDir, 'agent', file), 'utf8')).join('\n')
}

/** Quit the way a user does: the actor terminal makes the app ask first, and the
 *  answer is Quit (the browser-partitions.spec.ts restart() pattern). Requires a clean
 *  exit, so the quit sequence ran in full rather than being killed. */
async function quitCleanly(): Promise<void> {
  const child = app.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await app.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'the app must quit cleanly').toBe(0)
}

// eslint-disable-next-line no-empty-pattern -- Electron pages come from launchApp; Playwright requires fixture destructuring.
test('T-E-4.2.01 an Agent-jar login handoff in the slideout blocks the agent until Done, then it resumes in the same panel', { annotation: [{ type: 'covers', description: 'T-E-037' }, { type: 'plan', description: 'panel-consistency' }] }, async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { panelId, nodeId } = await agentBrowser()
  const jar = page.locator(`[data-node-id="${nodeId}"] [data-browser-jar]`)
  await expect(jar).toHaveText('Agent')
  await expect(jar).toHaveAttribute('data-browser-jar', 'research')

  const unauthorized = await runInCateTerminal(page, terminal, cate('browser', 'read', '--panel', panelId))
  expect(unauthorized.code, unauthorized.output).toBe(0)
  expect(unauthorized.output).toContain('401 Authentication required')
  expect(loginWall.snapshot().unauthorizedRequests).toBeGreaterThan(0)
  expect(loginWall.snapshot().loginPosts).toBe(0)

  const notificationCount = (await notifications()).length
  const pendingResult = startAsk('Log in to the archive', '--reason', 'acquire', '--panel', panelId)
  let askSettled = false
  void pendingResult.then(() => { askSettled = true }, () => { askSettled = true })
  await expect.poll(() => records().find(record => record.state === 'pending' && record.reason === 'acquire')).toBeDefined()
  const pending = records().find(record => record.state === 'pending' && record.reason === 'acquire')!
  expect(pending).toMatchObject({
    surfaceId: panelId,
    reason: 'acquire',
    tier: 'timeSensitive',
    payload: { site: new URL(loginWall.gatedUrl).host, panelId },
  })
  const banner = page.locator(`[data-interrupt-floating="${pending.id}"]`)
  await expect(banner).toBeVisible()
  await expect(page.locator(`[data-node-id="${nodeId}"].interrupt-await`)).toBeVisible()
  await expect(page.locator('[data-interrupt-floating]')).toHaveCount(1)
  await expect.poll(async () => (await notifications()).slice(notificationCount).find(item => item.action?.type === 'revealInterrupt'))
    .toEqual({
      title: pending.actor.displayName,
      deliveredAt: expect.any(Number), // REQ-045 adds delivery-time evidence.
      body: `needs you to log in to ${new URL(loginWall.gatedUrl).host}`,
      action: { type: 'revealInterrupt', interruptId: pending.id },
    })
  expect(loginWall.containsCredential(JSON.stringify(pending))).toBe(false)

  // A visible pending banner proves cooperate ask has not printed its completion marker.
  const pendingTranscript = await page.evaluate(id => window.__cateE2E!.terminalText(id), terminal) ?? ''
  expect(pendingTranscript).not.toContain('"resolution":"accept"')
  expect(loginWall.containsCredential(pendingTranscript)).toBe(false)
  expect(askSettled).toBe(false)

  await loginWall.loginThroughGuest(app)
  await expect.poll(() => page.evaluate(({ id }) => window.__cateE2E!.browserText(id, 'h1'), { id: panelId }), { timeout: 15_000 }).toBe(LOGIN_WALL_MARKER)
  expect(askSettled).toBe(false)
  await expect(jar).toHaveText('Agent')
  await banner.getByRole('button', { name: 'Done', exact: true }).click()

  const completed = await pendingResult
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'accept' })
  const resumed = await runCate(page, terminal, 'browser', 'read', '--panel', panelId)
  expect(resumed).toContain(LOGIN_WALL_MARKER)
  await expect(jar).toHaveText('Agent')
  await expect(banner).toHaveCount(0)
  await expect(page.locator(`[data-node-id="${nodeId}"].interrupt-await`)).toHaveCount(0)
  await expect(page.locator('[data-interrupt-floating]')).toHaveCount(0)

  const transcript = await page.evaluate(id => window.__cateE2E!.terminalText(id), terminal) ?? ''
  expect(loginWall.containsCredential(completed.output + resumed + transcript + persistedInterruptText())).toBe(false)
  expect(loginWall.snapshot()).toMatchObject({ loginPosts: 1, lastLoginMatched: true })
  expect(loginWall.snapshot().authenticatedRequests).toBeGreaterThan(0)
  await attachLoginEvidence(testInfo, 'T-E-4.2.01-login-wall-evidence.json')
})

// eslint-disable-next-line no-empty-pattern -- Electron pages come from launchApp; Playwright requires fixture destructuring.
test('T-E-4.2.02 declining a login handoff in the slideout tells the agent and leaves the guest logged out with no cookie', { annotation: [{ type: 'covers', description: 'T-E-042' }, { type: 'plan', description: 'panel-consistency' }] }, async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { panelId, nodeId } = await agentBrowser()
  const jar = page.locator(`[data-node-id="${nodeId}"] [data-browser-jar]`)
  await expect(jar).toHaveText('Agent')
  const pendingResult = startAsk('Log in to the archive', '--reason', 'acquire', '--panel', panelId)
  await expect.poll(() => records().find(record => record.state === 'pending' && record.reason === 'acquire')).toBeDefined()
  const pending = records().find(record => record.state === 'pending' && record.reason === 'acquire')!
  const banner = page.locator(`[data-interrupt-floating="${pending.id}"]`)
  await expect(banner).toBeVisible()
  await expect(page.locator('[data-interrupt-floating]')).toHaveCount(1)
  await banner.getByRole('button', { name: 'Decline', exact: true }).click()

  const completed = await pendingResult
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'decline' })
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserText(id, 'form'), panelId)).not.toBeNull()
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserText(id, 'h1'), panelId)).toBe('401 Authentication required')
  await expect(jar).toHaveText('Agent')
  await expect(jar).toHaveAttribute('data-browser-jar', 'research')
  await expect(banner).toHaveCount(0)
  await expect(page.locator(`[data-node-id="${nodeId}"].interrupt-await`)).toHaveCount(0)
  await expect(page.locator('[data-interrupt-floating]')).toHaveCount(0)
  expect(loginWall.snapshot()).toMatchObject({ loginPosts: 0, authenticatedRequests: 0, lastLoginMatched: false })
  expect(loginWall.snapshot().unauthorizedRequests).toBeGreaterThan(0)
  const cookies = await app.evaluate(async ({ webContents }, url) => {
    const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(new URL(url).origin))
    if (!guest) throw new Error('login-wall guest not found')
    return guest.session.cookies.get({ url })
  }, loginWall.gatedUrl)
  expect(cookies).toEqual([])

  const transcript = await page.evaluate(id => window.__cateE2E!.terminalText(id), terminal) ?? ''
  expect(loginWall.containsCredential(completed.output + transcript + persistedInterruptText())).toBe(false)
  await attachLoginEvidence(testInfo, 'T-E-4.2.02-login-wall-evidence.json')
})

test('T-E-4.1.01 a terminal ask appears attributed and the shared form returns free text', async () => {
  const identity = await runInCateTerminal(page, terminal, cate('agent', 'whoami', '--json'))
  expect(identity.code, identity.output).toBe(0)
  const actor = JSON.parse(identity.output) as { displayName: string; color: string }
  const result = startAsk('Which source?', '--choice', 'A', '--choice', 'B')
  await expect(row('Which source?')).toBeVisible()
  await expect(row('Which source?')).toContainText(actor.displayName)
  await expect(list()).toContainText(path.basename(workspace))
  await answer('Which source?', 'Use the archive')
  const completed = await result
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'accept', text: 'Use the archive', choices: [[]] })
  await expect(list()).toHaveCount(0)
  await expect(form('Which source?')).toHaveCount(0)
})

test('T-E-4.1.02 cooperate ask survives the 30 second transport limit', async () => {
  const result = startAsk('Wait forty seconds')
  await expect(row('Wait forty seconds')).toBeVisible()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- the objective: the wait must outlive the 30 s transport limit
  await page.waitForTimeout(40_000)
  await expect(row('Wait forty seconds')).toBeVisible()
  await answer('Wait forty seconds', 'Continue now')
  const completed = await result
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'accept', text: 'Continue now', choices: [[]] })
})

test('T-E-4.1.03 a shell without an actor is refused with exit 3 and no record', async () => {
  const plain = await readyTerminal(page, seedTerminal, { x: 720, y: 180 })
  const result = await runInCateTerminal(page, plain, `env -u COOPERATE_CLI_SESSION_ID ${cate('ask', 'x')}`)
  expect(result.code, result.output).toBe(3)
  expect(result.output).toContain(`cooperate ask needs an agent identity. Run inside a ${BRAND.name} terminal with agent hooks, or see \`cooperate agent whoami\`.`)
  await expect(list()).toHaveCount(0)
  expect(records()).toEqual([])
})

test('T-E-4.1.04 cooperate notify records one attributed banner and no pending row', async () => {
  const identity = await runInCateTerminal(page, terminal, cate('agent', 'whoami', '--json'))
  expect(identity.code).toBe(0)
  const actor = JSON.parse(identity.output) as { displayName: string }
  const before = await notifications()
  const result = await runInCateTerminal(page, terminal, cate('notify', 'done'))
  expect(result.code, result.output).toBe(0)
  const delivered = (await notifications()).slice(before.length)
  expect(delivered).toHaveLength(1)
  expect(delivered[0].title).toBe(actor.displayName)
  expect(delivered[0].body).toBe('done')
  await expect(list()).toHaveCount(0)
  const log = readFileSync(path.join(userDataDir, 'agent/interrupts.log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  expect(log.filter(entry => entry.source === 'notify' && entry.event === 'created')).toHaveLength(1)
})

test('T-E-4.1.05 skipping a Needs Input row returns cancel to the terminal', async () => {
  const result = startAsk('Clear this wait')
  await row('Clear this wait').getByRole('button', { name: 'Skip', exact: true }).click()
  const completed = await result
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'cancel' })
  await expect(list()).toHaveCount(0)
})

async function hookEnvironment(): Promise<{ endpoint: string; token: string; terminalId: string }> {
  const result = await runInCateTerminal(page, terminal, `printf '%s|%s|%s\\n' "$COOPERATE_HOOK_ENDPOINT" "$COOPERATE_HOOK_TOKEN" "$COOPERATE_TERMINAL_ID"`)
  const match = /(http:\/\/127\.0\.0\.1:\d+)\|([^|\s]+)\|([^\s]+)/.exec(result.output)
  expect(match, 'terminal must expose its hook environment').not.toBeNull()
  return { endpoint: match![1], token: match![2], terminalId: match![3] }
}
async function postHook(env: Awaited<ReturnType<typeof hookEnvironment>>, payload: Record<string, string>): Promise<void> {
  // Exact daemon bridge shape (runtime/capabilities/agentHooks.ts), with the
  // Claude notification/resume payloads normalized by shared/agentHooks.ts.
  const response = await fetch(`${env.endpoint}/hook`, {
    method: 'POST', headers: { authorization: `Bearer ${env.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agentId: 'claude-code', terminalId: env.terminalId, payload }),
  })
  expect(response.status).toBe(204)
}

test('T-E-4.1.06 a terminal permission hook raises a needs-input row, frame, glow and status with no slideout, and the resume hook clears them',
  { annotation: [{ type: 'covers', description: 'T-E-002' }, { type: 'plan', description: 'pi-agent-panel' }] },
  async () => {
  const env = await hookEnvironment()
  await postHook(env, { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
  const waiting = row('waiting for permission in the terminal')
  await expect(waiting).toBeVisible()
  await expect(waiting).toContainText('answer in the terminal')
  await expect(page.locator(`[data-node-id="${terminal}"].interrupt-await`)).toBeVisible()
  // REQ-030: a terminal-hook prompt is answered in the terminal and never gets a question slideout.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- a slideout that must not appear has no signal; the row above is the positive one
  await page.waitForTimeout(500)
  await expect(page.locator('[data-question-slideout]')).toHaveCount(0)
  const actorId = records()[0].actor.id
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.agentOverview(id), actorId)).toMatchObject({ status: 'needs-input', activity: 'Waiting for permission', stats: { notMetered: true }, resources: [], files: [] })
  await expect.poll(() => page.locator(`[data-glow-for="${terminal}"]`).evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('var(--status-needs-input)')
  await postHook(env, { hook_event_name: 'PostToolUse' })
  await expect(waiting).toHaveCount(0)
  await expect(page.locator(`[data-node-id="${terminal}"].interrupt-await`)).toHaveCount(0)
  expect(records().map(record => ({ source: record.source, state: record.state, resolution: record.resolution })))
    .toEqual([{ source: 'terminal-hook', state: 'answered', resolution: 'accept' }])
})

test('T-E-4.1.07 after a crash, a pending ask becomes a durable restart cancellation before any live row', async () => {
  // Do not await CLI completion: this case deliberately ends its app process.
  await page.evaluate(({ id, command }) => window.__cateE2E!.writeTerminal(id, command), {
    id: terminal, command: `${cate('ask', 'Survive restart')}\r`,
  })
  await expect(row('Survive restart')).toBeVisible()
  const pending = records().find(record => record.state === 'pending')!
  expect(pending).toBeDefined()
  // Kill the app to model a crash: no quit sequence runs.
  const child = app.process()
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  child.kill('SIGKILL')
  await exited
  await launch()
  // The relaunched store has settled the orphan before the list is checked for a row.
  await expect.poll(() => records().find(record => record.id === pending.id)?.cancelledBy).toBe('restart')
  await expect(list()).toHaveCount(0)
  const restarted = records().find(record => record.id === pending.id)!
  expect(restarted.state).toBe('cancelled')
  expect(restarted.resolution).toBe('cancel')
  expect(restarted.cancelledBy).toBe('restart')
  expect(typeof restarted.resolvedAt).toBe('number')
})

test('T-E-4.1.08 quitting with a pending ask records it as cancelled by the restart, and no row shows after relaunch', async () => {
  const pending = await test.step('an agent in the actor terminal asks a question and it is listed', async () => {
    // Do not await CLI completion: the quit below ends the terminal running it.
    await page.evaluate(({ id, command }) => window.__cateE2E!.writeTerminal(id, command), {
      id: terminal, command: `${cate('ask', 'Survive quit')}\r`,
    })
    await expect(row('Survive quit')).toBeVisible()
    const record = records().find(item => item.state === 'pending')
    expect(record, 'the ask must be recorded as pending').toBeDefined()
    return record!
  })

  await test.step('the person quits, answering Quit to the running-terminal question, and the app exits cleanly', async () => {
    await quitCleanly()
  })

  await test.step('after a relaunch the ask reads cancelled by the restart and no row shows', async () => {
    await launch()
    // The positive signal first: it also rules out a quit-time asker-exit resolution.
    await expect.poll(() => records().find(record => record.id === pending.id)?.cancelledBy).toBe('restart')
    const restarted = records().find(record => record.id === pending.id)!
    expect(restarted.state).toBe('cancelled')
    expect(restarted.resolution).toBe('cancel')
    expect(typeof restarted.resolvedAt).toBe('number')
    await expect(list()).toHaveCount(0)
  })
})

test('AUX-4.1.70 a native notification callback reveals and answers an ask in its detached terminal window', { annotation: { type: 'plan', description: 'phase-4-ask-channel' } }, async () => {
  const target = await page.evaluate(id => {
    const node = window.__cateE2E!.nodes().find(node => node.id === id)!
    return { panelId: node.panelId, ptyId: window.__cateE2E!.terminalPtyId(id)! }
  }, terminal)
  expect(await page.evaluate(id => window.__cateE2E!.detachPanel(id), target.panelId)).toBe(true)
  await expect.poll(() => app.windows().some(window => window.url().includes('type=dock'))).toBe(true)
  const detached = app.windows().find(window => window.url().includes('type=dock'))!
  await detached.waitForFunction(() => window.__cateE2E?.ready === true)
  // This case uses CDP fill and mouse clicks, not keyboard gestures. As in
  // AUX-4.1.85, isolate its foreground window from incidental physical typing.
  // Keep deterministic Electron activation, DOM targeting and exact answer assertions.
  await detached.evaluate(() => {
    const blockTyping = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    window.addEventListener('keydown', blockTyping, true)
    window.addEventListener('keypress', blockTyping, true)
  })
  const before = (await notifications()).length
  await detached.evaluate(({ ptyId, command }) => window.electronAPI.terminalWrite(ptyId, command), {
    ptyId: target.ptyId,
    command: `${cate('ask', 'Detached question')}; cate_status=$?; printf '\\n__DETACHED_END__:%s\\n' "$cate_status"\r`,
  })
  await expect(row('Detached question')).toBeVisible()
  const record = records().find(record => record.state === 'pending')!
  // REQ-045: deliver this active banner at a breakpoint before exercising its callback.
  await detached.evaluate(workspaceId => window.electronAPI.uiBreakpoint({ workspaceId }), record.workspaceId)
  await expect.poll(async () => (await notifications()).slice(before).map(entry => entry.action))
    .toEqual([{ type: 'revealInterrupt', interruptId: record.id }])
  // Exercise the exact main-side callback attached to the native banner.
  // Real macOS banner interaction remains the human portion of T-M-4.1.03.
  await app.evaluate((_electron, index) => (globalThis as unknown as {
    __cateE2E: { activateNotification(index: number): void }
  }).__cateE2E.activateNotification(index), before)
  const detachedForm = detached.getByRole('dialog').filter({ hasText: 'Detached question' })
  await expect(detachedForm).toBeVisible()
  await expect(form('Detached question')).toHaveCount(0)
  const detachedNative = await app.browserWindow(detached)
  await detachedNative.evaluate(window => window.setSize(700, 650))
  // A docked window has no room beside it, so the slideout overlays it, inside the resized window.
  await expect(detachedForm).toHaveAttribute('data-placement', 'overlay')
  await expect(async () => {
    const bounds = (await detachedForm.boundingBox())!
    const size = await detached.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(size.width)
    expect(bounds.y).toBeGreaterThanOrEqual(0); expect(bounds.y + bounds.height).toBeLessThanOrEqual(size.height)
  }).toPass()
  await focusHiddenWindow(app, detached)
  await detachedForm.getByRole('textbox').fill('Answer from detached window')
  await expect(detachedForm.getByRole('textbox')).toHaveValue('Answer from detached window')
  await expect(detachedForm.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  await detachedForm.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => detached.evaluate(id => window.__cateE2E!.terminalTextForPanel(id), target.panelId))
    .toContain('__DETACHED_END__:0')
  await expect(detachedForm).toHaveCount(0)
  await expect(list()).toHaveCount(0)
  expect(records().find(item => item.id === record.id)?.answer).toEqual({ text: 'Answer from detached window', choices: [[]] })
})

test('AUX-4.1.71 at minimum canvas zoom the window an ask is about keeps its visible frame, and the asking terminal has none', { annotation: { type: 'plan', description: 'phase-4-ask-channel' } }, async () => {
  const hint = await page.evaluate(() => window.__cateE2E!.createEditor({ x: 1000, y: 180 }))
  const editor = (await page.waitForFunction(hint => window.__cateE2E!.nodes().find(node => node.id === hint || node.panelId === hint), hint)
    .then(handle => handle.jsonValue()))!
  await expect(page.locator(`[data-node-id="${editor.id}"]`)).toBeVisible()
  // Main must know the new editor before `cooperate ask --panel` can name it.
  await expect.poll(() => runCate(page, terminal, 'panel', 'list', '--json')).toContain(editor.panelId)
  const result = startAsk('Check both frames', '--panel', editor.panelId)
  await expect(row('Check both frames')).toBeVisible()
  await page.evaluate(zoom => { window.__cateE2E!.setZoom(zoom); window.__cateE2E!.setViewport({ x: 0, y: 0 }) }, ZOOM_MIN)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.zoom())).toBe(ZOOM_MIN)
  await expect(page.locator(`[data-node-id="${editor.id}"].interrupt-await`)).toBeVisible()
  await expect(page.locator(`[data-node-id="${terminal}"].interrupt-await`)).toHaveCount(0)
  await row('Check both frames').getByRole('button', { name: 'Skip', exact: true }).click()
  expect((await result).code).toBe(0)
  for (const id of [terminal, editor.id]) await expect(page.locator(`[data-node-id="${id}"].interrupt-await`)).toHaveCount(0)
})

test('AUX-4.1.85 a terminal ask in a focused window opens its slideout without a click, stays put when its header is dragged, and leaves the Needs Input list usable',
  { annotation: { type: 'plan', description: 'phase-4-ask-channel' } },
  async () => {
  // This case exercises only mouse input. Block page key events so nothing typed
  // reaches the terminal, without changing programmatic PTY writes.
  await page.evaluate(() => {
    const blockTyping = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    window.addEventListener('keydown', blockTyping, true)
    window.addEventListener('keypress', blockTyping, true)
  })
  await focusHiddenWindow(app, page)
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true)
  // Discard any shell input buffered before the page-scoped keyboard guard.
  await page.evaluate(id => window.__cateE2E!.writeTerminal(id, '\u0015'), terminal)
  await settleCamera(page)
  const result = startAsk('Open without a click')
  // No row or banner click between arrival and this assertion.
  await expect(form('Open without a click')).toBeVisible()
  const floating = page.getByTestId('question-slideout')
  await settleCamera(page)
  await floating.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await floating.hover({ trial: true })
  const before = (await floating.boundingBox())!
  const header = floating.locator('[data-slideout-header]')
  const box = (await header.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 10)
  await page.mouse.down()
  await page.mouse.move(box.x - 80, box.y + 70, { steps: 5 })
  await page.mouse.up()
  const after = (await floating.boundingBox())!
  expect(after.x).toBeCloseTo(before.x, 0)
  expect(after.y).toBeCloseTo(before.y, 0)
  // A normal Playwright click exercises browser hit testing outside the form.
  await row('Open without a click').getByRole('button', { name: 'Skip', exact: true }).click()
  const completed = await result
  expect(completed.code, completed.output).toBe(0)
  expect(JSON.parse(completed.output)).toEqual({ resolution: 'cancel' })
  await expect(form('Open without a click')).toHaveCount(0)
})

test('T-E-5.3.05 Browser settings signs out a granted site and preserves whole-jar clear', async () => {
  test.setTimeout(180_000)
  const { panelId } = await agentBrowser()
  await loginWall.loginThroughGuest(app)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserText(id, 'h1'), panelId)).toBe(LOGIN_WALL_MARKER)
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'browser' }))
  const grants = page.getByRole('region', { name: "Sites with data in the AI's browser" })
  await expect(grants).toContainText(new URL(loginWall.gatedUrl).hostname)
  expect((await page.evaluate(() => window.electronAPI.browserResearchGrants()))[0].cookieCount).toBeGreaterThan(0)
  await grants.getByRole('button', { name: 'Remove', exact: true }).click()
  expect(await page.evaluate(() => window.electronAPI.browserResearchGrants())).toHaveLength(1)
  await grants.getByRole('button', { name: 'Confirm remove', exact: true }).click()
  await expect(grants).toContainText('No sites')
  await page.evaluate(() => window.__cateE2E!.closeSettings())
  await runCate(page, terminal, 'browser', 'navigate', loginWall.gatedUrl, '--panel', panelId)
  await runCate(page, terminal, 'browser', 'wait', '--load', 'load', '--panel', panelId)
  expect(await runCate(page, terminal, 'browser', 'read', '--panel', panelId)).toContain('401 Authentication required')
  await loginWall.loginThroughGuest(app)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserText(id, 'h1'), panelId)).toBe(LOGIN_WALL_MARKER)
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'browser' }))
  expect((await page.evaluate(() => window.electronAPI.browserResearchGrants()))[0].cookieCount).toBeGreaterThan(0)
  await page.getByRole('button', { name: "Clear the AI's browser…", exact: true }).click()
  await page.getByRole('button', { name: 'Confirm clear', exact: true }).click()
  await expect(grants).toContainText('No sites')
})

test('T-E-5.3.04 active asks keep immediate rows and frames while banners wait for a breakpoint or seven minutes', async () => {
  test.setTimeout(180_000)
  // This focused case uses pointer events and IPC answers, never keyboard input.
  await page.evaluate(id => {
    const blockTyping = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    window.addEventListener('keydown', blockTyping, true)
    window.addEventListener('keypress', blockTyping, true)
    window.__cateE2E!.writeTerminal(id, '\u0015')
  }, terminal)
  const browser = await agentBrowser()
  await page.evaluate(({ terminal, browser }) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), which since
    // 7f8f41cd opens with the first workspace expanded and would intercept clicks.
    // These are canvas positions, so start from the default view: agentBrowser()
    // pans the camera to the browser, which would leave both panels off-screen.
    window.__cateE2E!.resetViewport()
    window.__cateE2E!.moveNode(terminal, { x: 480, y: 40 })
    const terminalHeight = window.__cateE2E!.nodes().find(node => node.id === terminal)!.size.height
    window.__cateE2E!.moveNode(browser, { x: 480, y: 80 + terminalHeight })
  }, { terminal, browser: browser.nodeId })
  await settleCamera(page)
  const focusBrowser = async () => {
    await focusHiddenWindow(app, page)
    await page.locator(`[data-node-id="${browser.nodeId}"]`).click({ position: { x: 35, y: 15 } })
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win => !win.isDestroyed() && win.isFocused()))).toBe(true)
  }
  const flush = (time: number) => app.evaluate((_electron, at) => (globalThis as unknown as { __cateE2E: { flushDeferredNotifications(time: number): void } }).__cateE2E.flushDeferredNotifications(at), time)
  let count = 0

  await test.step('with a browser panel focused, the ask shows its row and frame at once, and its banner waits until the user switches panels', async () => {
    await focusBrowser()
    count = (await notifications()).length
    const first = startAsk('Breakpoint question', '--reason', 'input', '--panel', browser.panelId)
    await expect(row('Breakpoint question')).toBeVisible()
    const record = records().find(record => record.state === 'pending' && 'questions' in record.payload && record.payload.questions[0]?.text === 'Breakpoint question')!
    await expect.poll(() => records().find(item => item.id === record.id)?.deferredUntil).toBeDefined()
    expect(records().find(item => item.id === record.id)?.firstSurfacedAt).toBeDefined()
    expect(await notifications()).toHaveLength(count)
    await expect(page.locator(`[data-node-id="${browser.nodeId}"].interrupt-await`)).toBeVisible()
    const switchedAt = Date.now()
    await page.locator(`[data-node-id="${terminal}"]`).click({ position: { x: 35, y: 15 } })
    await expect.poll(async () => (await notifications()).length).toBe(count + 1)
    const delivered = await app.evaluate(() => (globalThis as unknown as { __cateE2E: { notifications(): Array<{ deliveredAt: number }> } }).__cateE2E.notifications())
    expect(delivered.at(-1)!.deliveredAt - switchedAt).toBeLessThan(1000)
    await page.evaluate(id => window.electronAPI.interruptRespond({ id, resolution: 'accept', answer: { text: 'First answer' } }), record.id)
    expect((await first).code).toBe(0)
  })

  await test.step('without a switch, the banner is delivered at seven minutes and not a moment before', async () => {
    await focusBrowser()
    const second = startAsk('Deadline question', '--reason', 'input', '--panel', browser.panelId)
    await expect(row('Deadline question')).toBeVisible()
    const deadlineRecord = records().find(item => item.state === 'pending')!
    await expect.poll(() => records().find(item => item.id === deadlineRecord.id)?.deferredUntil).toBeDefined()
    const deadline = records().find(item => item.id === deadlineRecord.id)!.deferredUntil!
    expect(deadline - deadlineRecord.createdAt).toBeGreaterThanOrEqual(7 * 60_000)
    await flush(deadline - 1); expect(await notifications()).toHaveLength(count + 1)
    await flush(deadline); expect(await notifications()).toHaveLength(count + 2)
    await page.evaluate(id => window.electronAPI.interruptRespond({ id, resolution: 'accept', answer: { text: 'Second answer' } }), deadlineRecord.id)
    expect((await second).code).toBe(0)
  })

  await test.step('an ask answered before any switch never gets a banner', async () => {
    await focusBrowser()
    const third = startAsk('Answer before switching', '--reason', 'input', '--panel', browser.panelId)
    await expect(row('Answer before switching')).toBeVisible()
    const cancelled = records().find(item => item.state === 'pending')!
    await expect.poll(() => records().find(item => item.id === cancelled.id)?.deferredUntil).toBeDefined()
    await page.evaluate(id => window.electronAPI.interruptRespond({ id, resolution: 'accept', answer: { text: 'Answered while held' } }), cancelled.id)
    expect((await third).code).toBe(0)
    await flush(Date.now() + 8 * 60_000)
    expect(await notifications()).toHaveLength(count + 2)
  })
})

test('T-E-043 with the window unfocused when the ask arrives, an unowned title opens its ask and a claimed title opens its owner card', { annotation: { type: 'plan', description: 'panel-consistency' } }, async () => {
  // Electron automation can retain logical document focus after native blur/hide.
  // Control the arrival predicate; exercise the real chrome, routing and overlay below.
  await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }))
  expect(await page.evaluate(() => document.hasFocus())).toBe(false)
  const panelId = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, terminal)
  const result = startAsk('Approval from chrome')
  await expect(row('Approval from chrome')).toBeVisible()
  const node = page.locator(`[data-node-id="${terminal}"]`)
  await expect(node).toHaveClass(/interrupt-await/)
  await expect(page.locator('[data-interrupt-floating]')).toHaveCount(1)
  await page.evaluate(() => Reflect.deleteProperty(document, 'hasFocus'))
  const title = windowTab(page, panelId)
  const badge = title.locator('[data-panel-needs-input]')
  await expect(badge).toBeVisible()
  await badge.dispatchEvent('click')
  await expect(form('Approval from chrome')).toBeVisible()
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  // The slideout slides between its forms for 200ms once the reveal's camera move settles (Build Spec B.6).
  await expect(async () => {
    const bounds = (await page.locator('[data-interrupt-floating]').boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
    expect(bounds.y).toBeGreaterThanOrEqual(0); expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height)
  }).toPass({ timeout: 5000 })
  expect(await page.locator('[data-interrupt-floating]').evaluate(el => ({ position: getComputedStyle(el).position, z: getComputedStyle(el).zIndex }))).toEqual({ position: 'absolute', z: '100000' })
  await form('Approval from chrome').getByRole('textbox').fill('Approved later')
  await form('Approval from chrome').getByRole('button', { name: 'Send', exact: true }).click()
  expect((await result).code).toBe(0)
  await expect(badge).toHaveCount(0)
  await expect(node).not.toHaveClass(/interrupt-await/)

  const claim = await runInCateTerminal(page, terminal, cate('panel', 'claim', panelId))
  expect(claim.code, claim.output).toBe(0)
  const owner = page.getByRole('dialog', { name: 'Owner card' })
  await expect(owner).toHaveCount(0)
  await title.locator('[data-owner-dot]').click()
  await expect(owner).toBeVisible()
})
