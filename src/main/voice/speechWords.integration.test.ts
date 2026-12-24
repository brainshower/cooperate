// Voice Models Test Plan T-U-017, T-U-019 (through the session), T-U-026, T-I-017 (session side): words as
// you speak, with real SpeechSessions and transcribers against local fakes — the person's own speech
// server answering each phrase, and Deepgram's live stream. Words go to the session's owner only,
// numbered in order; at stop the whole recording is sent once and its text is the result.
import { afterEach, expect, test } from 'vitest'
import { startSpeechServerFake, startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
import { pcmBytes } from '../../shared/pcmAudio'
import type { SpeechChainEntry, SpeechWords } from '../../shared/voice'
import { SpeechSessions } from './speechSession'

type Server = Awaited<ReturnType<typeof startSpeechServerFake>>
let hosted: Awaited<ReturnType<typeof startVoiceFake>> | undefined, server: Server | undefined, sessions: SpeechSessions | undefined
afterEach(async () => { sessions?.dispose(); await hosted?.close(); await server?.close(); hosted = server = sessions = undefined })

const BOX = 'custom-openai-speech-box'
const box: SpeechChainEntry = { service: 'speech-server', endpointId: BOX, model: 'speech-model-small' }
const RATE = 16_000
const speech = (ms: number) => Int16Array.from({ length: RATE * ms / 1000 }, (_, i) => Math.round(Math.sin(i / 5) * 8000))
const quiet = (ms: number) => new Int16Array(RATE * ms / 1000)
/** Two spoken phrases, each followed by a pause, as the window's PCM frames. */
const twoPhrases = () => [speech(900), quiet(600), speech(900), quiet(600)].map(part => pcmBytes(part))
const phraseUploads = () => server!.requests.filter(request => request.filename === 'phrase.wav')
const recordingUploads = () => server!.requests.filter(request => request.filename === 'recording.wav')

async function setUp(script: Parameters<typeof startSpeechServerFake>[0] = {}, speechModels = ['speech-model-small']) {
  hosted = await startVoiceFake({ transcript: 'heard by groq', interim: 'live interim', finals: ['final words'] })
  server = await startSpeechServerFake({ transcript: 'the whole recording', ...script })
  const words: { owner: number; words: SpeechWords }[] = []
  sessions = new SpeechSessions({ endpoint: hosted.endpoint, key: async service => `made-up-${service}-key`,
    endpoints: async () => [{ id: BOX, name: 'Speech box', baseUrl: server!.address, key: null, speechModels }],
    words: (owner, value) => words.push({ owner, words: value }) })
  return words
}
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10)) }

test('T-U-017 phrases are sent while recording and shown; at stop the whole recording is sent once and replaces them', async () => {
  const words = await setUp({ phrases: ['first phrase', 'second phrase'] })
  await expect(sessions!.start(7, { sessionId: 'one', chain: [box], mode: 'dictate', liveWords: true })).resolves.toBeNull()
  for (const frame of twoPhrases()) sessions!.pushPcm(7, 'one', frame)
  await until(() => words.length >= 2)

  expect(words.map(entry => entry.owner)).toStrictEqual([7, 7])
  expect(words.at(-1)!.words).toStrictEqual({ sessionId: 'one', seq: 2, settled: 'first phrase', unsettled: 'second phrase' })
  expect(words.map(entry => entry.words.seq)).toStrictEqual([1, 2])
  expect(phraseUploads()).toStrictEqual([expect.objectContaining({ format: 'wav', sampleRate: 16_000, channels: 1, model: 'speech-model-small' }),
    expect.objectContaining({ format: 'wav' })])
  expect(recordingUploads()).toHaveLength(0)

  const result = await sessions!.finalize(7, 'one')
  expect(result).toMatchObject({ transcript: 'the whole recording', service: 'speech-server' })
  expect(recordingUploads()).toHaveLength(1)
  // Phrases are not attempts of the recording.
  expect('attempts' in result && result.attempts?.map(attempt => attempt.outcome)).toStrictEqual(['success'])
})

test('T-U-017 a phrase that fails leaves a gap; the final pass still gives the whole text', async () => {
  const words = await setUp({ phraseStatus: 500 })
  await sessions!.start(1, { sessionId: 'one', chain: [box], mode: 'dictate', liveWords: true })
  for (const frame of twoPhrases()) sessions!.pushPcm(1, 'one', frame)
  await until(() => words.length >= 2)
  expect(words.map(entry => [entry.words.settled, entry.words.unsettled])).toStrictEqual([['', ''], ['', '']])
  await expect(sessions!.finalize(1, 'one')).resolves.toMatchObject({ transcript: 'the whole recording' })
})

test('T-U-017 when the final pass fails, the next service in the chain gives the text, and no words come from the replay', async () => {
  const words = await setUp({ status: 500, phrases: ['live phrase'] })
  await sessions!.start(1, { sessionId: 'one', chain: [box, { service: 'groq' }], mode: 'dictate', liveWords: true })
  sessions!.push(1, 'one', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))
  for (const frame of twoPhrases()) sessions!.pushPcm(1, 'one', frame)
  await until(() => words.length >= 2)
  const shown = words.length
  await expect(sessions!.finalize(1, 'one')).resolves.toMatchObject({ service: 'groq', transcript: 'heard by groq',
    attempts: [{ service: 'speech-server', failure: 'service' }, { service: 'groq', outcome: 'success' }] })
  expect(words).toHaveLength(shown)
})

test('T-U-017 with words off no phrase is sent, only the whole recording', async () => {
  const words = await setUp()
  await sessions!.start(1, { sessionId: 'one', chain: [box], mode: 'dictate' })
  for (const frame of twoPhrases()) sessions!.pushPcm(1, 'one', frame)
  await expect(sessions!.finalize(1, 'one')).resolves.toMatchObject({ transcript: 'the whole recording' })
  expect(phraseUploads()).toStrictEqual([])
  expect(words).toStrictEqual([])
})

test('T-U-017 cancel mid-phrase aborts it: no words after, and no recording request', async () => {
  const words = await setUp({ phraseDelayMs: () => 400 })
  await sessions!.start(1, { sessionId: 'one', chain: [box], mode: 'dictate', liveWords: true })
  for (const frame of twoPhrases()) sessions!.pushPcm(1, 'one', frame)
  await until(() => phraseUploads().length >= 2)
  await sessions!.cancel(1, 'one')
  await new Promise(resolve => setTimeout(resolve, 600))
  expect(words).toStrictEqual([])
  expect(recordingUploads()).toStrictEqual([])
})

test('T-U-017 a second session while one is live is refused as busy; words still go only to the first', async () => {
  const words = await setUp({ phrases: ['first owner words'] })
  await sessions!.start(1, { sessionId: 'one', chain: [box], mode: 'dictate', liveWords: true })
  await expect(sessions!.start(2, { sessionId: 'two', chain: [box], mode: 'dictate', liveWords: true })).resolves.toMatchObject({ kind: 'service', detail: 'busy' })
  for (const frame of twoPhrases()) sessions!.pushPcm(1, 'one', frame)
  await until(() => words.length >= 2)
  expect(new Set(words.map(entry => `${entry.owner}:${entry.words.sessionId}`))).toStrictEqual(new Set(['1:one']))
})

test('T-U-017 a model refreshed away from the server is skipped before any phrase is sent', async () => {
  const words = await setUp({}, ['speech-model-large'])
  const failure = await sessions!.start(1, { sessionId: 'one', chain: [box], mode: 'dictate', liveWords: true })
  expect(failure).toMatchObject({ kind: 'not-set-up', service: 'speech-server' })
  expect(server!.requests.filter(request => request.path === '/v1/audio/transcriptions')).toStrictEqual([])
  expect(words).toStrictEqual([])
})

test('T-U-019 Deepgram\'s interim and final results reach the owner as words, in order', async () => {
  const words = await setUp()
  await sessions!.start(3, { sessionId: 'dg', chain: [{ service: 'deepgram' }], mode: 'new', liveWords: true })
  sessions!.push(3, 'dg', new Uint8Array([1, 2, 3]))
  await until(() => words.length >= 1)
  expect(words[0]).toStrictEqual({ owner: 3, words: { sessionId: 'dg', seq: 1, settled: '', unsettled: 'live interim' } })
  await expect(sessions!.finalize(3, 'dg')).resolves.toMatchObject({ transcript: 'final words' })
  // The final results after Finalize are the result, not more words.
  expect(words).toHaveLength(1)
})

test('T-U-026 a skipped Primary hands words on to a Deepgram fallback, which is transcribing live', async () => {
  // The Primary's model is gone from the server, so it is skipped; Deepgram, opened live, can show words.
  const words = await setUp({}, ['speech-model-large'])
  await expect(sessions!.start(4, { sessionId: 'fb', chain: [box, { service: 'deepgram' }], mode: 'dictate', liveWords: true })).resolves.toBeNull()
  sessions!.push(4, 'fb', new Uint8Array([1, 2, 3]))
  await until(() => words.length >= 1)
  expect(words[0]).toStrictEqual({ owner: 4, words: { sessionId: 'fb', seq: 1, settled: '', unsettled: 'live interim' } })
  await expect(sessions!.finalize(4, 'fb')).resolves.toMatchObject({ transcript: 'final words', service: 'deepgram' })
  expect(server!.requests.filter(request => request.path === '/v1/audio/transcriptions')).toStrictEqual([])
})

test('T-U-026 a skipped Primary with a Groq fallback shows no words: Groq gives text only after you stop', async () => {
  const words = await setUp({}, ['speech-model-large'])
  await expect(sessions!.start(5, { sessionId: 'gq', chain: [box, { service: 'groq' }], mode: 'dictate', liveWords: true })).resolves.toBeNull()
  sessions!.push(5, 'gq', new Uint8Array([1, 2, 3]))
  for (const frame of twoPhrases()) sessions!.pushPcm(5, 'gq', frame)
  await expect(sessions!.finalize(5, 'gq')).resolves.toMatchObject({ transcript: 'heard by groq', service: 'groq' })
  expect(words).toStrictEqual([])
  expect(phraseUploads()).toStrictEqual([])
})
