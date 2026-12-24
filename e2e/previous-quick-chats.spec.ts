// Previous quick chats — read and delete a note's history on a canvas and in tabs — Phase 25 (REQ-021, REQ-008)
// Test Plan: provenance-foundations §4.5.4
// Each scratch note gets two real closed conversations with a scripted provider.
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { installFauxResponder } from './fixtures/faux-pi'
import { seededFolders } from './fixtures/nav-voice'
import { E2E_TIMEOUT_45000_MS } from './fixtures/timeouts'

const older = 'Where do kingfishers nest?'
const newer = 'What do kingfishers eat?'
let app: ElectronApplication, page: Page, workspace: string, userData: string

test.beforeEach(async () => {
  ;({ workspace, userData } = seededFolders([]))
  writeFileSync(path.join(workspace, 'birds.md'), '# Kingfishers')
  ;({ electronApp: app, mainWindow: page } = await launchApp({ start: workspace, userDataDir: userData }))
  await installFauxResponder({ app, page, workspace, userData },
    "ctx => fauxAssistantMessage(JSON.stringify(ctx.messages.at(-1)).includes('nest?') ? 'In riverbanks.' : 'Small fish.')")
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  removeTempFolders(workspace, userData)
})

async function closeConversation(panel: Locator, close: Locator, prompt: string, answer: string) {
  await test.step('Ask and close the reply to ' + prompt, async () => {
    await page.getByTestId('quick-chat-open').click()
    const input = panel.getByTestId('chat-composer-input')
    await input.fill(prompt)
    await input.press('Enter')
    await expect(panel).toContainText(answer, { timeout: E2E_TIMEOUT_45000_MS })
    await close.click()
    await expect(close).toHaveCount(0)
  }, { box: true })
}

test('T-E-25.2.06 a note lists earlier quick chats newest first, opens them read-only and drops history after the last deletion', { annotation: [
  { type: 'requirement', description: 'REQ-008: When a live quick chat is opened by link, the quick chat panel shall show a read-only preview.' },
  { type: 'requirement', description: 'REQ-021: When the note has archived quick chats, the quick chat header shall offer Previous quick chats.' },
  { type: 'requirement', description: 'REQ-021: The history list shall show first prompts newest first.' },
  { type: 'requirement', description: 'REQ-021: When the user picks an earlier chat, the panel shall show it read-only with a way back to the list.' },
  { type: 'requirement', description: 'REQ-021: When the user deletes a row, the panel shall confirm with its first prompt before removing it.' },
  { type: 'requirement', description: 'REQ-021: When the last row is deleted, the panel shall return to the current quick chat without a history icon.' },
  { type: 'requirement', description: 'REQ-021: When a quick chat closes without a message, the list shall omit it.' },
] }, async () => {
  // Arrange two closed chats belonging to one canvas note.
  await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 150, y: 120 }), path.join(workspace, 'birds.md'))
  const panel = page.getByTestId('quick-chat-floating')
  const history = panel.getByTestId('quick-history')
  const list = panel.getByTestId('previous-quick-list')
  const titles = list.getByTestId('previous-quick-title')
  const input = panel.getByTestId('chat-composer-input')
  const open = page.getByTestId('quick-chat-open')
  const close = panel.getByTestId('quick-chat-floating-close')
  await closeConversation(panel, close, older, 'In riverbanks.')
  await closeConversation(panel, close, newer, 'Small fish.')

  await test.step('Open history in the new panel and read the older answer', async () => {
    await open.click()
    await expect(history).toHaveAccessibleName('Previous quick chats')
    const button = (await history.boundingBox())!
    const right = (await close.boundingBox())!
    expect(button.x + button.width).toBeLessThanOrEqual(right.x)
    expect(Math.abs(right.y + right.height / 2 - button.y - button.height / 2)).toBeLessThan(2)
    await history.click()
    await expect(history).toHaveAttribute('aria-pressed', 'true')
    await expect(titles).toHaveText([newer, older])
    await titles.filter({ hasText: older }).click()
    await expect(panel).toContainText('In riverbanks.')
    await expect(panel.getByTestId('archived-bar')).toHaveText('This is an archived quick chat.')
    await expect(input).toBeHidden()
    await panel.getByTestId('previous-quick-back').click()
    await expect(titles).toHaveText([newer, older])
  })

  await test.step('Confirm deletion of the older conversation by its first prompt', async () => {
    const row = list.getByTestId('previous-quick-row').filter({ hasText: older })
    await row.hover()
    await row.getByTestId('previous-quick-delete').click()
    await expect(page.getByTestId('confirm-title')).toHaveText('Delete this quick chat?')
    await expect(page.getByTestId('confirm-body')).toHaveText(
      `This deletes the quick chat “${older}”. You can’t bring it back. CoOperate keeps only a list of what it read, such as files and web pages, not what was said.`)
    await expect(titles).toHaveText([newer, older])
    await page.getByTestId('confirm-action').click()
    await expect(titles).toHaveText([newer])
  })

  await test.step('Close the empty chat and check the list from a fresh chat', async () => {
    await panel.getByTestId('previous-quick-back').click()
    await expect(input).toHaveValue('')
    await close.click()
    await expect(panel).toHaveCount(0)
    await open.click()
    await input.fill('Unsent draft')
    await history.click()
    await expect(titles).toHaveText([newer])
  })

  await test.step('Delete the final row and return to the current draft', async () => {
    await list.getByTestId('previous-quick-row').hover()
    await list.getByTestId('previous-quick-delete').click()
    await expect(page.getByTestId('confirm-body')).toContainText(newer)
    await page.getByTestId('confirm-action').click()
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('Unsent draft')
    await expect(list).toHaveCount(0)
    await expect(history).toHaveCount(0)
  })

  await test.step('Open the live chat read-only and return to its draft', async () => {
    const id = await panel.getAttribute('data-quick-floating')
    await page.evaluate(chat => window.__cateE2E!.seedCateAgentChat({ x: 50, y: 90 }, [
      { type: 'user', id: 'question', text: 'What is open?' },
      { type: 'assistant', id: 'answer', text: `[Bird notes](cooperate:chat/${chat})`, streaming: false },
    ]), id)
    await page.getByTestId('chat-internal-link').click()
    await expect(panel.getByTestId('archived-bar')).toBeVisible()
    await expect(panel.getByTestId('archived-bar')).toHaveText('This quick chat is read-only.')
    await expect(input).toBeHidden()
    await close.click()
    await expect(input).toHaveValue('Unsent draft')
  })
})

test('T-E-25.2.08 tabs keep history between the picker and Close and open earlier quick chats inside the pane', { annotation: [
  { type: 'requirement', description: 'REQ-021: When only tabs are open, the history button shall appear between the picker and Close with no history row in the picker.' },
  { type: 'requirement', description: 'REQ-021: When the user opens an earlier quick chat in tabs, the pane shall show it read-only with a way back to the list.' },
] }, async () => {
  await test.step('Open the note with no canvas', async () => {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:confirmCloseCanvas')
      ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
    })
    await page.evaluate(() => {
      window.__cateE2E!.createDockEditor('center')
      for (const id of window.__cateE2E!.panelIdsOfType('canvas')) window.__cateE2E!.closePanel(id)
    })
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toHaveLength(0)
    await page.evaluate(file => window.__cateE2E!.openFile(file), path.join(workspace, 'birds.md'))
  })

  const pane = page.getByTestId('quick-chat-pane')
  const history = pane.getByTestId('quick-history')
  const picker = pane.getByTestId('quick-chat-picker')
  const close = pane.getByTestId('quick-chat-pane-close')
  const titles = pane.getByTestId('previous-quick-list').getByTestId('previous-quick-title')
  await closeConversation(pane, close, older, 'In riverbanks.')
  await closeConversation(pane, close, newer, 'Small fish.')

  await test.step('Inspect the header and expand the picker', async () => {
    await page.getByTestId('quick-chat-open').click()
    await expect(history).toBeVisible()
    const left = (await picker.boundingBox())!
    const middle = (await history.boundingBox())!
    const right = (await close.boundingBox())!
    expect(left.x + left.width).toBeLessThanOrEqual(middle.x)
    expect(middle.x + middle.width).toBeLessThanOrEqual(right.x)
    expect(Math.abs(left.y + left.height / 2 - middle.y - middle.height / 2)).toBeLessThan(2)
    expect(Math.abs(right.y + right.height / 2 - middle.y - middle.height / 2)).toBeLessThan(2)
    await picker.click()
    await expect(picker).toHaveAttribute('aria-expanded', 'true')
    await expect(pane).toContainText('Done')
    await expect(pane).not.toContainText('Previous quick chats')
    await picker.press('Escape')
  })

  await test.step('Read the newer answer in the pane and go back to both prompts', async () => {
    await history.click()
    await expect(titles).toHaveText([newer, older])
    await titles.filter({ hasText: newer }).click()
    await expect(pane).toContainText('Small fish.')
    await expect(pane.getByTestId('archived-bar')).toHaveText('This is an archived quick chat.')
    await expect(pane.getByTestId('chat-composer-input')).toBeHidden()
    await expect(page.getByTestId('quick-chat-floating')).toHaveCount(0)
    await pane.getByTestId('previous-quick-back').click()
    await expect(titles).toHaveText([newer, older])
  })
})
