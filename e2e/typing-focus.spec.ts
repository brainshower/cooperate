// NO-TRACE: Regression for automatic canvas activation interrupting an edit.
import { test, expect } from '@playwright/test'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusHiddenWindow } from './fixtures/electron-app'

let fixture: BoardFixture

test.beforeEach(async () => {
  fixture = await launchBoardFixture()
  await focusHiddenWindow(fixture.app, fixture.page)
})

test.afterEach(async () => { await fixture?.close() })

test('T-E-001 typing continues at the selection when a larger terminal becomes visible', {
  annotation: { type: 'requirement', description: 'REQ-typing: While a user edits a draft, the canvas shall leave keyboard input in the draft.' },
}, async () => {
  const { page, terminal } = fixture
  const chat = await page.evaluate(async id => {
    const canvas = window.__cateE2E!
    const chat = await canvas.createCateAgent({ x: 40, y: 40 })
    canvas.resizeNode(canvas.nodes().find(node => node.panelId === chat)!.id, { width: 470, height: 400 })
    canvas.moveNode(id, { x: 540, y: 40 })
    canvas.resizeNode(id, { width: 700, height: 800 })
    canvas.resetViewport()
    canvas.focusPanel(chat)
    return chat
  }, terminal)
  const draft = page.getByTestId('chat-composer-input')

  await test.step('Select the first letter of a chat draft', async () => {
    await draft.click()
    await draft.fill('red blue')
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowRight')
    await expect(draft).toBeFocused()
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true)
  })

  await test.step('Keep typing while automatic focus evaluates the larger terminal', async () => {
    await page.clock.install()
    await page.evaluate(() => window.__cateE2E!.setVoiceSettings({ autoFocusLargestVisibleNode: true }))
    // Run through the canvas debounce and terminal focus retries without refocusing the field.
    await page.clock.runFor(800)
    await page.keyboard.type('R')
    await expect(draft).toHaveValue('Red blue')
    expect(await page.evaluate(() => window.__cateE2E!.nodes().find(node => node.active)?.panelId)).toBe(chat)
  })

  await test.step('Allow automatic activation after leaving the draft', async () => {
    await draft.blur()
    await expect(draft).not.toBeFocused()
    await page.evaluate(() => window.__cateE2E!.setViewport({ x: -30, y: 0 }))
    await expect.poll(async () => {
      await page.clock.runFor(800)
      return page.evaluate(() => ({
        focused: document.hasFocus(),
        active: window.__cateE2E!.nodes().find(node => node.active)?.id,
      }))
    }).toStrictEqual({ focused: true, active: terminal })
  })
})
