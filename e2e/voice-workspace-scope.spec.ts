// Voice Interface — per-workspace scope: each workspace has its own watched conversation, stack and conversations, and one keeps running while another is in view — Phase 11.2-B (REQ-040)
// Test Plan: voice-interface §4.4.7
// The voice-mode app (fake microphone and speech service, faux agent), one app per test.
// The conversations of a workspace are read from the nav's Conversations list: the Voice
// view's History mode, which this file's T-E-034 covered, was removed by Voice Chats in
// Nav (REQ-011); its replacement is e2e/nav-voice-record.spec.ts T-E-1B.4.01.
import { test, expect } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { installFauxResponder } from './fixtures/faux-pi'
import type { BoardFixture } from './fixtures/board'
import { composer, launchVoiceAt, launchVoiceMode, messagesOf, newConversationBySpeech, sounds, stack, stackCards, STACK_RESPONDER, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'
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
const header = () => view(f!.page).locator('[data-voice-header]')
const userMessages = () => view(f!.page).locator('[data-testid="user-message-text"]')
const finished = (count: number) => expect(view(f!.page).locator('[data-voice-finished]')).toHaveCount(count, { timeout: 60_000 })
/** The voice conversations the nav lists for the workspace in view. */
const listedConversations = () => f!.page.locator('[data-nav-sidebar] [data-chat-kind="voice"]').evaluateAll(rows => rows.map(row => row.getAttribute('data-chat-row')))
const count = (list: string[], name: string) => list.filter(item => item === name).length

test('T-E-035 two workspaces, each with a conversation: switching shows each one\'s own; the other keeps running', async () => {
  test.setTimeout(420_000)
  f = await launchVoiceMode({ responder: STACK_RESPONDER, tokensPerSecond: 10 })
  const page = f.page
  const firstWs = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const first = await newConversationBySpeech(fixture(), 'SLOWx2 Find the three newest competitor pricing pages')
  await expect(header().locator('[data-header-goal]')).toHaveText('Find the three newest competitor pricing pages', { timeout: 30_000 })
  await expect.poll(() => messagesOf(page, first).then(messages => messages.some(message => message.type === 'assistant' && message.text.startsWith('Working through'))), { timeout: 60_000 }).toBe(true)

  // A second workspace, with the same voice agent.
  const second = realpathSync(makeTestTemp('voice-second-'))
  folders.push(second)
  await installFauxResponder({ ...f, workspace: second } as unknown as BoardFixture, STACK_RESPONDER, 100)
  const secondWs = await page.evaluate(async () => {
    const id = window.__cateE2E!.addWorkspace('Website')
    await window.__cateE2E!.selectWorkspace(id)
    return id
  })
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), second)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  await page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))

  // Its own view: no conversation, no stack, and no conversation listed.
  await expect(view(page)).toHaveAttribute('data-voice-workspace', secondWs)
  await expect(composer(page)).toBeVisible({ timeout: 30_000 })
  await expect(header()).toHaveCount(0)
  await expect(stack(page)).toHaveCount(0)
  expect(await voiceChats(page)).toEqual([])
  expect(await watched(page)).toBeNull()
  await expect.poll(listedConversations).toEqual([])

  // The first workspace's conversation keeps running meanwhile.
  const lengthOf = () => messagesOf(page, first).then(messages => messages.filter(message => message.type === 'assistant').map(message => (message as { text: string }).text.length).reduce((sum, length) => sum + length, 0))
  const before = await lengthOf()
  await expect.poll(lengthOf, { timeout: 30_000 }).toBeGreaterThan(before)

  const there = await newConversationBySpeech(fixture(), 'Draft the partner webinar invite')
  await finished(1)
  await expect(header().locator('[data-header-goal]')).toHaveText('Draft the partner webinar invite')
  expect((await voiceChats(page)).map(chat => chat.id)).toEqual([there])
  await expect(stack(page)).toHaveCount(0)
  expect(count(await sounds(page), 'finished')).toBe(1)

  // The first one finishes while the user is elsewhere: no tone, and nothing in this view changes.
  await expect.poll(() => messagesOf(page, first).then(messages => messages.some(message => message.type === 'event' && message.event.kind === 'voice-finished')), { timeout: 240_000 }).toBe(true)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that no tone plays for a workspace out of view; an absent sound has no completion event.
  await page.waitForTimeout(500)
  expect(count(await sounds(page), 'finished')).toBe(1)
  await expect(view(page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', there)
  await expect(stack(page)).toHaveCount(0)
  await expect(view(page).locator('[data-voice-finished]')).toHaveCount(1)
  await expect.poll(listedConversations).toEqual([there])

  // Back in the first workspace: its own watched conversation, stack and list.
  await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), firstWs)
  await expect(view(page)).toHaveAttribute('data-voice-workspace', firstWs)
  await expect(view(page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', first, { timeout: 30_000 })
  await expect(header().locator('[data-header-goal]')).toHaveText('Find the three newest competitor pricing pages')
  await expect(header().locator('[data-status-chip]')).toHaveText('Finished', { timeout: 30_000 })
  await finished(1)
  expect((await voiceChats(page)).map(chat => chat.id)).toEqual([first])
  expect(await watched(page)).toBe(first)
  expect(await stackCards(page)).toEqual([])
  await expect.poll(listedConversations).toEqual([first])

  // And the second again.
  await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), secondWs)
  await expect(view(page)).toHaveAttribute('data-voice-workspace', secondWs)
  await expect(view(page).locator('[data-voice-conversation]').last()).toHaveAttribute('data-voice-conversation', there, { timeout: 30_000 })
  expect(await watched(page)).toBe(there)
})
