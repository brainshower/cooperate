// Agent activity — voice conversations as Pi agents: the voice point and its pulse layer (Stage B).
// Test Plan: toolbar-and-sidebar §4.1.5
// The voice point is the canvas toolbar's Voice button since Toolbar and Sidebar Phase 1 moved the
// microphone off the right rail (REQ-005). The cases were B-E-02–B-E-04 in the Window Relations
// Update §B.4 and are now T-E-014–T-E-016 here (E2E-268); B-E-01 (a pulse from the button's
// centre) is Toolbar and Sidebar T-E-003, in toolbar-voice.spec.ts.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { SwitcherFixture } from './fixtures/switcher-app'
import { openView, relations } from './fixtures/show-related'
import { launchVoiceMode, newConversationBySpeech, OVERVIEW_RESPONDER, type VoiceModeFixture } from './fixtures/voice-mode'
import { boxOf, close, iconBox, mid, seedVoicePoint, settledEnds, voiceButton, type Point } from './fixtures/voice-point'

let f: SwitcherFixture | undefined
let voice: VoiceModeFixture | undefined

test.afterEach(async () => {
  await f?.close(); f = undefined
  await voice?.close().catch(() => undefined); voice = undefined
})

/** A canvas editor and an injected voice conversation, with the mode on and Voice closed. */
async function seedVoice(at?: Point) {
  const seeded = await seedVoicePoint(at)
  f = seeded.f
  return seeded
}

test('T-E-014 with Voice open, the point is on the panel\'s canvas-facing edge at the button\'s height; closed again, it is back on the button', async () => {
  const { write } = await seedVoice()
  const button = mid((await iconBox(f!.page))!)
  await voiceButton(f!.page).click()
  await expect.poll(async () => { const b = (await boxOf(f!.page, '[data-sidebar-side="right"]'))!; return b.right - b.left }).toBeGreaterThan(100)
  await write()
  let ends = await settledEnds(f!.page)
  const sidebar = (await boxOf(f!.page, '[data-sidebar-side="right"]'))!
  expect(close(ends.from, { x: sidebar.left, y: button.y })).toBe(true)
  await voiceButton(f!.page).click()
  await expect.poll(async () => { const b = (await boxOf(f!.page, '[data-sidebar-side="right"]'))!; return b.right - b.left }).toBeLessThan(1)
  await write()
  ends = await settledEnds(f!.page)
  expect(close(ends.from, mid((await iconBox(f!.page))!))).toBe(true)
})

test('T-E-015 with a docked editor between the canvas and the open Voice panel, the pulse is drawn across it; the palette and the switcher still sit above the layer', async () => {
  const { editor, write } = await seedVoice()
  // Voice open: the point is on the panel's edge, past the dock.
  await voiceButton(f!.page).click()
  // A second canvas window, so the switcher has somewhere to go.
  await f!.editor({ x: 700, y: 160 })
  const docked = await f!.page.evaluate(() => window.__cateE2E!.createDockEditor('right'))
  await expect.poll(() => f!.page.evaluate(id => !!document.querySelector(`[data-dock-zone="right"] [data-panel-id="${id}"], [data-dock-zone="right"]`), docked)).toBe(true)
  const dock = (await boxOf(f!.page, '[data-dock-zone="right"]'))!
  const canvasPanelId = (await relations(f!.page))!.canvasPanelId
  const canvas = (await boxOf(f!.page, `[data-canvas-container][data-canvas-panel-id="${canvasPanelId}"]`))!
  expect(dock.left).toBeGreaterThanOrEqual(canvas.right - 1)
  await write()
  const ends = await settledEnds(f!.page)
  // The voice point is past the dock; the editor end is on the canvas.
  expect(ends.from.x).toBeGreaterThanOrEqual(dock.right - 1)
  expect(ends.to.x).toBeLessThanOrEqual(canvas.right)
  // A hit-testable probe painted in the voice layer: what is on top at a point?
  const topAt = (selector: string) => f!.page.evaluate(sel => {
    const layer = document.querySelector('[data-relation-voice-layer] svg')!
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    for (const [name, value] of Object.entries({ x: -1e5, y: -1e5, width: 2e5, height: 2e5, fill: 'transparent', 'pointer-events': 'all' })) probe.setAttribute(name, String(value))
    layer.append(probe)
    try {
      const box = document.querySelector(sel)!.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return { inside: !!hit?.closest(sel), voice: !!hit?.closest('[data-relation-voice-layer]') }
    } finally { probe.remove() }
  }, selector)
  expect(await topAt('[data-dock-zone="right"]')).toEqual({ inside: false, voice: true })
  await f!.page.keyboard.press('ControlOrMeta+k')
  await expect(f!.page.locator('[data-palette-command]').first()).toBeVisible()
  expect(await topAt('[data-palette-command]')).toEqual({ inside: true, voice: false })
  await f!.page.keyboard.press('Escape')
  await f!.page.evaluate(id => window.__cateE2E!.focusPanel(id), editor.panelId)
  await f!.page.keyboard.down('Control'); await f!.page.keyboard.press('Tab')
  await expect.poll(() => f!.page.evaluate(() => window.__cateE2E!.switcher()?.overlayShown)).toBe(true)
  expect(await topAt('[data-testid="window-switcher"]')).toEqual({ inside: true, voice: false })
  await f!.page.keyboard.press('Escape'); await f!.page.keyboard.up('Control')
  expect(await relations(f!.page)).not.toBeNull()
})

test('T-E-016 a real voice conversation reading an open editor sends a read pulse editor → voice point', async () => {
  test.setTimeout(180_000)
  voice = await launchVoiceMode({ responder: OVERVIEW_RESPONDER, tokensPerSecond: 100 })
  const { page } = voice
  const alpha = path.join(voice.workspace, 'alpha.md')
  await fs.writeFile(alpha, '# Alpha notes\n')
  const editor = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 120, y: 160 }), alpha)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodeForPanel(id), editor)).toBeTruthy()
  const editorNode = (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), editor))!
  await page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await expect(page.locator('[data-voice-composer]')).toBeVisible({ timeout: 20_000 })
  await openView(page)
  await expect.poll(() => relations(page)).not.toBeNull()
  await page.evaluate(() => {
    const seen = new Map<string, unknown>()
    Object.assign(window, { pulseLog: seen })
    setInterval(() => { for (const pulse of window.__cateE2E!.relations()?.pulses ?? []) seen.set(pulse.id, pulse) }, 50)
  })
  const chatId = await newConversationBySpeech(voice, 'TOUCH Read the alpha notes')
  const actorId = `cate-agent:${await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())}:cate-direct:${chatId}`
  const logged = () => page.evaluate(() => [...(window as unknown as { pulseLog: Map<string, { verb: string; from: string; to: string; actorId: string; space: string | null }> }).pulseLog.values()])
  await expect.poll(async () => (await logged()).map(p => [p.verb, p.from, p.to, p.actorId]), { timeout: 60_000 }).toContainEqual(['read', editorNode, 'voice', actorId])
  expect((await logged()).filter(p => p.actorId === actorId).every(p => p.space === 'screen' || p.space === null)).toBe(true)
  expect(await relations(page)).not.toBeNull()
})
