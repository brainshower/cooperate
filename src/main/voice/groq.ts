import { SPEECH_MODELS, type SpeechStream } from '../../shared/voice'
import type { SpeechOptions } from './speechFailure'
import { openTranscription } from './openAITranscription'

/** Groq gets the whole WebM recording once it's finished, and has 10 s to answer. */
export async function openGroq(opts: SpeechOptions): Promise<SpeechStream> {
  return openTranscription({ ...opts, service: 'groq', model: SPEECH_MODELS.groq, ledger: 'groq',
    url: `${opts.endpoint ?? 'https://api.groq.com'}/openai/v1/audio/transcriptions`, timeoutMs: 10_000,
    filename: `recording.${opts.mimeType.includes('wav') ? 'wav' : 'webm'}` })
}
