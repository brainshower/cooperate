// Transient voice-mode state of the Voice view: what is being recorded, what
// is being transcribed, the one strip, and captures offered in a composer.
import { create } from 'zustand'
import type { CaptureRecord, ContextEnvelope } from '../../../shared/contextCapture'
import type { SpeechFailure, SpeechResult } from '../../../shared/voice'

/** A voice-mode recording, from key-down until its words are delivered. */
export interface VoiceTurn {
  id: string
  sessionId: string
  wsId: string
  rootPath: string
  /** The key that started it (the turn log's mode). */
  mode: 'new' | 'continue'
  /** How it behaves: ⌘⌃X with nothing to continue acts as new (REQ-021 c4). */
  acts: 'new' | 'continue'
  /** The conversation ⌘⌃X continues: the one watched at key-down. */
  chatId: string | null
  capture: CaptureRecord | null
  /** Whether the capture travels. Defaults to true; the chip can change it for continue. */
  include: boolean
  startedAt: number
  sentAt?: number
  speech?: Pick<SpeechResult, 'audioMs' | 'firstWordMs' | 'finalizeMs' | 'service' | 'serviceLabel' | 'model' | 'attempts'>
}

/** Why the voice agent did not respond, in the strip's own terms: never the
 *  provider's words (REQ-030 c6). The strip words it. */
export type AgentFailureReason = 'model-gone' | 'sign-in' | 'rate-limit' | 'network' | 'stopped' | 'error'

export type VoiceStrip =
  | { kind: 'speech'; wsId: string; failure: SpeechFailure; turn: VoiceTurn; retrying: boolean }
  | { kind: 'agent'; wsId: string; chatId: string; reason: AgentFailureReason; text: string; attachments?: ContextEnvelope[]; /** For a sign-in failure: the provider to reconnect. */ provider?: string }
  | { kind: 'empty'; wsId: string }
  | { kind: 'cancelled'; wsId: string; turn: VoiceTurn; expiresAt: number }
  | { kind: 'auto-stop'; wsId: string }

interface VoiceModeState {
  /** The recording in progress (the recording card). */
  recording: VoiceTurn | null
  /** Sent, waiting for its words (the "Transcribing…" message). */
  transcribing: VoiceTurn | null
  strip: VoiceStrip | null
  /** A ⌘⌃X capture waiting in a conversation's composer (send immediately off). */
  offers: Record<string, { turn: VoiceTurn; include: boolean }>
  composerCapture: { wsId: string; ready: Promise<ContextEnvelope | null>; envelope: ContextEnvelope | null } | null
}

export const useVoiceModeStore = create<VoiceModeState>(() => ({
  recording: null, transcribing: null, strip: null, offers: {}, composerCapture: null,
}))

export function resetVoiceModeStore(): void {
  useVoiceModeStore.setState({ recording: null, transcribing: null, strip: null, offers: {}, composerCapture: null })
}

/** One strip at a time: a new one replaces the previous (REQ-030 c6). */
export function showStrip(strip: VoiceStrip | null): void {
  useVoiceModeStore.setState({ strip })
}

export function setInclude(include: boolean): void {
  useVoiceModeStore.setState(state => state.recording ? { recording: { ...state.recording, include } } : state)
}

export function setOfferInclude(chatId: string, include: boolean): void {
  useVoiceModeStore.setState((state) => {
    const offer = state.offers[chatId]
    return offer ? { offers: { ...state.offers, [chatId]: { ...offer, include } } } : state
  })
}

export function clearOffer(chatId: string): void {
  useVoiceModeStore.setState((state) => {
    if (!state.offers[chatId]) return state
    const { [chatId]: _gone, ...offers } = state.offers
    return { offers }
  })
}
