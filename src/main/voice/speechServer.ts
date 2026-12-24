import type { SpeechStream } from '../../shared/voice'
import { openAIApiBase } from '../../shared/openAIAddress'
import { wavFromPcm } from '../../shared/pcmAudio'
import { speechFailure, type SpeechOptions } from './speechFailure'
import { openTranscription } from './openAITranscription'
import { trackSpeechRequest } from './diagnostics'
import { startPhraseRequests } from './speechPhrases'

/** How long a speech server has to answer: a local server may load the model on first use. */
export const SPEECH_SERVER_TIMEOUT_MS = 30_000

/** The user's own speech server (an AI-models Custom endpoint): the recording as 16 kHz mono
 *  WAV, made from the PCM the window captured, sent once it's finished. With `words`, phrases are
 *  also sent while the person speaks (speechPhrases.ts). */
export async function openSpeechServer(opts: Omit<SpeechOptions, 'mimeType' | 'endpoint'> & {
  baseUrl: string; model: string; serviceLabel: string; pcm: () => readonly Uint8Array[]
}): Promise<SpeechStream> {
  const base = openAIApiBase(opts.baseUrl)
  if (!base) throw speechFailure('speech-server', 'network', opts.serviceLabel)
  const options = { ...opts, service: 'speech-server' as const, mimeType: 'audio/wav', filename: 'recording.wav',
    url: `${base}/audio/transcriptions`, timeoutMs: SPEECH_SERVER_TIMEOUT_MS, audio: () => [wavFromPcm(opts.pcm())] }
  const stream = await openTranscription(options)
  // Words as you speak: each phrase with the same request, key and wait, kept out of Troubleshooting.
  const words = opts.words
  const phrases = words ? startPhraseRequests(async (wav, signal) => {
    const phrase = await openTranscription({ ...options, diagnostic: undefined, untracked: true, filename: 'phrase.wav', audio: () => [wav] })
    if (signal.aborted) throw signal.reason
    signal.addEventListener('abort', () => { void phrase.cancel() }, { once: true })
    return (await phrase.finalize()).transcript
  }, words) : undefined
  return {
    ...stream,
    pushPcm(frame) { phrases?.push(frame) },
    async cancel() { phrases?.stop(); return stream.cancel() },
    dispose() { phrases?.stop(); stream.dispose() },
    async finalize() {
      // The whole recording is sent once; its text replaces the phrases.
      phrases?.stop()
      // No PCM (the window couldn't capture it): an empty WAV could come back as "heard nothing",
      // which is not a failure, so the chain would stop here. Fail it, so the next entry is tried.
      if (!opts.pcm().some(frame => frame.length > 1)) {
        trackSpeechRequest('speech-server', 'transcription', options).finish('failed', 'service')
        throw speechFailure('speech-server', 'service', opts.serviceLabel)
      }
      return stream.finalize()
    },
  }
}
