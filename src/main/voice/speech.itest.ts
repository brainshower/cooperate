import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { openDeepgram } from './deepgram'
import { openGroq } from './groq'
import { afterAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import { LiveBudget } from './__live__/liveBudget'
// One ledger for this gate command: the adapters count into it (REQ-009 c3).
process.env.CATE_LIVE_VOICE_LEDGER ??= path.join(mkdtempSync(path.join(os.tmpdir(), 'voice-live-')), 'ledger.jsonl')
const budget = new LiveBudget([process.env.DEEPGRAM_API_KEY ?? '', process.env.GROQ_API_KEY ?? '', process.env.GOOGLE_API_KEY ?? ''], process.env.CATE_LIVE_VOICE_LEDGER)
afterAll(() => {
  if (process.env.CATE_LIVE_VOICE !== '1') return
  console.log(budget.redact(JSON.stringify({ requestsMade: budget.made().map(request => `${request.kind}:${request.what}`) })))
  budget.assertWithin()
})
for (const service of ['deepgram', 'groq'] as const) {
  it.skipIf(process.env.CATE_LIVE_VOICE !== '1')(`T-A-00${service === 'deepgram' ? 1 : 2} live ${service} transcribes a known phrase`, async () => {
    const key = process.env[service === 'deepgram' ? 'DEEPGRAM_API_KEY' : 'GROQ_API_KEY']
    if (!key) throw new Error(`Missing ${service} environment credential`)
    const audio = readFileSync(path.resolve('e2e/fixtures/voice/testing.wav'))
    // afconvert WAV has additional chunks; locate data rather than assuming a 44-byte header.
    let audioBytes = 0
    for (let at = 12; at + 8 <= audio.length;) {
      const length = audio.readUInt32LE(at + 4)
      if (audio.toString('ascii', at, at + 4) === 'data') audioBytes = length
      at += 8 + length + (length % 2)
    }
    if (!audioBytes) throw new Error('Missing WAV audio data')
    budget.speech(service, audioBytes / 32)
    const stream = await (service === 'deepgram' ? openDeepgram : openGroq)({ key, mimeType: 'audio/wav' })
    try {
      stream.push(audio)
      const result = await stream.finalize()
      console.log(budget.redact(JSON.stringify({ service, audioMs: audioBytes / 32,
        firstWordMs: result.firstWordMs, finalizeMs: result.finalizeMs, transcript: result.transcript })))
      // Recognizers may format a spoken number as a digit. Compare the spoken
      // words while preserving the provider's original transcript in evidence/UI.
      const transcript = result.transcript.toLowerCase().replace(/\b3\b/g, 'three')
      for (const word of ['testing', 'three', 'voice']) expect(transcript).toContain(word)
    } catch (error) {
      throw new Error(budget.redact(error instanceof Error ? error.message : JSON.stringify(error)))
    } finally { stream.dispose() }
  })
}
