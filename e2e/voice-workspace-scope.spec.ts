// Voice Interface — per-workspace scope: each workspace has its own watched conversation, stack and conversations, and one keeps running while the person works in another's window — Phase 11.2-B (REQ-040)
// Test Plan: voice-interface §4.4.7
// The voice-mode app (fake microphone and speech service, faux agent), one app per test.
// The conversations of a workspace are read from the nav's Conversations list: the Voice
// view's History mode, which this file's T-E-034 covered, was removed by Voice Chats in
// Nav (REQ-011); its replacement is e2e/nav-voice-record.spec.ts T-E-1B.4.01.
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { installFauxResponder } from './fixtures/faux-pi'
import type { BoardFixture } from './fixtures/board'
import { composer, launchVoiceAt, launchVoiceMode, messagesOf, newConversationBySpeech, sounds, stack, stackCards, STACK_RESPONDER, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'
import { focusHiddenWindow } from './fixtures/electron-app'
import { openInNewWindow } from './fixtures/workspace-switch'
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
const header = (page = f!.page) => view(page).locator('[data-voice-header]')
const userMessages = () => view(f!.page).locator('[data-testid="user-message-text"]')
const finished = (count: number, page = f!.page) => expect(view(page).locator('[data-voice-finished]')).toHaveCount(count, { timeout: 60_000 })
/** The voice conversations a window's nav lists. */
const listedConversations = (page: Page) => page.locator('[data-nav-sidebar] [data-chat-kind="voice"]').evaluateAll(rows => rows.map(row => row.getAttribute('data-chat-row')))
const count = (list: string[], name: string) => list.filter(item => item === name).length

test('T-E-035 two workspaces in windows of their own, each with a conversation: each window shows its own; the other keeps running', async () => {
  test.setTimeout(420_000)
  f = await launchVoiceMode({ responder: STACK_RESPONDER, tokensPerSecond: 10 })
  const page = f.page
  const firstWs = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const first = await newConversationBySpeech(fixture(), 'SLOWx2 Find the three newest competitor pricing pages')
  await expect(header().locator('[data-header-goal]')).toHaveText('Find the three newest competitor pricing pages', { timeout: 30_000 })
  await expect.poll(() => messagesOf(page, first).then(messages => messages.some(message => message.type === 'assistant' && message.text.startsWith('Working through'))), { timeout: 60_000 }).toBe(true)

  // A second workspace, with the same voice agent, in a window of its own.
  const second = realpathSync(makeTestTemp('voice-second-'))
  folders.push(second)
  await installFauxResponder({ ...f, workspace: second } as unknown as BoardFixture, STACK_RESPONDER, 100)
  const secondPage = await openInNewWindow(f.app, page, second)
  await focusHiddenWindow(f.app, secondPage)
  const secondWs = await secondPage.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await secondPage.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))

  // Its own view: no conversation, no stack, and no conversation listed.
  await expect(view(secondPage)).toHaveAttribute('data-voice-workspace', secondWs)
  await expect(composer(secondPage)).toBeVisible({ timeout: 30_000 })
  await expect(header(secondPage)).toHaveCount(0)
  await expect(stack(secondPage)).toHaveCount(0)
  expect(await voiceChats(secondPage)).toEqual([])
  expect(await watched(secondPage)).toBeNull()
  await expect.poll(() => listedConversations(secondPage)).toEqual([])

  // The first workspace's conversation keeps running meanwhile.
  const lengthOf = () => messagesOf(page, first).then(messages => messages.filter(message => message.type === 'assistant').map(message => (message as { text: string }).text.length).reduce((sum, length) => sum + length, 0))
  const before = await lengthOf()
  await expect.poll(lengthOf, { timeout: 30_000 }).toBeGreaterThan(before)

  const there = await newConversationBySpeech({ ...fixture(), page: secondPage, workspace: second }, 'Draft the partner webinar invite')
  await finished(1, secondPage)
  await expect(header(secondPage).locator('[data-header-goal]')).toHaveText('Draft the partner webinar invite')
  expect((await voiceChats(secondPage)).map(chat => chat.id)).toEqual([there])
  await expect(stack(secondPage)).toHaveCount(0)
  expect(count(await sounds(secondPage), 'finished')).toBe(1)

  // The first one finishes while the person is in the second window: no tone there, and nothing in that view changes.
  await expect.poll(() => messagesOf(page, first).then(messages => messages.some(message => message.type === 'event' && message.event.kind === 'voice-finished')), { timeout: 240_000 }).toBe(true)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that no tone plays for another window's workspace; an absent sound has no completion event.
  await secondPage.waitForTimeout(500)
  expect(count(await sounds(secondPage), 'finished')).toBe(1)
  await expect(view(secondPage).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', there)
  await expect(stack(secondPage)).toHaveCount(0)
  await expect(view(secondPage).locator('[data-voice-finished]')).toHaveCount(1)
  await expect.poll(() => listedConversations(secondPage)).toEqual([there])

  // Back in the first window: its own watched conversation, stack and list.
  await focusHiddenWindow(f.app, page)
  await expect(view(page)).toHaveAttribute('data-voice-workspace', firstWs)
  await expect(view(page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', first, { timeout: 30_000 })
  await expect(header().locator('[data-header-goal]')).toHaveText('Find the three newest competitor pricing pages')
  await expect(header().locator('[data-status-chip]')).toHaveText('Finished', { timeout: 30_000 })
  await finished(1)
  expect((await voiceChats(page)).map(chat => chat.id)).toEqual([first])
  expect(await watched(page)).toBe(first)
  expect(await stackCards(page)).toEqual([])
  await expect.poll(() => listedConversations(page)).toEqual([first])
  expect(await watched(secondPage)).toBe(there)
})
