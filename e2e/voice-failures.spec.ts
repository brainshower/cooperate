// Voice Interface — failures and recovery in voice mode — Phase 11 (REQ-030, REQ-031)
// Test Plan: voice-interface §4.3.13, §4.3.14
// Each case launches its own app with a fake microphone and speech service. Failures appear in the Voice view.
import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { BRAND } from '../src/shared/brand'
import { voiceChord } from './fixtures/voice-app'
import { uploadFormat } from './fixtures/voiceFakes'
import {
  agentInput, card, composer, launchVoiceAt, launchVoiceMode, messagesOf, micLive, selectNothing, sendRecording, sounds, speak, startRecording, strip, turnLog, view,
  VOICE_RESPONDER, voiceChats, watched, type VoiceModeFixture,
} from './fixtures/voice-mode'
import { makeTestTemp } from '../src/test/testTempFolder'

let f: VoiceModeFixture | Awaited<ReturnType<typeof launchVoiceAt>> | undefined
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

const say = (words: string) => { f!.fake.script.transcript = words }
const userMessages = () => view(f!.page).locator('[data-testid="user-message-text"]')
const buttons = () => strip(f!.page).locator('button').allInnerTexts()
/** The turn log once it holds `count` rows: a row is written after its turn settles. */
async function logged(count: number) {
  await expect.poll(() => turnLog(f!).then(rows => rows.length), { timeout: 10_000 }).toBe(count)
  return turnLog(f!)
}
/** Neither interim surface of 11.1 may show for a voice-mode turn. */
async function noInterimSurface() {
  await expect(f!.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect(f!.page.getByTestId('dictation-popup')).toHaveCount(0)
}

test('T-E-027 fake Deepgram 401 → the strip "Deepgram rejected the API key" and the failed tone; fake fixed; Retry transcribes the retained audio and the turn proceeds', async () => {
  test.setTimeout(180_000)
  f = await launchVoiceMode({ responder: VOICE_RESPONDER, script: { transcript: 'Summarize the release notes.', status: 401 } })
  const fixture = f as VoiceModeFixture
  await selectNothing(f.page)
  const before = (await sounds(f.page)).length
  await f.page.keyboard.press(voiceChord('s'))
  await expect(card(f.page)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => micLive(f!.page)).toBe(true)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- The recording duration is user input, and the rejected connection cannot signal receipt of microphone audio.
  await f.page.waitForTimeout(700)
  await sendRecording(fixture, 's')
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'speech', { timeout: 20_000 })
  await expect(strip(f.page).locator('[data-voice-strip-text]')).toHaveText('Deepgram rejected the API key')
  expect(await buttons()).toEqual(['Retry', 'Voice settings'])
  // Plain words: no status code, no response body.
  expect(await strip(f.page).innerText()).not.toMatch(/\d|\{|HTTP|Unauthorized/)
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'stop', 'failed'])
  await noInterimSurface()
  // Nothing reached the agent, and no conversation was made.
  expect(await agentInput(f.app)).toEqual([])
  expect(await voiceChats(f.page)).toEqual([])
  expect(await micLive(f.page)).toBe(false)
  expect((await logged(1)).map(row => [row.mode, row.outcome, row.failure])).toEqual([['new', 'failed', 'auth']])

  // The service recovers. Retry sends the audio that was kept: the user does not speak again.
  delete f.fake.script.status
  const requests = f.fake.requests.length
  const tones = (await sounds(f.page)).length
  await strip(f.page).locator('[data-voice-retry]').click()
  await expect(userMessages()).toHaveCount(1, { timeout: 20_000 })
  await expect(userMessages().first()).toHaveText('Summarize the release notes.')
  expect(f.fake.requests).toHaveLength(requests + 1)
  const retry = f.fake.requests.at(-1)!
  expect(retry.path).toContain('/v1/listen')
  // Retry uploads the retained recording to Deepgram's prerecorded endpoint.
  expect(uploadFormat(retry.body)).toBe('webm')
  // No new recording was made for it.
  expect((await sounds(f.page)).slice(tones).filter(sound => sound === 'start')).toEqual([])
  expect(await micLive(f.page)).toBe(false)
  // The turn proceeds, and the strip is gone.
  await expect(strip(f.page)).toHaveCount(0)
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 45_000 })
  expect((await agentInput(f.app)).map(input => input.kind)).toEqual(['prompt'])
  expect((await agentInput(f.app))[0].text).toBe('Summarize the release notes.')
  expect(await voiceChats(f.page)).toHaveLength(1)
  await noInterimSurface()
})

test('T-E-028 a faux agent error → "The voice agent didn\'t respond — …"; Retry re-sends the transcript as a prompt', async () => {
  test.setTimeout(180_000)
  f = await launchVoiceMode({ responder: VOICE_RESPONDER })
  await selectNothing(f.page)
  const before = (await sounds(f.page)).length
  say('FAIL to summarize the release notes.')
  await speak(f as VoiceModeFixture, 's')
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'agent', { timeout: 45_000 })
  await expect(strip(f.page).locator('[data-voice-strip-text]')).toHaveText("The voice agent didn't respond — the model returned an error")
  expect(await buttons()).toEqual(['Retry'])
  expect(await strip(f.page).innerText()).not.toMatch(/\d|\{|trace|upstream|Internal Server/)
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'stop', 'failed'])
  await noInterimSurface()
  // The transcript is in the thread, and there is no Finished row.
  await expect(userMessages()).toHaveCount(1)
  await expect(userMessages().first()).toHaveText('FAIL to summarize the release notes.')
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(0)
  const chat = (await voiceChats(f.page))[0].id
  expect((await logged(1)).at(-1)).toMatchObject({ mode: 'new', outcome: 'failed', failure: 'agent', chatId: chat, transcript: 'FAIL to summarize the release notes.' })

  const tones = (await sounds(f.page)).length
  await strip(f.page).locator('[data-voice-retry]').click()
  await expect(view(f.page).getByText('Recovered on the second try.')).toBeVisible({ timeout: 45_000 })
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 30_000 })
  await expect(strip(f.page)).toHaveCount(0)
  // The same words, to the same conversation, as a new prompt; nobody spoke again.
  const inputs = await agentInput(f.app)
  expect(inputs).toEqual([
    { kind: 'prompt', panelId: `cate-direct:${chat}`, text: 'FAIL to summarize the release notes.' },
    { kind: 'prompt', panelId: `cate-direct:${chat}`, text: 'FAIL to summarize the release notes.' },
  ])
  expect((await sounds(f.page)).slice(tones)).toEqual(['finished'])
  expect(await voiceChats(f.page)).toHaveLength(1)
})

test('T-E-029 silence.wav sent → "Didn\'t catch anything"; the faux Pi received nothing', async () => {
  test.setTimeout(120_000)
  f = await launchVoiceMode({ responder: VOICE_RESPONDER, wav: 'silence.wav', script: { transcript: '', interim: '' } })
  await selectNothing(f.page)
  const before = (await sounds(f.page)).length
  await speak(f as VoiceModeFixture, 's')
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'empty', { timeout: 20_000 })
  await expect(strip(f.page).locator('[data-voice-strip-text]')).toHaveText("Didn't catch anything")
  expect(await buttons()).toEqual(['Mic settings'])
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'stop', 'failed'])
  await noInterimSurface()
  // INV-04: nothing was sent, and no conversation was made.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Give an erroneous async send time to arrive. The absence of a send has no completion signal.
  await f.page.waitForTimeout(1000)
  expect(await agentInput(f.app)).toEqual([])
  expect(await voiceChats(f.page)).toEqual([])
  await expect(userMessages()).toHaveCount(0)
  await expect(view(f.page).locator('[data-voice-transcribing]')).toHaveCount(0)
  await expect(composer(f.page)).toHaveValue('')
  expect((await logged(1)).map(row => [row.mode, row.outcome, row.transcript])).toEqual([['new', 'empty', '']])
  // The strip uses the quiet surface: not red, not orange.
  const colours = await strip(f.page).evaluate((element) => {
    const probe = (token: string) => { const node = document.createElement('span'); node.style.backgroundColor = `var(--${token})`; document.body.append(node); const value = getComputedStyle(node).backgroundColor; node.remove(); return value }
    return { fill: getComputedStyle(element).backgroundColor, surface: probe('surface-1') }
  })
  expect(colours.fill).toBe(colours.surface)
})

test('T-E-030 Esc mid-recording → "Cancelled" and the cancel tone; Restore within 5 s puts the words in the composer; after 5 s the strip and the words are gone', async () => {
  test.setTimeout(180_000)
  f = await launchVoiceMode({ responder: VOICE_RESPONDER, script: { transcript: 'Add a bugs child under this node.', finalOnAudio: ['Add a bugs child'] } })
  const fixture = f as VoiceModeFixture
  // A conversation to come back to.
  await selectNothing(f.page)
  say('Summarize the release notes.')
  await speak(fixture, 's')
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 45_000 })
  const chat = (await voiceChats(f.page))[0].id
  const prompts = (await agentInput(f.app)).length

  let before = (await sounds(f.page)).length
  await startRecording(fixture, 'x')
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Record this much of the fixture utterance before cancelling.
  await f.page.waitForTimeout(600)
  await f.page.keyboard.press('Escape')
  await expect(card(f.page)).toHaveCount(0)
  await expect.poll(() => micLive(f!.page)).toBe(false)
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'cancelled')
  await expect(strip(f.page).locator('[data-voice-strip-text]')).toHaveText('Cancelled')
  expect(await buttons()).toEqual(['Restore'])
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'cancel'])
  await expect(composer(f.page)).toBeVisible()
  await expect(composer(f.page)).toHaveValue('')
  await noInterimSurface()
  // Restore, inside the 5 s: the words so far, unsent.
  await strip(f.page).locator('[data-voice-restore]').click()
  await expect(composer(f.page)).toHaveValue('Add a bugs child', { timeout: 10_000 })
  await expect(strip(f.page)).toHaveCount(0)
  expect(await agentInput(f.app)).toHaveLength(prompts)
  await expect(userMessages()).toHaveCount(1)
  expect(await watched(f.page)).toBe(chat)

  // Not restored: the strip and the words go after 5 s.
  await composer(f.page).fill('')
  before = (await sounds(f.page)).length
  await startRecording(fixture, 'x')
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Record this much of the fixture utterance before cancelling.
  await f.page.waitForTimeout(600)
  await card(f.page).locator('[data-voice-cancel]').click()
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'cancelled')
  const shown = Date.now()
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'cancel'])
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Check that Restore is still available before its five-second expiry.
  await f.page.waitForTimeout(3500)
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'cancelled')
  await expect(strip(f.page)).toHaveCount(0, { timeout: 4000 })
  expect(Date.now() - shown).toBeGreaterThanOrEqual(4500)
  await expect(composer(f.page)).toHaveValue('')
  expect(await agentInput(f.app)).toHaveLength(prompts)
  // Both cancels are in the log; neither reached the agent.
  expect((await logged(3)).map(row => [row.mode, row.outcome])).toEqual([['new', 'finished'], ['continue', 'cancelled'], ['continue', 'cancelled']])
})

test('T-E-031 quit during a slow faux turn; relaunch: the conversation shows Failed "Cate quit before this finished" with its transcript; Retry re-sends only the last user message', async () => {
  test.setTimeout(300_000)
  const userData = makeTestTemp('voice-userdata-')
  const workspace = realpathSync(makeTestTemp('voice-workspace-'))
  folders.push(userData, workspace)
  f = await launchVoiceAt({ userData, workspace }, { tokensPerSecond: 100 })
  // A finished turn first, so there is a transcript before the one that is cut off.
  await selectNothing(f.page)
  say('Summarize the release notes.')
  await speak(f as unknown as VoiceModeFixture, 's')
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 45_000 })
  const chat = (await voiceChats(f.page))[0].id
  // Slow the agent down, then start the turn that will be cut off.
  await f.close()
  f = await launchVoiceAt({ userData, workspace }, { tokensPerSecond: 8 })
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await expect(userMessages()).toHaveCount(1, { timeout: 30_000 })
  expect(await watched(f.page)).toBe(chat)
  // Finished before the quit: in the view, Finished, not Failed.
  await expect(view(f.page).locator('[data-voice-strip]')).toHaveCount(0)
  await selectNothing(f.page)
  say('SLOW launch checklist')
  await speak(f as unknown as VoiceModeFixture, 'x')
  await expect(userMessages()).toHaveCount(2, { timeout: 20_000 })
  await expect.poll(() => messagesOf(f!.page, chat).then(messages => messages.some(message => message.type === 'assistant' && message.text.startsWith('Working through'))), { timeout: 45_000 }).toBe(true)
  const beforeQuit = (await agentInput(f.app)).map(input => input.text)
  expect(beforeQuit).toEqual(['SLOW launch checklist'])

  // Quit while it is working.
  await f.close()
  const stored = JSON.parse(readFileSync(path.join(workspace, '.cooperate/chats.json'), 'utf8')) as { watchedChatId?: string; chats: { id: string; voice?: { interrupted?: { lastUserMessage: string } } }[] }
  expect(stored.watchedChatId).toBe(chat)
  // The marker was written at quit, before any relaunch could derive it (REQ-031 c2).
  expect(stored.chats.find(item => item.id === chat)?.voice?.interrupted?.lastUserMessage).toBe('SLOW launch checklist')

  f = await launchVoiceAt({ userData, workspace }, { tokensPerSecond: 100, install: true })
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  // Restored, with its transcript, and shown as Failed.
  await expect(userMessages()).toHaveCount(2, { timeout: 30_000 })
  await expect(userMessages().nth(0)).toHaveText('Summarize the release notes.')
  await expect(userMessages().nth(1)).toHaveText('SLOW launch checklist')
  expect(await watched(f.page)).toBe(chat)
  const record = (await voiceChats(f.page))[0]
  expect(record.voice?.interrupted?.lastUserMessage).toBe('SLOW launch checklist')
  const header = view(f.page).locator('[data-voice-header]')
  await expect(header.locator('[data-status-chip]')).toHaveText('Failed', { timeout: 15_000 })
  await expect(header.locator('[data-header-activity-line]')).toHaveText(`${BRAND.name} quit before this finished`)
  await expect(header.locator('[data-header-goal]')).toHaveText('Work through the launch checklist')
  await expect(header.locator('[data-why-failed]')).toHaveCount(0)
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'interrupted')
  await expect(strip(f.page).locator('[data-voice-strip-text]')).toHaveText(`${BRAND.name} quit before this finished`)
  expect(await buttons()).toEqual(['Retry'])
  // Never the sky-blue Finished for a turn that was cut off.
  await expect(header.locator('[data-status-display="finished"]')).toHaveCount(0)
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1)
  // The turn was not resumed on its own.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- An erroneous automatic retry may arrange a send asynchronously after startup.
  await f.page.waitForTimeout(1500)
  expect(await agentInput(f.app)).toEqual([])

  await strip(f.page).locator('[data-voice-retry]').click()
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(2, { timeout: 90_000 })
  // Only the last user message, as one new prompt; the conversation was not re-run.
  expect(await agentInput(f.app)).toEqual([{ kind: 'prompt', panelId: `cate-direct:${chat}`, text: 'SLOW launch checklist' }])
  await expect(strip(f.page)).toHaveCount(0)
  await expect(header.locator('[data-status-chip]')).toHaveText('Finished')
  expect((await voiceChats(f.page))[0].voice?.interrupted).toBeUndefined()
  expect(await voiceChats(f.page)).toHaveLength(1)
})
