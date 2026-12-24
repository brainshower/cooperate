// Context Service — `cooperate context`: the no-capture statement, equality with the readout, `--live` from outside Cate, dock-window routing, and nothing persisted across a quit — Phase 7.1 (REQ-009, REQ-029, REQ-030; INV-01, INV-13)
// Test Plan: context-service §4.1.9, §4.1.29, §4.1.30
// One app per test (the context fixture, closed in afterEach; T-E-007's
// relaunched app too). The CLI runs in a real Cate terminal, except T-E-032,
// which runs it from the test process with the terminal's COOPERATE_API and token.
import { test, expect } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { BRAND } from '../src/shared/brand'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { readCateApiEnv, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { closeApp, currentCateCliBin, launchApp, seedTerminal } from './fixtures/electron-app'
import { quitCleanly } from './fixtures/extensions'
import { lastCapture } from './fixtures/context'
import {
  detachToWindow, focusPanel, focusWindowOf, kinds, launchContextFixture, leaf, panelIdOfNode, pressAndCapture, readoutJson, selectMapNodeForCapture,
  type ContextFixture,
} from './fixtures/context-app'

let f: ContextFixture
/** T-E-007's second app on the same profile; closed here, before the fixture removes its folders. */
let relaunched: ElectronApplication | undefined

test.beforeEach(async () => { f = await launchContextFixture() })

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('cli-failure.png') })
      .then(() => info.attach('cli-failure', { path: info.outputPath('cli-failure.png'), contentType: 'image/png' }))
      .catch(() => undefined)
  }
  if (relaunched) await closeApp(relaunched)
  relaunched = undefined
  if (f) await f.close()
})

const LAST_FRAMING = new RegExp(`^Context: what the user had selected in ${BRAND.name} when they pressed the capture key \\(captured [^)]+\\)\\. Format: ${BRAND.name} context capture\\. For the latest capture run \`cooperate context\`; for what is selected right now run \`cooperate context --live\`\\.$`)
/** The no-capture statement names both platforms' bindings on every platform (cli/workspaceCli.ts renderContext). */
const KEY_HINT = '⌃⌘C or ⌃⌘E (Ctrl+Alt+C or Ctrl+Alt+E on Linux)'
const LIVE_FRAMING = new RegExp(`^Context: what the user had selected in ${BRAND.name} when this command ran \\(captured [^)]+\\)\\. Format: ${BRAND.name} context capture\\. For the latest hotkey capture run \`cooperate context\`\\.$`)

test('T-E-031 before any capture cooperate context prints the explicit statement and exits 0; after a map-node capture its JSON equals the harness record and the readout', async () => {
  const none = await runInCateTerminal(f.page, f.terminal, 'cooperate context')
  expect(none.code).toBe(0)
  expect(none.output).toContain(`No context captured since ${BRAND.name} started. Press`)
  expect(none.output).toContain('on what you mean, then run cooperate context again.')
  expect(none.output).toContain(KEY_HINT)

  await f.showMap([{ id: 'nod_000001', title: 'Alpha', body: 'Alpha body' }, { id: 'nod_000002', title: 'Beta', parent: 'nod_000001' }])
  await selectMapNodeForCapture(f.mapPanel(), 'nod_000002')
  const record = await pressAndCapture(f.page)
  expect(leaf(record)).toMatchObject({ kind: 'node', id: 'nod_000002' })

  const human = await runInCateTerminal(f.page, f.terminal, 'cooperate context')
  expect(human.code).toBe(0)
  const [framing, ...rest] = human.output.split('\n')
  expect(framing).toMatch(LAST_FRAMING)
  expect(framing).toContain(`captured ${record.envelope.capturedAt}`)
  expect(JSON.parse(rest.join('\n'))).toEqual(record.envelope)

  const json = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown; live: boolean }
  expect(json.live).toBe(false)
  expect(json.capture).toEqual(record.envelope)
  expect(json.capture).toEqual(await readoutJson(f.page))
})

test('T-E-032 cooperate context --live from the test process returns the focused map node with the live framing and leaves the held capture unchanged', async () => {
  const map = await f.showMap([{ id: 'nod_000001', title: 'Alpha' }, { id: 'nod_000002', title: 'Beta', parent: 'nod_000001', body: 'Beta body' }])
  // A held capture of something else first.
  const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
  await focusPanel(f.page, terminalPanelId)
  const held = await pressAndCapture(f.page)
  expect(kinds(held)).toEqual(['workspace', 'terminal'])
  await f.page.keyboard.press('Escape')

  await focusPanel(f.page, map.panelId)
  await selectMapNodeForCapture(f.mapPanel(), 'nod_000002')
  await focusWindowOf(f.app, f.page)

  const env = await readCateApiEnv(f.page, f.terminal)
  const cli = path.join(currentCateCliBin(), process.platform === 'win32' ? 'cooperate.cmd' : 'cooperate')
  const output = execFileSync(cli, ['context', '--live'], { env: { ...process.env, COOPERATE_API: env.api, COOPERATE_TOKEN: env.token }, encoding: 'utf8' })
  const [framing, ...rest] = output.trimEnd().split('\n')
  expect(framing).toMatch(LIVE_FRAMING)
  const envelope = JSON.parse(rest.join('\n')) as { path: Array<{ kind: string; id: string | null }> }
  expect(envelope.path.map((level) => level.kind)).toEqual(['workspace', 'map', 'node', 'node'])
  expect(envelope.path[3]).toMatchObject({ kind: 'node', id: 'nod_000002' })

  const jsonOut = JSON.parse(execFileSync(cli, ['context', '--live', '--json'], { env: { ...process.env, COOPERATE_API: env.api, COOPERATE_TOKEN: env.token }, encoding: 'utf8' })) as { live: boolean }
  expect(jsonOut.live).toBe(true)

  // The held capture is untouched (REQ-009 AC7), and this window's last seen capture too.
  const stillHeld = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
  expect(stillHeld.capture).toEqual(held.envelope)
  expect((await lastCapture(f.page))?.seq).toBe(held.seq)
})

test('T-E-006 with a dock window most recently focused: the key captures from it, cooperate context returns that capture, and --live reads from that window', async () => {
  const { dockPage, fromDock } = await test.step('capture a card from the dock window', async () => {
    const created = await f.create('Plan')
    const card = await f.add(created.id, 'Dock card', ['--description', 'In the dock window'])
    const { panelId } = await f.showPanel()
    const dockPage = await detachToWindow(f.app, f.page, panelId)
    // Hidden Electron cannot produce an OS focus transition; this case
    // explicitly opts into modelling it while every other caller observes focus.
    await focusWindowOf(f.app, dockPage)
    await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
    await dockPage.getByRole('region', { name: 'Board', exact: true }).getByRole('button', { name: 'Dock card', exact: true }).click()
    const fromDock = await pressAndCapture(dockPage)
    expect(leaf(fromDock)).toMatchObject({ kind: 'card', id: card.id })
    expect(fromDock.envelope.rendering.location).toEqual({ type: 'detached', windowId: fromDock.envelope.rendering.windowId })
    const mainWindowId = await f.page.evaluate(() => window.__cateE2E!.windowId())
    expect(fromDock.envelope.rendering.windowId).not.toBe(mainWindowId)
    return { dockPage, fromDock }
  })

  await test.step('cooperate context in the main window\'s terminal returns the dock capture', async () => {
    const held = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
    expect(held.capture).toEqual(fromDock.envelope)
  })

  await test.step('cooperate context --live reads the last-focused window, the dock window', async () => {
    await focusWindowOf(f.app, dockPage)
    const live = JSON.parse(await runCate(f.page, f.terminal, 'context', '--live', '--json')) as { capture: { rendering: { windowId: number; location: unknown }; path: Array<{ kind: string }> }; live: boolean }
    expect(live.live).toBe(true)
    expect(live.capture.rendering.windowId).toBe(fromDock.envelope.rendering.windowId)
    expect(live.capture.rendering.location).toEqual({ type: 'detached', windowId: fromDock.envelope.rendering.windowId })
    expect(live.capture.path.map((level) => level.kind)).toContain('board')
  })

  await test.step('closing the dock window keeps the held capture', async () => {
    const windowCount = () => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    const windowsBefore = await windowCount()
    await dockPage.close()
    await expect.poll(windowCount, { timeout: 10_000 }).toBe(windowsBefore - 1)
    const heldAgain = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
    expect(heldAgain.capture).toEqual(fromDock.envelope)
  })
})

test('T-E-007 nothing is persisted: after a capture, quit and relaunch, cooperate context reports no capture', async () => {
  await test.step('capture the terminal', async () => {
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
    await focusPanel(f.page, terminalPanelId)
    await pressAndCapture(f.page)
    const before = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
    expect(before.capture).not.toBeNull()
  })

  const { userData, workspace } = f

  // Quit the way a person does (answering any quit question), so everything
  // the app saves on quit is written before the disk is searched. quitCleanly
  // is its own step ("quit the app the way a user does") and requires exit code 0.
  await quitCleanly(f.app)

  await test.step('relaunch: cooperate context reports no capture', async () => {
    const second = await launchApp({ userDataDir: userData, env: { CATE_E2E_AGENT_SHELL: '1', ZDOTDIR: '/tmp/emptyzdot', PI_OFFLINE: '1' } })
    relaunched = second.electronApp
    const page = second.mainWindow
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    await opened
    const terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
    const after = await runInCateTerminal(page, terminal, 'cooperate context')
    expect(after.code).toBe(0)
    expect(after.output).toContain(`No context captured since ${BRAND.name} started.`)
    expect(await lastCapture(page)).toBeNull()
  })

  await test.step('nothing on disk mentions a capture', async () => {
    // INV-01: neither under userData nor in the workspace's own `.cooperate/` state
    // (workspace.json, session.json, panel state), the likelier leak path.
    let grep = ''
    // TerminalLogs holds the terminal's own screen output (the CLI printed the
    // envelope there); that is the shell's log, not the capture service's.
    // grep exits non-zero on no match and on unreadable files; keep any matches it printed.
    try { grep = execFileSync('grep', ['-rl', '--exclude-dir=TerminalLogs', 'capturedAt', userData, workspace], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch (error) {
      grep = String((error as { stdout?: string }).stdout ?? '')
    }
    expect(grep).toBe('')
    expect(existsSync(path.join(workspace, '.cooperate'))).toBe(true)
  })
})
