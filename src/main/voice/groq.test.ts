// Test Plan: voice-interface §4.1.2
import { afterEach, expect, test } from 'vitest'
import { startVoiceFake } from '../../../e2e/fixtures/voiceFakes'
let fake: Awaited<ReturnType<typeof startVoiceFake>>
afterEach(async () => { await fake?.close() })
test('T-U-010 buffers chunks and sends exactly one multipart request on finalize', async () => {
  fake = await startVoiceFake({ transcript: ' hello ' })
  const { openGroq } = await import('./groq')
  const stream = await openGroq({ key: 'test-key', mimeType: 'audio/webm', endpoint: fake.endpoint })
  stream.push(new Uint8Array([1, 2])); stream.push(new Uint8Array([3]))
  expect(fake.requests).toHaveLength(0)
  expect((await stream.finalize()).transcript).toBe('hello')
  expect(fake.requests).toHaveLength(1)
  expect(fake.requests[0].path).toBe('/openai/v1/audio/transcriptions')
  const body = fake.requests[0].body.toString()
  expect(body).toContain('whisper-large-v3-turbo')
  expect(body).toContain('name="response_format"\r\n\r\njson')
  expect(body).toContain('filename="recording.webm"')
  stream.dispose()
})
