// Voice Chats in Nav — starting and continuing voice conversations from the nav by mouse (the New voice button and a voice row's continue control), the recording's state in the nav, and the Voice view without History — Phase: none (smaller feature), sub-phase 1B (REQ-008, REQ-009, REQ-010, REQ-011)
// Test Plan: voice-chats-in-nav §4.3, §4.4
// Each test starts its own app on its own user data and a workspace whose chats
// were written to disk first (fixtures/nav-voice.ts): the voice-mode app, with a
// fake microphone, a fake speech service and the faux agent. A recording is
// started and sent with the nav's own controls; the voice keys are pressed only
// where a case is about the keys. The app is closed in afterEach, so a failure
// keeps its trace and screenshot.
import { test, expect, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import {
  continueControl, currentRows, launchNavVoice, navGroup, navRow, newVoiceButton, openVoiceView, quitCleanly, removeFolders, seededFolders, shownConversation,
  selectMapNode, typedChat, voiceChat, type NavVoiceFixture,
} from './fixtures/nav-voice'
import { agentInput, card, focusSnapshot, micLive, selectNothing, sounds, startRecording, strip, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'
import { voiceChord } from './fixtures/voice-app'
import type { SpeechScript } from './fixtures/voiceFakes'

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

async function start(chats: unknown[], script?: SpeechScript): Promise<NavVoiceFixture> {
  const made = seededFolders(chats)
  folders.push(made.userData, made.workspace)
  f = await launchNavVoice(made, script ? { script } : {})
  return f
}
const speaking = () => f as unknown as VoiceModeFixture
const userMessages = (page: Page) => view(page).locator('[data-testid="user-message-text"]')
const audioChunks = () => f!.fake.messages.filter(Buffer.isBuffer).length
const idle = (page: Page) => expect.poll(() => page.evaluate(() => window.__cateE2E!.voiceState().kind), { timeout: 15_000 }).toBe('idle')

/** Tab, the way a person does, until `selector` has focus; fails naming where focus is instead. */
async function tabTo(page: Page, selector: string): Promise<void> {
  await test.step(`Tab to ${selector}`, async () => {
    const reached = () => page.evaluate(sel => !!document.activeElement?.matches(sel), selector)
    for (let stops = 0; stops < 40 && !(await reached()); stops++) await page.keyboard.press('Tab')
    await expect(page.locator(selector), 'Tab did not reach it').toBeFocused({ timeout: 0 })
  }, { box: true })
}

/** The recording a nav control started is running: its card is in the Voice view and the microphone is sending audio. */
async function recordingRuns(page: Page, before: number): Promise<void> {
  await test.step('the recording runs', async () => {
    await expect(card(page)).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => micLive(page)).toBe(true)
    await expect.poll(audioChunks, { timeout: 15_000 }).toBeGreaterThan(before)
  }, { box: true })
}
/** The card and the microphone are gone, and the recorder is idle. */
async function recordingOver(page: Page): Promise<void> {
  await test.step('the recording is over', async () => {
    await expect(card(page)).toHaveCount(0)
    await expect.poll(() => micLive(page)).toBe(false)
    await idle(page)
  }, { box: true })
}

test.describe('the New voice button', () => {
  test('T-E-1B.3.01 New voice records a new conversation as the new-conversation key does: the capture is what was selected, focus and the selection do not move, and a second click sends it', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 })])
    await expect(newVoiceButton(page)).toHaveAccessibleName('New voice conversation')
    // What the user has selected: a node on a map, with focus in the map.
    await selectMapNode(f!)
    const before = await focusSnapshot(page)
    expect(before.nodes).toHaveLength(1)
    expect(before.active).not.toBe('none')
    speaking().fake.script.transcript = 'Summarize the release notes'
    const chunks = audioChunks()

    await newVoiceButton(page).click()
    await recordingRuns(page, chunks)
    await expect(view(page)).toBeVisible()
    await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('New conversation')
    // Nothing took focus and the selection stayed put; the capture names the node, taken before anything moved.
    expect(await focusSnapshot(page)).toEqual(before)
    const recording = (await page.evaluate(() => window.__cateE2E!.voiceMode())).recording!
    expect(recording.capture!.source).toBe('voice')
    expect(recording.capture!.envelope.path.at(-1)).toMatchObject({ kind: 'node', label: 'Beta feedback triage' })
    // The button is the recording's control now: it shows the time, and a click sends.
    await expect(newVoiceButton(page)).toHaveAttribute('data-voice-send', 'new')
    await expect(newVoiceButton(page)).toHaveAccessibleName('Send')
    await expect(newVoiceButton(page)).toContainText(/^\d:\d\d$/)

    await newVoiceButton(page).click()
    await recordingOver(page)
    await expect(newVoiceButton(page)).not.toHaveAttribute('data-voice-send', /.+/)
    await expect.poll(() => voiceChats(page).then(chats => chats.length), { timeout: 20_000 }).toBe(1)
    const created = (await voiceChats(page))[0].id
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', created)
    await expect(userMessages(page)).toContainText('Summarize the release notes', { timeout: 30_000 })
    const sent = await agentInput(app)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ kind: 'prompt', panelId: `cate-direct:${created}` })
    // The words, with the selected node as their context.
    expect(sent[0].text).toContain('Summarize the release notes')
    expect(sent[0].text).toContain('Beta feedback triage')
  })

  test('T-E-1B.3.02 with no speech key, New voice starts no recording: the failed tone plays and the Voice view opens on its set-up state', async () => {
    const made = seededFolders([typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 })])
    folders.push(made.userData, made.workspace)
    const launched = await launchApp({ userDataDir: made.userData, env: { PI_OFFLINE: '1' } })
    plain = launched.electronApp
    const page = launched.mainWindow
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), made.workspace)
    // eslint-disable-next-line playwright/no-conditional-in-test -- the trust question only shows for a folder the profile has not seen
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    await expect(navRow(page, 't1')).toBeVisible()
    const heard = (await sounds(page)).length

    await newVoiceButton(page).click()
    await expect(view(page)).toBeVisible()
    await expect(view(page).locator('[data-voice-setup]')).toBeVisible()
    await expect.poll(() => sounds(page).then(list => list.slice(heard))).toContain('failed')
    await expect(card(page)).toHaveCount(0)
    expect(await micLive(page)).toBe(false)
    await expect(newVoiceButton(page)).not.toHaveAttribute('data-voice-send', /.+/)
    expect(await voiceChats(page)).toEqual([])
  })

  test('T-E-1B.3.03 from the popped-out Navigator, New voice records in the main window, and an older row\'s continue control continues that conversation', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([
      voiceChat({ id: 'v-new', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      voiceChat({ id: 'v-old', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await page.locator('[data-nav-pop-out]').click()
    await expect.poll(() => app.windows().filter(window => !window.isClosed() && window.url() === 'about:blank').length, { message: 'a Navigator window' }).toBe(1)
    const navigator = app.windows().find(window => !window.isClosed() && window.url() === 'about:blank')!
    await expect(navigator.locator('[data-nav-mode="navigator"]')).toBeVisible()

    await test.step('New voice in the Navigator records a new conversation in the main window', async () => {
      speaking().fake.script.transcript = 'Draft the partner webinar invite'
      const chunks = audioChunks()
      await navigator.locator('[data-nav-new-voice]').click()
      await recordingRuns(page, chunks)
      await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('New conversation')
      await expect(navigator.locator('[data-nav-new-voice]')).toHaveAttribute('data-voice-send', 'new')
      await navigator.locator('[data-nav-new-voice]').click()
      await recordingOver(page)
      await expect.poll(() => voiceChats(page).then(chats => chats.length), { timeout: 20_000 }).toBe(3)
    })

    await test.step('an older row\'s continue control, in the Navigator, continues that conversation', async () => {
      speaking().fake.script.transcript = 'Add the newest three to the list'
      const chunks = audioChunks()
      await navigator.locator('[data-chat-row="v-old"]').hover()
      await navigator.locator('[data-chat-row="v-old"] [data-chat-continue]').click()
      await recordingRuns(page, chunks)
      await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
      await navigator.locator('[data-chat-row="v-old"] [data-chat-continue]').click()
      await recordingOver(page)
      await expect.poll(() => agentInput(app).then(input => input.at(-1)), { timeout: 30_000 }).toEqual({ kind: 'prompt', panelId: 'cate-direct:v-old', text: 'Add the newest three to the list' })
      expect(await watched(page)).toBe('v-old')
    })
  })
})

test.describe('a voice row\'s continue control', () => {
  test('T-E-1B.3.04 the control on an older voice row, shown on hover, makes that conversation current and records into it; its Send sends the words there', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([
      voiceChat({ id: 'v-new', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      typedChat({ id: 't1', title: 'Fix the board drag test', minutesAgo: 60 }),
      voiceChat({ id: 'v-old', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await openVoiceView(page)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-new')
    // At rest only the current row shows its control; a typed row never has one.
    await expect(continueControl(page, 'v-old')).toBeHidden()
    await navRow(page, 't1').hover()
    await expect(continueControl(page, 't1')).toHaveCount(0)

    await navRow(page, 'v-old').hover()
    await expect(continueControl(page, 'v-old')).toBeVisible()
    await expect(continueControl(page, 'v-old')).toHaveAccessibleName('Continue by voice')
    speaking().fake.script.transcript = 'Add the newest three to the list'
    const chunks = audioChunks()
    await continueControl(page, 'v-old').click()
    await recordingRuns(page, chunks)
    await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
    await expect(shownConversation(page)).toHaveAttribute('data-voice-conversation', 'v-old')
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-old')
    await expect(continueControl(page, 'v-old')).toHaveAttribute('data-voice-send', 'continue')
    await expect(continueControl(page, 'v-old')).toHaveAccessibleName('Send')
    await expect(continueControl(page, 'v-old')).toContainText(/^\d:\d\d$/)

    await continueControl(page, 'v-old').click()
    await recordingOver(page)
    await expect.poll(() => agentInput(app), { timeout: 30_000 }).toEqual([{ kind: 'prompt', panelId: 'cate-direct:v-old', text: 'Add the newest three to the list' }])
    await expect(userMessages(page)).toHaveText('Add the newest three to the list', { timeout: 30_000 })
    // It is the current conversation, and now the newest.
    await expect.poll(() => navGroup(page, 'recents')).toEqual(['v-old', 'v-new', 't1'])
    expect(await watched(page)).toBe('v-old')
  })

  test('T-E-1B.3.05 the current row\'s control continues the current conversation: the capture is what was selected, and the row is not opened, focus does not move and the selection does not change', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([
      voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      voiceChat({ id: 'v-b', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await openVoiceView(page)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-a')
    await expect(continueControl(page, 'v-a')).toBeVisible()
    await selectMapNode(f!)
    const before = await focusSnapshot(page)
    expect(before.active).not.toBe('none')
    speaking().fake.script.transcript = 'Compare their annual plans'
    const chunks = audioChunks()

    await continueControl(page, 'v-a').click()
    await recordingRuns(page, chunks)
    await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
    expect(await focusSnapshot(page)).toEqual(before)
    expect(await watched(page)).toBe('v-a')
    const recording = (await page.evaluate(() => window.__cateE2E!.voiceMode())).recording!
    expect(recording.capture!.envelope.path.at(-1)).toMatchObject({ kind: 'node', label: 'Beta feedback triage' })
    await continueControl(page, 'v-a').click()
    await recordingOver(page)
    await expect.poll(() => agentInput(app).then(input => input.map(item => [item.kind, item.panelId])), { timeout: 30_000 }).toEqual([['prompt', 'cate-direct:v-a']])
    expect((await agentInput(app))[0].text).toContain('Compare their annual plans')
    expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))).toEqual([])
  })

  test('T-E-1B.3.09 the controls work from the keyboard: Tab to New voice, to the current row\'s control, and from an older row to its control; Enter records and Enter sends', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 })])
    await openVoiceView(page)
    await expect(continueControl(page, 'v-a')).toBeVisible()

    await test.step('New voice, by keyboard', async () => {
      speaking().fake.script.transcript = 'Draft the partner webinar invite'
      await page.locator('[data-nav-search]').focus()
      await tabTo(page, '[data-nav-new-voice]')
      const chunks = audioChunks()
      await page.keyboard.press('Enter')
      await recordingRuns(page, chunks)
      await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('New conversation')
      await expect(newVoiceButton(page)).toBeFocused()
      await page.keyboard.press('Enter')
      await recordingOver(page)
      await expect.poll(() => voiceChats(page).then(chats => chats.length), { timeout: 20_000 }).toBe(2)
    })

    const created = (await voiceChats(page)).find(chat => chat.id !== 'v-a')!.id
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', created)
    await expect(view(page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 60_000 })

    await test.step('the current row\'s control, by keyboard', async () => {
      speaking().fake.script.transcript = 'Make it shorter'
      await tabTo(page, `[data-chat-row="${created}"] [data-chat-continue]`)
      const chunks = audioChunks()
      await page.keyboard.press('Enter')
      await recordingRuns(page, chunks)
      await expect(card(page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
      await expect(continueControl(page, created)).toHaveAttribute('data-voice-send', 'continue')
      await expect(continueControl(page, created)).toBeFocused()
      await page.keyboard.press('Enter')
      await recordingOver(page)
    })

    await test.step('an older row\'s control, by keyboard: arrow to the row, Tab to its control', async () => {
      await expect(view(page).locator('[data-voice-finished]')).toHaveCount(2, { timeout: 60_000 })
      speaking().fake.script.transcript = 'Add the newest three to the list'
      await navRow(page, created).focus()
      await page.keyboard.press('ArrowDown')
      await expect(navRow(page, 'v-a')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(continueControl(page, 'v-a')).toBeFocused()
      const chunks = audioChunks()
      await page.keyboard.press('Enter')
      await recordingRuns(page, chunks)
      await expect(currentRows(page)).toHaveAttribute('data-chat-row', 'v-a')
      await expect(continueControl(page, 'v-a')).toHaveAttribute('data-voice-send', 'continue')
      await page.keyboard.press('Enter')
      await recordingOver(page)
    })

    await expect.poll(() => agentInput(app).then(input => input.map(item => [item.panelId, item.text])), { timeout: 30_000 })
      .toEqual([[`cate-direct:${created}`, 'Draft the partner webinar invite'], [`cate-direct:${created}`, 'Make it shorter'], ['cate-direct:v-a', 'Add the newest three to the list']])
    // The row was not opened as a window by Enter on its control.
    expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))).toEqual([])
  })
})

test.describe('only the running recording\'s control is live', () => {
  test('T-E-1B.3.06 a recording started with the continue key shows on the current row as Send, hides the other microphone controls, and Esc brings them all back', async () => {
    test.setTimeout(180_000)
    const { page } = await start([
      voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 }),
      voiceChat({ id: 'v-b', title: 'Split Beta feedback triage', minutesAgo: 300 }),
    ])
    await expect(newVoiceButton(page)).toBeVisible()
    await selectNothing(page)
    await startRecording(speaking(), 'x')

    await expect(continueControl(page, 'v-a')).toHaveAttribute('data-voice-send', 'continue')
    await expect(continueControl(page, 'v-a')).toContainText(/^\d:\d\d$/)
    await expect(newVoiceButton(page)).toBeHidden()
    await navRow(page, 'v-b').hover()
    await expect(continueControl(page, 'v-b')).toBeHidden()

    await page.keyboard.press('Escape')
    await recordingOver(page)
    await expect(strip(page)).toHaveAttribute('data-voice-strip', 'cancelled')
    await expect(newVoiceButton(page)).toBeVisible()
    await expect(newVoiceButton(page)).not.toHaveAttribute('data-voice-send', /.+/)
    await expect(continueControl(page, 'v-a')).toBeVisible()
    await expect(continueControl(page, 'v-a')).not.toHaveAttribute('data-voice-send', /.+/)
    await navRow(page, 'v-b').hover()
    await expect(continueControl(page, 'v-b')).toBeVisible()
  })

  test('T-E-1B.3.07 a recording started with New voice hides the rows\' continue controls, and the new-conversation key sends it', async () => {
    test.setTimeout(240_000)
    const { page, app } = await start([voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 })])
    await openVoiceView(page)
    await expect(continueControl(page, 'v-a')).toBeVisible()
    speaking().fake.script.transcript = 'Draft the partner webinar invite'
    await selectNothing(page)
    const chunks = audioChunks()
    await newVoiceButton(page).click()
    await recordingRuns(page, chunks)
    await expect(newVoiceButton(page)).toHaveAttribute('data-voice-send', 'new')
    await expect(continueControl(page, 'v-a')).toBeHidden()

    await page.keyboard.press(voiceChord('s'))
    await recordingOver(page)
    await expect.poll(() => voiceChats(page).then(chats => chats.length), { timeout: 20_000 }).toBe(2)
    const created = (await voiceChats(page)).find(chat => chat.id !== 'v-a')!.id
    await expect.poll(() => agentInput(app), { timeout: 30_000 }).toEqual([{ kind: 'prompt', panelId: `cate-direct:${created}`, text: 'Draft the partner webinar invite' }])
    await expect(newVoiceButton(page)).not.toHaveAttribute('data-voice-send', /.+/)
    await expect(currentRows(page)).toHaveAttribute('data-chat-row', created)
  })

  test('T-E-1B.3.08 when the speech service refuses a recording started from the nav, the failure strip shows and the nav\'s controls return to rest', async () => {
    test.setTimeout(180_000)
    const { page, app } = await start([voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 })], { transcript: 'Summarize the release notes.', status: 401 })
    await selectNothing(page)
    await newVoiceButton(page).click()
    await expect(card(page)).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => micLive(page)).toBe(true)
    await expect(newVoiceButton(page)).toHaveAttribute('data-voice-send', 'new')
    await newVoiceButton(page).click()

    await expect(strip(page)).toHaveAttribute('data-voice-strip', 'speech', { timeout: 20_000 })
    await expect(strip(page).locator('[data-voice-strip-text]')).toHaveText('Deepgram rejected the API key')
    await expect(card(page)).toHaveCount(0)
    await expect(newVoiceButton(page)).toBeVisible()
    await expect(newVoiceButton(page)).not.toHaveAttribute('data-voice-send', /.+/)
    await expect(newVoiceButton(page)).toHaveAccessibleName('New voice conversation')
    await expect(continueControl(page, 'v-a')).toBeVisible()
    await expect(continueControl(page, 'v-a')).not.toHaveAttribute('data-voice-send', /.+/)
    // Nothing reached the agent, and no conversation was made.
    expect(await agentInput(app)).toEqual([])
    expect((await voiceChats(page)).map(chat => chat.id)).toEqual(['v-a'])
  })
})

test.describe('a control that hides does not drop keyboard focus', () => {
  test('T-E-1B.3.10 New voice, focused by Tab, hides when the continue key starts a recording, and New chat takes the focus; a focused row control that hides hands it to its row', async () => {
    test.setTimeout(180_000)
    const { page } = await start([voiceChat({ id: 'v-a', title: 'Find competitor pricing pages', minutesAgo: 20 })])
    await openVoiceView(page)
    await expect(continueControl(page, 'v-a')).toBeVisible()

    await test.step('New voice has focus; the continue key records', async () => {
      await page.locator('[data-nav-search]').focus()
      await tabTo(page, '[data-nav-new-voice]')
      await startRecording(speaking(), 'x')
      await expect(newVoiceButton(page)).toBeHidden()
      await expect(page.locator('[data-nav-new-chat]')).toBeFocused()
      await page.keyboard.press('Escape')
      await recordingOver(page)
    })

    await test.step('the row\'s control has focus; the new-conversation key records', async () => {
      await tabTo(page, '[data-chat-row="v-a"] [data-chat-continue]')
      await startRecording(speaking(), 's')
      await expect(continueControl(page, 'v-a')).toHaveCount(0)
      await expect(navRow(page, 'v-a')).toBeFocused()
      await page.keyboard.press('Escape')
      await recordingOver(page)
    })
  })
})

test.describe('the Voice view without History', () => {
  test('T-E-1B.4.01 the Voice view has no History; after a restart an earlier conversation is reached from the nav, shown whole, and continued with the continue key', async () => {
    test.setTimeout(300_000)
    const { page, app } = await start([
      typedChat({ id: 'typed-notes', title: 'Refactor notes', minutesAgo: 1 }),
      voiceChat({ id: 'voice-earlier', title: 'Draft headline options for the Pricing page', minutesAgo: 3 * 24 * 60, summary: 'Three headlines; the second shortened.' }),
    ])
    const made = { userData: folders[0], workspace: folders[1] }

    const spoken = await test.step('a conversation made today, then quit and start again', async () => {
      speaking().fake.script.transcript = 'Summarize the release notes'
      await selectNothing(page)
      const chunks = audioChunks()
      await newVoiceButton(page).click()
      await recordingRuns(page, chunks)
      await newVoiceButton(page).click()
      await recordingOver(page)
      await expect(view(page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 60_000 })
      const id = (await voiceChats(page)).find(chat => chat.id !== 'voice-earlier')!.id
      await quitCleanly(app)
      await f!.close().catch(() => undefined)
      f = await launchNavVoice(made)
      return id
    })

    const again = f!.page
    await again.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    await expect(shownConversation(again)).toHaveAttribute('data-voice-conversation', spoken, { timeout: 30_000 })
    // Row one: Voice, +, the overview. No History, and no History mode to enter.
    await expect(view(again).locator('.voice-row-title')).toHaveText('Voice')
    await expect(view(again).getByRole('button', { name: 'History' })).toHaveCount(0)
    await expect(view(again).locator('[data-voice-history-button], [data-voice-history]')).toHaveCount(0)
    await expect(view(again).getByRole('button', { name: 'New conversation' })).toBeVisible()

    // The earlier conversation is in the nav, three days down the list.
    await expect.poll(() => navGroup(again, 'recents')).toEqual([spoken, 'typed-notes', 'voice-earlier'])
    await navRow(again, 'voice-earlier').click()
    await expect(shownConversation(again)).toHaveAttribute('data-voice-conversation', 'voice-earlier')
    await expect(view(again).locator('[data-voice-header] [data-header-goal]')).toHaveText('Draft headline options for the Pricing page', { timeout: 60_000 })
    await expect(currentRows(again)).toHaveAttribute('data-chat-row', 'voice-earlier')

    speaking().fake.script.transcript = 'Add the missing items to the draft'
    await selectNothing(again)
    await startRecording(speaking(), 'x')
    await expect(card(again).locator('[data-voice-mode-label]')).toHaveText('Continuing')
    await again.keyboard.press(voiceChord('x'))
    await recordingOver(again)
    await expect(userMessages(again)).toHaveText('Add the missing items to the draft', { timeout: 30_000 })
    expect(await agentInput(f!.app)).toEqual([{ kind: 'prompt', panelId: 'cate-direct:voice-earlier', text: 'Add the missing items to the draft' }])
    expect(await voiceChats(again).then(chats => chats.length)).toBe(2)
  })
})
