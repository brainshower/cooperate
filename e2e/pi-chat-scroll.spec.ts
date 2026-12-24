// Agent chat scrolling — a chat that follows its latest output keeps following, and a person reading back keeps their place, through canvas focus switches, zoom, culling, large updates, Page Up/Down from the composer, keyboard and scrollbar scrolling — Phase 9.3 (REQ-052)
// Test Plan: pi-agent-panel §4.3.12
// Shipped as fixes in 6dbb1d93 (scroll position across canvas focus changes) and c44b8688 (paging, canvas scroll restoration).
// Two seeded agent chats (seedCateAgentChat, 40 long user messages each; no model runs)
// side by side on one canvas; "activating" a window is a click on it. Scroll positions are
// read from the transcript element; wheel scrolling is awaited through its `scrollend`
// event. Zooming away and culling are arranged through the harness viewport, except in the
// Meta/Control wheel tests, which zoom with the gesture.

import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page, Locator } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let userData: string
let workspace: string
let chatId: string
let pi: Locator
let transcript: Locator
let other: Locator
const messages: CodingMessage[] = Array.from({ length: 40 }, (_, index) => ({
  id: `message-${index}`, type: 'user', text: `Message ${index}\n${'Conversation text\n'.repeat(8)}`,
}))
const position = () => transcript.evaluate(el => ({
  top: el.scrollTop, bottom: el.scrollHeight - el.clientHeight - el.scrollTop,
}))
/** Resolves when the element's next scroll finishes; arm it before the gesture. */
const scrollEnd = (target: Locator) => target.evaluate(el => new Promise<void>(resolve => el.addEventListener('scrollend', () => resolve(), { once: true })))

test.beforeEach(async () => {
  userData = makeTestTemp('pi-scroll-user-')
  workspace = realpathSync(makeTestTemp('pi-scroll-workspace-'))
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData }))
  const native = await app.browserWindow(page)
  await native.evaluate(window => { window.setSize(1700, 1000) })
  await native.dispose()
  await focusHiddenWindow(app, page)
  // Keep the provider gate open without credentials or a live model request.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('auth:status')
    ipcMain.handle('auth:status', () => [{ id: 'scroll-fixture', connected: true }])
    ipcMain.removeHandler('auth:verify')
    ipcMain.handle('auth:verify', () => ({ id: 'scroll-fixture', health: 'ok' }))
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
  })
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  await page.evaluate(() => window.__cateE2E!.resetViewport())
  const seeded = await page.evaluate(content => window.__cateE2E!.seedCateAgentChat({ x: 20, y: 40 }, content), messages)
  chatId = seeded.chatId
  pi = page.locator(`[data-node-id="${seeded.nodeId}"]`)
  transcript = pi.locator('[data-pi-transcript]')
  const second = await page.evaluate(content => window.__cateE2E!.seedCateAgentChat({ x: 760, y: 40 }, content), messages)
  other = page.locator(`[data-node-id="${second.nodeId}"]`)
  await bringNodeIntoView(page, seeded.nodeId, { x: 380, y: 180 })
  await expect(transcript).toBeVisible()
  await pi.click({ position: { x: 100, y: 100 } })
  await expect(pi).toHaveAttribute('data-node-active', 'true')
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  for (const directory of [userData, workspace]) if (directory) rmSync(directory, { recursive: true, force: true })
})

async function activate(target: Locator) {
  await target.click({ position: { x: 100, y: 100 } })
  await expect(target).toHaveAttribute('data-node-active', 'true')
}

/** Zooms out and pans to the distant chat, far enough that this chat's window is culled, and activates it. */
async function goToDistantChat(distant: Locator) {
  await page.evaluate(() => {
    window.__cateE2E!.setVisualTestZoom(0.5)
    window.__cateE2E!.setViewport({ x: -4000, y: 100 })
  })
  await page.evaluate(() => {
    window.__cateE2E!.setVisualTestZoom(1)
    window.__cateE2E!.setViewport({ x: -7600, y: 100 })
  })
  await activate(distant)
  await expect(pi).toHaveCount(0)
}

/** Zooms out and pans back to this chat, far enough that the distant one is culled, and activates it. */
async function returnToChat(distant: Locator) {
  await page.evaluate(() => {
    window.__cateE2E!.setVisualTestZoom(0.5)
    window.__cateE2E!.setViewport({ x: 360, y: 100 })
  })
  await page.evaluate(() => window.__cateE2E!.setVisualTestZoom(1))
  await activate(pi)
  await expect(distant).toHaveCount(0)
}

/** Seeds a chat far away on the canvas, scrolls it back to a reading place, and returns here. */
async function readDistantChat(): Promise<{ distant: Locator; distantReading: number }> {
  return test.step('a distant chat is scrolled back to a reading place', async () => {
    const seeded = await page.evaluate(content => window.__cateE2E!.seedCateAgentChat({ x: 8000, y: 40 }, content), messages)
    const distant = page.locator(`[data-node-id="${seeded.nodeId}"]`)
    const distantTranscript = distant.locator('[data-pi-transcript]')
    await goToDistantChat(distant)
    await expect.poll(() => distantTranscript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
    const ended = scrollEnd(distantTranscript)
    await distantTranscript.hover({ position: { x: 150, y: 150 } })
    await page.mouse.wheel(0, -700)
    await expect.poll(() => distantTranscript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(300)
    // Wait for native wheel scrolling to settle before taking the reading offset.
    await ended
    const distantReading = await distantTranscript.evaluate(el => el.scrollTop)
    await returnToChat(distant)
    return { distant, distantReading }
  }, { box: true })
}

/** Away to the distant chat (which keeps its reading place), new output arrives here, and back. */
async function zoomAwayToDistantAndBack(distant: Locator, distantReading: number) {
  await test.step('zoom away to the distant chat, new output arrives here, zoom back', async () => {
    await goToDistantChat(distant)
    await expect.poll(async () => Math.abs(await distant.locator('[data-pi-transcript]').evaluate(el => el.scrollTop) - distantReading)).toBeLessThan(2)
    await page.evaluate(({ id, content }) => window.__cateE2E!.setCateAgentChatMessages(id, content), {
      id: chatId, content: [...messages, { type: 'user' as const, id: 'while-away', text: 'New output\n'.repeat(100) }],
    })
    await returnToChat(distant)
  }, { box: true })
}

test('T-E-042 zooming away and culling keeps a following chat at its latest output', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  const { distant, distantReading } = await readDistantChat()
  for (const pass of [1, 2, 3]) {
    await test.step(`pass ${pass}: away and back, still at the latest output`, async () => {
      await zoomAwayToDistantAndBack(distant, distantReading)
      await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
    })
  }
})

test('T-E-043 zooming away and culling keeps a reading chat\'s place', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  const ended = scrollEnd(transcript)
  await transcript.hover({ position: { x: 150, y: 150 } })
  await page.mouse.wheel(0, -1500)
  await expect.poll(async () => (await position()).bottom).toBeGreaterThan(500)
  // Wait for native wheel scrolling to settle before taking the reading offset.
  await ended
  const saved = (await position()).top
  const { distant, distantReading } = await readDistantChat()
  for (const pass of [1, 2, 3]) {
    await test.step(`pass ${pass}: away and back, still at the reading place`, async () => {
      await zoomAwayToDistantAndBack(distant, distantReading)
      await expect.poll(async () => Math.abs((await position()).top - saved)).toBeLessThan(2)
    })
  }
})

test('T-E-044 Page Up and Down page the transcript from the composer without changing its draft or caret', async () => {
  const composer = pi.locator('textarea')
  await composer.fill('A draft to keep')
  await composer.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 3))
  const initial = await position()
  const step = await transcript.evaluate(el => el.clientHeight * 0.9)
  await page.keyboard.press('PageUp')
  await expect.poll(async () => Math.abs((await position()).top - (initial.top - step))).toBeLessThan(2)
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('A draft to keep')
  expect(await composer.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(3)
  await page.keyboard.press('PageDown')
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
})

for (const { modifier, id } of [{ modifier: 'Meta', id: 'T-E-045' }, { modifier: 'Control', id: 'T-E-046' }]) {
  // eslint-disable-next-line e2e/case-id -- the title starts with the modifier's case ID (T-E-045 Meta, T-E-046 Control)
  test(`${id} ${modifier} wheel zoom over the transcript keeps a reading chat's place through window switches`, async () => {
    const ended = scrollEnd(transcript)
    await transcript.hover({ position: { x: 150, y: 150 } })
    await page.mouse.wheel(0, -1500)
    await expect.poll(async () => (await position()).bottom).toBeGreaterThan(500)
    // Wait for native wheel scrolling to settle before taking the reading offset.
    await ended
    const saved = (await position()).top
    for (let index = 0; index < 3; index++) {
      const before = await page.evaluate(() => window.__cateE2E!.zoom())
      await transcript.hover({ position: { x: 150, y: 150 } })
      await page.keyboard.down(modifier)
      await page.mouse.wheel(0, 10)
      await page.keyboard.up(modifier)
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.zoom())).toBeLessThan(before - 0.05)
      await activate(other)
      await activate(pi)
      await expect.poll(async () => Math.abs((await position()).top - saved)).toBeLessThan(2)
      const zoomedOut = await page.evaluate(() => window.__cateE2E!.zoom())
      await transcript.hover({ position: { x: 150, y: 150 } })
      await page.keyboard.down(modifier)
      await page.mouse.wheel(0, -10)
      await page.keyboard.up(modifier)
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.zoom())).toBeGreaterThan(zoomedOut + 0.05)
      await expect.poll(async () => Math.abs((await position()).top - saved)).toBeLessThan(2)
    }
  })
}

test('T-E-047 a settled chat stays at its latest output through repeated window switches', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  for (let index = 0; index < 5; index++) {
    await activate(other)
    await activate(pi)
    await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  }
})

test('T-E-048 a reading chat keeps its place through window switches, and Scroll to bottom resumes following', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  const ended = scrollEnd(transcript)
  await transcript.hover({ position: { x: 150, y: 150 } })
  await page.mouse.wheel(0, -1500)
  await expect.poll(async () => (await position()).bottom).toBeGreaterThan(500)
  // Wait for native wheel scrolling to settle before taking the reading offset.
  await ended
  const reading = (await position()).top
  for (let index = 0; index < 3; index++) {
    await activate(other)
    await activate(pi)
    await expect.poll(async () => Math.abs((await position()).top - reading)).toBeLessThan(2)
  }
  await pi.getByRole('button', { name: 'Scroll to bottom', exact: true }).click()
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
})

test('T-E-049 a large update keeps a following chat at its latest output, including while another window is focused', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  await activate(other)
  const updated: CodingMessage[] = [...messages, { type: 'user', id: 'large-update', text: 'Latest output\n'.repeat(100) }]
  await page.evaluate(({ id, content }) => window.__cateE2E!.setCateAgentChatMessages(id, content), { id: chatId, content: updated })
  await activate(pi)
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
})

test('T-E-050 keyboard scrolling keeps the reading position across activation', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  await transcript.focus()
  await page.keyboard.press('Home')
  await expect.poll(async () => (await position()).top).toBeLessThan(2)
  await activate(other)
  await activate(pi)
  await expect.poll(async () => (await position()).top).toBeLessThan(2)
  await expect(pi.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible()
})

test('T-E-051 dragging the scrollbar keeps the reading position across activation', async () => {
  await expect.poll(async () => (await position()).bottom).toBeLessThan(2)
  const rect = (await transcript.boundingBox())!
  await page.mouse.move(rect.x + rect.width - 3, rect.y + rect.height - 6)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width - 3, rect.y + rect.height * 0.75, { steps: 5 })
  // A user can pause with the thumb held longer than the navigation timeout: the pause
  // itself is the behavior under test, so it is a fixed wait.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- holding the thumb still is the user's action, not a wait for a signal
  await page.waitForTimeout(300)
  // Arm before the final movement: Chromium can finish it before release or
  // deliver its last compositor step after mouse.up() resolves.
  const ended = scrollEnd(transcript)
  await page.mouse.move(rect.x + rect.width - 3, rect.y + rect.height / 2, { steps: 10 })
  await page.mouse.up()
  await ended
  await expect.poll(async () => (await position()).bottom).toBeGreaterThan(500)
  const reading = (await position()).top
  await activate(other)
  await activate(pi)
  await expect.poll(async () => Math.abs((await position()).top - reading)).toBeLessThan(2)
})
