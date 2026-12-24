import { useSyncExternalStore } from 'react'
import { voiceController } from '../../../renderer/voice/voiceRuntime'
import { useVoiceModeStore } from './voiceStore'

/** The kind of voice-mode recording in progress, as its card shows it; null
 *  when none runs (a dictation is not voice mode). */
export function useVoiceRecordingMode(): 'new' | 'continue' | null {
  const state = useSyncExternalStore(voiceController.subscribe, voiceController.getSnapshot)
  const acts = useVoiceModeStore(store => store.recording?.acts)
  if (state.kind !== 'recording' || state.mode === 'dictate') return null
  return acts ?? state.mode
}
