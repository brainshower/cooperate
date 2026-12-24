// Voice Chats in Nav — voice conversations in the nav's chat list: listed with typed chats, the Conversations header, grouping, the current conversation, search, opening in the Voice view, and no crossing between kinds — Phase: none (smaller feature), sub-phase 1A (REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, REQ-006, REQ-007), Phase 25 (REQ-017)
// Test Plan: voice-chats-in-nav §4.1, §4.2, provenance-foundations §4.5
// Each test starts its own app on its own user data and a workspace whose chats
// were written to disk first (fixtures/nav-voice.ts). The app is the voice-mode
// one: a fake microphone, a fake speech service and the faux agent, so nothing
// reaches a real service. Native menus are answered in main (fixtures/nativeMenu.ts).
// The app is closed in afterEach, so a failure keeps its trace and screenshot.
import { E2E_TIMEOUT_20000_MS, E2E_TIMEOUT_60000_MS, E2E_TIMEOUT_180000_MS } from './fixtures/timeouts'
import { test, expect, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { launchApp, closeApp } from './fixtures/electron-app'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import {
  conversationsHeader, conversationsToggle, currentRows, groupingButton, launchNavVoice, navGroup, navRow, openVoiceView, quitCleanly, removeFolders, seededFolders,
  shownConversation, typedChat, voiceChat, type NavVoiceFixture,
} from './fixtures/nav-voice'
import { agentInput, card, newConversationBySpeech, selectNothing, sendRecording, speak, startRecording, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'

let f: NavVoiceFixture | undefined
let plain: ElectronApplication | undefined
const folders: string[] = []

test.afterEach(async () => {
  await f?.close().catch(() => undefined)
  f = undefined
  if (plain) await closeApp(plain).catch(() => undefined)
  plain = undefined
  removeFolders(folders)
})

async function start(chats: unknown[]): Promise<NavVoiceFixture> {
  const made = seededFolders(chats)
  folders.push(made.userData, made.workspace)
  f = await launchNavVoice(made)
  return f
}
const speaking = () => f as unknown as VoiceModeFixture
const chatOf = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.chatList().find(chat => chat.id === id) ?? null, chatId)
const agentWindows = (page: Page) => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))
const userMessages = (page: Page) => view(page).locator('[data-testid="user-message-text"]')
const marker = (page: Page, chatId: string) => navRow(page, chatId).locator('[data-chat-voice-marker]')

test.describe('the list', () => {
  test('T-E-1A.1.01 voice conversations and typed chats share one Recents list in the order of their last messages, and only voice rows carry the microphone mark', async () => {
    test.setTimeout(240_000)
    const { page } = await start([
      typedChat({ id: 't-old', title: 'Refactor notes', minutesAgo: 180 }),
      voiceChat({ id: 'v-mid', title: 'Draft the partner webinar invite', minutesAgo: 120 }),
      typedChat({ id: 't-new', title: 'Fix the board drag test', minutesAgo: 60 }),
      voiceChat({ id: 'v-newest', title: 'Find competitor pricing pages', minutesAgo: 30 }),
    ])
    // The conversations are ordered by their last messages.
    await expect.poll(() => navGroup(page, 'recents')).toEqual(['v-newest', 't-new', 'v-mid', 't-old'])

    const spoken = await newConversationBySpeech(speaking(), 'Summarize the release notes')
    await expect(navRow(page, spoken)).toBeVisible()
    // Watching the older one again leaves the spoken one to its time: just sent, so ahead of every typed chat.
    await navRow(page, 'v-mid').click()
    await expect.poll(() => navGroup(page, 'recents')).toEqual([spoken, 'v-newest', 't-new', 'v-mid', 't-old'])

    await expect(marker(page, spoken)).toBeVisible()
    await expect(marker(page, 't-new')).toHaveCount(0)
    await expect(marker(page, 't-old')).toHaveCount(0)
    await expect(navRow(page, 't-new').locator('[data-chat-voice-slot]')).toHaveCount(0)
    // One row skeleton: the current row, with its control, is no taller than a typed row.
    const [currentBox, typedBox] = [await navRow(page, 'v-mid').boundingBox(), await navRow(page, 't-new').boundingBox()]
    expect(currentBox!.height).toBe(typedBox!.height)
  })

  test('T-E-1A.1.02 Conversations collapsed and grouped in one workspace stays so there after a restart, and another workspace is untouched',
    { annotation: { type: 'covers', description: 'T-E-1A.1.03' } },
    async () => {
      test.setTimeout(240_000)
      const chats = [voiceChat({ id: 'v1', title: 'Weekly plan with Dana', minutesAgo: 30 }), typedChat({ id: 't1', title: 'Release notes for 0.9', minutesAgo: 90 })]
      const { page, app } = await start(chats)
      const first = { userData: folders[0], workspace: folders[1] }
      const second = seededFolders([typedChat({ id: 'other', title: 'Website copy', minutesAgo: 10 })])
      folders.push(second.userData, second.workspace)
      const firstWorkspaceId = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

      await test.step('group the list by kind, then collapse Conversations, in the first workspace', async () => {
        await conversationsToggle(page).focus()
        await page.keyboard.press('Tab')
        await expect(groupingButton(page)).toBeFocused()
        await expect(groupingButton(page)).toHaveAccessibleName('Group voice and chats')
        await page.keyboard.press('Enter')
        await expect(groupingButton(page)).toHaveAttribute('aria-pressed', 'true')
        await expect(groupingButton(page)).toHaveAccessibleName('Show all together')
        await expect.poll(() => navGroup(page, 'voice')).toEqual(['v1'])
        await expect.poll(() => navGroup(page, 'typed')).toEqual(['t1'])
        await conversationsToggle(page).click()
        await expect(conversationsToggle(page)).toHaveAttribute('aria-expanded', 'false')
        await expect(navRow(page, 'v1')).toHaveCount(0)
      })

      await test.step('a second workspace is open and mixed', async () => {
        await page.evaluate(async () => { await window.__cateE2E!.selectWorkspace(window.__cateE2E!.addWorkspace('Website')) })
        const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), second.workspace)
        // eslint-disable-next-line playwright/no-conditional-in-test -- the trust question only shows for a folder the profile has not seen
        await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
        expect(await opened).toBe(true)
        await expect(navRow(page, 'other')).toBeVisible()
        await expect(conversationsToggle(page)).toHaveAttribute('aria-expanded', 'true')
        await conversationsHeader(page).hover()
        await expect(groupingButton(page)).toHaveAttribute('aria-pressed', 'false')
        await expect.poll(() => navGroup(page, 'recents')).toEqual(['other'])
      })

      await test.step('back in the first workspace it is still collapsed; quit and start again', async () => {
        await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), firstWorkspaceId)
        await expect(conversationsToggle(page)).toHaveAttribute('aria-expanded', 'false')
        await quitCleanly(app)
        await f!.close().catch(() => undefined)
        f = await launchNavVoice(first)
      })

      const again = f!.page
      await expect(conversationsToggle(again)).toHaveAttribute('aria-expanded', 'false')
      await expect(navRow(again, 'v1')).toHaveCount(0)
      await conversationsToggle(again).click()
      await expect.poll(() => navGroup(again, 'voice')).toEqual(['v1'])
      await expect.poll(() => navGroup(again, 'typed')).toEqual(['t1'])
      await conversationsHeader(again).hover()
      await expect(groupingButton(again)).toHaveAttribute('aria-pressed', 'true')
    })

  test('T-E-1A.1.04 after a restart the conversation watched before is still the current one without the Voice view having been opened; its row is marked, in activity order, once the Voice view shows', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([
      voiceChat({ id: 'v-new', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 }),
      voiceChat({ id: 'v-old', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    const made = { userData: folders[0], workspace: folders[1] }

    await test.step('watch the older conversation, then close the Voice view', async () => {
      await navRow(page, 'v-old').click()
      await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-old')
      await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-old')
      await page.evaluate(() => window.__cateE2E!.setSidebarHidden('right', true))
      await expect(view(page)).toBeHidden()
    })

    await test.step('quit and start again', async () => {
      await quitCleanly(app)
      await f!.close().catch(() => undefined)
      f = await launchNavVoice(made)
    })

    const again = f!.page
    await expect(navRow(again, 'v-old')).toBeVisible()
    // The Voice view is not on screen: the nav alone has made the remembered conversation the current one, and no row is drawn as current.
    await expect(view(again)).toBeHidden()
    await expect.poll(() => watched(again)).toBe('v-old')
    await expect(currentRows(again)).toHaveCount(0)

    await openVoiceView(again)
    await expect(currentRows(again)).toHaveCount(1)
    await expect(currentRows(again)).toHaveAttribute('data-chat-row', 'v-old')
    await expect.poll(() => navGroup(again, 'recents')).toEqual(['v-new', 't1', 'v-old'])
    await expect(navRow(again, 'v-old').locator('[data-chat-continue]')).toBeVisible()
  })

  const VOICE_CONTINUE_TIMEOUT_MS = 240_000

  test('T-E-1A.1.05 deleting the current conversation from its row menu leaves no row marked, and the continue key then starts a new conversation', { annotation: [
    { type: 'requirement', description: 'REQ-004: When the current conversation is deleted, the continue key shall start a new conversation.' },
    { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
    { type: 'requirement', description: 'REQ-017: The Delete dialog shall name the voice conversation before removal.' },
  ] }, async () => {
    test.setTimeout(VOICE_CONTINUE_TIMEOUT_MS)
    const { page, app } = await start([
      voiceChat({ id: 'v-only', title: 'Rename the launch board columns', minutesAgo: 20 }),
      typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 }),
    ])
    await openVoiceView(page)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-only')

    await test.step('Confirm deletion of the current conversation', async () => {
      await answerNativeMenus(app)
      await pickNextMenuItem(app, 'delete')
      await page.getByTestId('chat-row-v-only').click({ button: 'right' })
      await expect(page.getByTestId('confirm-title')).toContainText('Rename the launch board columns')
      await page.getByTestId('confirm-action').click()
      await expect(page.getByTestId('chat-row-v-only')).toHaveCount(0)
      expect(menuIds((await menusShown(app)).at(-1)!)).toContain('delete')
      await expect(page.getByTestId('chat-row-t1')).toBeVisible()
      await expect(currentRows(page)).toHaveCount(0)
      expect(await voiceChats(page)).toStrictEqual([])
    })

    await test.step('Continue with a new conversation', async () => {
      // Nothing to continue: the continue key records a new conversation.
      speaking().fake.script.transcript = 'Draft the partner webinar invite'
      await selectNothing(page)
      await speak(speaking(), 'x')
      await expect.poll(() => voiceChats(page).then(chats => chats.length), { timeout: E2E_TIMEOUT_20000_MS }).toBe(1)
      const created = (await voiceChats(page))[0].id
      expect(created).not.toBe('v-only')
      await expect(currentRows(page)).toHaveAttribute('data-chat-row', created)
      expect(await agentInput(app)).toStrictEqual([{ kind: 'prompt', panelId: `cate-direct:${created}`, text: 'Draft the partner webinar invite' }])
    })
  })

  test('T-E-1A.1.06 Search finds a voice conversation by a word only its summary has, and opening the result shows it in the Voice view', async () => {
    const { page } = await start([
      voiceChat({ id: 'v-headlines', title: 'Draft headline options for the Pricing page', minutesAgo: 4000, summary: 'Three headlines; the second shortened.' }),
      voiceChat({ id: 'v-other', title: 'Rename the launch board columns', minutesAgo: 30, summary: 'Renamed three columns.' }),
      typedChat({ id: 't1', title: 'Refactor notes', minutesAgo: 60 }),
    ])
    const search = page.locator('[data-nav-search]')
    await search.fill('SHORTENED')
    const results = page.locator('[data-nav-search-group="chats"] [data-chat-row]')
    await expect(results).toHaveCount(1)
    await expect(results).toHaveAttribute('data-chat-row', 'v-headlines')
    await expect(marker(page, 'v-headlines')).toBeVisible()
    // The summary matched, and is not shown.
    await expect(page.locator('[data-nav-search-results]')).not.toContainText('shortened')

    await search.press('Enter')
    await expect(view(page)).toBeVisible()
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-headlines')
    expect(await watched(page)).toBe('v-headlines')
    expect(await agentWindows(page)).toEqual([])
  })

  test('T-E-1A.1.07 the Conversations header stays at the top of the list while Needs Input and the rows scroll under it, with its grouping button still a hover away', async () => {
    test.setTimeout(240_000)
    const { page } = await start(Array.from({ length: 40 }, (_, index) => typedChat({ id: `t${index}`, title: `Chat number ${index}`, minutesAgo: index + 10 })))
    const region = page.locator('[data-nav-chats-region]')
    const needsInput = region.locator('[data-interrupt-id]')

    await test.step('a conversation asks a question: a Needs Input card sits above the header', async () => {
      await newConversationBySpeech(speaking(), 'ASK which region to check')
      await expect(needsInput).toBeVisible({ timeout: 60_000 })
      const [cardBox, headerBox] = [await needsInput.boundingBox(), await conversationsHeader(page).boundingBox()]
      expect(cardBox!.y).toBeLessThan(headerBox!.y)
      await expect(navRow(page, 't39')).not.toBeInViewport()
    })

    await navRow(page, 't1').hover()
    await page.mouse.wheel(0, 6000)
    await expect(navRow(page, 't39')).toBeInViewport()
    await expect(navRow(page, 't0')).not.toBeInViewport()
    // Needs Input has scrolled away; the header has not.
    await expect(needsInput).not.toBeInViewport()
    await expect(conversationsHeader(page)).toBeInViewport()
    const [headerBox, regionBox] = [await conversationsHeader(page).boundingBox(), await region.boundingBox()]
    expect(Math.abs(headerBox!.y - regionBox!.y)).toBeLessThanOrEqual(1)
    await conversationsHeader(page).hover()
    await expect(groupingButton(page)).toBeVisible()
  })
})

test.describe('opening a voice conversation', () => {
  test('T-E-1A.2.01 with the right sidebar hidden, clicking a voice row shows that conversation\'s whole thread in the Voice view, without focusing its composer or opening a window', async () => {
    test.setTimeout(240_000)
    const { page } = await start([voiceChat({ id: 'v-old', title: 'Split Beta feedback triage', minutesAgo: 300 })])
    const spoken = await newConversationBySpeech(speaking(), 'Summarize the release notes')
    await expect(userMessages(page)).toHaveText('Summarize the release notes', { timeout: 30_000 })

    await test.step('watch the other conversation, then hide the right sidebar', async () => {
      await navRow(page, 'v-old').click()
      await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-old')
      await page.evaluate(() => window.__cateE2E!.setSidebarHidden('right', true))
      await expect(view(page)).toBeHidden()
    })

    await navRow(page, spoken).click()
    await expect(view(page)).toBeVisible()
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', spoken)
    await expect(userMessages(page)).toHaveText('Summarize the release notes', { timeout: 30_000 })
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', spoken)
    // Focus stays on the row that was clicked; the composer did not take it.
    await expect(navRow(page, spoken)).toBeFocused()
    await expect(view(page).locator('[data-voice-composer] textarea')).not.toBeFocused()
    expect((await chatOf(page, spoken))?.hostPanelId).toBeNull()
    expect(await agentWindows(page)).toEqual([])
  })

  test('T-E-1A.2.03 in a workspace with no canvas, clicking a voice row opens it in the Voice view and makes no tab', async () => {
    const { page, app, workspace } = await start([voiceChat({ id: 'v1', title: 'Weekly plan with Dana', minutesAgo: 30 })])

    await test.step('open a file as a tab, then close the canvas: tabs only', async () => {
      writeFileSync(path.join(workspace, 'notes.md'), '# Notes\n')
      await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
      await page.locator(`[data-nav-section-body="files"] [data-filepath="${path.join(workspace, 'notes.md')}"]`).click({ modifiers: ['Alt'] })
      await expect.poll(() => page.evaluate(file => window.__cateE2E!.panelForFile(file), path.join(workspace, 'notes.md'))).not.toBeNull()
      await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      const [canvas] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
      await page.locator(`[data-tab-panel-id="${canvas}"]`).hover()
      await page.locator(`[data-tab-panel-id="${canvas}"] [data-tab-close]`).click()
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    })

    const tabsBefore = await page.locator('[data-tab-panel-id]').count()

    await navRow(page, 'v1').click()
    await expect(view(page)).toBeVisible()
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v1')
    expect(await agentWindows(page)).toEqual([])
    await expect(page.locator('[data-tab-panel-id]')).toHaveCount(tabsBefore)
    expect((await chatOf(page, 'v1'))?.hostPanelId).toBeNull()
  })

  test('T-E-1A.2.04 from the popped-out Navigator, clicking a voice row opens it in the main window\'s Voice view', async () => {
    const { page, app } = await start([
      voiceChat({ id: 'v-new', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      voiceChat({ id: 'v-old', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await page.locator('[data-nav-pop-out]').click()
    await expect.poll(() => app.windows().filter(window => !window.isClosed() && window.url() === 'about:blank').length, { message: 'a Navigator window' }).toBe(1)
    const navigator = app.windows().find(window => !window.isClosed() && window.url() === 'about:blank')!
    await expect(navigator.locator('[data-nav-mode="navigator"]')).toBeVisible()
    // The Voice view is not open yet, so no row is drawn as current.
    await expect(view(page)).toBeHidden()
    await expect(navigator.locator('[data-chat-current="true"]')).toHaveCount(0)

    await navigator.locator('[data-chat-row="v-old"]').click()
    await expect(view(page)).toBeVisible()
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-old')
    await expect(navigator.locator('[data-chat-current="true"]')).toHaveAttribute('data-chat-row', 'v-old')
    await expect(navigator.locator('[data-voice-view]')).toHaveCount(0)
    expect(await agentWindows(page)).toEqual([])
  })

  test('T-E-1A.2.05 with no speech key set up, clicking a voice row still opens the Voice view, on its set-up state', async () => {
    const made = seededFolders([voiceChat({ id: 'v1', title: 'Weekly plan with Dana', minutesAgo: 30 })])
    folders.push(made.userData, made.workspace)
    const launched = await launchApp({ userDataDir: made.userData, env: { PI_OFFLINE: '1' } })
    plain = launched.electronApp
    const page = launched.mainWindow
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), made.workspace)
    // eslint-disable-next-line playwright/no-conditional-in-test -- the trust question only shows for a folder the profile has not seen
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    await expect(navRow(page, 'v1')).toBeVisible()
    await expect(view(page)).toBeHidden()

    await navRow(page, 'v1').click()
    await expect(view(page)).toBeVisible()
    await expect(view(page).locator('[data-voice-setup="no-key"]')).toBeVisible()
    await expect(view(page).locator('[data-voice-setup-action]')).toBeVisible()
    expect(await agentWindows(page)).toEqual([])
  })

  test('T-E-1A.2.08 a click on another voice row while a recording runs changes the watched conversation, and the words still land where the recording was started', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([
      voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      voiceChat({ id: 'v-b', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await openVoiceView(page)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-a')
    speaking().fake.script.transcript = 'Add the newest three to the list'
    await selectNothing(page)
    await startRecording(speaking(), 'x')
    await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('Continuing')

    await navRow(page, 'v-b').click()
    await expect.poll(() => watched(page)).toBe('v-b')
    // One row is current, the one now watched; the recording's own row keeps its Send and nothing more.
    await expect(currentRows(page)).toHaveCount(1)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-b')
    await expect(navRow(page, 'v-a').locator('[data-chat-continue]')).toHaveAttribute('data-voice-send', 'continue')
    await sendRecording(speaking(), 'x')

    await expect.poll(() => agentInput(app), { timeout: 30_000 }).toEqual([{ kind: 'prompt', panelId: 'cate-direct:v-a', text: 'Add the newest three to the list' }])
    expect(await watched(page)).toBe('v-b')
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-b')
  })
})

test.describe('a voice conversation stays a voice conversation', () => {
  test('T-E-1A.2.06 renaming a voice row from its menu, which has no way to open a window, renames it in the row and in the Voice view\'s header', { annotation: [
    { type: 'requirement', description: 'REQ-007: When a voice chat is renamed, the Voice header and sidebar shall show the new name without opening a window.' },
    { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
    { type: 'requirement', description: 'REQ-017: The voice conversation menu shall list Archive immediately before Delete.' },
  ] }, async () => {
    test.setTimeout(E2E_TIMEOUT_180000_MS)
    const { page, app } = await start([voiceChat({ id: 'v1', title: 'Weekly plan with Dana', minutesAgo: 30 })])
    await page.getByTestId('chat-row-v1').click()
    const goal = view(page).getByTestId('header-goal')
    await expect(goal).toHaveText('Weekly plan with Dana', { timeout: E2E_TIMEOUT_60000_MS })

    await test.step('Inspect the voice menu and rename the chat', async () => {
      await answerNativeMenus(app)
      await pickNextMenuItem(app, 'rename')
      await page.getByTestId('chat-row-v1').click({ button: 'right' })
      expect(menuIds((await menusShown(app)).at(-1)!)).toStrictEqual(['rename', 'Change color', 'pin', 'archive', 'delete'])
      const input = page.getByTestId('chat-row-v1').getByTestId('chat-rename')
      await input.fill('Quarterly pricing review')
      await input.press('Enter')
    })

    await expect(page.getByTestId('chat-row-v1')).toContainText('Quarterly pricing review')
    await expect(goal).toHaveText('Quarterly pricing review')
    expect(await agentWindows(page)).toStrictEqual([])
  })

  test('T-E-1A.2.07 a pinned voice row dropped on the canvas opens no window, and a typed chat dropped on the Voice view changes nothing', async () => {
    const { page } = await start([
      voiceChat({ id: 'v-pin', title: 'Weekly plan with Dana', minutesAgo: 30, pinned: true }),
      typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 }),
    ])
    await navRow(page, 'v-pin').click()
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-pin')
    const canvas = page.locator('[data-canvas-container]')

    await test.step('drag the pinned voice row onto the canvas', async () => {
      await navRow(page, 'v-pin').dragTo(canvas, { targetPosition: { x: 500, y: 300 } })
      // A typed row dropped the same way opens its window: that is the signal the drop was delivered.
      await navRow(page, 't1').dragTo(canvas, { targetPosition: { x: 500, y: 300 } })
      await expect.poll(() => chatOf(page, 't1').then(chat => chat?.hostPanelId ?? '')).not.toBe('')
      expect((await chatOf(page, 'v-pin'))?.hostPanelId).toBeNull()
      expect(await agentWindows(page)).toHaveLength(1)
    })

    await test.step('drag a typed chat onto the Voice view', async () => {
      const windowOfTyped = (await chatOf(page, 't1'))!.hostPanelId
      await navRow(page, 't1').dragTo(view(page))
      await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-pin')
      expect(await watched(page)).toBe('v-pin')
      expect((await chatOf(page, 't1'))?.hostPanelId).toBe(windowOfTyped)
      await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-pin')
    })
  })
})
