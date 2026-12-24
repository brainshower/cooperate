import { afterEach, expect, vi, test } from 'vitest'
import { cleanSpeechDiagnostic, readSpeechDiagnostics, speechNetworkCode, subscribeSpeechDiagnostics, trackSpeechRequest } from './diagnostics'
import { openGroq } from './groq'
afterEach(() => { vi.unstubAllGlobals() })
test('collects bounded, sanitized request history without error messages or credentials', () => {
  const changed = vi.fn()
  const off = subscribeSpeechDiagnostics(changed)
  for (let index = 0; index < 25; index++) {
    const request = trackSpeechRequest('deepgram', 'stream', { key: 'secret', mimeType: 'audio/webm' })
    Object.assign(request.details, { httpStatus: 403, requestId: 'secret', networkCode: 'secret', body: 'secret', headers: { Authorization: 'secret' } })
    request.finish('failed', 'auth')
    request.finish('success')
  }
  off()
  const history = readSpeechDiagnostics()
  expect(history).toHaveLength(20)
  expect(changed).toHaveBeenCalledTimes(25)
  expect(history[0]).toMatchObject({ service: 'deepgram', stage: 'stream', outcome: 'failed', failure: 'auth', httpStatus: 403 })
  expect(JSON.stringify(history)).not.toMatch(/secret|Authorization|headers|body/)
  history[0].httpStatus = 500
  expect(readSpeechDiagnostics()[0].httpStatus).toBe(403)
})
test('allows known network codes from errors or fetch causes, never arbitrary text', () => {
  expect(speechNetworkCode({ cause: { code: 'ENOTFOUND', message: 'secret' } })).toBe('ENOTFOUND')
  expect(speechNetworkCode({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' })).toBe('ERR_TLS_CERT_ALTNAME_INVALID')
  expect(speechNetworkCode({ code: 'secret' })).toBeUndefined()
})
test('a credential formatted like a request ID is still omitted', () => {
  const key = '12345678-1234-1234-1234-123456789012'
  const request = trackSpeechRequest('deepgram', 'stream', { key, mimeType: 'audio/webm' })
  request.details.requestId = key
  request.finish('failed', 'auth')
  expect(readSpeechDiagnostics()[0].requestId).toBeUndefined()
})
test('rejects malformed diagnostic rows from the renderer', () => {
  expect(cleanSpeechDiagnostic({ id: 'secret' } as never)).toBeNull()
  expect(cleanSpeechDiagnostic({ ...readSpeechDiagnostics()[0], outcome: 'secret' } as never)).toBeNull()
})
test('Groq reports DNS details without copying the underlying error', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('secret'), { cause: { code: 'ENOTFOUND' } }) }))
  const diagnostic = vi.fn()
  const stream = await openGroq({ key: 'secret', mimeType: 'audio/webm', diagnostic })
  stream.push(new Uint8Array([1]))
  await expect(stream.finalize()).rejects.toMatchObject({ kind: 'network' })
  expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ service: 'groq', networkCode: 'ENOTFOUND', failure: 'network' }))
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('secret')
  stream.dispose()
})
test('invalid transcription JSON is a service error, not a connection error', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid JSON')))
  const stream = await openGroq({ key: 'secret', mimeType: 'audio/webm' })
  await expect(stream.finalize()).rejects.toMatchObject({ kind: 'service' })
  stream.dispose()
})
test('T-U-003 an endpoint attempt keeps its name and model, a keyless request keeps its request id, and bad names are dropped', () => {
  const request = trackSpeechRequest('speech-server', 'transcription', { key: '', mimeType: 'audio/wav', serviceLabel: 'Speech box', model: 'speech-model-small' })
  request.details.requestId = 'req_abcdefgh12'
  request.finish('failed', 'network')
  expect(readSpeechDiagnostics()[0]).toMatchObject({ service: 'speech-server', serviceLabel: 'Speech box', model: 'speech-model-small', requestId: 'req_abcdefgh12' })
  const base = { id: '00000000-0000-0000-0000-000000000000', at: new Date(0).toISOString(), service: 'speech-server' as const,
    stage: 'transcription' as const, durationMs: 1, outcome: 'failed' as const }
  expect(cleanSpeechDiagnostic({ ...base, serviceLabel: 'line\nbreak', model: 'x'.repeat(300) })).toStrictEqual(base)
  expect(cleanSpeechDiagnostic({ ...base, service: 'whisper-cloud' as never })).toBeNull()
})
