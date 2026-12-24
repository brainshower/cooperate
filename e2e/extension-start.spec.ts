// Extensions — saying up front that you want an extension: the starter and the palette's Build an extension… — Phase 18, stage 3-app-building, 3a (REQ-004)
// Test Plan: extensions §4.1.4
// The starter on an empty chat and the palette command both turn on Build an
// extension mode, and the first message reaches the agent with the instruction
// to load the app-building skill (the scripted agent, EXTENSION_AGENT, answers
// "[build mode on]" when `<build_extension_mode>` was in what the model got).
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import type { Locator } from 'playwright'
import { EXTENSION_AGENT, launchExtensionFixture, type ExtensionFixture } from './fixtures/extensions'
import agent from '../src/shared/i18n/locales/en/agent.json'
import common from '../src/shared/i18n/locales/en/common.json'
import context from '../src/shared/i18n/locales/en/context.json'
import { installFauxResponder, focusPanel } from './fixtures/faux-pi'
import { nodeOf } from './fixtures/artifact'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture(); await installFauxResponder(f, EXTENSION_AGENT) })

test.afterEach(async () => { await f?.close() })

const mode = agent.composer.promptMode.extension
const chats = () => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))
const surfaceOf = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"]`)
const chip = (surface: Locator) => surface.getByRole('button', { name: mode.remove, exact: true })
const composerFocused = (panelId: string) => f.page.evaluate(id => {
  const active = document.activeElement
  return active instanceof HTMLTextAreaElement && !!active.closest(`[data-panel-host="${id}"]`)
}, panelId)
const heard = (surface: Locator) => surface.locator('[data-message-role="assistant"]').filter({ hasText: 'HEARD:' })

/**
 * Where one panel's canvas node sits against another's: whether the second has a
 * node yet, whether the two overlap, whether they share a row or a column (overlap
 * on one axis), and whether the gap between them on the other axis is at most 120 px.
 */
async function placedBeside(anchorPanel: string, placedPanel: string) {
  const [anchor, placed] = await Promise.all([nodeOf(f.page, anchorPanel), nodeOf(f.page, placedPanel)])
  if (!anchor || !placed) return { found: false }
  const a = { left: anchor.origin.x, right: anchor.origin.x + anchor.size.width, top: anchor.origin.y, bottom: anchor.origin.y + anchor.size.height }
  const b = { left: placed.origin.x, right: placed.origin.x + placed.size.width, top: placed.origin.y, bottom: placed.origin.y + placed.size.height }
  const gapX = Math.max(b.left - a.right, a.left - b.right)
  const gapY = Math.max(b.top - a.bottom, a.top - b.bottom)
  const overlapsX = gapX < 0
  const overlapsY = gapY < 0
  return {
    found: true,
    overlapping: overlapsX && overlapsY,
    levelOnOtherAxis: overlapsX !== overlapsY,
    gapUpTo120: Math.max(gapX, gapY) <= 120,
  }
}

/** Open the command palette and run Build an extension…. */
async function runPaletteCommand(): Promise<void> {
  await f.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'commandPalette') })
  const palette = f.page.locator('[data-onboarding="command-palette"]')
  await expect(palette).toBeVisible()
  await palette.locator('input').first().fill(common.commandPalette.buildExtension)
  await palette.getByText(common.commandPalette.buildExtension, { exact: true }).first().click()
  await expect(palette).toHaveCount(0)
}

test('T-E-029 the starter turns Build an extension mode on, sends nothing, and the first message reaches the agent with the skill instruction; with the mode taken off again it does not', async () => {
  const panelId = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 60, y: 520 })
  const surface = await focusPanel(f, panelId)
  // One extension example among the four starting points in a fresh workspace.
  await expect(surface.getByText(agent.emptyState.title, { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(surface.locator('[data-starter]')).toHaveCount(4)
  const example = { name: agent.startingPoints.extensionExample, exact: true }
  const starter = surface.getByRole('button', example)
  await expect(starter).toHaveCount(1)
  await expect(chip(surface)).toHaveCount(0)
  await starter.click()
  // The mode shows as a chip in the composer, the composer has the focus, and nothing was sent.
  await expect(chip(surface)).toHaveCount(1)
  await expect(surface.getByText(mode.label, { exact: true }).first()).toBeVisible()
  await expect.poll(() => composerFocused(panelId)).toBe(true)
  await expect(surface.locator('[data-message-role]')).toHaveCount(0)
  expect(await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)).toBeNull()

  // The first message: the agent receives it together with the instruction to load the skill.
  const draft = surface.locator('textarea').first()
  await expect(draft).toHaveValue(agent.startingPoints.extensionExample)
  await draft.fill('A place to keep the books I want to read')
  await f.page.keyboard.press('Enter')
  await expect(heard(surface)).toHaveCount(1, { timeout: 30_000 })
  await expect(heard(surface)).toContainText('HEARD: A place to keep the books I want to read [build mode on]')
  await expect(surface.locator('[data-message-role="user"] [data-testid="user-message-text"]')).toHaveText('A place to keep the books I want to read')
  // The mode stays on for the chat.
  await expect(chip(surface)).toHaveCount(1)

  // Taken off again before anything is sent, the first message goes without the instruction.
  const plainId = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 60, y: 1400 })
  const plain = await focusPanel(f, plainId)
  await plain.getByRole('button', example).click()
  await expect(chip(plain)).toHaveCount(1)
  await chip(plain).click()
  await expect(chip(plain)).toHaveCount(0)
  const composer = plain.locator('textarea').first()
  await composer.fill('What time is it?')
  await composer.press('Enter')
  await expect(heard(plain)).toHaveCount(1, { timeout: 30_000 })
  await expect(heard(plain)).toContainText('HEARD: What time is it? [build mode off]')
})

test('T-E-030 the palette\'s Build an extension… opens a new chat beside the active panel with the mode on; the typed request reaches the agent with the skill instruction; with no provider the chat shows the no-provider notice', async () => {
  // An empty chat is the active panel.
  const first = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 60, y: 520 })
  await expect(await focusPanel(f, first)).toBeVisible()
  expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(first)
  await runPaletteCommand()
  await expect.poll(async () => (await chats()).length).toBe(2)
  const opened = (await chats()).find(id => id !== first)!
  const surface = surfaceOf(opened)
  // A new, empty chat beside the panel that was active, with the mode on and the focus in its composer.
  // Beside means next to it on one side (within 120 px, clear of it) and level with it on the other axis.
  await expect.poll(() => placedBeside(first, opened), { message: 'the new chat has a canvas node beside the first chat' })
    .toMatchObject({ found: true, overlapping: false, levelOnOtherAxis: true, gapUpTo120: true })
  await expect(chip(surface)).toHaveCount(1, { timeout: 20_000 })
  await expect(surface.locator('[data-message-role]')).toHaveCount(0)
  await expect.poll(() => composerFocused(opened)).toBe(true)
  expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(opened)
  await f.page.keyboard.type('Track who borrowed which book')
  await f.page.keyboard.press('Enter')
  await expect(heard(surface)).toHaveCount(1, { timeout: 30_000 })
  await expect(heard(surface)).toContainText('HEARD: Track who borrowed which book [build mode on]')
  // The first chat was not touched.
  await expect(surfaceOf(first).locator('[data-message-role]')).toHaveCount(0)
  await expect(chip(surfaceOf(first))).toHaveCount(0)

  // No provider connected: the command still opens the chat, which says what is missing.
  await f.app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'faux', connected: false }])
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
  await focusPanel(f, opened)
  await runPaletteCommand()
  await expect.poll(async () => (await chats()).length).toBe(3)
  const blocked = surfaceOf((await chats()).find(id => id !== first && id !== opened)!)
  await expect(blocked.getByRole('status').filter({ hasText: context.providers.readiness.noProvider })).toBeVisible({ timeout: 20_000 })
  // No starter where there is no composer to start in, and nothing was sent.
  await expect(blocked.locator('[data-starter]')).toHaveCount(0)
  await expect(blocked.locator('[data-message-role]')).toHaveCount(0)
})
