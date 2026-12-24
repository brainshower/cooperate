import { create } from 'zustand'
import type { AppSettings } from '../../shared/types'
import { speechEntryShowsWords, type SpeechWords } from '../../shared/voice'

/** Words as you speak, as this window has them: the latest words of each of its recordings that
 *  asked for them (Build Spec C-09, C-10, C-12). Main sends them to the recording's own window
 *  only, numbered; an older number arriving late is dropped. The final text replaces them. */
interface LiveWordsState { bySession: Record<string, SpeechWords> }
export const useLiveWords = create<LiveWordsState>(() => ({ bySession: {} }))

const watched = new Set<string>()
let off: (() => void) | undefined

function received(words: SpeechWords): void {
  if (!watched.has(words.sessionId)) return
  const current = useLiveWords.getState().bySession[words.sessionId]
  if (current && current.seq >= words.seq) return
  useLiveWords.setState(state => ({ bySession: { ...state.bySession, [words.sessionId]: words } }))
}

/** Takes the words of one recording from now on. */
export function watchLiveWords(sessionId: string): void {
  watched.add(sessionId)
  off ??= window.electronAPI.onVoiceWords?.(received)
}

/** The recording is over (or gone): its words are dropped, and later ones ignored. */
export function forgetLiveWords(sessionId: string): void {
  watched.delete(sessionId)
  if (useLiveWords.getState().bySession[sessionId]) {
    useLiveWords.setState(state => {
      const { [sessionId]: _gone, ...rest } = state.bySession
      return { bySession: rest }
    })
  }
  if (!watched.size) { off?.(); off = undefined }
}

/** Whether the recording card keeps its words block from the start: the person's choice, while
 *  the Primary can (Build Spec C-12). With a Primary that can't, the block shows once words arrive
 *  from a fallback that can (Plan §7 Decisions 13a, 14). */
export function liveWordsOn(settings: Pick<AppSettings, 'voiceLiveWords' | 'voiceSpeechChain'>): boolean {
  return settings.voiceLiveWords && speechEntryShowsWords(settings.voiceSpeechChain[0])
}

/** Whether a recording asks main for words: the person's choice, while any entry of its chain can
 *  show them. Words come from whichever entry is actually transcribing, if it can (Plan §7
 *  Decision 13a): a Primary that is skipped or fails to open doesn't turn them off when the
 *  fallback in use can show them, and an entry that can't (Groq) sends none. */
export function liveWordsAsked(settings: Pick<AppSettings, 'voiceLiveWords' | 'voiceSpeechChain'>): boolean {
  return settings.voiceLiveWords && settings.voiceSpeechChain.some(speechEntryShowsWords)
}
