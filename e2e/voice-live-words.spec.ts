// Voice Models — words as you speak in dictation and voice mode — Phase 2 (Plan §3 Show words as you speak, §3 While talking, §7.3, §7.5, §7.14)
// Test Plan: voice-models §4.3
// Dictation tests launch the voice fixture with the fake microphone playing fixtures/voice/phrases.wav (two
// spoken phrases, each followed by a second of quiet, looped by Chromium) and a neutral fake model server
// ("Speech box", startSpeechServerFake) that answers each phrase (an upload named phrase.wav) with the next
// of its phrase answers, and the whole recording (recording.wav) with its own text, so the words seen while
// recording and the final text that replaces them can be told apart. Voice mode uses the voice-mode fixture
// with the fake Deepgram, which sends an interim result for each audio chunk. Endpoint, chain and the
// setting are arranged through IPC and the harness; recording, stopping and undo go through the keys.
// Dictation tests empty GROQ_API_KEY so a key in the person's environment never takes part (voice mode
// passes none; Voice ignores an environment key anyway, T-U-024). Apps close in afterEach.
import { test, expect } from '@playwright/test'
import { launchVoiceFixture, seedSpeechEndpoint, setSpeechChain, pcmFrames, ptyWrites, stopDictation, voiceChord } from './fixtures/voice-app'
import { startSpeechServerFake } from './fixtures/voiceFakes'
import { openPiGate, focusPanel } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'
import { card, launchVoiceMode, sendRecording, startRecording, type VoiceModeFixture } from './fixtures/voice-mode'

let f: Awaited<ReturnType<typeof launchVoiceFixture>> | VoiceModeFixture | undefined
let server: Awaited<ReturnType<typeof startSpeechServerFake>> | undefined

test.afterEach(async () => {
  await f?.close()
  await server?.close()
  f = undefined
  server = undefined
})

const BOX_ID = 'custom-openai-speech-box'
const small = { service: 'speech-server' as const, endpointId: BOX_ID, model: 'speech-model-small' }
const PHRASES = ['the first phrase of words', 'and here is a second phrase']
const FINAL = 'The first phrase of words, and here is a second phrase.'

/** Dictation set up with the Speech box as Primary and Show words as you speak on (arrange only). */
async function launchDictationWithWords() {
  server = await startSpeechServerFake({ models: [{ id: 'speech-model-small', model_type: 'audio_stt' }], phrases: PHRASES, transcript: FINAL })
  const app = await launchVoiceFixture({ transcript: 'words from deepgram' }, { wav: 'phrases.wav', env: { GROQ_API_KEY: '' } })
  f = app
  await seedSpeechEndpoint(app, { id: BOX_ID, name: 'Speech box', address: server.address, speechModels: ['speech-model-small'] })
  await setSpeechChain(app, [small])
  await app.page.evaluate(async () => {
    await window.electronAPI.settingsSet('voiceLiveWords', true)
    window.__cateE2E!.setVoiceSettings({ voiceLiveWords: true })
  })
  return app
}
const phraseUploads = () => server!.requests.filter((request) => request.filename === 'phrase.wav')
const recordingUploads = () => server!.requests.filter((request) => request.filename === 'recording.wav')
const recordingState = (page: import('playwright').Page) => page.evaluate(() => window.__cateE2E!.voiceState().kind)

test('T-E-008 dictation into the agent chat box types the words phrase by phrase, then the final text replaces them as one undo step', async () => {
  const app = await launchDictationWithWords()
  await openPiGate(app.app)
  const chat = await app.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 450, y: 100 }, []))
  await bringNodeIntoView(app.page, chat.nodeId, { x: 400, y: 150 })
  await focusPanel(app.page, chat.panelId)
  const composer = app.page.locator(`[data-panel-host="${chat.panelId}"] textarea`).first()
  await composer.click()
  await composer.pressSequentially('Draft: ')

  await test.step('speak: the phrases are typed at the cursor one by one while recording, the newest tinted', async () => {
    await app.page.keyboard.press(voiceChord())
    // The first phrase alone, before the second has been spoken: typed phrase by phrase.
    await expect(composer).toHaveValue(`Draft: ${PHRASES[0]}`, { timeout: 20_000 })
    await expect(app.page.locator('[data-dictation-live-tint] .cate-dictation-inserted')).toHaveText(PHRASES[0])
    await expect(composer).toHaveValue(`Draft: ${PHRASES[0]} ${PHRASES[1]}`, { timeout: 20_000 })
    expect(await recordingState(app.page)).toBe('recording')
    // A see-through copy over the box tints only the words that may still change.
    await expect(app.page.locator('[data-dictation-live-tint] .cate-dictation-inserted')).toHaveText(PHRASES[1])
    // The ring goes around the chat box's rounded box, not the bare textarea (Build Spec C-09).
    await expect(app.page.locator(`[data-panel-host="${chat.panelId}"] [data-dictation-ring-host]`)).toHaveClass(/cate-dictation-field/)
    // With a cursor the pill shows its level, never the words (Build Spec C-10).
    const pill = app.page.getByTestId('dictation-pill')
    await expect(pill).toBeVisible()
    await expect(pill.locator('[data-dictation-words]')).toHaveCount(0)
    expect(recordingUploads()).toEqual([])
  })

  await test.step('stop: the whole recording is sent once and its text replaces the phrases', async () => {
    await stopDictation(app)
    await expect(composer).toHaveValue(`Draft: ${FINAL}`, { timeout: 20_000 })
    await expect(app.page.locator('[data-dictation-live-tint]')).toHaveCount(0)
    expect(recordingUploads()).toEqual([expect.objectContaining({ format: 'wav', sampleRate: 16_000, channels: 1, model: 'speech-model-small' })])
    expect(phraseUploads().length).toBeGreaterThanOrEqual(2)
  })

  await test.step('one undo takes the dictation away, back to the draft', async () => {
    await composer.focus()
    await app.page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect(composer).toHaveValue('Draft: ')
  })
})

test('T-E-009 voice mode: the recording card shows the words with the setting on and none with it off; with Groq the only service the setting is unavailable, with a fallback that can it is available', async () => {
  test.setTimeout(180_000)
  const app = await launchVoiceMode({ script: { interim: 'words so far as you speak', finals: ['Words so far as you speak.'] } })
  f = app

  await test.step('setting on: the card shows the words as they come', async () => {
    await app.page.evaluate(async () => {
      await window.electronAPI.settingsSet('voiceLiveWords', true)
      window.__cateE2E!.setVoiceSettings({ voiceLiveWords: true })
    })
    await startRecording(app, 's')
    await expect(card(app.page).locator('[data-voice-card-words]')).toHaveText('words so far as you speak', { timeout: 15_000 })
    await expect(card(app.page).locator('[data-voice-card-unsettled]')).toHaveText('words so far as you speak')
    await sendRecording(app, 's')
  })

  await test.step('setting off: the card is today\'s, with no words', async () => {
    await app.page.evaluate(async () => {
      await window.electronAPI.settingsSet('voiceLiveWords', false)
      window.__cateE2E!.setVoiceSettings({ voiceLiveWords: false })
    })
    const sentBefore = app.fake.messages.filter((message) => typeof message !== 'string').length
    await startRecording(app, 's')
    // Interim results keep arriving for the audio sent; none of them is shown.
    await expect.poll(() => app.fake.messages.filter((message) => typeof message !== 'string').length).toBeGreaterThan(sentBefore + 2)
    await expect(card(app.page)).toBeVisible()
    await expect(card(app.page).locator('[data-voice-card-words]')).toHaveCount(0)
    await expect(card(app.page)).not.toContainText('words so far as you speak')
    await sendRecording(app, 's')
  })

  // That the choice is kept through a chain change is T-I-012's (VoiceSettings.test.tsx).
  const row = app.page.locator('[data-voice-settings] [data-anchor="show-words-as-you-speak"]')
  const toggle = row.getByRole('switch', { name: 'Show words as you speak', exact: true })

  await test.step('Groq the only service: Voice settings show the setting unavailable, with the reason', async () => {
    await app.page.evaluate(() => window.electronAPI.authSaveApiKey({ id: 'groq', key: 'fake-groq-key', skipCheck: true }))
    await app.page.evaluate(async () => {
      await window.electronAPI.settingsSet('voiceLiveWords', true)
      window.__cateE2E!.setVoiceSettings({ voiceLiveWords: true })
    })
    await setSpeechChain(app, [{ service: 'groq' }])
    await app.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'voice' }))
    await expect(toggle).toBeDisabled()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(row).toContainText('Unavailable with Groq: it sends text after you stop. Add Deepgram or a model server to your speech services to use it.')
  })

  await test.step('Groq as Primary with a Deepgram fallback: the setting is available, and says words show when the fallback is used', async () => {
    await setSpeechChain(app, [{ service: 'groq' }, { service: 'deepgram' }])
    await expect(toggle).toBeEnabled()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(row).toContainText('Groq, your primary, sends text after you stop; words show when a fallback that can is used.')
    await expect(row).not.toContainText('Unavailable with Groq')
  })
})

test('T-E-010 with no cursor the pill shows the latest words; the pop-up then holds the text with Copy text, and nothing is copied', async () => {
  const app = await launchDictationWithWords()
  // Nothing written to the clipboard on its own: the main-process clipboard and the window's
  // navigator.clipboard are watched (the voice code reaches neither any other way).
  await app.app.evaluate(({ clipboard }) => {
    const root = globalThis as unknown as { __clipboardWrites?: string[] }
    root.__clipboardWrites = []
    for (const name of ['writeText', 'write', 'writeHTML', 'writeRTF', 'writeBuffer'] as const) {
      ;(clipboard as unknown as Record<string, (...args: unknown[]) => void>)[name] = (...args) => { root.__clipboardWrites!.push(`${name}:${JSON.stringify(args[0])}`) }
    }
  })
  await app.page.evaluate(() => {
    const root = window as unknown as { __clipboardWrites: string[] }
    root.__clipboardWrites = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { root.__clipboardWrites.push(text) }, write: async () => { root.__clipboardWrites.push('write') },
    } })
  })
  // The terminal has focus: nowhere to type.
  const terminal = await app.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, app.terminal)
  await focusPanel(app.page, terminal)
  const writes = await ptyWrites(app)

  await test.step('speak: the pill shows the latest words, cut at the start, on one 32px line', async () => {
    await app.page.keyboard.press(voiceChord())
    const words = app.page.getByTestId('dictation-pill').locator('[data-dictation-words]')
    await expect(words).toHaveText(PHRASES[0], { timeout: 20_000 })
    await expect(words).toHaveText(`${PHRASES[0]} ${PHRASES[1]}`, { timeout: 20_000 })
    expect(await pcmFrames(app)).toBeGreaterThan(0)
    const pill = await app.page.getByTestId('dictation-pill').boundingBox()
    expect(pill?.height).toBe(32)
    expect(pill?.width).toBeLessThanOrEqual(620)
    // These pin the chosen way of cutting at the start (C-10 also allows a tail slice in script).
    await expect(words).toHaveCSS('direction', 'rtl')
    await expect(words).toHaveCSS('text-overflow', 'ellipsis')
  })

  await test.step('stop: the pop-up holds the final text with Copy text, and nothing was typed or copied', async () => {
    await stopDictation(app)
    const popup = app.page.getByTestId('dictation-popup')
    await expect(popup).toContainText(FINAL, { timeout: 20_000 })
    await expect(popup.getByRole('button', { name: 'Copy text' })).toBeVisible()
    expect(await ptyWrites(app)).toEqual(writes)
    expect(await app.app.evaluate(() => (globalThis as unknown as { __clipboardWrites: string[] }).__clipboardWrites)).toEqual([])
    expect(await app.page.evaluate(() => (window as unknown as { __clipboardWrites: string[] }).__clipboardWrites)).toEqual([])
  })

  await test.step('Copy text copies the text: the watch sees a write, so "nothing copied" above was a real check', async () => {
    await app.page.getByTestId('dictation-popup').getByRole('button', { name: 'Copy text' }).click()
    await expect.poll(() => app.app.evaluate(() => (globalThis as unknown as { __clipboardWrites: string[] }).__clipboardWrites))
      .toEqual([`writeText:${JSON.stringify(FINAL)}`])
  })
})
