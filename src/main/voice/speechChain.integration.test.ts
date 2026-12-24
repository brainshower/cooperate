// Voice Models Test Plan T-I-001–T-I-003: real SpeechSessions and transcribers running the
// speech chain against local fake servers: one for Deepgram and Groq, one as the user's own
// speech server (an AI-models Custom endpoint).
import { afterEach, expect, it } from 'vitest'
import { startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
import { pcmBytes } from '../../shared/pcmAudio'
import { speechRecoveryNotice, type SpeechChainEntry, type SpeechResult } from '../../shared/voice'
import { SpeechSessions } from './speechSession'
import type { SpeechEndpoint } from './speechEndpoints'

type Fake = Awaited<ReturnType<typeof startVoiceFake>>
let hosted: Fake, server: Fake, sessions: SpeechSessions
afterEach(async () => { sessions?.dispose(); await hosted?.close(); await server?.close() })

const BOX = 'custom-openai-speech-box', DESK = 'custom-openai-desk-server'
const box = (model = 'speech-model-small'): SpeechChainEntry => ({ service: 'speech-server', endpointId: BOX, model })
const desk: SpeechChainEntry = { service: 'speech-server', endpointId: DESK, model: 'speech-model-small' }
const webm = [new Uint8Array([0x1a, 0x45]), new Uint8Array([0xdf, 0xa3])]
const pcm = pcmBytes(Int16Array.from([100, -100, 200]))

async function setUp(script: { hosted?: Parameters<typeof startVoiceFake>[0]; server?: Parameters<typeof startVoiceFake>[0] } = {},
  keys: { deepgram?: string | null; groq?: string | null } = {}, endpoints?: (base: string) => SpeechEndpoint[]) {
  hosted = await startVoiceFake(script.hosted)
  server = await startVoiceFake({ transcript: 'heard by the box', ...script.server })
  const list = endpoints?.(server.endpoint) ?? [
    { id: BOX, name: 'Speech box', baseUrl: `${server.endpoint}/v1`, key: 'made-up-box-key', speechModels: ['speech-model-small', 'speech-model-large'] },
    { id: DESK, name: 'Desk server', baseUrl: server.endpoint, key: null, speechModels: ['speech-model-small'] },
  ]
  sessions = new SpeechSessions({ endpoint: hosted.endpoint, endpoints: async () => list,
    key: async service => (service in keys ? keys[service] : `made-up-${service}-key`) ?? null })
}
async function record(chain: SpeechChainEntry[], mode: 'dictate' | 'test' = 'dictate') {
  expect(await sessions.start(1, { sessionId: 'one', chain, mode })).toBeNull()
  for (const chunk of webm) sessions.push(1, 'one', chunk)
  sessions.pushPcm(1, 'one', pcm)
  return sessions.finalize(1, 'one')
}
const wavIn = (body: Buffer) => body.subarray(body.indexOf('RIFF'))
/** The samples of the WAV in a multipart request body. */
const samplesIn = (body: Buffer) => { const wav = wavIn(body); return wav.subarray(44, 44 + wav.readUInt32LE(40)) }

it('T-I-001 an endpoint Primary that fails hands the WebM recording to Groq; the attempts list both', async () => {
  await setUp({ server: { status: 500 }, hosted: { transcript: 'heard by groq' } })
  const result = await record([box(), { service: 'groq' }])
  expect(result).toMatchObject({ service: 'groq', transcript: 'heard by groq', attempts: [
    { service: 'speech-server', serviceLabel: 'Speech box', model: 'speech-model-small', outcome: 'failed', failure: 'service', httpStatus: 500 },
    { service: 'groq', outcome: 'success' },
  ] })
  expect(speechRecoveryNotice(result as SpeechResult)).toBe('Used Groq after Speech box failed')
  // The server got WAV; Groq got the WebM chunks, every one.
  expect(wavIn(server.requests[0].body).readUInt32LE(24)).toBe(16_000)
  expect(hosted.requests.map(request => request.path)).toStrictEqual(['/openai/v1/audio/transcriptions'])
  expect(hosted.requests[0].body.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBe(true)
  expect(JSON.stringify(result)).not.toContain('made-up')
})

it('T-I-001 an endpoint Primary that fails hands the recording to Deepgram through its pre-recorded request', async () => {
  await setUp({ server: { networkError: true }, hosted: { transcript: 'heard by deepgram' } })
  expect(await record([box(), { service: 'deepgram' }])).toMatchObject({ service: 'deepgram', transcript: 'heard by deepgram',
    attempts: [{ service: 'speech-server', failure: 'network' }, { service: 'deepgram', stage: 'prerecorded', outcome: 'success' }] })
  expect(hosted.messages).toStrictEqual([])
  expect(hosted.requests[0].body).toStrictEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
})

it('T-I-002 a Groq Primary that fails hands the recording to the endpoint as WAV', async () => {
  await setUp({ hosted: { status: 429 } })
  const result = await record([{ service: 'groq' }, box('speech-model-large')])
  expect(result).toMatchObject({ service: 'speech-server', serviceLabel: 'Speech box', model: 'speech-model-large', transcript: 'heard by the box',
    attempts: [{ service: 'groq', failure: 'rate-limit' }, { service: 'speech-server', outcome: 'success' }] })
  const [request] = server.requests
  expect(request.path).toBe('/v1/audio/transcriptions')
  expect(request.headers.authorization).toBe('Bearer made-up-box-key')
  expect(request.body.toString('latin1')).toContain('name="model"\r\n\r\nspeech-model-large')
  expect(samplesIn(request.body)).toStrictEqual(Buffer.from(pcm))
})

it('T-I-002 a Deepgram Primary that fails live hands the recording to a keyless endpoint', async () => {
  await setUp({ hosted: { deepgramStatus: 401 } })
  expect(await record([{ service: 'deepgram' }, desk])).toMatchObject({ service: 'speech-server', serviceLabel: 'Desk server' })
  expect(server.requests[0].headers).not.toHaveProperty('authorization')
})

it('T-I-002 one endpoint failing over to another endpoint names both', async () => {
  await setUp({}, {}, base => [
    { id: BOX, name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1', key: null, speechModels: ['speech-model-small'] },
    { id: DESK, name: 'Desk server', baseUrl: base, key: null, speechModels: ['speech-model-small'] },
  ])
  const result = await record([box(), desk])
  expect(result).toMatchObject({ service: 'speech-server', serviceLabel: 'Desk server' })
  expect(speechRecoveryNotice(result as SpeechResult)).toBe('Used Desk server after Speech box failed')
})

it('T-I-003 unusable entries are skipped in place: a removed endpoint, a model gone from it, a missing key', async () => {
  await setUp({ hosted: { transcript: 'heard by deepgram' } }, { groq: null }, base => [
    { id: BOX, name: 'Speech box', baseUrl: `${base}/v1`, key: null, speechModels: ['speech-model-large'] },
  ])
  const result = await record([desk, box('speech-model-small'), { service: 'groq' }, { service: 'deepgram' }])
  // Nothing is sent to the skipped entries; the first usable one records live.
  expect(result).toMatchObject({ service: 'deepgram', transcript: 'heard by deepgram' })
  expect(server.requests).toHaveLength(0)
  expect(hosted.requests.map(request => request.path.split('?')[0])).toStrictEqual(['/v1/listen'])
  expect((result as SpeechResult).attempts?.map(attempt => attempt.service)).toStrictEqual(['deepgram'])
})

it('T-I-003 when everything fails, one failure names the Primary\'s and the last fallback\'s', async () => {
  await setUp({ server: { status: 401 }, hosted: { status: 500 } })
  const result = await record([box(), { service: 'groq' }, desk])
  expect(result).toMatchObject({ kind: 'auth', service: 'speech-server', serviceLabel: 'Desk server',
    primary: { kind: 'auth', service: 'speech-server', serviceLabel: 'Speech box' },
    reason: 'Speech box rejected the API key; Desk server rejected the API key' })
  expect((result as { attempts: unknown[] }).attempts).toHaveLength(3)
})

it('T-I-003 an unusable last fallback does not hide the real failure before it', async () => {
  await setUp({ hosted: { status: 429 } }, {}, () => [])
  expect(await record([{ service: 'groq' }, { service: 'deepgram' }, box()])).toMatchObject({
    kind: 'rate-limit', primary: { kind: 'rate-limit', service: 'groq' } })
})

it('T-I-003 a chain of one that fails is that failure alone, and Retry runs the chain again from the Primary', async () => {
  await setUp({ server: { status: 503 } })
  const failed = await record([box()])
  expect(failed).toMatchObject({ kind: 'service', serviceLabel: 'Speech box' })
  expect(failed).not.toHaveProperty('primary')
  server.script.status = 200
  expect(await sessions.retry(1, 'one')).toMatchObject({ transcript: 'heard by the box', attempts: [{ outcome: 'success' }] })
  expect(server.requests.map(request => samplesIn(request.body))).toStrictEqual([Buffer.from(pcm), Buffer.from(pcm)])
})

it('T-I-003 a test tries its one entry and nothing after it', async () => {
  await setUp({ server: { status: 500 } })
  expect(await record([box()], 'test')).toMatchObject({ kind: 'service', serviceLabel: 'Speech box' })
  expect(hosted.requests).toHaveLength(0)
})

it('T-I-003 PCM is kept only for a chain with an endpoint, and never after the recording stops', async () => {
  await setUp()
  expect(await record([{ service: 'groq' }])).toMatchObject({ service: 'groq' })
  sessions.release(1, 'one')
  expect(await sessions.start(1, { sessionId: 'two', chain: [box()], mode: 'dictate' })).toBeNull()
  sessions.pushPcm(1, 'two', pcm)
  const pending = sessions.finalize(1, 'two')
  sessions.pushPcm(1, 'two', pcmBytes(Int16Array.from([7, 7])))
  await pending
  expect(wavIn(server.requests[0].body).readUInt32LE(40)).toBe(pcm.length)
  expect(() => sessions.pushPcm(2, 'two', pcm)).toThrow()
})

it('T-I-001 an endpoint Primary with no captured audio hands the WebM to Groq instead of hearing nothing', async () => {
  await setUp({ hosted: { transcript: 'heard by groq' } })
  expect(await sessions.start(1, { sessionId: 'one', chain: [box(), { service: 'groq' }], mode: 'dictate' })).toBeNull()
  for (const chunk of webm) sessions.push(1, 'one', chunk)
  expect(await sessions.finalize(1, 'one')).toMatchObject({ service: 'groq', transcript: 'heard by groq',
    attempts: [{ service: 'speech-server', failure: 'service' }, { service: 'groq', outcome: 'success' }] })
  expect(server.requests).toHaveLength(0)
})

it('T-I-003 a skipped Primary is not reported as failed: the failure is the fallback\'s own', async () => {
  await setUp({ hosted: { status: 429 } }, { deepgram: null })
  const result = await record([{ service: 'deepgram' }, { service: 'groq' }])
  expect(result).toMatchObject({ kind: 'rate-limit', service: 'groq', reason: 'Groq is limiting requests right now' })
  expect(result).not.toHaveProperty('primary')
})
