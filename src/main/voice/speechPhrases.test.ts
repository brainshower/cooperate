// Voice Models Test Plan T-U-015, T-U-016: words as you speak from the person's own speech server,
// phrase by phrase — cutting the captured PCM at pauses, and showing the answers in recording order.
import { describe, expect, it } from 'vitest'
import { pcmBytes } from '../../shared/pcmAudio'
import { PHRASE_MAX_MS, PhraseCutter, PhraseTexts, startPhraseRequests } from './speechPhrases'
import type { SpeechWordsUpdate } from '../../shared/voice'

const RATE = 16_000
/** `ms` of a tone loud enough to count as speech, or of quiet. */
const speech = (ms: number) => Int16Array.from({ length: RATE * ms / 1000 }, (_, i) => Math.round(Math.sin(i / 5) * 8000))
const quiet = (ms: number) => new Int16Array(RATE * ms / 1000)
function audio(...parts: Int16Array[]): Uint8Array {
  const samples = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) { samples.set(part, offset); offset += part.length }
  return pcmBytes(samples)
}
/** Pushes the audio in frames of `size` bytes, as the window sends it. */
function cut(cutter: PhraseCutter, bytes: Uint8Array, size = 8192): Uint8Array[] {
  const phrases: Uint8Array[] = []
  for (let offset = 0; offset < bytes.length; offset += size) phrases.push(...cutter.push(bytes.slice(offset, offset + size)))
  return phrases
}
const ms = (phrase: Uint8Array) => phrase.length / 2 / RATE * 1000

describe('T-U-015 pause detection', () => {
  it('cuts at each pause, keeping a short lead-in of quiet and dropping the long quiet before speech', () => {
    const phrases = cut(new PhraseCutter(), audio(quiet(2000), speech(900), quiet(600), speech(1200), quiet(600)))
    expect(phrases).toHaveLength(2)
    // Lead-in (up to 300 ms) + speech + the pause that ended it (450 ms).
    expect(ms(phrases[0])).toBeGreaterThanOrEqual(900 + 450)
    expect(ms(phrases[0])).toBeLessThanOrEqual(300 + 900 + 480)
    expect(ms(phrases[1])).toBeGreaterThanOrEqual(1200)
  })

  it('a pause after too little speech doesn\'t cut: the blip waits and joins the next phrase', () => {
    const phrases = cut(new PhraseCutter(), audio(speech(150), quiet(600), speech(800), quiet(600)))
    expect(phrases).toHaveLength(1)
    expect(ms(phrases[0])).toBeGreaterThanOrEqual(150 + 600 + 800)
  })

  it('a short pause inside speech doesn\'t cut', () => {
    expect(cut(new PhraseCutter(), audio(speech(700), quiet(200), speech(700), quiet(600)))).toHaveLength(1)
  })

  it('speech with no pause is cut at the maximum length', () => {
    const phrases = cut(new PhraseCutter(), audio(speech(PHRASE_MAX_MS * 2 + 500)))
    expect(phrases).toHaveLength(2)
    for (const phrase of phrases) expect(Math.round(ms(phrase))).toBe(PHRASE_MAX_MS)
  })

  it('quiet alone, and speech not yet followed by a pause, make no phrase', () => {
    expect(cut(new PhraseCutter(), audio(quiet(5000)))).toStrictEqual([])
    expect(cut(new PhraseCutter(), audio(speech(2000)))).toStrictEqual([])
  })

  it('frames of any length, odd ones included, give the same phrases as whole frames', () => {
    const bytes = audio(speech(900), quiet(600), speech(900), quiet(600))
    const whole = cut(new PhraseCutter(), bytes, bytes.length)
    expect(cut(new PhraseCutter(), bytes, 333)).toStrictEqual(whole)
    expect(whole).toHaveLength(2)
  })

  it('each phrase is whole samples, ready to be sent as WAV', () => {
    for (const phrase of cut(new PhraseCutter(), audio(speech(900), quiet(600)), 1001)) expect(phrase.length % 2).toBe(0)
  })
})

describe('T-U-016 phrase answers in recording order', () => {
  it('answers that arrive out of order are shown in recording order; the newest shown is the tail', () => {
    const texts = new PhraseTexts()
    const [one, two, three] = [texts.add(), texts.add(), texts.add()]
    texts.answer(three, 'third')
    expect(texts.words()).toStrictEqual({ settled: '', unsettled: 'third' })
    texts.answer(one, ' first ')
    expect(texts.words()).toStrictEqual({ settled: 'first', unsettled: 'third' })
    texts.answer(two, 'second')
    expect(texts.words()).toStrictEqual({ settled: 'first second', unsettled: 'third' })
  })

  it('a failed phrase leaves a gap', () => {
    const texts = new PhraseTexts()
    const [one, two, three] = [texts.add(), texts.add(), texts.add()]
    texts.answer(one, 'first'); texts.fail(two); texts.answer(three, 'third')
    expect(texts.words()).toStrictEqual({ settled: 'first', unsettled: 'third' })
  })

  it('requests run as phrases are cut; answers are reported in order, a failure only as a gap', async () => {
    const answers: { resolve: (text: string) => void; reject: (error: Error) => void }[] = []
    const reported: SpeechWordsUpdate[] = []
    const requests = startPhraseRequests(() => new Promise<string>((resolve, reject) => answers.push({ resolve, reject })),
      words => reported.push(words))
    requests.push(audio(speech(900), quiet(600), speech(900), quiet(600), speech(900), quiet(600)))
    expect(answers).toHaveLength(3)
    answers[2].resolve('third')
    answers[1].reject(new Error('phrase failed'))
    answers[0].resolve('first')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reported.at(-1)).toStrictEqual({ settled: 'first', unsettled: 'third' })
  })

  it('stop aborts the phrases still waiting and reports nothing after', async () => {
    const signals: AbortSignal[] = []
    const reported: SpeechWordsUpdate[] = []
    let answer!: (text: string) => void
    const requests = startPhraseRequests((_wav, signal) => { signals.push(signal); return new Promise<string>(resolve => { answer = resolve }) },
      words => reported.push(words))
    requests.push(audio(speech(900), quiet(600)))
    requests.stop()
    expect(signals[0].aborted).toBe(true)
    answer('late words')
    requests.push(audio(speech(900), quiet(600)))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(signals).toHaveLength(1)
    expect(reported).toStrictEqual([])
  })
})
