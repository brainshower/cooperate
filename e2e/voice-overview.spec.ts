// Voice overview — flyout placement, auto-open lifecycle and shared section geometry — Phase 11.2 (REQ-041, REQ-042, REQ-043)
// Test Plan: voice-interface §4.5
// Voice Interface Stage 11.2-C — the overview flyout, its once-per-conversation
// auto-open, and the restyled sections in both Pi hosts (Test Plan §4.5).
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import type { BoardFixture } from './fixtures/board'
import { focusPanel as focusCanvasPanel, panelIdOfNode } from './fixtures/context-app'
import { focusPanel, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { ptyWrites } from './fixtures/voice-app'
import { card, grantVoiceAgents, launchVoiceMode, makeMapThroughUi, newConversationBySpeech, OVERVIEW_RESPONDER, speak, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'

let f: VoiceModeFixture | undefined

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('voice-failure.png') })
      .then(() => info.attach('voice-failure', { path: info.outputPath('voice-failure.png'), contentType: 'image/png' })).catch(() => undefined)
  }
  await f?.close().catch(() => undefined)
  f = undefined
})

const flyout = (page: Page) => page.locator('[data-slideout="flyout"]')
const overviewButton = (page: Page) => view(page).locator('[data-slideout-button]')
const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!
type Rect = { top: number; bottom: number; left: number; right: number }
const rectOf = (page: Page, selector: string): Promise<Rect | null> => page.evaluate(sel => {
  const element = document.querySelector(sel)
  if (!element) return null
  const r = element.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
}, selector)

async function launch() {
  f = await launchVoiceMode({ responder: OVERVIEW_RESPONDER, tokensPerSecond: 100 })
  await writeRole(f as unknown as BoardFixture, 'voice-worker', 'read')
  await fs.writeFile(path.join(f.workspace, 'alpha.md'), '# Alpha notes\n')
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await expect(f.page.locator('[data-voice-composer]')).toBeVisible({ timeout: 20_000 })
  return f
}
const actorFor = async (chatId: string) => `cate-agent:${await f!.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())}:cate-direct:${chatId}`
const grantSpawn = async (actorId: string) => { await f!.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId) }
const subAgentCount = async (actorId: string) => (await overviewOf(f as unknown as BoardFixture, actorId))?.subAgents.length ?? 0

test('T-E-036 the flyout lies beside the sidebar over the canvas; with a recording running, Esc #1 cancels (flyout still open), Esc #2 closes it', { annotation: { type: 'requirement', description: 'REQ-001: The Escape key shall cancel the recording before closing the flyout.' } }, async () => {
  test.setTimeout(240_000)
  const { page } = await launch()
  const chatId = await newConversationBySpeech(f!, 'TOUCH Read the alpha notes')
  const actorId = await actorFor(chatId)
  await expect.poll(async () => { const o = await overviewOf(f as unknown as BoardFixture, actorId); return [o?.files.length ?? 0, o?.resources.length ?? 0].every(n => n > 0) }, { timeout: 60_000 }).toBe(true)
  await expect(view(page).locator('[data-voice-finished]')).toBeVisible({ timeout: 60_000 })
  // Its first content opened the flyout by itself (REQ-042); here the geometry.
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true', { timeout: 15_000 })
  await expect(overviewButton(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(flyout(page).locator('[data-section="files"] [data-file-row]')).toHaveCount(1)
  const sidebarRect = () => page.evaluate(() => { const r = document.querySelector('[data-voice-view]')!.closest('[data-sidebar-scrollarea]')!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } })
  const sidebar = await sidebarRect()
  const shell = (await rectOf(page, '[data-slideout="flyout"]'))!
  const canvas = await rectOf(page, '[data-canvas-container]')
  // Its right edge touches the sidebar's left edge; its box lies left of the sidebar, never over it.
  expect(Math.abs(shell.right - sidebar.left)).toBeLessThanOrEqual(1)
  expect(shell.left).toBeLessThan(sidebar.left)
  expect(shell.right).toBeLessThanOrEqual(sidebar.left + 1)
  expect(Math.round(shell.right - shell.left)).toBe(286)
  // A short overview starts at the sidebar's top and ends after its content.
  expect(Math.abs(shell.top - sidebar.top)).toBeLessThanOrEqual(1)
  expect(shell.bottom).toBeLessThan(sidebar.bottom)
  // Over the canvas: the window's canvas area contains it.
  expect(canvas).not.toBeNull()
  expect(shell.left).toBeGreaterThanOrEqual(canvas!.left - 1); expect(shell.right).toBeLessThanOrEqual(canvas!.right + 1)
  expect(await flyout(page).evaluate(element => [element.parentElement === document.body, getComputedStyle(element).position, getComputedStyle(element).zIndex])).toEqual([true, 'fixed', '45'])
  expect(await page.evaluate(() => !!document.querySelector('[data-voice-view] [data-slideout]'))).toBe(false)
  // Phase 9's shell: the title, ×, the empty sections not drawn (no sub-agents yet).
  await expect(flyout(page).locator('[aria-label="Close In this chat"]')).toBeVisible()
  await expect(flyout(page).locator('[data-section]')).toHaveCount(2)
  await expect(flyout(page).locator('[data-section="sub-agents"]')).toHaveCount(0)
  const lastSection = (await rectOf(page, '[data-slideout="flyout"] [data-section]:last-of-type'))!
  expect(shell.bottom - lastSection.bottom).toBeGreaterThanOrEqual(17)
  expect(shell.bottom - lastSection.bottom).toBeLessThanOrEqual(20)

  // Collapsing a section shrinks the flyout; expanding it restores its height.
  await flyout(page).locator('[data-section="resources"] .pi-section-head').click()
  await expect(flyout(page).locator('[data-section="resources"] .pi-section-head')).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(async () => (await rectOf(page, '[data-slideout="flyout"]'))!.bottom).toBeLessThan(shell.bottom)
  await flyout(page).locator('[data-section="resources"] .pi-section-head').click()
  await expect(flyout(page).locator('[data-section="resources"] .pi-section-head')).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(async () => Math.abs((await rectOf(page, '[data-slideout="flyout"]'))!.bottom - shell.bottom)).toBeLessThanOrEqual(1)

  // When the content grows past the sidebar, the shell stops there and its body scrolls.
  const overflow = await flyout(page).evaluate(element => {
    const body = element.querySelector<HTMLElement>('[data-slideout-body]')!
    const section = body.querySelector<HTMLElement>('[data-section]')!
    const copies = Array.from({ length: 20 }, () => section.cloneNode(true) as HTMLElement)
    body.append(...copies)
    const shellBottom = element.getBoundingClientRect().bottom
    const scrollable = body.scrollHeight > body.clientHeight
    body.scrollTop = body.scrollHeight
    const scrolled = body.scrollTop > 0
    copies.forEach(copy => copy.remove())
    return { shellBottom, scrollable, scrolled }
  })
  expect(overflow.shellBottom).toBeLessThanOrEqual(sidebar.bottom + 1)
  expect(overflow.scrollable).toBe(true)
  expect(overflow.scrolled).toBe(true)

  // A recording runs: the first Esc cancels it and the flyout stays; the second closes the flyout.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Control+Shift+v' : 'Control+Alt+Shift+v')
  await expect(card(page)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(true)
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(false)
  await expect(view(page).locator('[data-voice-strip="cancelled"]')).toBeVisible()
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  await page.keyboard.press('Escape')
  await expect(flyout(page)).toHaveCount(0)
  await expect(overviewButton(page)).toHaveAttribute('aria-expanded', 'false')
  // The button and × close it too.
  await overviewButton(page).click()
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  await overviewButton(page).click()
  await expect(flyout(page)).toHaveCount(0)
  await overviewButton(page).click()
  await flyout(page).locator('[aria-label="Close In this chat"]').click()
  await expect(flyout(page)).toHaveCount(0)

  // A terminal keeps its Escape. With the flyout open and xterm's
  // hidden textarea focused, Esc reaches the PTY (vim's Esc) and the flyout stays.
  await overviewButton(page).click()
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  await focusCanvasPanel(page, await panelIdOfNode(page, f!.terminal))
  await page.locator(`[data-node-id="${f!.terminal}"] .xterm-helper-textarea`).focus()
  const writesBefore = (await ptyWrites(f!)).length
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await ptyWrites(f!)).slice(writesBefore).map(write => write.data)).toContain('\u001b')
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that Escape forwarded to the terminal never closes the overview later; absence has no completion event.
  await page.waitForTimeout(300)
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  await flyout(page).locator('[aria-label="Close In this chat"]').click()
  await expect(flyout(page)).toHaveCount(0)

  // Focus in a map (the capture the user speaks about) — the map takes
  // every Escape it sees, yet Esc #1 cancels the recording and Esc #2 closes the flyout.
  await makeMapThroughUi(f!, 'Esc plan', 'Q4 Launch', 'Beta feedback triage')
  await overviewButton(page).click()
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  // Back to the map, as the user who selected the node left it.
  await page.evaluate(() => document.querySelector<HTMLElement>('section[aria-label="Map"]')!.focus())
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-label="Map"]'))).toBe(true)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Control+Shift+v' : 'Control+Alt+Shift+v')
  await expect(card(page)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(true)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-label="Map"]'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(false)
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true')
  await page.keyboard.press('Escape')
  await expect(flyout(page)).toHaveCount(0)
  // The flyout took that Escape: the map's selection is still there for its own.
  await expect(page.locator('[aria-label="Map"] [data-node-face][aria-selected="true"]')).toHaveCount(1)

})

test('T-E-037 a faux voice turn spawns a sub-agent: the flyout opens by itself; closed; a second sub-agent: it stays closed; the flag persists', { annotation: { type: 'requirement', description: 'REQ-001: The voice flyout shall respect dismissal when another agent starts.' } }, async () => {
  test.setTimeout(240_000)
  const { page } = await launch()
  await grantVoiceAgents(f!.app, 'spawn')
  // Before anything has content: no flyout, button dimmed. (Checked before the send — the faux
  // worker spawns fast enough that the flyout can already be open by the time the send returns.)
  await expect(flyout(page)).toHaveCount(0)
  await expect(view(page).locator('[data-voice-overview]')).toHaveAttribute('data-dim', 'true')
  const chatId = await newConversationBySpeech(f!, 'SPAWN Summarise the launch board')
  const actorId = await actorFor(chatId)
  await expect.poll(() => subAgentCount(actorId), { timeout: 60_000 }).toBe(1)
  // The first sub-agent: the flyout opens by itself, the button lights and carries the badge.
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true', { timeout: 15_000 })
  await expect(flyout(page).locator('[data-section="sub-agents"] [data-sub-agent-row]')).toHaveCount(1)
  await expect(view(page).locator('[data-voice-overview]')).toHaveAttribute('data-dim', 'false')
  await expect(view(page).locator('[data-slideout-badge]')).toHaveText('1')
  await expect.poll(async () => (await voiceChats(page)).find(chat => chat.id === chatId)?.voice?.overviewAutoOpened).toBe(true)
  // Closed by its ×; a second sub-agent from the next turn: it stays closed.
  await flyout(page).locator('[aria-label="Close In this chat"]').click()
  await expect(flyout(page)).toHaveCount(0)
  // The next turn starts once this one has finished (⌘⌃X during a turn would steer it).
  await expect(view(page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 90_000 })
  f!.fake.script.transcript = 'SPAWN Summarise the launch board again'
  await speak(f!, 'x')
  await expect.poll(() => subAgentCount(actorId), { timeout: 60_000 }).toBe(2)
  await expect(view(page).locator('[data-slideout-badge]')).toHaveText('2', { timeout: 15_000 })
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that subsequent content never reopens a manually closed flyout; absence has no completion event.
  await page.waitForTimeout(1000)
  await expect(flyout(page)).toHaveCount(0)
  // Only the button opens it now, with both rows.
  await overviewButton(page).click()
  await expect(flyout(page).locator('[data-sub-agent-row]')).toHaveCount(2)
  await flyout(page).locator('[aria-label="Close In this chat"]').click()

  // A conversation that got its first content in the background opens the flyout when switched to.
  const second = await newConversationBySpeech(f!, 'SPAWN Rename the launch board columns')
  const secondActor = await actorFor(second)
  await expect.poll(() => subAgentCount(secondActor), { timeout: 60_000 }).toBe(1)
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true', { timeout: 15_000 })
  await flyout(page).locator('[aria-label="Close In this chat"]').click()
  await expect(flyout(page)).toHaveCount(0)
  // Watch the first again: it opened once already, so nothing opens.
  // Its row in the nav's Conversations list (History left the Voice view: Voice Chats in Nav REQ-011).
  // On its title: on hover the row's time moves the sub-agent chip under the row's middle.
  await page.locator(`[data-nav-sidebar] [data-chat-row="${chatId}"] [data-chat-title]`).click()
  await expect.poll(() => watched(page)).toBe(chatId)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that returning to an already opened conversation schedules no auto-open; absence has no completion event.
  await page.waitForTimeout(800)
  await expect(flyout(page)).toHaveCount(0)
  // The flag is on the chat record on disk.
  await expect.poll(async () => {
    const stored = JSON.parse(await fs.readFile(path.join(f!.workspace, '.cooperate/chats.json'), 'utf8')) as { chats: { id: string; voice?: { overviewAutoOpened?: boolean } }[] }
    return stored.chats.filter(chat => [chatId, second].includes(chat.id)).map(chat => chat.voice?.overviewAutoOpened)
  }, { timeout: 15_000 }).toEqual([true, true])
})

test('T-E-038 sections measure the same in the canvas Pi panel\'s slide-out and the Voice flyout: 22px between sections, 30px rows, 2px gaps, in every theme', async () => {
  test.setTimeout(300_000)
  const { page } = await launch()
  await grantVoiceAgents(f!.app, 'spawn')
  // The Voice conversation: a file, a resource and a sub-agent.
  const chatId = await newConversationBySpeech(f!, 'TOUCH SPAWN Read the alpha notes and summarise the board')
  const actorId = await actorFor(chatId)
  const filled = async (actor: string) => { const o = await overviewOf(f as unknown as BoardFixture, actor); return [o?.subAgents.length ?? 0, o?.files.length ?? 0, o?.resources.length ?? 0].every(n => n > 0) }
  await expect.poll(() => filled(actorId), { timeout: 90_000 }).toBe(true)
  await expect(flyout(page)).toHaveAttribute('data-slideout-open', 'true', { timeout: 15_000 })
  await expect(flyout(page).locator('[data-section]')).toHaveCount(3)
  // The canvas Pi panel: the same script, the same three sections.
  const panel = await startPiPanel(f as unknown as BoardFixture, { x: 200, y: 120 }, 'TOUCH SPAWN Read the alpha notes and summarise the board', grantSpawn)
  await expect.poll(() => filled(panel.actorId), { timeout: 90_000 }).toBe(true)
  // Wide enough to dock its slide-out (≥640px), placed clear of the sidebar.
  await page.evaluate(id => window.__cateE2E!.resizeNode(window.__cateE2E!.nodeForPanel(id)!, { width: 720, height: 640 }), panel.panelId)
  await focusPanel(f as unknown as BoardFixture, panel.panelId, { x: 60, y: 120 })
  await panel.surface.locator('[data-slideout-button]').click()
  const panelSlideout = panel.surface.locator('[data-slideout]')
  await expect(panelSlideout).toHaveAttribute('data-slideout', 'docked')
  await expect(panelSlideout.locator('[data-section]')).toHaveCount(3)

  const measure = (sel: string) => page.evaluate(sel => {
    const zoom = window.__cateE2E!.zoom() || 1
    const host = document.querySelector(sel)!
    const sections = [...host.querySelectorAll<HTMLElement>('section.pi-section')]
    const rects = sections.map(section => section.getBoundingClientRect())
    const between = rects.slice(1).map((rect, index) => Math.round((rect.top - rects[index].bottom) / zoom * 100) / 100)
    const rows = sections.map(section => {
      const items = [...section.querySelectorAll<HTMLElement>('.pi-section-body .pi-row')].map(row => row.getBoundingClientRect())
      return { heights: items.map(rect => Math.round(rect.height / zoom * 100) / 100), gaps: items.slice(1).map((rect, index) => Math.round((rect.top - items[index].bottom) / zoom * 100) / 100) }
    })
    const style = (element: Element | null, prop: string) => element ? getComputedStyle(element).getPropertyValue(prop) : null
    return {
      kinds: sections.map(section => section.getAttribute('data-section')),
      between, rows,
      radius: sections.map(section => style(section, 'border-top-left-radius')),
      bandFill: sections.map(section => style(section.querySelector('.pi-section-head'), 'background-color')),
      boxFill: sections.map(section => style(section, 'background-color')),
      count: sections.map(section => style(section.querySelector('[data-section-count]'), 'color')),
      liveFill: sections.map(section => style(section.querySelector('.pi-row[data-live="true"]'), 'background-color')),
      bar: sections.map(section => { const bar = section.querySelector('[data-live-bar]'); return bar ? [style(bar, 'top'), style(bar, 'bottom'), style(bar, 'width')] : null }),
    }
  }, sel)
  await page.evaluate(() => window.__cateE2E!.setZoom(1))
  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'one-light']) {
    await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const voice = await measure('[data-slideout="flyout"]')
    const canvas = await measure(`[data-panel-host="${panel.panelId}"] [data-slideout]`)
    for (const host of [voice, canvas]) {
      expect(host.kinds).toEqual(['sub-agents', 'resources', 'files'])
      expect(host.between).toEqual([22, 22])
      for (const section of host.rows) {
        expect(section.heights.length).toBeGreaterThan(0)
        for (const height of section.heights) expect(height).toBe(30)
        for (const gap of section.gaps) expect(gap).toBe(2)
      }
      expect(host.radius).toEqual(['9px', '9px', '9px'])
    }
    // Identical in both hosts: the same fills, counts, bars and geometry.
    expect(canvas).toEqual(voice)
  }
  await page.evaluate(id => window.__cateE2E!.setTheme(id), 'dark-warm')
})
