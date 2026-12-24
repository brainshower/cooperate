// The voice-mode recording in progress, as the nav shows it: which control it
// belongs to (New voice for a new conversation, a row for a continued one) and
// how long it has run. A dictation is not voice mode and shows nowhere here.
import { useSyncExternalStore } from 'react'
import { useVoiceRecordingMode } from '../../agent/renderer/voice/useVoiceRecordingMode'
import { useVoiceModeStore } from '../../agent/renderer/voice/voiceStore'
import { voiceController } from '../voice/voiceRuntime'

export interface NavVoiceRecording {
  mode: 'new' | 'continue'
  /** The conversation a continue recording will land in. */
  chatId: string | null
  seconds: number
}

export function useNavVoiceRecording(): NavVoiceRecording | null {
  const mode = useVoiceRecordingMode()
  const state = useSyncExternalStore(voiceController.subscribe, voiceController.getSnapshot)
  const chatId = useVoiceModeStore(store => store.recording?.chatId ?? null)
  if (!mode) return null
  return { mode, chatId: mode === 'continue' ? chatId : null, seconds: state.kind === 'recording' ? state.seconds : 0 }
}

/** Elapsed time as the send state shows it: m:ss. */
export function recordingClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** The send state's look (Build Spec B.3): a tint and a thin border in the
 *  recording's colour, set through `--voice-mode`; the time in normal text. */
export const VOICE_SEND_CLASS = 'border border-[color-mix(in_srgb,var(--voice-mode)_60%,transparent)] bg-[color-mix(in_srgb,var(--voice-mode)_22%,transparent)] text-primary [font-variant-numeric:tabular-nums]'
