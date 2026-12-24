// Settings Reorg — recoloring a chat's agent from the chat list — Phase 17a G4 (REQ-032)
// Test Plan: settings-reorg §4.4.3
// The board fixture with a scripted agent (faux provider, fixtures/faux-pi.ts), closed in afterEach so a
// failure keeps its evidence. Native menus can't be read through the DOM: fixtures/nativeMenu.ts records
// each menu main pops up and clicks the item the test names. The chat-row menu itself is unit-tested
// (T-U-029, src/renderer/nav/chatMenu.test.ts).
import { test, expect } from '@playwright/test'
import { launchBoardFixture, expandWorkspaceTree, type BoardFixture } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { windowTab } from './fixtures/window-tabs'
import { answerNativeMenus, pickNextMenuItem, menusShown } from './fixtures/nativeMenu'
import { ACCENT_COLORS } from '../src/shared/colors'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('T-E-020 a chat-row color choice updates its owner dot and is marked when the menu reopens', async () => {
  f = await launchBoardFixture({ env: { CATE_E2E_AUTH_FILE: '' } })
  await installFauxResponder(f, `()=>fauxAssistantMessage('Ready for recolor.')`)
  const chat = await startPiPanel(f, { x: 600, y: 100 }, 'Say ready')
  await expect(chat.surface).toContainText('Ready for recolor.', { timeout: 30000 })
  await expandWorkspaceTree(f.page)
  await answerNativeMenus(f.app)
  const dot = windowTab(f.page, chat.panelId).locator('[data-owner-dot] [data-owner-mark]').first()
  const before = await dot.evaluate(el => getComputedStyle(el).backgroundColor)
  const color = ACCENT_COLORS.find(hex => {
    const rgb = hex.match(/\w\w/g)!.map(n => parseInt(n, 16))
    return `rgb(${rgb.join(', ')})` !== before
  })!

  // Change color from the chat row's menu: the owner mark in the window title follows, live.
  await pickNextMenuItem(f.app, `color:${color}`)
  const row = f.page.locator(`[data-chat-row="${chat.chatId}"]`)
  await row.click({ button: 'right' })
  const rgb = color.match(/\w\w/g)!.map(n => parseInt(n, 16))
  await expect(dot).toHaveCSS('background-color', `rgb(${rgb.join(', ')})`)

  // Reopened, the menu marks the chosen color as the current one.
  await row.click({ button: 'right' })
  const menu = (await menusShown(f.app)).at(-1)!
  const selected = menu.flatMap(item => item.submenu ?? []).find(item => item.id === `color:${color}`)!
  expect(selected.enabled).toBe(false)
  expect(selected.label).toContain('✓')
})
