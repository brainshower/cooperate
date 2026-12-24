import type { AppSettings, CodingThinkingLevel } from './types'
import { speechEntryModel, type SpeechServiceId } from './voice'

/** The voice pipeline, stage by stage (Requirements REQ-020 c9). Replies are
 *  text in v1: `replies` is the seam a later phase widens to add a spoken
 *  stage. There is no speech-synthesis stage and no provider for one. */
export interface VoicePipelineConfig {
  mic: { deviceId: string | null }
  speech: { service: SpeechServiceId; model: string }
  brain: { provider: string; id: string; thinkingLevel: CodingThinkingLevel | null } | null
  replies: 'text'
}

export const VOICE_PIPELINE_STAGES = ['mic', 'speech', 'brain', 'replies'] as const

export function voicePipeline(
  settings: Pick<AppSettings, 'voiceInputDeviceId' | 'voiceSpeechChain'>,
  brain: VoicePipelineConfig['brain'],
): VoicePipelineConfig {
  return {
    mic: { deviceId: settings.voiceInputDeviceId },
    // The Primary: the fallbacks are tried only when it fails.
    speech: { service: settings.voiceSpeechChain[0].service, model: speechEntryModel(settings.voiceSpeechChain[0]) },
    brain,
    replies: 'text',
  }
}
