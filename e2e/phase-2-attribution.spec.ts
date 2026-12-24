// Actor attribution — colour, cursor identity, owner badges and detached handoff — Phase 2.6 (REQ-049, REQ-051, REQ-053), Phase 3.1–3.5 (REQ-001–REQ-034)
// Test Plans: phase-2-actors-and-ownership §4.6, phase-3-attribution §4.1, §4.2, §4.3, §4.4, §4.5
// Real actor terminals use a POSIX fake-agent shell; Pi uses the offline faux provider.
// AUX cases capture the plan's manual colour/cursor evidence; feature cases assert the real mounted controls.
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page, Locator } from 'playwright'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { settleCamera } from './fixtures/camera'
import { closeApp, launchApp, waitForFirstPaint } from './fixtures/electron-app'
import { cate, readyActorTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import {
  ACCENT_COLORS,
  ACCENT_PALETTE,
  HUMAN_ACTOR_COLOR,
  actorColorPresentation,
} from '../src/shared/colors'
import { makeTestTemp } from '../src/test/testTempFolder'

function evidenceDirectory(phase: string): string | null {
  return process.env.CATE_CAPTURE_EVIDENCE
    ? path.resolve('..', 'docs', 'browser-integration', 'phase-3-attribution', 'evidence', phase)
    : null
}
function saveEvidence(directory: string | null, name: string, image: Buffer): void {
  if (!directory) return
  mkdirSync(directory, { recursive: true })
  writeFileSync(path.join(directory, name), image)
}
async function ownerControl(page: Page, panelId: string, terminal: boolean, detached = false): Promise<Locator> {
  if (terminal) return terminalOwnerDot(page, panelId)
  if (detached) return page.locator('[data-dock-panel-id] [data-owner-dot]')
  return ownerBadge(page, panelId)
}
async function setTerminalSearch(page: Page, nodeId: string, open: boolean): Promise<void> {
  const surface = page.locator(`[data-node-id="${nodeId}"] [data-filedrop="terminal"]`)
  const input = page.locator(`[data-node-id="${nodeId}"] input[placeholder="Search terminal..."]`)
  if (open) {
    await surface.dispatchEvent('keydown', { key: 'f', metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin' })
    await expect(input).toBeVisible()
  } else {
    await surface.dispatchEvent('keydown', { key: 'Escape' })
    await expect(input).toHaveCount(0)
  }
}

interface Fixture {
  app: ElectronApplication
  page: Page
  terminalA: string
  terminalB: string
  userData: string
  workspace: string
}

interface TestActor {
  id: string
  displayName: string
  kind: 'agent' | 'human'
  color: string
}

async function fixture(): Promise<Fixture> {
  const userData = makeTestTemp('attribution-userdata-')
  const workspace = realpathSync(makeTestTemp('attribution-workspace-'))
  const bin = path.join(workspace, '.e2e-bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(bin, 'claude'), 0o755)
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: userData,
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      ZDOTDIR: '/tmp/emptyzdot',
      CATE_E2E_AGENT_SHELL: '1',
      // Attribution scenarios do not exercise MCP. Keep Pi from launching an
      // npm package install that can outlive Electron and race fixture cleanup.
      PI_OFFLINE: '1',
    },
  })
  try {
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), {
      timeout: 60_000,
    }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    const terminalA = await readyActorTerminal(page, { x: 120, y: 120 })
    const terminalB = await readyActorTerminal(page, { x: 120, y: 560 })
    return { app, page, terminalA, terminalB, userData, workspace }
  } catch (error) {
    await cleanup({ app, page, terminalA: '', terminalB: '', userData, workspace })
    throw error
  }
}

async function cleanup(value: Fixture): Promise<void> {
  await closeApp(value.app)
  // Chromium can finish an atomic network-preferences write during shutdown.
  // Allow bounded asynchronous retries; a persistent cleanup failure still fails.
  await rm(value.userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  await rm(value.workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

let openFixture: Fixture | undefined

test.afterEach(async () => {
  if (openFixture) {
    await cleanup(openFixture)
    openFixture = undefined
  }
})

async function ownerBadge(page: Page, panelId: string) {
  const nodeId = await page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(nodeId).not.toBeNull()
  return page.locator(`[data-node-id="${nodeId}"] [data-dock-panel-id] [data-owner-dot]`)
}

async function terminalOwnerDot(page: Page, panelId: string) {
  return page.locator(`[data-dock-panel-id="${panelId}"] [data-owner-dot]`)
}

async function expectOwner(page: Page, control: Locator, actor: Pick<TestActor, 'displayName' | 'kind' | 'color'>, terminal: boolean) {
  void terminal
  await expect(control).toHaveAttribute('aria-label', `Owner: ${actor.displayName}`, { timeout: 15_000 })
  await expect(control.locator('[data-owner-mark]')).toHaveCSS('background-color', await cssColor(page, actor.color))
}

async function cssColor(page: Page, color: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement('span')
    probe.style.color = value
    return probe.style.color
  }, color)
}

async function detachIntoNewWindow(f: Fixture, panelId: string): Promise<Page> {
  const existing = new Set(f.app.windows())
  expect(await f.page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  await expect.poll(
    () => f.app.windows().some((candidate) => (
      !existing.has(candidate) && !candidate.isClosed() && candidate.url().includes('type=dock')
    )),
    { timeout: 12_000 },
  ).toBe(true)
  const detached = f.app.windows().find((candidate) => (
    !existing.has(candidate) && !candidate.isClosed() && candidate.url().includes('type=dock')
  ))
  expect(detached).toBeDefined()
  await waitForFirstPaint(detached!, '[data-owner-dot]')
  const ownerWindow = await f.app.browserWindow(detached!)
  const ownerWindowId = await ownerWindow.evaluate((win) => win.id)
  await expect.poll(
    () => f.page.evaluate(({ id, owner }) => window.__cateE2E!.windowPanelRoutes().some((panel) =>
      panel.panelId === id && panel.ownerWindowId === owner && panel.ownerWindowType === 'dock'), { id: panelId, owner: ownerWindowId }),
    { timeout: 12_000 },
  ).toBe(true)
  return detached!
}

async function prepareDetachedHandoff(): Promise<{
  fixture: Fixture
  detached: Page
  panelId: string
  actorA: TestActor
  actorB: TestActor
}> {
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as TestActor
  const actorB = JSON.parse(await runCate(f.page, f.terminalB, 'agent', 'whoami', '--json')) as TestActor
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Handoff</title><button id="go">handoff</button>',
    '--name', 'phase-3-5-handoff', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  const detached = await detachIntoNewWindow(f, created.panelId)

  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'phase-3-5-handoff')
  await expect(detached.locator(`[data-agent-cursor][data-actor-id="${actorA.id}"]`)).toHaveCount(1)
  await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), actorA.id)
  expect(await f.page.evaluate(
    (panelId) => window.__cateE2E!.forceReleasePanel(panelId), created.panelId,
  )).toEqual({ ok: true })
  expect(JSON.parse(await runCate(
    f.page, f.terminalB, 'panel', 'claim', created.panelId,
  ))).toMatchObject({ ok: true, owner: actorB.id })
  await runCate(f.page, f.terminalB, 'browser', 'click', '#go', '--panel', 'phase-3-5-handoff')

  return { fixture: f, detached, panelId: created.panelId, actorA, actorB }
}

test('T-E-3.1.01 fresh launch reserves the human colour and gives two agents distinct slots', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actors = await f.page.evaluate(() => window.electronAPI.actorList())
  const human = actors.find((actor) => actor.isSelf)
  const agentA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as { color: string }
  const agentB = JSON.parse(await runCate(f.page, f.terminalB, 'agent', 'whoami', '--json')) as { color: string }
  expect(human?.color).toBe(HUMAN_ACTOR_COLOR)
  expect(ACCENT_COLORS).toContain(agentA.color)
  expect(ACCENT_COLORS).toContain(agentB.color)
  expect(agentA.color).not.toBe(human?.color)
  expect(agentB.color).not.toBe(human?.color)
  expect(agentA.color).not.toBe(agentB.color)
})

// Playwright requires an object pattern before testInfo even though this Electron
// spec deliberately launches no browser fixture.
// eslint-disable-next-line no-empty-pattern
test('T-E-3.1.02 Settings changes the human colour and persists it across restart', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'general' }))
  // General keeps only the person's own color: one button that opens the
  // native color menu (the same choices as the workspace menu).
  await answerNativeMenus(f.app)
  const colorButton = f.page.getByRole('button', { name: 'Change your color', exact: true })
  // Pick the second configured slot; the human starts in the first reserved slot.
  await pickNextMenuItem(f.app, `color:${ACCENT_COLORS[1]}`)
  await colorButton.click()
  const offered = (await menusShown(f.app)).at(-1)!
    .map((item) => item.id).filter((id) => id?.startsWith('color:#'))
  expect(offered).toEqual(ACCENT_COLORS.map((color) => `color:${color}`))
  await expect.poll(() => f.page.evaluate(async () => (
    (await window.electronAPI.actorList()).find((actor) => actor.isSelf)?.color
  ))).toBe(ACCENT_COLORS[1])
  const changed = ACCENT_COLORS[1]
  const [r, g, b] = changed.match(/\w\w/g)!.map((n) => parseInt(n, 16))
  await expect(colorButton.locator('span')).toHaveCSS('background-color', `rgb(${r}, ${g}, ${b})`)
  // Reopening the menu marks the new color as the current one.
  await colorButton.click()
  const reopened = (await menusShown(f.app)).at(-1)!
    .find((item) => item.id === `color:${changed}`)!
  expect(reopened.enabled).toBe(false)
  expect(reopened.label).toContain('✓')

  // Evidence for T-M-3.1.01's agent assessment. The human-confirmation box
  // remains open; these are the real Settings controls under both app themes.
  const themes = await f.page.evaluate(() => window.__cateE2E!.themeIds())
  for (const type of ['dark', 'light'] as const) {
    const theme = themes.find((candidate) => candidate.type === type)
    expect(theme, `a built-in ${type} theme`).toBeDefined()
    await f.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme!.id)
    const screenshot = await f.page.screenshot()
    await testInfo.attach(`T-M-3.1.01-settings-${type}`, {
      body: screenshot,
      contentType: 'image/png',
    })
    saveEvidence(process.env.CATE_PALETTE_EVIDENCE_DIR ?? null, `T-M-3.1.01-settings-${type}.png`, screenshot)
  }

  await closeApp(f.app)
  const relaunched = await launchApp({ userDataDir: f.userData })
  f.app = relaunched.electronApp
  f.page = relaunched.mainWindow
  const persisted = await f.page.evaluate(async () => (
    (await window.electronAPI.actorList()).find((actor) => actor.isSelf)?.color
  ))
  expect(persisted).toBe(changed)
})

test('T-E-3.2.01 human-claimed remote browser action emits the reserved human actor triple', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Human Cursor</title><button id="go">go</button>',
    '--name', 'human-cursor', '--json',
  )) as { panelId: string }
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  const agent = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as { id: string }
  await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), agent.id)
  await node.locator('[data-unfocused-overlay]').click()
  expect(await f.page.evaluate(id => window.__cateE2E!.forceReleasePanel(id), created.panelId)).toEqual({ ok: true })
  expect(await f.page.evaluate(id => window.electronAPI.actorClaimPanel(window.__cateE2E!.selectedWorkspaceId(), id), created.panelId)).toMatchObject({ ok: true })

  const human = await f.page.evaluate(async () => (
    (await window.electronAPI.actorList()).find((actor) => actor.isSelf)
  ))
  const ownership = await f.page.evaluate(id => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId(), id), created.panelId)
  expect(ownership).toMatchObject({ ok: true, owner: expect.stringMatching(/^human:/) })
  const owner = (ownership as { owner: string }).owner
  expect(human).toBeDefined()
  // The renderer's human view has no id by design; owners are 'human:<id>'.
  expect(owner).toMatch(/^human:/)
  expect(human!.color).toBe(HUMAN_ACTOR_COLOR)
  await f.page.evaluate((panelId) => window.__cateE2E!.watchAgentCursor(panelId), created.panelId)
  // D-08: Phase 3 has no production producer for a human-attributed cursor
  // event, so this driver seam substitutes for that producer. The identity
  // asserted below is read independently from the product's actor registry.
  const outcome = await f.page.evaluate(async ({ panelId, actor }) => (
    window.__cateE2E!.driveBrowserWithActor(
      panelId,
      'cate.browser.command',
      { command: ['click', '#go'] },
      actor,
    )
  ), {
    panelId: created.panelId,
    actor: {
      id: owner!,
      displayName: human!.displayName,
      kind: human!.kind,
      color: human!.color,
    },
  })
  expect(outcome.ok).toBe(true)
  let emitted: { actor?: { id: string; displayName: string; kind: string; color: string } } | undefined
  await expect.poll(async () => {
    const events = await f.page.evaluate(
      (panelId) => window.__cateE2E!.agentCursorEvents(panelId),
      created.panelId,
    )
    emitted = events.find((event) => event.actor)
    return emitted?.actor
  }).toBeDefined()
  expect(emitted!.actor!.id).toBe(owner)
  expect(emitted!.actor!.displayName).toBe(human!.displayName)
  expect(emitted!.actor!.kind).toBe(human!.kind)
  expect(emitted!.actor!.color).toBe(human!.color)
})

test('AUX-3.2.04 authenticated CLI browser action on the REQ-011 path reaches the cursor with its product actor', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Agent Cursor</title><button id="go">go</button>',
    '--name', 'agent-cursor', '--json',
  )) as { panelId: string }
  const reported = JSON.parse(await runCate(
    f.page, f.terminalA, 'agent', 'whoami', '--json',
  )) as { id: string; displayName: string; kind: string; color: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await f.page.evaluate((panelId) => window.__cateE2E!.watchAgentCursor(panelId), created.panelId)

  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'agent-cursor')

  let emitted: { actor?: Record<string, unknown> } | undefined
  await expect.poll(async () => {
    const events = await f.page.evaluate(
      (panelId) => window.__cateE2E!.agentCursorEvents(panelId),
      created.panelId,
    )
    emitted = events.find((event) => event.actor)
    return emitted?.actor
  }).toBeDefined()
  expect(Object.keys(emitted!.actor!).sort()).toEqual(['color', 'displayName', 'id', 'kind'])
  expect(emitted!.actor).toEqual({
    id: reported.id,
    displayName: reported.displayName,
    kind: reported.kind,
    color: reported.color,
  })
})

test('T-E-3.2.02 real page-area click emits only the actor-less release event', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Human Click</title><button>click me</button>',
    '--name', 'human-click', '--json',
  )) as { panelId: string }
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  await node.locator('[data-unfocused-overlay]').click()
  await f.page.evaluate((panelId) => window.__cateE2E!.watchAgentCursor(panelId), created.panelId)

  await node.locator('[data-browser-native-view]').click({ position: { x: 20, y: 20 } })

  await expect.poll(() => f.page.evaluate(
    (panelId) => window.__cateE2E!.agentCursorEvents(panelId),
    created.panelId,
  )).toEqual([{ kind: 'done', label: '' }])
})

test('T-E-3.3.01 two real agents render their own stored cursor colour and identity', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const actorB = JSON.parse(await runCate(f.page, f.terminalB, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const panelA = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Cursor A</title><button id="go-a">go A</button>',
    '--name', 'cursor-a', '--json',
  )) as { panelId: string }
  const panelB = JSON.parse(await runCate(
    f.page, f.terminalB, 'browser', 'open',
    'data:text/html,<title>Cursor B</title><button id="go-b">go B</button>',
    '--name', 'cursor-b', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await f.page.evaluate(([a, b]) => {
    window.__cateE2E!.watchAgentCursor(a)
    window.__cateE2E!.watchAgentCursor(b)
  }, [panelA.panelId, panelB.panelId])
  await runCate(f.page, f.terminalA, 'browser', 'click', '#go-a', '--panel', 'cursor-a')
  await runCate(f.page, f.terminalB, 'browser', 'click', '#go-b', '--panel', 'cursor-b')

  await expect.poll(() => f.page.evaluate(([a, b]) => ({
    a: window.__cateE2E!.agentCursorEvents(a),
    b: window.__cateE2E!.agentCursorEvents(b),
  }), [panelA.panelId, panelB.panelId]), { message: 'cursor channel must include positioned response events' }).toMatchObject({
    a: expect.arrayContaining([expect.objectContaining({ actor: expect.any(Object), x: expect.any(Number), y: expect.any(Number) })]),
    b: expect.arrayContaining([expect.objectContaining({ actor: expect.any(Object), x: expect.any(Number), y: expect.any(Number) })]),
  })

  for (const [panel, actor] of [[panelA, actorA], [panelB, actorB]] as const) {
    const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panel.panelId)
    expect(nodeId).not.toBeNull()
    const marker = f.page.locator(`[data-node-id="${nodeId}"] [data-agent-cursor][data-actor-id="${actor.id}"]`)
    const identity = f.page.locator(`[data-node-id="${nodeId}"] [data-agent-cursor-chip][data-actor-id="${actor.id}"]`)
    await expect(marker.locator('path')).toHaveAttribute('fill', actor.color)
    await expect(identity).toContainText(actor.displayName)
  }
  expect(actorA.color).not.toBe(actorB.color)
})

test('T-E-3.3.02 a real human page click clears a live agent cursor and visibility', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const panel = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Release Cursor</title><button id="go">go</button>',
    '--name', 'release-cursor', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'release-cursor')
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panel.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  await expect(node.locator('[data-agent-cursor]')).toHaveCount(1)
  await node.locator('[data-unfocused-overlay]').click()
  await node.locator('[data-browser-native-view]').click({ position: { x: 20, y: 20 } })
  await expect(node.locator('[data-agent-cursor]')).toHaveCount(0)
  await expect(node.locator('[data-agent-cursor-layer]')).toHaveAttribute('data-visible', 'false')
})

test('T-E-3.3.03 typing shows only the type verb and never the entered value', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const panel = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Login</title><label>Password<input id="secret" type="password"></label>',
    '--name', 'login-form', '--json',
  )) as { panelId: string }
  const actor = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as { id: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await f.page.evaluate((panelId) => window.__cateE2E!.watchAgentCursor(panelId), panel.panelId)
  // Bash/readline can expose the input command in the terminal DOM, and the
  // CLI returns the typed value on stdout. Keep those sources out of the
  // full-window check while still sending the real browser command.
  const typed = await runInCateTerminal(f.page, f.terminalA,
    `${cate('browser', 'type', '#secret')} 'private'' value' --panel login-form >/dev/null`,
  )
  expect(typed.code, typed.output).toBe(0)
  await expect.poll(() => f.page.evaluate(
    (panelId) => window.__cateE2E!.agentCursorEvents(panelId), panel.panelId,
  )).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'type', actor: expect.any(Object), x: expect.any(Number), y: expect.any(Number) }),
  ]))
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panel.panelId)
  expect(nodeId).not.toBeNull()
  const identity = f.page.locator(`[data-node-id="${nodeId}"] [data-agent-cursor-chip][data-actor-id="${actor.id}"]`)
  await expect(identity).toContainText('type')
  await expect(f.page.locator('body')).not.toContainText('private value')
})

// Playwright requires an object pattern before testInfo even though this Electron
// spec deliberately launches no browser fixture.
// eslint-disable-next-line no-empty-pattern
test('AUX-3.3.03 captures T-M-3.3.01 and T-M-3.3.02 zoom and collision evidence', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; kind: 'agent'; color: string
  }
  const actorB = JSON.parse(await runCate(f.page, f.terminalB, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; kind: 'agent'; color: string
  }
  const actorC = {
    id: 'agent:synthetic:reviewer', displayName: 'Reviewer', kind: 'agent' as const,
    color: ACCENT_COLORS.find((color) => color !== actorA.color && color !== actorB.color)!,
  }
  const panel = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    `data:text/html,${encodeURIComponent(`
        <title>Three Actor Cursors</title>
        <style>body{display:flex;gap:28px;padding:90px;background:#f5f3ed}button{width:120px;height:54px}</style>
        <button id="one">First target</button><button id="two">Second target</button><button id="three">Third target</button>
      `)}`,
    '--name', 'three-actor-cursors', '--json',
  )) as { panelId: string }
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panel.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), panel.panelId)).toBe(true)

  for (const [actor, selector] of [[actorA, '#one'], [actorB, '#two'], [actorC, '#three']] as const) {
    const result = await f.page.evaluate(async ({ panelId, actor, selector }) => (
      window.__cateE2E!.driveBrowserWithActor(panelId, 'cate.browser.command', { command: ['click', selector] }, actor)
    ), { panelId: panel.panelId, actor, selector })
    expect(result.ok).toBe(true)
  }
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  await expect(node.locator('[data-agent-cursor-chip]')).toHaveCount(3)

  const evidenceDir = evidenceDirectory('phase-3.3')
  // 0.3 is ZOOM_MIN. Under D-11 the chip holds a constant on-screen size while the
  // target rect still shrinks with the canvas, so this is where REQ-021's criterion 1
  // (chip must not cover the target) and the invariance rule are judged against each
  // other. Capturing only down to 0.5 left the worst legal zoom unreviewed.
  for (const zoom of [1, 0.75, 0.5, 0.3]) {
    await f.page.evaluate((value) => window.__cateE2E!.setZoom(value), zoom)
    await settleCamera(f.page)
    const image = await f.page.screenshot()
    const name = `T-M-3.3-cursors-zoom-${String(zoom).replace('.', '-')}.png`
    saveEvidence(evidenceDir, name, image)
    await testInfo.attach(name, { body: image, contentType: 'image/png' })
  }
})

// Playwright requires an object pattern before testInfo even though this Electron
// spec deliberately launches no browser fixture.
// eslint-disable-next-line no-empty-pattern
test('T-E-2.6.01 owner badge and swatch follow force-release and a third actor claim live',
  { annotation: { type: 'covers', description: 'T-E-3.4.02' } },
  async ({}, testInfo) => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const terminalC = await readyActorTerminal(f.page, { x: 680, y: 120 })
  const actorC = JSON.parse(await runCate(f.page, terminalC, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Research</title><main>research</main>', '--name', 'research-1', '--json',
  )) as { panelId: string }
  const second = JSON.parse(await runCate(
    f.page, f.terminalB, 'browser', 'open',
    'data:text/html,<title>Sources</title><main id="proof-b">source scan live</main>',
    '--name', 'source-scan', '--json',
  )) as { panelId: string }
  const third = JSON.parse(await runCate(
    f.page, terminalC, 'browser', 'open',
    'data:text/html,<title>google.com/results</title><main id="proof-c">draft live</main>',
    '--name', 'competitor-research', '--json',
  )) as { panelId: string }
  const badge = await ownerBadge(f.page, created.panelId)
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${actorA.displayName}`, { timeout: 10_000 })
  await expect(badge.locator('[data-owner-mark]')).toHaveCSS('background-color', await f.page.evaluate((color) => {
    const probe = document.createElement('span')
    probe.style.color = color
    return probe.style.color
  }, actorA.color))

  await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), actorA.id)
  expect(await f.page.evaluate(
    (id) => window.__cateE2E!.forceReleasePanel(id), created.panelId,
  )).toEqual({ ok: true })
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${(await f.page.evaluate(() => window.electronAPI.actorList())).find(a => a.isSelf)!.displayName}`, { timeout: 10_000 })

  await runCate(f.page, terminalC, 'panel', 'claim', created.panelId)
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${actorC.displayName}`, { timeout: 10_000 })
  await expect(badge.locator('[data-owner-mark]')).toHaveCSS('background-color', await f.page.evaluate((color) => {
    const probe = document.createElement('span')
    probe.style.color = color
    return probe.style.color
  }, actorC.color))

  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.browserText(id, '#proof-b'), second.panelId),
    { timeout: 20_000 },
  ).toBe('source scan live')
  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.browserText(id, '#proof-c'), third.panelId),
    { timeout: 20_000 },
  ).toBe('draft live')
  await f.page.evaluate((panelIds) => {
    const points = [{ x: 20, y: 20 }, { x: 590, y: 20 }, { x: 20, y: 440 }]
    panelIds.forEach((panelId, index) => {
      const nodeId = window.__cateE2E!.nodeForPanel(panelId)
      window.__cateE2E!.moveNode(nodeId!, points[index])
    })
    window.__cateE2E!.setZoom(0.75)
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, [created.panelId, second.panelId, third.panelId])
  const screenshot = testInfo.outputPath('phase-2.6-three-agent-panels.png')
  await f.page.screenshot({ path: screenshot })
  await testInfo.attach('phase-2.6 manual assessment', { path: screenshot, contentType: 'image/png' })
})

test('T-E-3.4.01 browser, terminal, and coding-agent panels show owner badges without a click', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const terminalActor = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const terminalPanel = await f.page.evaluate((nodeId) => (
    window.__cateE2E!.nodes().find((node) => node.id === nodeId)?.panelId ?? nodeId
  ), f.terminalA)
  expect(JSON.parse(await runCate(f.page, f.terminalA, 'panel', 'claim', terminalPanel))).toMatchObject({ ok: true })
  const browser = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Badge Browser</title><main>browser</main>',
    '--name', 'badge-browser', '--json',
  )) as { panelId: string }
  await installFauxResponder(f, `() => fauxAssistantMessage('Ready.')`)
  const { panelId: agentPanel } = await startPiPanel(f, { x: 820, y: 120 }, 'Identify this chat')
  const panelIds = [browser.panelId, terminalPanel, agentPanel]
  await f.page.evaluate((ids) => {
    const points = [{ x: 30, y: 30 }, { x: 570, y: 30 }, { x: 30, y: 430 }]
    ids.forEach((panelId, index) => {
      const nodeId = window.__cateE2E!.nodeForPanel(panelId)
      window.__cateE2E!.moveNode(nodeId!, points[index])
    })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
    window.__cateE2E!.setZoom(0.75)
  }, panelIds)
  for (const panelId of [browser.panelId, terminalPanel]) {
    const terminal = panelId === terminalPanel
    const control = await ownerControl(f.page, panelId, terminal)
    await expectOwner(f.page, control, { ...terminalActor, kind: 'agent' }, terminal)
  }
  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null, agentPanel),
    { timeout: 15_000 },
  ).not.toBeNull()
  const piOwnerId = await f.page.evaluate(
    (id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null,
    agentPanel,
  )
  const piActor = await f.page.evaluate(async (actorId) => (
    (await window.electronAPI.actorList()).find((actor) => actor.id === actorId)
  ), piOwnerId)
  expect(piActor).toBeDefined()
  const agentBadge = await ownerBadge(f.page, agentPanel)
  await expect(agentBadge).toHaveAttribute('aria-label', `Owner: ${piActor!.displayName}`, { timeout: 15_000 })
  await expect(agentBadge).not.toContainText('Unclaimed')
  await expect(agentBadge.locator('[data-owner-mark]')).toHaveCSS(
    'background-color',
    await cssColor(f.page, piActor!.color),
  )
})

test('T-E-3.4.03 a colour override updates every mounted badge for one actor without restart', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actor = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string; color: string
  }
  const browser = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Shared Badge Colour</title><button id="go">go</button>',
    '--name', 'shared-badge-colour', '--json',
  )) as { panelId: string }
  const secondBrowser = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Second Shared Badge</title><main>second browser</main>',
    '--name', 'second-shared-badge', '--json',
  )) as { panelId: string }

  const terminalPanel = await f.page.evaluate((nodeId) => (
    window.__cateE2E!.nodes().find((node) => node.id === nodeId)?.panelId ?? nodeId
  ), f.terminalA)
  expect(JSON.parse(await runCate(f.page, f.terminalA, 'panel', 'claim', terminalPanel))).toMatchObject({ ok: true })
  await installFauxResponder(f, `() => fauxAssistantMessage('Ready.')`)
  const { panelId: agentPanel } = await startPiPanel(f, { x: 820, y: 120 }, 'Identify this chat')
  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null, agentPanel),
    { timeout: 15_000 },
  ).not.toBeNull()
  const piOwnerId = await f.page.evaluate(
    (id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null,
    agentPanel,
  )
  // The Pi dot identifies its own chat actor; a different panel claim must not recolor it.

  const panelIds = [browser.panelId, secondBrowser.panelId, terminalPanel, agentPanel]
  await f.page.evaluate((ids) => {
    const points = [{ x: 30, y: 30 }, { x: 570, y: 30 }, { x: 30, y: 430 }, { x: 570, y: 430 }]
    ids.forEach((panelId, index) => {
      const nodeId = window.__cateE2E!.nodeForPanel(panelId)
      window.__cateE2E!.moveNode(nodeId!, points[index])
    })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
    window.__cateE2E!.setZoom(0.65)
  }, panelIds)
  const own = (await f.page.evaluate(() => window.electronAPI.actorList())).find(a => a.id === piOwnerId)!
  const owners = new Map<string, Pick<TestActor, 'displayName' | 'kind' | 'color'>>(panelIds.map(id => [id, { ...actor, kind: 'agent' as const }]))
  owners.set(agentPanel, own)
  for (const panelId of panelIds) {
    const terminal = panelId === terminalPanel
    const control = await ownerControl(f.page, panelId, terminal)
    await expectOwner(f.page, control, owners.get(panelId)!, terminal)
  }
  const nextColor = ACCENT_COLORS.find((color) => color !== actor.color)!
  const changed = await f.page.evaluate(
    ({ actorId, color }) => window.__cateE2E!.actorColorSet(actorId, color),
    { actorId: actor.id, color: nextColor },
  )
  expect(changed.ok).toBe(true)
  expect(changed.actor).toEqual({
    id: actor.id,
    displayName: actor.displayName,
    kind: 'agent',
    color: nextColor,
    createdAt: expect.any(String),
    startedBy: { kind: 'actor', actorId: expect.stringMatching(/^human:/) },
    host: 'terminal',
    workspaceId: await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()),
  })
  for (const id of [browser.panelId, secondBrowser.panelId, terminalPanel]) owners.set(id, { ...actor, kind: 'agent', color: nextColor })
  for (const panelId of panelIds) {
    const terminal = panelId === terminalPanel
    const control = await ownerControl(f.page, panelId, terminal)
    await expectOwner(f.page, control, owners.get(panelId)!, terminal)
  }

  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await f.page.evaluate((panelId) => window.__cateE2E!.watchAgentCursor(panelId), browser.panelId)
  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'shared-badge-colour')
  const browserNodeId = await f.page.evaluate((panelId) => window.__cateE2E!.nodeForPanel(panelId), browser.panelId)
  expect(browserNodeId).not.toBeNull()
  const pointer = f.page.locator(
    `[data-node-id="${browserNodeId}"] [data-agent-cursor][data-actor-id="${actor.id}"] path`,
  )
  await expect(pointer).toHaveAttribute('fill', nextColor, { timeout: 10_000 })
})

// Feeds manual case T-M-3.1.01. The capture command must not overwrite other
// manual-verdict images while refreshing the two 8px badge strips.
// eslint-disable-next-line no-empty-pattern
test('AUX-3.5.12 captures all eight badge colours in dark and light themes', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const evidenceDir = evidenceDirectory('phase-3.4')
  for (const themeType of ['dark', 'light'] as const) {
    const theme = (await f.page.evaluate(() => window.__cateE2E!.themeIds())).find((item) => item.type === themeType)!
    await f.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme.id)
    const surface = await f.page.evaluate(() => (
      getComputedStyle(document.documentElement).getPropertyValue('--surface-1').trim()
    ))
    const palette = ACCENT_PALETTE.map((slot) => ({
      name: slot.nameKey,
      ...actorColorPresentation(slot.workspace, surface),
    }))
    await f.page.evaluate((entries) => {
      document.querySelector('[data-badge-swatch-evidence]')?.remove()
      const preview = document.createElement('div')
      preview.dataset.badgeSwatchEvidence = 'true'
      Object.assign(preview.style, {
        position: 'fixed', left: '24px', top: '24px', zIndex: '2147483647',
        display: 'flex', gap: '12px', padding: '16px', borderRadius: '10px',
        background: 'var(--surface-1)', color: 'var(--text-primary)',
      })
      for (const entry of entries) {
        const item = document.createElement('div')
        Object.assign(item.style, { display: 'flex', alignItems: 'center', gap: '5px' })
        const swatch = document.createElement('span')
        swatch.dataset.panelOwnerSwatch = 'true'
        Object.assign(swatch.style, {
          display: 'block', width: '8px', height: '8px', flex: '0 0 8px',
          borderRadius: '9999px', border: `1px solid ${entry.outline}`,
          backgroundColor: entry.fill,
        })
        const label = document.createElement('span')
        label.textContent = entry.name
        Object.assign(label.style, { font: '12px sans-serif' })
        item.append(swatch, label)
        preview.append(item)
      }
      document.body.append(preview)
    }, palette)
    const name = `T-M-3.1.01-badge-8px-${themeType}.png`
    await expect(f.page.locator('[data-badge-swatch-evidence]')).toBeVisible()
    const image = await f.page.locator('[data-badge-swatch-evidence]').screenshot()
    saveEvidence(evidenceDir, name, image)
    await testInfo.attach(name, { body: image, contentType: 'image/png' })
    await f.page.evaluate(() => document.querySelector('[data-badge-swatch-evidence]')?.remove())
  }
})

// Playwright requires an object pattern before testInfo even though this Electron
// spec deliberately launches no browser fixture.
// eslint-disable-next-line no-empty-pattern
test('AUX-3.4.02 captures terminal owner-dot evidence across zoom, theme, and search states', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const nodeId = f.terminalA
  const panelId = await f.page.evaluate((id) => (
    window.__cateE2E!.nodes().find((node) => node.id === id)?.panelId ?? id
  ), nodeId)
  await expect.poll(() => f.page.evaluate(id => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId()!, id), panelId), { timeout: 15000 }).toMatchObject({ ok: true })
  await runCate(f.page, f.terminalA, 'panel', 'claim', panelId)
  await expect(await terminalOwnerDot(f.page, panelId)).toBeVisible({ timeout: 15_000 })
  await f.page.evaluate((id) => {
    window.__cateE2E!.moveNode(id, { x: 80, y: 80 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId)
  const evidenceDir = evidenceDirectory('phase-3.4')
  for (const themeType of ['dark', 'light'] as const) {
    const theme = (await f.page.evaluate(() => window.__cateE2E!.themeIds())).find((item) => item.type === themeType)!
    await f.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme.id)
    for (const zoom of [1, 0.75]) {
      await f.page.evaluate((value) => window.__cateE2E!.setZoom(value), zoom)
      for (const state of [{ open: false, label: 'search-closed' }, { open: true, label: 'search-open' }]) {
        await setTerminalSearch(f.page, nodeId, state.open)
        await expect(await terminalOwnerDot(f.page, panelId)).toBeVisible()
        const name = `T-M-3.4.01-terminal-${themeType}-zoom-${String(zoom).replace('.', '-')}-${state.label}.png`
        const screenshot = await f.page.locator(`[data-node-id="${nodeId}"]`).screenshot()
        saveEvidence(evidenceDir, name, screenshot)
        await testInfo.attach(name, { body: screenshot, contentType: 'image/png' })
        await setTerminalSearch(f.page, nodeId, false)
      }
    }
  }
})

test('T-E-2.6.02 human force-release plus claim updates the badge to Matt (human)', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as {
    id: string; displayName: string
  }
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Human Handoff</title><main>handoff</main>',
    '--name', 'human-handoff', '--json',
  )) as { panelId: string }
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  const badge = node.locator('[data-dock-panel-id] [data-owner-dot]')
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${actorA.displayName}`, { timeout: 10_000 })

  await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), actorA.id)
  await node.locator('[data-unfocused-overlay]').click()
  expect(await f.page.evaluate(id => window.__cateE2E!.forceReleasePanel(id), created.panelId)).toEqual({ ok: true })
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${(await f.page.evaluate(() => window.electronAPI.actorList())).find(a => a.isSelf)!.displayName}`, { timeout: 10_000 })

  const humanName = await f.page.evaluate(async () => (
    (await window.electronAPI.actorList()).find((actor) => actor.isSelf)?.displayName
  ))
  expect(humanName).toBeTruthy()
  const ownerOf = () => f.page.evaluate(async (id) => {
    const result = await window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId(), id)
    return result.ok ? result.owner ?? null : null
  }, created.panelId)
  await expect.poll(ownerOf).not.toBe(actorA.id)
  expect(await f.page.evaluate(id => window.electronAPI.actorClaimPanel(window.__cateE2E!.selectedWorkspaceId(), id), created.panelId)).toMatchObject({ ok: true })
  await expect.poll(async () => String(await ownerOf())).toMatch(/^human:/)
  // REQ-036 / D-117: the human ownership label is now “· you”; preserve the handoff assertions.
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${humanName}`, { timeout: 10_000 })
})

test('T-E-2.6.03 detached browser accepts a claimed agent navigate round trip', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Before</title><main>before</main>', '--name', 'detached-1', '--json',
  )) as { panelId: string }
  const detached = await detachIntoNewWindow(f, created.panelId)

  const output = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'navigate',
    'data:text/html,<title>Detached Success</title><main>navigated</main>',
    '--panel', 'detached-1', '--json',
  )) as { panelId: string; url: string }
  expect(output).toEqual({
    panelId: created.panelId,
    url: 'data:text/html,<title>Detached Success</title><main>navigated</main>',
  })
  await expect(detached.locator(`[data-panel-host="${created.panelId}"] [data-browser-address] input`))
    .toHaveValue(output.url)
})

test('T-E-3.5.01 detached browser renders the driving actor cursor colour and identity chip', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actor = JSON.parse(await runCate(
    f.page, f.terminalA, 'agent', 'whoami', '--json',
  )) as TestActor
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Detached Cursor</title><button id="go">go</button>',
    '--name', 'detached-cursor', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  const detached = await detachIntoNewWindow(f, created.panelId)

  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'detached-cursor')

  const marker = detached.locator(`[data-agent-cursor][data-actor-id="${actor.id}"]`)
  const chip = detached.locator(`[data-agent-cursor-chip][data-actor-id="${actor.id}"]`)
  await expect(marker.locator('path')).toHaveAttribute('fill', actor.color)
  await expect(chip).toContainText(actor.displayName)
  await expect(chip).toContainText('click')
})

test('T-E-3.5.02 detaching with a live cursor leaves no stale cursor in the main window', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  const actor = JSON.parse(await runCate(
    f.page, f.terminalA, 'agent', 'whoami', '--json',
  )) as TestActor
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Detach Mid Action</title><button id="go">go</button>',
    '--name', 'detach-mid-action', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  await runCate(f.page, f.terminalA, 'browser', 'click', '#go', '--panel', 'detach-mid-action')
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await expect(f.page.locator(
    `[data-node-id="${nodeId}"] [data-agent-cursor][data-actor-id="${actor.id}"]`,
  )).toHaveCount(1)

  const detached = await detachIntoNewWindow(f, created.panelId)

  await expect(f.page.locator(`[data-agent-cursor][data-actor-id="${actor.id}"]`)).toHaveCount(0)
  await expect(detached.locator(`[data-agent-cursor][data-actor-id="${actor.id}"]`)).toHaveCount(0)
})

test('T-E-3.5.03 detached browser, terminal, and coding-agent badges resolve colour; the browser and terminal badges update on claim while the coding-agent dot stays with its chat', async () => {
  test.setTimeout(240_000)
  const f = await fixture()
  openFixture = f
  const actorA = JSON.parse(await runCate(
    f.page, f.terminalA, 'agent', 'whoami', '--json',
  )) as TestActor
  const actorB = JSON.parse(await runCate(
    f.page, f.terminalB, 'agent', 'whoami', '--json',
  )) as TestActor
  const browser = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Detached Badge</title><main>browser</main>',
    '--name', 'detached-badge', '--json',
  )) as { panelId: string }
  const terminalPanel = await f.page.evaluate((nodeId) => (
    window.__cateE2E!.nodes().find((node) => node.id === nodeId)?.panelId ?? nodeId
  ), f.terminalA)
  expect(JSON.parse(await runCate(
    f.page, f.terminalA, 'panel', 'claim', terminalPanel,
  ))).toMatchObject({ ok: true, owner: actorA.id })
  await installFauxResponder(f, `() => fauxAssistantMessage('Ready.')`)
  const { panelId: agentPanel } = await startPiPanel(f, { x: 820, y: 120 }, 'Identify this chat')
  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null, agentPanel),
    { timeout: 15_000 },
  ).not.toBeNull()
  const piOwnerId = await f.page.evaluate(
    (id) => window.__cateE2E!.panelIdentity(id)?.owner ?? null,
    agentPanel,
  )
  const piActor = await f.page.evaluate(async (actorId) => (
    (await window.electronAPI.actorList()).find((actor) => actor.id === actorId)
  ), piOwnerId)
  expect(piActor).toBeDefined()

  const browserWindow = await detachIntoNewWindow(f, browser.panelId)
  const terminalWindow = await detachIntoNewWindow(f, terminalPanel)
  const agentWindow = await detachIntoNewWindow(f, agentPanel)
  const cases = [
    { page: browserWindow, panelId: browser.panelId, owner: actorA, after: actorB },
    { page: terminalWindow, panelId: terminalPanel, owner: actorA, after: actorB },
    { page: agentWindow, panelId: agentPanel, owner: piActor!, after: piActor! },
  ]
  for (const entry of cases) {
    const terminal = entry.panelId === terminalPanel
    const control = await ownerControl(entry.page, entry.panelId, terminal, true)
    await expectOwner(entry.page, control, entry.owner, terminal)
  }

  await f.page.evaluate(([a, pi]: [string, string]) => Promise.all([
    window.__cateE2E!.actorActivitySet(a, 'idle'),
    window.__cateE2E!.actorActivitySet(pi, 'idle'),
  ]), [actorA.id, piActor!.id] as [string, string])
  for (const entry of cases) {
    expect(await f.page.evaluate(
      (panelId) => window.__cateE2E!.forceReleasePanel(panelId), entry.panelId,
    )).toEqual({ ok: true })
    expect(JSON.parse(await runCate(
      f.page, f.terminalB, 'panel', 'claim', entry.panelId,
    ))).toMatchObject({ ok: true, owner: actorB.id })
    const terminal = entry.panelId === terminalPanel
    const control = await ownerControl(entry.page, entry.panelId, terminal, true)
    await expectOwner(entry.page, control, entry.after, terminal)
  }
  const control = await terminalOwnerDot(terminalWindow, terminalPanel)
  await control.click()
  const card = terminalWindow.getByRole('dialog', { name: 'Owner card' })
  await expect(card.locator('[data-owner-section="Owner"]')).toContainText(actorB.displayName)
  const rows = card.locator('[data-owner-history-row]')
  const human = (await terminalWindow.evaluate(() => window.electronAPI.actorList())).find(actor => actor.kind === 'human')!
  await expect(rows.filter({ hasText: `New owner ${human.displayName} (released)` })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'claimed' })).toHaveCount(0)
  await expect(card.locator('[data-owner-section="Owner"] [data-owner-mark]')).toHaveCSS('background-color', await cssColor(terminalWindow, actorB.color))
  await terminalWindow.keyboard.press('Escape')
})

test('T-E-3.5.04 handoff replaces the badge and cursor without retaining actor A', async () => {
  test.setTimeout(180_000)
  const handoff = await prepareDetachedHandoff()
  const badge = handoff.detached.locator('[data-dock-panel-id] [data-owner-dot]')
  await expect(badge).toHaveAttribute('aria-label', `Owner: ${handoff.actorB.displayName}`, { timeout: 15_000 })
  await expect(badge.locator('[data-owner-mark]')).toHaveCSS(
    'background-color',
    await cssColor(handoff.detached, handoff.actorB.color),
  )
  const cursorB = handoff.detached.locator(
    `[data-agent-cursor][data-actor-id="${handoff.actorB.id}"]`,
  )
  await expect(cursorB.locator('path')).toHaveAttribute('fill', handoff.actorB.color)
  await expect(handoff.detached.locator(
    `[data-agent-cursor-chip][data-actor-id="${handoff.actorB.id}"]`,
  )).toContainText(handoff.actorB.displayName)
  await expect(handoff.detached.locator(
    `[data-agent-cursor][data-actor-id="${handoff.actorA.id}"]`,
  )).toHaveCount(0)
})

test('T-E-3.5.05 displaced actor receives claim-released-by-human after actor B claims', async () => {
  test.setTimeout(180_000)
  const handoff = await prepareDetachedHandoff()
  const rejected = await runInCateTerminal(
    handoff.fixture.page,
    handoff.fixture.terminalA,
    cate('browser', 'click', '#go', '--panel', 'phase-3-5-handoff', '--json'),
  )
  expect(rejected.code).not.toBe(0)
  expect(rejected.output).toContain(': claim-released-by-human:')
})

test('T-E-3.5.06 handoff history shows both actors with their stored colours', async () => {
  test.setTimeout(180_000)
  const handoff = await prepareDetachedHandoff()
  const badge = handoff.detached.locator('[data-dock-panel-id] [data-owner-dot]')
  await badge.click()
  const card = handoff.detached.getByRole('dialog', { name: 'Owner card' })
  await expect(card.locator('[data-owner-section="Owner"]')).toContainText(handoff.actorB.displayName)
  const rows = card.locator('[data-owner-history-row]')
  const human = (await handoff.detached.evaluate(() => window.electronAPI.actorList())).find(actor => actor.kind === 'human')!
  await expect(rows.filter({ hasText: `New owner ${human.displayName} (released)` })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'claimed' })).toHaveCount(0)
  // The " ·" label separator keeps auto-numbered names apart: hasText is a
  // substring match, so bare "Claude Code" would also catch actor B's
  // "Claude Code 2 · click" row (colliding defaults get a " 2" suffix).
  const rowA = rows.filter({ hasText: `${handoff.actorA.displayName} ·` }).first()
  await expect(rowA.locator('[data-owner-mark]')).toHaveCSS('background-color', await cssColor(handoff.detached, handoff.actorA.color))
  const rowB = rows.filter({ hasText: `${handoff.actorB.displayName} ·` }).first()
  await expect(rowB.locator('[data-owner-mark]')).toHaveCSS('background-color', await cssColor(handoff.detached, handoff.actorB.color))
  await expect(card.locator('[data-owner-section="Owner"] [data-owner-mark]')).toHaveCSS('background-color', await cssColor(handoff.detached, handoff.actorB.color))
})

// Playwright requires an object pattern before testInfo even though this Electron
// spec deliberately launches no browser fixture.
// eslint-disable-next-line no-empty-pattern
test('AUX-3.5.03 captures the real two-actor session and text-only simulation evidence', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const f = await fixture()
  openFixture = f
  await runCate(f.page, f.terminalA, 'agent', 'name', 'Researcher')
  await runCate(f.page, f.terminalB, 'agent', 'name', 'Analyst')
  const actorA = JSON.parse(await runCate(f.page, f.terminalA, 'agent', 'whoami', '--json')) as TestActor
  const actorB = JSON.parse(await runCate(f.page, f.terminalB, 'agent', 'whoami', '--json')) as TestActor
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    'data:text/html,<title>Research Session</title><main><button id="source">Review source</button><button id="summary">Draft summary</button></main>',
    '--name', 'manual-research-session', '--json',
  )) as { panelId: string }
  await f.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // x clears the floating Workspace flyout (rail 40 + 220 wide), open by default.
    window.__cateE2E!.moveNode(id, { x: 480, y: 40 })
    window.__cateE2E!.setViewport({ x: 0, y: 0 })
  }, nodeId!)
  await runCate(f.page, f.terminalA, 'browser', 'click', '#source', '--panel', 'manual-research-session')

  const evidenceDir = evidenceDirectory('phase-3.5')
  const capture = async (page: Page, name: string): Promise<void> => {
    const image = await page.screenshot()
    saveEvidence(evidenceDir, name, image)
    await testInfo.attach(name, { body: image, contentType: 'image/png' })
  }

  for (const zoom of [1, 0.75]) {
    await f.page.evaluate((value) => window.__cateE2E!.setZoom(value), zoom)
    await capture(f.page, `T-M-3.5.01-researcher-main-zoom-${String(zoom).replace('.', '-')}.png`)
  }

  const detached = await detachIntoNewWindow(f, created.panelId)
  await runCate(f.page, f.terminalA, 'browser', 'click', '#source', '--panel', 'manual-research-session')
  await expect(detached.locator(`[data-agent-cursor-chip][data-actor-id="${actorA.id}"]`)).toContainText('Researcher')
  await capture(detached, 'T-M-3.5.01-researcher-detached-before-handoff.png')

  await f.page.evaluate((id) => window.__cateE2E!.actorActivitySet(id, 'idle'), actorA.id)
  expect(await f.page.evaluate(
    (panelId) => window.__cateE2E!.forceReleasePanel(panelId), created.panelId,
  )).toEqual({ ok: true })
  expect(JSON.parse(await runCate(
    f.page, f.terminalB, 'panel', 'claim', created.panelId,
  ))).toMatchObject({ ok: true, owner: actorB.id })
  await runCate(f.page, f.terminalB, 'browser', 'click', '#summary', '--panel', 'manual-research-session')
  await expect(detached.locator(`[data-agent-cursor-chip][data-actor-id="${actorB.id}"]`)).toContainText('Analyst')
  await expect(detached.locator(`[data-agent-cursor][data-actor-id="${actorA.id}"]`)).toHaveCount(0)
  await capture(detached, 'T-M-3.5.01-analyst-detached-after-handoff.png')

  await detached.evaluate(() => { document.documentElement.style.filter = 'grayscale(1)' })
  await expect(detached.locator(`[data-agent-cursor-chip][data-actor-id="${actorB.id}"]`)).toContainText('Analyst')
  await expect(detached.locator('[data-dock-panel-id] [data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Analyst')
  await capture(detached, 'T-M-3.5.02-analyst-detached-grayscale.png')
})

test('T-E-2.6.04 agent-opened browser renders live content without a page-area click', async () => {
  test.setTimeout(180_000)
  const f = await fixture()
  openFixture = f
  await f.app.evaluate(({ ipcMain }) => {
    const layouts: Record<string, { visible: boolean }> = {}
    ;(globalThis as unknown as { __cateBrowserLayouts: typeof layouts }).__cateBrowserLayouts = layouts
    ipcMain.on('browserView:bounds', (_event, panelId: string, _webContentsId: number, layout: { visible: boolean }) => {
      layouts[panelId] = layout
    })
  })
  const targetUrl = 'data:text/html,<title>Live Immediately</title><main id="proof">agent-live-proof</main>'
  const created = JSON.parse(await runCate(
    f.page, f.terminalA, 'browser', 'open',
    targetUrl,
    '--name', 'research-1', '--json',
  )) as { panelId: string }

  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.browserReady(id), created.panelId),
    { timeout: 20_000 },
  ).toBe(true)
  await expect.poll(
    () => f.page.evaluate((id) => window.__cateE2E!.browserText(id, '#proof'), created.panelId),
    { timeout: 20_000 },
  ).toBe('agent-live-proof')
  const nodeId = await f.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), created.panelId)
  expect(nodeId).not.toBeNull()
  await f.page.evaluate((id) => {
    // A collision can shift the browser beyond the requested position.
    const h = window.__cateE2E!
    const { origin } = h.nodes().find(n => n.id === id)!
    h.setZoom(1, true)
    h.resizeNode(id, { width: 660, height: 490 })
    h.setViewport({ x: 32 - origin.x, y: 40 - origin.y })
  }, nodeId!)
  await expect(f.page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)).toHaveCount(1)
  await expect.poll(() => f.app.evaluate((_electron, panelId) => (
    (globalThis as unknown as { __cateBrowserLayouts: Record<string, { visible: boolean }> })
      .__cateBrowserLayouts[panelId]?.visible
  ), created.panelId)).toBe(true)
})
