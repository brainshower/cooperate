// @vitest-environment jsdom
// Voice Models Test Plan T-I-017 (the window's side): this window keeps the words of its own
// recordings only, in order — a late, older number is dropped — and forgets them when it's over.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { forgetLiveWords, liveWordsAsked, liveWordsOn, useLiveWords, watchLiveWords } from './liveWords'
import type { SpeechWords } from '../../shared/voice'

let deliver: ((words: SpeechWords) => void) | undefined
const off = vi.fn()
beforeEach(() => {
  deliver = undefined; off.mockClear()
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { onVoiceWords: (fn: (words: SpeechWords) => void) => { deliver = fn; return off } } })
  useLiveWords.setState({ bySession: {} })
})
afterEach(() => { forgetLiveWords('mine'); forgetLiveWords('other') })

const words = (sessionId: string, seq: number, unsettled: string): SpeechWords => ({ sessionId, seq, settled: '', unsettled })

test('T-I-017 keeps the latest words of a watched recording; an older number arriving late is dropped', () => {
  watchLiveWords('mine')
  deliver!(words('mine', 2, 'second'))
  deliver!(words('mine', 1, 'first, late'))
  expect(useLiveWords.getState().bySession.mine).toStrictEqual(words('mine', 2, 'second'))
  deliver!(words('mine', 3, 'third'))
  expect(useLiveWords.getState().bySession.mine.unsettled).toBe('third')
})

test('T-I-017 ignores words for a recording it doesn\'t watch, and stops listening when none is left', () => {
  watchLiveWords('mine')
  deliver!(words('other', 1, 'not mine'))
  expect(useLiveWords.getState().bySession).toStrictEqual({})
  forgetLiveWords('mine')
  expect(off).toHaveBeenCalledExactlyOnceWith()
  expect(useLiveWords.getState().bySession).toStrictEqual({})
})

test('T-U-018 the setting shows words only while the Primary can', () => {
  expect(liveWordsOn({ ...DEFAULT_SETTINGS, voiceLiveWords: true })).toBe(true)
  expect(liveWordsOn({ ...DEFAULT_SETTINGS, voiceLiveWords: false })).toBe(false)
  expect(liveWordsOn({ ...DEFAULT_SETTINGS, voiceLiveWords: true, voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }] })).toBe(false)
})

test('T-U-026 a recording asks for words while any entry of its chain can show them; main sends them only from the one transcribing', () => {
  const groqFirst = { ...DEFAULT_SETTINGS, voiceLiveWords: true, voiceSpeechChain: [{ service: 'groq' as const }, { service: 'deepgram' as const }] }
  expect(liveWordsAsked(groqFirst)).toBe(true)
  expect(liveWordsAsked({ ...groqFirst, voiceLiveWords: false })).toBe(false)
  expect(liveWordsAsked({ ...groqFirst, voiceSpeechChain: [{ service: 'groq' }] })).toBe(false)
})
