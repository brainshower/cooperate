import { afterEach, expect, it, vi } from 'vitest'
import { startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
import { SpeechSessions } from './speechSession'
import { speechRecoveryNotice, type SpeechChainEntry } from '../../shared/voice'
let fake: Awaited<ReturnType<typeof startVoiceFake>>
let sessions: SpeechSessions
afterEach(async () => { sessions?.dispose(); vi.useRealTimers(); await fake?.close() })
const other = (service: 'deepgram' | 'groq'): 'deepgram' | 'groq' => service === 'deepgram' ? 'groq' : 'deepgram'
/** A chain of `service` and, with a fallback, the other hosted service as Fallback 1. */
async function start(service: 'deepgram' | 'groq', withFallback = true, mode: 'dictate' | 'test' = 'dictate', missingSecondary = false) {
  sessions = new SpeechSessions({ key: async id => missingSecondary && id !== service ? null : `${id}-secret`, endpoint: fake.endpoint })
  const chain: SpeechChainEntry[] = withFallback && mode !== 'test' ? [{ service }, { service: other(service) }] : [{ service }]
  expect(await sessions.start(1, { sessionId: 'one', chain, mode })).toBeNull()
  sessions.push(1, 'one', new Uint8Array([1, 2]))
  sessions.push(1, 'one', new Uint8Array([3, 4]))
}
it.each([401, 403, 429, 500])('Deepgram HTTP %i falls back to Groq, reusing every audio chunk', async status => {
  fake = await startVoiceFake({ deepgramStatus: status })
  await start('deepgram')
  const result = await sessions.finalize(1, 'one')
  expect(result).toMatchObject({ service: 'groq', transcript: 'testing three voice', attempts: [
    { service: 'deepgram', outcome: 'failed', httpStatus: status }, { service: 'groq', outcome: 'success' },
  ] })
  expect('transcript' in result && speechRecoveryNotice(result)).toBe('Used Groq after Deepgram failed')
  expect(fake.requests).toHaveLength(1)
  const body = fake.requests[0].body
  expect(body.includes(Buffer.from([1, 2, 3, 4]))).toBe(true)
  expect(JSON.stringify(result)).not.toContain('secret')
})
it.each([401, 403, 429, 500])('Groq HTTP %i falls back to Deepgram\'s pre-recorded request without changing the primary', async status => {
  fake = await startVoiceFake({ groqStatus: status })
  await start('groq')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ service: 'deepgram', attempts: [
    { service: 'groq', outcome: 'failed', httpStatus: status }, { service: 'deepgram', stage: 'prerecorded', outcome: 'success' },
  ] })
  // The finished recording goes in one request; no live stream is opened for a replay.
  expect(fake.messages).toStrictEqual([])
  expect(fake.requests.map(request => request.path.split('?')[0])).toStrictEqual(['/openai/v1/audio/transcriptions', '/v1/listen'])
  expect(fake.requests[1].body).toStrictEqual(Buffer.from([1, 2, 3, 4]))
  fake.script.groqStatus = undefined
  expect(await sessions.retry(1, 'one')).toMatchObject({ service: 'groq', attempts: [{ service: 'groq', outcome: 'success' }] })
})
it('an initial WebSocket connection drop still recovers via Groq', async () => {
  fake = await startVoiceFake({ handshakeDrop: true })
  await start('deepgram')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ service: 'groq' })
  expect(fake.requests).toHaveLength(1)
})
it('tries Deepgram prerecorded recovery before the secondary, once each', async () => {
  fake = await startVoiceFake({ drop: true, deepgramRecoveryStatus: 500 })
  await start('deepgram')
  await vi.waitFor(() => expect(fake.closes).toBe(1))
  const first = sessions.finalize(1, 'one'), second = sessions.finalize(1, 'one')
  expect(first).toBe(second)
  expect(await first).toMatchObject({ service: 'groq', attempts: [
    { service: 'deepgram', stage: 'stream', outcome: 'failed' },
    { service: 'deepgram', stage: 'prerecorded', outcome: 'failed', failure: 'service' },
    { service: 'groq', outcome: 'success' },
  ] })
  expect(fake.requests).toHaveLength(3)
  expect(fake.requests[1].body).toStrictEqual(Buffer.from([1, 2, 3, 4]))
})
it.each(['no fallback', 'missing-key', 'provider-test'] as const)('%s prevents fallback', async variant => {
  fake = await startVoiceFake({ deepgramStatus: 401 })
  await start('deepgram', variant !== 'no fallback', variant === 'provider-test' ? 'test' : 'dictate', variant === 'missing-key')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ kind: 'auth', service: 'deepgram' })
  expect(fake.requests).toHaveLength(0)
})
it('empty successful transcripts do not trigger fallback', async () => {
  fake = await startVoiceFake({ transcript: '' })
  await start('groq')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ transcript: '', service: 'groq' })
  expect(fake.requests).toHaveLength(1)
})
it('both failures are reported, with audio available for manual Retry', async () => {
  fake = await startVoiceFake({ deepgramStatus: 401, groqStatus: 429 })
  await start('deepgram')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ kind: 'rate-limit', service: 'groq',
    reason: 'Deepgram rejected the API key; Groq is limiting requests right now', attempts: [
      { service: 'deepgram', outcome: 'failed' }, { service: 'groq', outcome: 'failed' },
    ] })
  expect(fake.requests).toHaveLength(1)
  fake.script.deepgramStatus = undefined
  expect(await sessions.retry(1, 'one')).toMatchObject({ service: 'deepgram', transcript: 'testing three voice' })
})
it('closing the owner during a pending primary stops fallback', async () => {
  fake = await startVoiceFake({ timeout: true })
  await start('deepgram')
  const pending = sessions.finalize(1, 'one')
  sessions.closeOwner(1)
  expect(await pending).toHaveProperty('kind')
  expect(fake.requests.every(request => request.path.startsWith('/v1/listen'))).toBe(true)
})
it('cancelling while secondary credentials are pending sends no secondary request', async () => {
  fake = await startVoiceFake({ groqStatus: 500 })
  let entered!: () => void
  const entering = new Promise<void>(resolve => { entered = resolve })
  let resume!: (key: string) => void
  const delayed = new Promise<string>(resolve => { resume = resolve })
  sessions = new SpeechSessions({ endpoint: fake.endpoint, key: async service => {
    // A fallback's key is looked up only when the chain reaches it.
    if (service === 'deepgram') { entered(); return delayed }
    return 'key'
  } })
  await sessions.start(1, { sessionId: 'one', chain: [{ service: 'groq' }, { service: 'deepgram' }], mode: 'dictate' })
  sessions.push(1, 'one', new Uint8Array([1]))
  const pending = sessions.finalize(1, 'one')
  await entering
  await sessions.cancel(1, 'one')
  expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('pending'), 30))])).toHaveProperty('kind')
  resume('key')
  await new Promise(resolve => setImmediate(resolve))
  expect(fake.requests).toHaveLength(1)
})
it.each(['deepgram', 'groq'] as const)('%s timeout gives the secondary a fresh finalization deadline', async service => {
  fake = await startVoiceFake({ timeout: true })
  await start(service)
  if (service === 'deepgram') await vi.waitFor(() => expect(fake.messages).toHaveLength(2))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = sessions.finalize(1, 'one')
  while (!fake.requests.length) await new Promise(resolve => setImmediate(resolve))
  // The original request stays unanswered; new requests can now succeed.
  fake.script.timeout = false
  await vi.advanceTimersByTimeAsync(10_000)
  const result = await pending
  expect(result).toMatchObject({ service: service === 'deepgram' ? 'groq' : 'deepgram', attempts: [
    { service, outcome: 'failed', failure: 'timeout' }, { outcome: 'success' },
  ] })
})
it('a Primary without its key is skipped: the fallback records live, and nothing else is tried', async () => {
  fake = await startVoiceFake()
  sessions = new SpeechSessions({ endpoint: fake.endpoint, key: async service => service === 'groq' ? 'key' : null })
  expect(await sessions.start(1, { sessionId: 'one', chain: [{ service: 'deepgram' }, { service: 'groq' }], mode: 'dictate' })).toBeNull()
  sessions.push(1, 'one', new Uint8Array([1]))
  expect(await sessions.finalize(1, 'one')).toMatchObject({ service: 'groq', attempts: [{ service: 'groq', outcome: 'success' }] })
  expect(fake.requests.map(request => request.path)).toStrictEqual(['/openai/v1/audio/transcriptions'])
})
it('a chain where nothing can be used is a setup failure that sends nothing', async () => {
  fake = await startVoiceFake()
  sessions = new SpeechSessions({ endpoint: fake.endpoint, key: async () => null })
  expect(await sessions.start(1, { sessionId: 'one', chain: [{ service: 'deepgram' }, { service: 'groq' }], mode: 'dictate' }))
    .toMatchObject({ kind: 'not-set-up', service: 'deepgram' })
  expect(fake.requests).toHaveLength(0)
})
it('cancelling while the secondary is transcribing aborts the request and settles immediately', async () => {
  fake = await startVoiceFake({ deepgramStatus: 401, timeout: true })
  await start('deepgram')
  const pending = sessions.finalize(1, 'one')
  await vi.waitFor(() => expect(fake.requests).toHaveLength(1))
  await sessions.cancel(1, 'one')
  expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('pending'), 30))])).toHaveProperty('kind')
  expect(fake.requests).toHaveLength(1)
})
it('a Groq connection failure falls back to Deepgram', async () => {
  fake = await startVoiceFake({ transcriptionNetworkError: true })
  await start('groq')
  expect(await sessions.finalize(1, 'one')).toMatchObject({ service: 'deepgram', attempts: [
    { service: 'groq', failure: 'network' }, { service: 'deepgram', outcome: 'success' },
  ] })
  expect(fake.requests).toHaveLength(2)
})
