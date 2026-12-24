// Voice Models — a user's own speech server and the speech services chain — Phase 1 (Plan §3 Connections, §3 Voice, §7.1, §7.2)
// Test Plan: voice-models §4.3
// Each test launches the voice fixture (fake microphone playing fixtures/voice/testing.wav; Deepgram and
// Groq answered by the fake at CATE_E2E_SPEECH_ENDPOINT) and starts a neutral fake model server
// ("Speech box", startSpeechServerFake) that lists models at GET /v1/models (typed with model_type, untyped,
// or none at all), keyed or keyless, and records each transcription upload's format, sample rate and
// channels. Endpoints are added through Connections where that
// is the objective, otherwise saved through IPC (arrange). GROQ_API_KEY is emptied so a key in the
// person's environment never takes part. Apps close in afterEach, so a failure keeps its evidence.
import { test, expect } from '@playwright/test'
import {
  launchVoiceFixture, addEndpointInConnections, seedSpeechEndpoint, setSpeechChain, pcmFrames, voiceChord, stopDictation,
} from './fixtures/voice-app'
import { startSpeechServerFake, uploadFormat } from './fixtures/voiceFakes'
import { openPiGate, focusPanel } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'

let f: Awaited<ReturnType<typeof launchVoiceFixture>> | undefined
let server: Awaited<ReturnType<typeof startSpeechServerFake>> | undefined

test.afterEach(async () => {
  await f?.close()
  await server?.close()
  f = undefined
  server = undefined
})

const SPEECH_MODELS = [
  { id: 'chat-model-mini', model_type: 'llm' },
  { id: 'speech-model-small', model_type: 'audio_stt' },
  { id: 'speech-model-large', model_type: 'audio_stt' },
]
const BOX_ID = 'custom-openai-speech-box'
const small = { service: 'speech-server' as const, endpointId: BOX_ID, model: 'speech-model-small' }
const launch = (options: Parameters<typeof launchVoiceFixture>[1] = {}) =>
  launchVoiceFixture({ transcript: 'words from groq' }, { ...options, env: { GROQ_API_KEY: '', ...options.env } })
const voiceSettings = async () => {
  await f!.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'voice' }))
  const section = f!.page.locator('[data-voice-settings]')
  await expect(section).toBeVisible()
  return section
}
const testResult = () => f!.page.locator('[data-voice-test-result]')
// CSS hooks used below, each a component's own contract: `.voice-active` the Using now strip
// (VoiceSettings.tsx), `.speech-chain-tag` a slot's capability or "Skipped" tag (SpeechChain.tsx),
// `.settings-notice` the shipped SettingsNotice.

test('T-E-001 an endpoint added with no chat models becomes the Primary and Test transcribes with it', async () => {
  // Arrange: a keyed server listing one chat and two speech models.
  server = await startSpeechServerFake({ models: SPEECH_MODELS, key: 'speech-box-key', transcript: 'words from the speech box' })
  f = await launch()

  await addEndpointInConnections(f, { name: 'Speech box', address: server.address, key: 'speech-box-key' },
    /^Connected\. The server lists 1 chat model and 2 speech models\.$/)

  // Connections → Voice lists the server with its speech models.
  await expect(f.page.locator('[data-anchor="speech-model-servers"]')).toContainText('Speech box: 2 speech models, from AI models ✓')

  await test.step('make its first speech model the Primary in Voice', async () => {
    const section = await voiceSettings()
    await section.getByRole('combobox', { name: 'Primary speech service', exact: true }).selectOption({ label: 'speech-model-small' })
    await expect(section.locator('[data-speech-slot="0"] [data-select-shown]')).toHaveText('Speech box · speech-model-small')
    await expect(section.locator('.voice-active')).toContainText('Speech box · speech-model-small')
  })

  await test.step('Test speech to text', async () => {
    await f!.page.getByRole('button', { name: 'Test speech to text', exact: true }).click()
    await expect(testResult()).toHaveText(/^Last test: "words from the speech box" · transcribed in \d+ ms · Speech box$/, { timeout: 20_000 })
  })

  // The server got 16 kHz mono WAV with the chosen model and its key; no chat model was saved.
  const uploads = server.requests.filter((request) => request.path === '/v1/audio/transcriptions')
  expect(uploads).toEqual([expect.objectContaining({ format: 'wav', filename: 'recording.wav', model: 'speech-model-small',
    authorization: 'Bearer speech-box-key', sampleRate: 16_000, channels: 1 })])
  const saved = await f.page.evaluate(() => window.electronAPI.agentCustomModelsGet())
  expect(saved).toEqual([expect.objectContaining({ name: 'Speech box', models: [], speechModels: ['speech-model-small', 'speech-model-large'] })])
})

test('T-E-002 a keyless endpoint with an untyped model list works the same way, sending no key', async () => {
  // Arrange: no key, and models listed without a type (as most servers do): each is offered for speech.
  server = await startSpeechServerFake({ models: [{ id: 'speech-model-small' }, { id: 'speech-model-large' }], transcript: 'words from a keyless box' })
  f = await launch()
  await addEndpointInConnections(f, { name: 'Speech box', address: server.address }, /^Connected\. The server lists 2 models\.$/)

  const section = await voiceSettings()
  await section.getByRole('combobox', { name: 'Primary speech service', exact: true }).selectOption({ label: 'speech-model-large' })
  await f.page.getByRole('button', { name: 'Test speech to text', exact: true }).click()

  await expect(testResult()).toHaveText(/^Last test: "words from a keyless box" · transcribed in \d+ ms · Speech box$/, { timeout: 20_000 })
  const upload = server.requests.find((request) => request.path === '/v1/audio/transcriptions')
  expect(upload).toMatchObject({ format: 'wav', model: 'speech-model-large' })
  expect(upload?.authorization).toBeUndefined()
})

test('T-E-003 an endpoint that can no longer be reached fails Test with its name', async () => {
  server = await startSpeechServerFake({ models: SPEECH_MODELS })
  f = await launch()
  await seedSpeechEndpoint(f, { id: BOX_ID, name: 'Speech box', address: server.address, speechModels: ['speech-model-small'] })
  await setSpeechChain(f, [small])
  await voiceSettings()
  await expect(f.page.getByRole('button', { name: 'Test speech to text', exact: true })).toBeEnabled()

  // The server stops: its address no longer answers.
  await server.close()
  await f.page.getByRole('button', { name: 'Test speech to text', exact: true }).click()

  await expect(testResult()).toHaveText("Couldn't reach Speech box", { timeout: 20_000 })
  await expect(testResult()).toHaveClass(/text-status-failed/)
})

test('T-E-004 an endpoint whose key is rejected says so in Connections and gives Voice no models', async () => {
  server = await startSpeechServerFake({ models: SPEECH_MODELS, key: 'speech-box-key' })
  f = await launch()

  // The helper waits for the form's "didn't accept this API key" answer before it saves.
  await addEndpointInConnections(f, { name: 'Speech box', address: server.address, key: 'not-the-key' }, /didn't accept this API key/)
  expect(server.requests).toContainEqual(expect.objectContaining({ method: 'GET', path: '/v1/models', authorization: 'Bearer not-the-key' }))

  // The rejected lookup listed nothing, so Voice offers nothing from this server.
  const section = await voiceSettings()
  const primary = section.getByRole('combobox', { name: 'Primary speech service', exact: true })
  await expect(primary.locator('optgroup')).toHaveCount(1)
  await expect(primary.locator('optgroup').first()).toHaveAttribute('label', 'Deepgram')
  expect(server.requests.some((request) => request.path === '/v1/audio/transcriptions')).toBe(false)
})

test('T-E-005 dictation with a failing endpoint as Primary gets its text from Groq as Fallback 1, with the recovery notice', async () => {
  // Arrange: the endpoint answers every transcription with an error; Groq (fake) answers.
  server = await startSpeechServerFake({ models: SPEECH_MODELS, status: 500 })
  f = await launch()
  await f.page.evaluate(() => window.electronAPI.authSaveApiKey({ id: 'groq', key: 'fake-groq-key', skipCheck: true }))
  await seedSpeechEndpoint(f, { id: BOX_ID, name: 'Speech box', address: server.address, speechModels: ['speech-model-small'] })
  await setSpeechChain(f, [small, { service: 'groq' }])
  await openPiGate(f.app)
  const chat = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 450, y: 100 }, []))
  await bringNodeIntoView(f.page, chat.nodeId, { x: 400, y: 150 })
  await focusPanel(f.page, chat.panelId)
  const composer = f.page.locator(`[data-panel-host="${chat.panelId}"] textarea`).first()
  await composer.click()

  // Act: dictate until the window has sent audio for the endpoint, then stop.
  await f.page.keyboard.press(voiceChord())
  await expect.poll(() => pcmFrames(f!), { timeout: 15_000 }).toBeGreaterThan(5)
  await stopDictation(f)

  // Assert: Groq's text is inserted, the notice names both services, and each got its format.
  await expect(composer).toHaveValue('words from groq', { timeout: 20_000 })
  await expect(f.page.getByRole('status').filter({ hasText: 'Used Groq after Speech box failed' })).toHaveText('Used Groq after Speech box failed')
  expect(server.requests.filter((request) => request.path === '/v1/audio/transcriptions').map((request) => request.format)).toEqual(['wav'])
  const groq = f.fake.requests.filter((request) => request.path.includes('/audio/transcriptions'))
  expect(groq.map((request) => uploadFormat(request.body))).toEqual(['webm'])
})

test('T-E-006 removing the endpoint in Connections leaves its slot in place, marked as skipped', async () => {
  server = await startSpeechServerFake({ models: SPEECH_MODELS })
  f = await launch()
  await seedSpeechEndpoint(f, { id: BOX_ID, name: 'Speech box', address: server.address, speechModels: ['speech-model-small'] })
  await setSpeechChain(f, [{ service: 'deepgram' }, small])

  await test.step('remove the endpoint in Connections', async () => {
    await f!.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'connections', anchor: 'custom-endpoints' }))
    await f!.page.locator(`[data-endpoint-id="${BOX_ID}"]`).getByRole('button', { name: 'Remove', exact: true }).click()
    const confirm = f!.page.locator('[data-settings-confirm]')
    await expect(confirm).toContainText('Remove Speech box?')
    await expect(confirm).toContainText('Speech box is used as Fallback 1 in Voice, and is skipped there until you choose another service.')
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(f!.page.locator(`[data-endpoint-id="${BOX_ID}"]`)).toHaveCount(0)
  })

  const section = await voiceSettings()
  const slot = section.locator('[data-speech-slot="1"]')
  await expect(slot.locator('[data-select-shown]')).toHaveText('Removed server · speech-model-small')
  await expect(slot).toContainText('Its model server was removed. Skipped until you pick another.')
  await expect(slot.locator('.speech-chain-tag')).toHaveText('Skipped')
  // Nothing was swapped in: the saved chain is as it was, and the Primary is still usable.
  await expect(section.locator('[data-speech-slot="0"] .speech-chain-tag')).toHaveText('Can show words as you speak')
  expect(await f.page.evaluate(() => window.electronAPI.settingsGet('voiceSpeechChain'))).toEqual([{ service: 'deepgram' }, small])
})

test('T-E-007 with nothing set up Voice shows the notice and a disabled chain', async () => {
  f = await launch({ deepgramKey: false })
  const section = await voiceSettings()

  await expect(section.locator('.settings-notice')).toContainText(
    'To use voice, set up a speech service: a Deepgram or Groq key, or a model server with speech models.')
  const primary = section.getByRole('combobox', { name: 'Primary speech service', exact: true })
  await expect(primary).toBeDisabled()
  await expect(primary).toHaveText('No speech service set up')
  await expect(section.getByRole('button', { name: 'Test speech to text', exact: true })).toBeDisabled()

  // The notice's link goes to Connections → Voice.
  await section.locator('.settings-notice').getByRole('button', { name: 'Set up in Connections', exact: true }).click()
  await expect(f.page.locator('[data-anchor="speech-model-servers"]')).toContainText('No model server with speech models')
})

test('T-E-011 a server that lists no models: a typed speech model name is added only once Check finds it, then Voice offers it', async () => {
  // Arrange: a keyless server that lists nothing but transcribes with one model name.
  server = await startSpeechServerFake({ models: [], transcribes: ['speech-model-small'], transcript: 'words from a typed model' })
  f = await launch()
  await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'connections', anchor: 'custom-endpoints' }))
  const endpoints = f.page.locator('[data-anchor="custom-endpoints"]')
  await endpoints.getByRole('button', { name: 'Add', exact: true }).click()
  await endpoints.getByLabel('Name', { exact: true }).fill('Speech box')
  await endpoints.getByLabel('Server address', { exact: true }).fill(server.address)
  await f.page.keyboard.press('Tab')
  await expect(endpoints.getByText('Connected. The server lists 0 models.', { exact: true })).toBeVisible({ timeout: 15_000 })
  const name = endpoints.getByLabel('Speech model name', { exact: true })
  const check = endpoints.getByRole('button', { name: 'Check', exact: true })
  const speechList = endpoints.locator('[data-endpoint-speech-models] li')

  await test.step('a wrong name: the server has no model with it, and nothing is added', async () => {
    await name.fill('speech-model-wrong')
    await check.click()
    await expect(endpoints.getByRole('status').filter({ hasText: 'The server has no model with this name.' })).toBeVisible()
    await expect(speechList).toHaveCount(0)
  })

  await test.step('the right name: ready, and it joins the speech models', async () => {
    await name.fill('speech-model-small')
    await check.click()
    await expect(endpoints.getByRole('status').filter({ hasText: 'The server has this model and accepted your key.' })).toBeVisible()
    await expect(speechList).toHaveCount(1)
    await expect(speechList.first()).toContainText('speech-model-small')
    await expect(speechList.first().getByRole('button', { name: 'Remove speech-model-small', exact: true })).toBeVisible()
    await endpoints.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(endpoints.locator('[data-endpoint-id]').filter({ hasText: 'Speech box' })).toContainText('1 speech model')
  })

  // Each check sent a short silent 16 kHz mono WAV with the typed name, and no key.
  expect(server.requests.filter((request) => request.path === '/v1/audio/transcriptions')).toEqual([
    expect.objectContaining({ model: 'speech-model-wrong', format: 'wav', sampleRate: 16_000, channels: 1, authorization: undefined }),
    expect.objectContaining({ model: 'speech-model-small', format: 'wav', sampleRate: 16_000, channels: 1, authorization: undefined }),
  ])

  await test.step('Voice offers the checked name, and Test transcribes with it', async () => {
    const section = await voiceSettings()
    const primary = section.getByRole('combobox', { name: 'Primary speech service', exact: true })
    await expect(primary.locator('optgroup[label="Speech box"] option')).toHaveText(['speech-model-small'])
    await primary.selectOption({ label: 'speech-model-small' })
    await expect(section.locator('[data-speech-slot="0"] [data-select-shown]')).toHaveText('Speech box · speech-model-small')
    await f!.page.getByRole('button', { name: 'Test speech to text', exact: true }).click()
    await expect(testResult()).toHaveText(/^Last test: "words from a typed model" · transcribed in \d+ ms · Speech box$/, { timeout: 20_000 })
  })
})
