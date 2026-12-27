// Navigation Consolidation — closing a chat's tab closes the view, never the chat; the chat survives a restart, reopens with its history, continues and leaves only through Delete — Phase: none, Navigation Consolidation (REQ-003), Phase 25 (REQ-017)
// Test Plan: navigation-consolidation §4.1
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) answers once, then differently
// once the conversation has a second user message, so the continuation proves the same
// session resumed. The saved chat record is read from `.cooperate/chats.json`. Reopen is a
// click on the chat row in the sidebar (Return takes spot 1); Delete is the row's
// Delete… menu item (native menu answered in main) with the confirmation accepted; the
// restart quits cleanly (the quit question answered Quit, exit code 0) and relaunches.
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'
import { E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_45000_MS, E2E_TIMEOUT_180000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { expandWorkspaceTree } from './fixtures/board'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { addSiblingWindowTab, windowTab } from './fixtures/window-tabs'

const savedChat = async (workspace: string, chatId: string) => {
  const saved = JSON.parse(await fs.readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8'))
  return saved.chats.find((row: { id: string }) => row.id === chatId) as { hostPanelId?: string; sessionFile?: string; lastMessageAt?: number } | undefined
}

let app: ElectronApplication | undefined
const folders: string[] = []

/** Quit the way a user does — answering any quit question with Quit — and require a
 *  clean exit, so everything Cate saves on quit is saved (closeApp would kill a quit
 *  still waiting on a question). */
async function quitCleanly(quitting: ElectronApplication): Promise<void> {
  const child = quitting.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await quitting.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'Cate must quit cleanly').toBe(0)
}

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
})

test('T-E-002 a closed chat tab keeps the chat; after a restart its row reopens it with its history, it continues, and it leaves only through Delete', { annotation: [
  { type: 'requirement', description: 'REQ-003: When a closed chat is reopened after restart, the chat shall keep its history and continue the same session.' },
  { type: 'requirement', description: 'REQ-003: When deletion is confirmed, the app shall remove the chat and its transcript.' },
  { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
  { type: 'requirement', description: 'REQ-017: When the Delete dialog opens, the Cancel button shall have focus.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-chat-reopen-e2e-')))
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-chat-reopen-userdata-'))
  folders.push(workspace, userData)
  const env = { PI_OFFLINE: '1' }
  const first = await launchApp({ userDataDir: userData, env })
  app = first.electronApp
  const f = { app, page: first.mainWindow, workspace, userData }

  const { chat, sessionFile } = await test.step('a chat answers once and saves its session', async () => {
    await trustAndOpenWorkspace(f.page, workspace)
    await installFauxResponder(f, `(context) => {
      const users = context.messages.filter(message => message.role === 'user')
      return fauxAssistantMessage(users.length > 1 ? 'Continued after reopening.' : 'First answer, kept.')
    }`)
    const chat = await startPiPanel(f, { x: 400, y: 80 }, 'Keep this chat after closing')
    await expect(chat.surface.getByTestId('pi-transcript')).toContainText('First answer, kept.', { timeout: E2E_TIMEOUT_45000_MS })
    await expect.poll(async () => (await savedChat(workspace, chat.chatId))?.sessionFile ?? '').not.toBe('')
    return { chat, sessionFile: (await savedChat(workspace, chat.chatId))!.sessionFile! }
  })

  await test.step('× on the chat\'s tab closes the view and keeps the chat record', async () => {
    await addSiblingWindowTab(f.page, chat.panelId, 'New Agent Chat')
    const close = windowTab(f.page, chat.panelId).getByTestId('window-tab-close')
    await expect(close).toBeVisible()
    await close.click()
    await expect(windowTab(f.page, chat.panelId)).toHaveCount(0)
    await expect.poll(async () => {
      const row = await savedChat(workspace, chat.chatId)
      return row ? (row.hostPanelId ?? 'not open') : 'deleted'
    }).toBe('not open')
    expect((await savedChat(workspace, chat.chatId))!.lastMessageAt).toStrictEqual(expect.any(Number))
    // A typed chat is never in the Voice view.
    expect(await f.page.evaluate(() => window.__cateE2E!.voiceChats().map(row => row.id))).not.toContain(chat.chatId)
  })

  const resumed = await test.step('after a clean restart the closed chat is still listed, not open', async () => {
    await quitCleanly(app!); app = undefined
    const second = await launchApp({ userDataDir: userData, env })
    app = second.electronApp
    const resumed = { ...f, app, page: second.mainWindow }
    await openFauxGate(resumed)
    await expect.poll(() => resumed.page.evaluate(() => window.__cateE2E!.chatList().map(row => [row.id, row.hostPanelId])))
      .toContainEqual([chat.chatId, null])
    await expandWorkspaceTree(resumed.page)
    await expect(resumed.page.getByTestId(`chat-row-${chat.chatId}`)).toBeVisible()
    return resumed
  })

  const row = resumed.page.getByTestId(`chat-row-${chat.chatId}`)
  const nodePanels = async () => (await resumed.page.evaluate(() => window.__cateE2E!.nodes())).map(node => node.panelId)

  const { view, panelId } = await test.step('clicking the chat row opens a new agent window holding just that chat, with its history', async () => {
    const before = new Set(await nodePanels())
    await row.click()
    // With the canvas in view it opens through the numbered spots; Return takes spot 1.
    await expect(resumed.page.getByTestId('canvas-placement-instructions')).toBeVisible()
    await resumed.page.keyboard.press('Enter')
    await expect.poll(async () => (await nodePanels()).filter(id => !before.has(id))).toHaveLength(1)
    const [panelId] = (await nodePanels()).filter(id => !before.has(id))
    expect(panelId).not.toBe(chat.panelId)
    const view = await focusPanel(resumed, panelId)
    await expect(view.getByTestId('pi-transcript')).toContainText('First answer, kept.', { timeout: E2E_TIMEOUT_30000_MS })
    await expect(windowTab(resumed.page, panelId)).toBeVisible()
    await expect.poll(async () => (await savedChat(workspace, chat.chatId))?.hostPanelId).toBe(panelId)
    return { view, panelId }
  })

  await test.step('clicking the row again brings up the same window instead of a second one', async () => {
    const before = await nodePanels()
    await row.click()
    // An open chat is brought into view: no spot picker, no second window.
    await expect(resumed.page.getByTestId('canvas-placement-instructions')).toHaveCount(0)
    expect(await nodePanels()).toStrictEqual(before)
    expect((await savedChat(workspace, chat.chatId))!.hostPanelId).toBe(panelId)
  })

  await test.step('a new message continues the same session', async () => {
    const composer = view.getByTestId('chat-composer-input')
    await expect(composer).toBeEnabled()
    await composer.fill('Carry on')
    await composer.press('Enter')
    await expect(view.getByTestId('pi-transcript')).toContainText('Continued after reopening.', { timeout: E2E_TIMEOUT_45000_MS })
    expect((await savedChat(workspace, chat.chatId))!.sessionFile).toBe(sessionFile)
  })

  await test.step('Delete… on the chat row removes the record and the transcript', async () => {
    // The chat list names files inside the workspace relative to its folder.
    const transcriptFile = path.resolve(workspace, sessionFile)
    await fs.access(transcriptFile)
    await answerNativeMenus(resumed.app)
    await pickNextMenuItem(resumed.app, 'delete')
    await row.click({ button: 'right' })
    await expect(resumed.page.getByTestId('confirm-cancel')).toBeFocused()
    await expect(row).toBeVisible()
    await resumed.page.getByTestId('confirm-action').click()
    await expect(row).toHaveCount(0)
    await expect.poll(async () => (await savedChat(workspace, chat.chatId)) ? 'kept' : 'deleted').toBe('deleted')
    await expect.poll(() => fs.access(transcriptFile).then(() => 'exists', () => 'gone')).toBe('gone')
  })
})
