// Voice Models Test Plan T-U-021 (what a check's answer means) and T-I-018 (the check request
// against a neutral fake server): a speech model name typed for a server that lists no models
// (Build Spec C-07, "Typed speech model name").
import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { startSpeechServerFake } from '../../../e2e/fixtures/voiceFakes'
import { checkSpeechModel, speechModelCheckResult } from './speechModelCheck'

describe('T-U-021 what the server answered to a check', () => {
  it.each([
    ['2xx with text', 200, '{"text":"hello"}', { result: 'ready' }],
    ['2xx with empty text (silence)', 200, '{"text":""}', { result: 'ready' }],
    ['201 with text', 201, '{"text":" "}', { result: 'ready' }],
    ['2xx without a text field', 200, '{"words":[]}', { result: 'error', status: 200 }],
    ['2xx that is not JSON', 200, 'ok', { result: 'error', status: 200 }],
    ['401', 401, '{"error":"invalid key"}', { result: 'rejected' }],
    ['403', 403, '', { result: 'rejected' }],
    ['404', 404, '{"error":"not found"}', { result: 'no-model' }],
    ['400 naming the model', 400, '{"error":{"message":"Model Speech-Model-X is not loaded"}}', { result: 'no-model' }],
    ['400 saying a model was not found', 400, '{"detail":"model not found"}', { result: 'no-model' }],
    ['400 about something else', 400, '{"error":"file is not valid audio"}', { result: 'error', status: 400 }],
    ['429', 429, '', { result: 'error', status: 429 }],
    ['500', 500, 'boom', { result: 'error', status: 500 }],
  ] as const)('T-U-021 %s', (_case, status, body, expected) => {
    expect(speechModelCheckResult(status, body, 'speech-model-x')).toStrictEqual(expected)
  })
})

describe('T-I-018 the check request', () => {
  let server: Awaited<ReturnType<typeof startSpeechServerFake>> | undefined
  let hang: http.Server | undefined
  afterEach(async () => {
    await server?.close(); server = undefined
    hang?.closeAllConnections(); await new Promise<void>(resolve => hang ? hang.close(() => resolve()) : resolve()); hang = undefined
  })

  it('T-I-018 sends a short silent 16 kHz mono WAV with the typed name and the key; a known name is ready', async () => {
    server = await startSpeechServerFake({ key: 'speech-box-key', transcribes: ['speech-model-small'], transcript: '' })
    await expect(checkSpeechModel(server.address, 'speech-model-small', 'speech-box-key')).resolves.toStrictEqual({ result: 'ready' })
    expect(server.requests).toStrictEqual([expect.objectContaining({ method: 'POST', path: '/v1/audio/transcriptions', format: 'wav',
      model: 'speech-model-small', authorization: 'Bearer speech-box-key', sampleRate: 16_000, channels: 1 })])
  })

  it('T-I-018 an unknown name (404, or 400 naming it), a refused key, and a keyless server sending no header', async () => {
    server = await startSpeechServerFake({ key: 'speech-box-key', transcribes: ['speech-model-small'] })
    await expect(checkSpeechModel(server.address, 'speech-model-wrong', 'speech-box-key')).resolves.toStrictEqual({ result: 'no-model' })
    await expect(checkSpeechModel(server.address, 'speech-model-small', 'not-the-key')).resolves.toStrictEqual({ result: 'rejected' })
    await expect(checkSpeechModel(server.address, 'speech-model-small', null)).resolves.toStrictEqual({ result: 'rejected' })
    expect(server.requests.at(-1)?.authorization).toBeUndefined()
    await server.close()
    server = await startSpeechServerFake({ transcribes: ['speech-model-small'], unknownModelStatus: 400 })
    await expect(checkSpeechModel(`${server.address}/`, 'speech-model-wrong', null)).resolves.toStrictEqual({ result: 'no-model' })
    await expect(checkSpeechModel(server.address, 'speech-model-small', null)).resolves.toStrictEqual({ result: 'ready' })
    expect(server.requests.every(request => request.authorization === undefined)).toBe(true)
  })

  it('T-I-018 another error answers with its status; nothing listening, or no answer in time, is unreachable', async () => {
    server = await startSpeechServerFake({ status: 500 })
    await expect(checkSpeechModel(server.address, 'speech-model-small', null)).resolves.toStrictEqual({ result: 'error', status: 500 })
    const address = server.address
    await server.close()
    await expect(checkSpeechModel(address, 'speech-model-small', null)).resolves.toStrictEqual({ result: 'unreachable' })
    await expect(checkSpeechModel('not an address', 'speech-model-small', null)).resolves.toStrictEqual({ result: 'unreachable' })
    // A server that takes the request and never answers: the check gives up at its timeout.
    hang = http.createServer(() => {})
    await new Promise<void>(resolve => hang!.listen(0, '127.0.0.1', resolve))
    const started = Date.now()
    await expect(checkSpeechModel(`http://127.0.0.1:${(hang.address() as { port: number }).port}/v1`, 'speech-model-small', null, 200)).resolves
      .toStrictEqual({ result: 'unreachable' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})
