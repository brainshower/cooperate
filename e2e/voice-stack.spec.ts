import { BRAND } from '../src/shared/brand'
// Voice Interface Stage 11.2-B — the stack, the deck and background events
// (Test Plan §4.4.4, §4.4.5).
import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import {
  conversationCard, deck, launchVoiceAt, launchVoiceMode, messagesOf, newConversationBySpeech, sounds, stack, stackCards, STACK_RESPONDER, view, voiceChats, watched,
  type VoiceModeFixture,
} from './fixtures/voice-mode'
import { makeTestTemp } from '../src/test/testTempFolder'

type Fixture = VoiceModeFixture | Awaited<ReturnType<typeof launchVoiceAt>>
let f: Fixture | undefined
const folders: string[] = []
// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('voice-failure.png') })
      .then(() => info.attach('voice-failure', { path: info.outputPath('voice-failure.png'), contentType: 'image/png' })).catch(() => undefined)
  }
  await f?.close().catch(() => undefined)
  f = undefined
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const fixture = () => f as VoiceModeFixture
const count = (list: string[], name: string) => list.filter(item => item === name).length
const header = () => view(f!.page).locator('[data-voice-header]')
const working = (chatId: string) => expect.poll(() => messagesOf(f!.page, chatId).then(messages => messages.some(message => message.type === 'assistant' && message.text.startsWith('Working through'))), { timeout: 60_000 }).toBe(true)

test('T-E-032 fold the deck, restart: still folded; a click opens it; the handle folds it', async () => {
  test.setTimeout(420_000)
  const userData = makeTestTemp('voice-userdata-')
  const workspace = realpathSync(makeTestTemp('voice-workspace-'))
  folders.push(userData, workspace)
  f = await launchVoiceAt({ userData, workspace }, { responder: STACK_RESPONDER, tokensPerSecond: 6 })
  // Two conversations at work, then a third that is watched.
  const first = await newConversationBySpeech(fixture(), 'SLOWx3 Find the three newest competitor pricing pages')
  const second = await newConversationBySpeech(fixture(), 'SLOWx3 Rename the launch board columns')
  await working(first); await working(second)
  const third = await newConversationBySpeech(fixture(), 'Summarize the release notes')
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 60_000 })
  expect(await watched(f.page)).toBe(third)

  // Open by default, with the handle under the stack.
  await expect(stack(f.page)).toBeVisible()
  await expect(deck(f.page)).toHaveCount(0)
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => [card.id, card.status]))).toEqual([[first, 'working'], [second, 'working']])
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('voiceDeckFolded'))).toBe(false)
  await f.page.locator('[data-voice-deck-fold]').click()
  await expect(deck(f.page)).toBeVisible()
  await expect(stack(f.page)).toHaveCount(0)
  await expect(f.page.locator('[data-voice-deck-handle]')).toHaveCount(0)
  // The front card is the most urgent: of two at work, the one that started last.
  await expect(deck(f.page).locator('[data-voice-conversation-card]')).toHaveAttribute('data-voice-conversation-card', second)
  await expect(deck(f.page).locator('[data-voice-deck-more]')).toHaveText('+1')
  await expect(deck(f.page).locator('[data-voice-deck-edge]')).toHaveCount(1)
  await expect(deck(f.page).locator('[data-voice-card-clear]')).toHaveCount(0)
  await expect.poll(() => f!.page.evaluate(() => window.electronAPI.settingsGet('voiceDeckFolded'))).toBe(true)
  // Folding watches nothing.
  expect(await watched(f.page)).toBe(third)

  // Quit while two are working.
  await f.close()
  const stored = JSON.parse(readFileSync(path.join(workspace, '.cooperate/chats.json'), 'utf8')) as { watchedChatId?: string; chats: { id: string; voice?: { interrupted?: unknown } }[] }
  expect(stored.watchedChatId).toBe(third)
  expect(stored.chats.filter(chat => chat.voice?.interrupted).map(chat => chat.id).sort()).toEqual([first, second].sort())

  f = await launchVoiceAt({ userData, workspace }, { responder: STACK_RESPONDER, tokensPerSecond: 100 })
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await expect(view(f.page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', third, { timeout: 30_000 })
  // Still folded. The two that were cut off are in it, as failed (REQ-031 c3).
  await expect(deck(f.page)).toBeVisible({ timeout: 30_000 })
  await expect(stack(f.page)).toHaveCount(0)
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('voiceDeckFolded'))).toBe(true)
  await expect(deck(f.page).locator('[data-voice-conversation-card]')).toHaveAttribute('data-status', 'failed')
  await expect(deck(f.page).locator('[data-voice-deck-more]')).toHaveText('+1')
  await expect(deck(f.page).locator('[data-voice-deck-edge]')).toHaveAttribute('data-status', 'failed')
  // It did not unfold by itself while the view settled.
  await f.page.waitForTimeout(1500)
  await expect(deck(f.page)).toBeVisible()

  // A click opens it.
  await deck(f.page).click({ position: { x: 40, y: 6 } })
  await expect(stack(f.page)).toBeVisible()
  await expect(deck(f.page)).toHaveCount(0)
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => card.id).sort())).toEqual([first, second].sort())
  expect((await stackCards(f.page)).map(card => card.status)).toEqual(['failed', 'failed'])
  for (const id of [first, second]) {
    await expect(conversationCard(f.page, id).locator('[data-voice-card-line="reason"]')).toHaveText(`${BRAND.name} quit before this finished`)
    await expect(conversationCard(f.page, id).locator('[data-voice-card-clear]')).toBeVisible()
  }
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('voiceDeckFolded'))).toBe(false)
  expect(await watched(f.page)).toBe(third)

  // The handle folds it; the front card opens it again.
  await f.page.locator('[data-voice-deck-fold]').click()
  await expect(deck(f.page)).toBeVisible()
  await expect(stack(f.page)).toHaveCount(0)
  await deck(f.page).locator('[data-voice-conversation-card]').click()
  await expect(stack(f.page)).toBeVisible()
  expect(await watched(f.page)).toBe(third)

  // ✓ clears one at once, without opening it; with one card left there is nothing to fold.
  await conversationCard(f.page, first).locator('[data-voice-card-clear]').click()
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => card.id))).toEqual([second])
  await expect(f.page.locator('[data-voice-deck-handle]')).toHaveCount(0)
  expect(await watched(f.page)).toBe(third)
  expect((await voiceChats(f.page)).map(chat => chat.id).sort()).toEqual([first, second, third].sort())
})

test('T-E-033 three conversations: the watched one stays while a background one finishes (chime, card turns Finished) and another asks (needs-you tone, card to the bottom)', async () => {
  test.setTimeout(420_000)
  f = await launchVoiceMode({ responder: STACK_RESPONDER, tokensPerSecond: 12 })
  const finishing = await newConversationBySpeech(fixture(), 'SLOW Find the three newest competitor pricing pages')
  const asking = await newConversationBySpeech(fixture(), 'SLOWx3 ASK Check the launch regions')
  const kept = await newConversationBySpeech(fixture(), 'Summarize the release notes')
  expect(new Set([finishing, asking, kept]).size).toBe(3)
  // The watched one finishes in view: its own chime, and no card for it.
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 60_000 })
  await expect(header().locator('[data-header-goal]')).toHaveText('Summarize the release notes')
  await expect(header().locator('[data-status-chip]')).toHaveText('Finished')
  expect(count(await sounds(f.page), 'finished')).toBe(1)

  // Two others at work: the one that started last is lowest.
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => [card.id, card.status])), { timeout: 30_000 }).toEqual([[finishing, 'working'], [asking, 'working']])
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-goal]')).toHaveText('Find the three newest competitor pricing pages')
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-time]')).toHaveAttribute('data-voice-card-time', 'elapsed')
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-clear]')).toHaveCount(0)
  const before = await view(f.page).locator('[data-voice-conversation]').last().getAttribute('data-voice-conversation')
  expect(before).toBe(kept)

  // One finishes in the background.
  await expect(conversationCard(f.page, finishing)).toHaveAttribute('data-status', 'finished', { timeout: 120_000 })
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-status]')).toHaveText('Finished')
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-time]')).toHaveAttribute('data-voice-card-time', 'clock')
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-line]')).toHaveCount(0)
  await expect(conversationCard(f.page, finishing).locator('[data-voice-card-clear]')).toBeVisible()
  await expect.poll(() => sounds(f!.page).then(list => count(list, 'finished'))).toBe(2)
  // Finished outranks working: it is now the lowest.
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => [card.id, card.status]))).toEqual([[asking, 'working'], [finishing, 'finished']])
  expect(await watched(f.page)).toBe(kept)
  expect(count(await sounds(f.page), 'needs-you')).toBe(0)

  // The other asks.
  await expect(conversationCard(f.page, asking)).toHaveAttribute('data-status', 'needs-input', { timeout: 180_000 })
  await expect(conversationCard(f.page, asking).locator('[data-panel-needs-input]')).toBeVisible()
  await expect(conversationCard(f.page, asking).locator('[data-voice-card-line="question"]')).toContainText('Which region should I check first?')
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => [card.id, card.status]))).toEqual([[finishing, 'finished'], [asking, 'needs-input']])
  // One tone for the one question, though it arrives as a dialog and as an interrupt.
  await expect.poll(() => sounds(f!.page).then(list => count(list, 'needs-you'))).toBe(1)
  await f.page.waitForTimeout(1500)
  const heard = await sounds(f.page)
  expect([count(heard, 'needs-you'), count(heard, 'finished'), count(heard, 'failed')]).toEqual([1, 2, 0])

  // Through all of it the view did not move.
  expect(await watched(f.page)).toBe(kept)
  await expect(view(f.page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', kept)
  await expect(header().locator('[data-header-goal]')).toHaveText('Summarize the release notes')
  await expect(deck(f.page)).toHaveCount(0)
  // The stack keeps to its share of the view.
  const heights = await f.page.evaluate(() => [document.querySelector('[data-voice-stack]')!.getBoundingClientRect().height, document.querySelector('[data-voice-view]')!.getBoundingClientRect().height])
  expect(heights[0]).toBeLessThanOrEqual(heights[1] * 0.4 + 0.5)

  // Clicking a card watches it; the one watched before had finished and was seen, so it is no card.
  await conversationCard(f.page, asking).click()
  await expect.poll(() => watched(f!.page)).toBe(asking)
  await expect(header().locator('[data-header-goal]')).toHaveText('Check the launch regions')
  await expect.poll(() => stackCards(f!.page).then(cards => cards.map(card => card.id))).toEqual([finishing])
  // ✓ clears the finished card; the stack is gone, and the conversation is kept.
  await conversationCard(f.page, finishing).locator('[data-voice-card-clear]').click()
  await expect(stack(f.page)).toHaveCount(0)
  expect(await watched(f.page)).toBe(asking)
  expect((await voiceChats(f.page)).map(chat => chat.id).sort()).toEqual([finishing, asking, kept].sort())
})
