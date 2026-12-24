// Voice Models Test Plan T-U-001–T-U-006: the OpenAI-format transcription request to a
// speech server (an AI-models Custom endpoint), and Groq's timeout through the same code.
import { afterEach, expect, it, vi, test } from 'vitest'
import { startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
import { pcmBytes } from '../../shared/pcmAudio'
import type { SpeechDiagnostic } from '../../shared/voice'
import { openSpeechServer, SPEECH_SERVER_TIMEOUT_MS } from './speechServer'
import { openGroq } from './groq'

let fake: Awaited<ReturnType<typeof startVoiceFake>> | undefined
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); await fake?.close(); fake = undefined })

const frames = [pcmBytes(Int16Array.from([1, 2, 3])), pcmBytes(Int16Array.from([4]))]
function open(baseUrl: string, key: string, attempts: SpeechDiagnostic[] = []) {
  return openSpeechServer({ key, baseUrl, model: 'speech-model-small', serviceLabel: 'Speech box', pcm: () => frames,
    diagnostic: attempt => { attempts.push(attempt) } })
}

test('T-U-001 posts the recording as 16 kHz WAV with the chosen model and the endpoint key', async () => {
  fake = await startVoiceFake({ transcript: ' words from the box ' })
  const attempts: SpeechDiagnostic[] = []
  const stream = await open(`${fake.endpoint}/v1/`, 'made-up-endpoint-key', attempts)
  stream.push(new Uint8Array([9, 9])) // WebM is for Deepgram and Groq; the server never gets it.
  await expect(stream.finalize()).resolves.toMatchObject({ transcript: 'words from the box', service: 'speech-server',
    serviceLabel: 'Speech box', model: 'speech-model-small' })
  expect(fake.requests).toHaveLength(1)
  const [request] = fake.requests
  expect(request.path).toBe('/v1/audio/transcriptions')
  expect(request.headers.authorization).toBe('Bearer made-up-endpoint-key')
  const body = request.body.toString('latin1')
  expect(body).toContain('name="model"\r\n\r\nspeech-model-small')
  expect(body).toContain('filename="recording.wav"')
  expect(body).toContain('Content-Type: audio/wav')
  const wav = request.body.subarray(request.body.indexOf('RIFF'))
  expect(wav.readUInt32LE(24)).toBe(16_000)
  expect(wav.readUInt32LE(40)).toBe(8)
  expect([0, 1, 2, 3].map(i => wav.readInt16LE(44 + i * 2))).toStrictEqual([1, 2, 3, 4])
  expect(attempts).toMatchObject([{ service: 'speech-server', serviceLabel: 'Speech box', model: 'speech-model-small', stage: 'transcription', outcome: 'success', httpStatus: 200 }])
})

test('T-U-001 a bare address gets /v1, as the endpoint form allows', async () => {
  fake = await startVoiceFake()
  await (await open(fake.endpoint, 'made-up-endpoint-key')).finalize()
  expect(fake.requests[0].path).toBe('/v1/audio/transcriptions')
})

test('T-U-002 a keyless server gets no Authorization header and still answers', async () => {
  fake = await startVoiceFake({ transcript: 'no key needed' })
  await expect((await open(`${fake.endpoint}/v1`, '')).finalize()).resolves.toMatchObject({ transcript: 'no key needed' })
  expect(fake.requests[0].headers).not.toHaveProperty('authorization')
})

test.each([[401, 'auth', 'Speech box rejected the API key'], [403, 'auth', 'Speech box rejected the API key'],
  [429, 'rate-limit', 'Speech box is limiting requests right now'], [404, 'service', "Speech box couldn't transcribe this"],
  [400, 'service', "Speech box couldn't transcribe this"], [500, 'service', "Speech box couldn't transcribe this"]] as const)(
  'T-U-003 HTTP %i is %s, named for the endpoint', async (status, kind, reason) => {
    fake = await startVoiceFake({ status })
    const attempts: SpeechDiagnostic[] = []
    await expect((await open(`${fake.endpoint}/v1`, 'made-up-endpoint-key', attempts)).finalize())
      .rejects.toStrictEqual({ kind, service: 'speech-server', serviceLabel: 'Speech box', reason })
    expect(attempts).toMatchObject([{ outcome: 'failed', failure: kind, httpStatus: status }])
    expect(JSON.stringify(attempts)).not.toContain('made-up-endpoint-key')
  })

test.each([['an HTML page', '<html>not json</html>'], ['JSON without text', '{"transcript":"elsewhere"}'], ['a JSON null', 'null'],
  ['text that is not a string', '{"text":42}']])('T-U-004 %s is a service failure', async (_case, body) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
  await expect((await open('http://127.0.0.1:9/v1', 'made-up-endpoint-key')).finalize()).rejects.toMatchObject({ kind: 'service', serviceLabel: 'Speech box' })
})

test('T-U-005 a server that cannot be reached is a network failure', async () => {
  fake = await startVoiceFake({ networkError: true })
  await expect((await open(`${fake.endpoint}/v1`, '')).finalize()).rejects.toMatchObject({ kind: 'network', reason: "Couldn't reach Speech box" })
  await fake.close(); fake = undefined
  await expect((await open('http://127.0.0.1:9/v1', '')).finalize()).rejects.toMatchObject({ kind: 'network' })
})

test('T-U-005 the server has 30 s to answer before it is a timeout', async () => {
  fake = await startVoiceFake({ timeout: true })
  const stream = await open(`${fake.endpoint}/v1`, '')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let settled = false
  const result = stream.finalize().finally(() => { settled = true })
  result.catch(() => {})
  while (!fake.requests.length) await new Promise(resolve => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(SPEECH_SERVER_TIMEOUT_MS - 10_000)
  await expect(result).rejects.toMatchObject({ kind: 'timeout', reason: "Speech box didn't send a transcript" })
  expect(SPEECH_SERVER_TIMEOUT_MS).toBe(30_000)
})

test('T-U-005 Groq, through the same request, still times out at 10 s', async () => {
  fake = await startVoiceFake({ timeout: true })
  const stream = await openGroq({ key: 'made-up-groq-key', mimeType: 'audio/webm', endpoint: fake.endpoint })
  stream.push(new Uint8Array([1]))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const result = stream.finalize()
  result.catch(() => {})
  while (!fake.requests.length) await new Promise(resolve => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(result).rejects.toMatchObject({ kind: 'timeout', service: 'groq' })
})

test('T-U-006 cancel mid-request aborts it and records the attempt as cancelled', async () => {
  fake = await startVoiceFake({ timeout: true })
  const attempts: SpeechDiagnostic[] = []
  const stream = await open(`${fake.endpoint}/v1`, '', attempts)
  const result = stream.finalize()
  result.catch(() => {})
  while (!fake.requests.length) await new Promise(resolve => setImmediate(resolve))
  await expect(stream.cancel()).resolves.toStrictEqual({ partial: '' })
  await expect(result).rejects.toHaveProperty('kind')
  expect(attempts).toMatchObject([{ service: 'speech-server', outcome: 'cancelled' }])
  expect(attempts[0]).not.toHaveProperty('failure')
  // A cancelled stream sends nothing more.
  await expect(stream.finalize()).rejects.toMatchObject({ kind: 'network' })
  expect(fake.requests).toHaveLength(1)
})

test('T-U-001 an address that is not http(s) fails to open, naming the endpoint', async () => {
  await expect(open('ftp://speech.example', '')).rejects.toMatchObject({ kind: 'network', serviceLabel: 'Speech box' })
})

test('T-U-004 no captured audio fails the entry before anything is sent, so the chain goes on', async () => {
  fake = await startVoiceFake()
  const attempts: SpeechDiagnostic[] = []
  const stream = await openSpeechServer({ key: '', baseUrl: `${fake.endpoint}/v1`, model: 'speech-model-small', serviceLabel: 'Speech box',
    pcm: () => [new Uint8Array(0)], diagnostic: attempt => { attempts.push(attempt) } })
  await expect(stream.finalize()).rejects.toMatchObject({ kind: 'service', serviceLabel: 'Speech box' })
  expect(fake.requests).toHaveLength(0)
  expect(attempts).toMatchObject([{ service: 'speech-server', outcome: 'failed', failure: 'service' }])
})
