import { PCM_SAMPLE_RATE, wavFromPcm } from '../../shared/pcmAudio'
import type { SpeechWordsUpdate } from '../../shared/voice'

/** Words as you speak from the person's own speech server, using only the standard request
 *  (Voice Models Plan §3, *While talking*): the PCM already captured is cut at short pauses, each
 *  phrase is sent as its own 16 kHz mono WAV, and the answers are shown in recording order. When
 *  the person stops, the whole recording is sent once and its text replaces the phrases. */

/** The level is measured over windows of this length. */
export const PHRASE_WINDOW_MS = 30
/** A window below this RMS level (full scale 1) is a pause. */
export const PHRASE_SILENCE_LEVEL = 0.015
/** A pause this long ends a phrase. */
export const PHRASE_PAUSE_MS = 450
/** A phrase with less speech than this isn't sent at a pause: it waits for more. */
export const PHRASE_MIN_SPEECH_MS = 400
/** A phrase this long is sent even without a pause. */
export const PHRASE_MAX_MS = 12_000
/** Quiet kept before the first word of a phrase, so its start isn't clipped. */
const LEAD_IN_MS = 300

export interface PhraseCutterOptions {
  silenceLevel?: number; pauseMs?: number; minSpeechMs?: number; maxMs?: number; sampleRate?: number
}

/** Cuts 16 kHz mono 16-bit PCM (little-endian bytes, in frames of any length) into phrases at
 *  pauses. `push` returns the phrases finished by that frame, each as PCM bytes. */
export class PhraseCutter {
  private readonly windowBytes: number
  private readonly windowMs: number
  private readonly silence: number
  private readonly pauseMs: number
  private readonly minSpeechMs: number
  private readonly maxMs: number
  private readonly leadWindows: number
  /** Bytes not yet making up a whole window. */
  private pending = new Uint8Array(0)
  /** The phrase so far, a window at a time. */
  private windows: Uint8Array[] = []
  private speechMs = 0
  private quietMs = 0
  constructor(options: PhraseCutterOptions = {}) {
    const rate = options.sampleRate ?? PCM_SAMPLE_RATE
    const samples = Math.round(rate * PHRASE_WINDOW_MS / 1000)
    this.windowBytes = samples * 2
    this.windowMs = samples * 1000 / rate
    this.silence = options.silenceLevel ?? PHRASE_SILENCE_LEVEL
    this.pauseMs = options.pauseMs ?? PHRASE_PAUSE_MS
    this.minSpeechMs = options.minSpeechMs ?? PHRASE_MIN_SPEECH_MS
    this.maxMs = options.maxMs ?? PHRASE_MAX_MS
    this.leadWindows = Math.ceil(LEAD_IN_MS / this.windowMs)
  }
  push(frame: Uint8Array): Uint8Array[] {
    const data = new Uint8Array(this.pending.length + frame.length)
    data.set(this.pending); data.set(frame, this.pending.length)
    const phrases: Uint8Array[] = []
    let offset = 0
    for (; offset + this.windowBytes <= data.length; offset += this.windowBytes) {
      const phrase = this.window(data.slice(offset, offset + this.windowBytes))
      if (phrase) phrases.push(phrase)
    }
    this.pending = data.slice(offset)
    return phrases
  }
  private window(bytes: Uint8Array): Uint8Array | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let sum = 0
    for (let i = 0; i < bytes.length; i += 2) { const sample = view.getInt16(i, true) / 0x8000; sum += sample * sample }
    const voiced = Math.sqrt(sum / (bytes.length / 2)) >= this.silence
    this.windows.push(bytes)
    if (voiced) { this.speechMs += this.windowMs; this.quietMs = 0 } else this.quietMs += this.windowMs
    // Before the first word: keep only a short lead-in of quiet.
    if (!this.speechMs) { if (this.windows.length > this.leadWindows) this.windows.shift(); return null }
    const length = this.windows.length * this.windowMs
    const paused = this.quietMs >= this.pauseMs && this.speechMs >= this.minSpeechMs
    return paused || length >= this.maxMs ? this.cut() : null
  }
  private cut(): Uint8Array {
    const phrase = new Uint8Array(this.windows.reduce((sum, window) => sum + window.length, 0))
    let offset = 0
    for (const window of this.windows) { phrase.set(window, offset); offset += window.length }
    this.windows = []; this.speechMs = 0; this.quietMs = 0
    return phrase
  }
}

/** Phrase answers, kept in recording order whatever order they arrive in. A phrase still waiting
 *  or one that failed shows nothing (a gap the final text fills). The newest phrase shown is the
 *  unsettled tail: the final pass may still change it most. */
export class PhraseTexts {
  private texts: (string | null | undefined)[] = []
  /** A new phrase, waiting for its answer; returns its place. */
  add(): number { return this.texts.push(undefined) - 1 }
  answer(index: number, text: string): void { if (index < this.texts.length) this.texts[index] = text.trim() }
  fail(index: number): void { if (index < this.texts.length) this.texts[index] = null }
  words(): SpeechWordsUpdate {
    const shown = this.texts.filter((text): text is string => !!text)
    return { settled: shown.slice(0, -1).join(' '), unsettled: shown.at(-1) ?? '' }
  }
}

export interface PhraseRequests {
  push(frame: Uint8Array): void
  /** No more phrases: those still waiting are dropped, and no more words are reported. */
  stop(): void
}

/** Sends each phrase as it is cut, with `transcribe` (the same request, key and wait as the whole
 *  recording), and reports the words after each answer. A failed phrase is a gap, never a failure
 *  of the recording: the final pass still gives the text. */
export function startPhraseRequests(transcribe: (wav: Uint8Array, signal: AbortSignal) => Promise<string>,
  report: (words: SpeechWordsUpdate) => void, cutter = new PhraseCutter()): PhraseRequests {
  const texts = new PhraseTexts()
  const waiting = new Set<AbortController>()
  let stopped = false
  const send = (phrase: Uint8Array) => {
    const index = texts.add()
    const controller = new AbortController()
    waiting.add(controller)
    void transcribe(wavFromPcm([phrase]), controller.signal).then(
      text => { texts.answer(index, text) },
      () => { texts.fail(index) },
    ).finally(() => {
      waiting.delete(controller)
      if (!stopped) report(texts.words())
    })
  }
  return {
    push(frame) { if (!stopped) for (const phrase of cutter.push(frame)) send(phrase) },
    stop() {
      stopped = true
      // Aborted, so the final request isn't queued behind them on a server that answers one at a time.
      for (const controller of waiting) controller.abort()
      waiting.clear()
    },
  }
}
