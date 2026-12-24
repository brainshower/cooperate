import type { SpeechDiagnostic, SpeechServiceId, SpeechStream } from '../../shared/voice'
import { isSpeechFailure, speechFailure, statusFailure, type SpeechOptions } from './speechFailure'
import { recordLiveRequest } from './liveLedger'
import { trackSpeechRequest, speechNetworkCode } from './diagnostics'

/** One OpenAI-format transcription request (`POST …/audio/transcriptions`, multipart `file` and
 *  `model`, answered with `{ text }`), sent once the recording is finished. Groq and the
 *  user's own speech servers both use it. */
export interface TranscriptionOptions extends SpeechOptions {
  service: SpeechServiceId
  url: string
  model: string
  /** How long to wait for the answer after sending. */
  timeoutMs: number
  filename: string
  /** The audio to send; by default, the chunks pushed to the stream. */
  audio?: () => readonly Uint8Array[]
  /** Counted in a live run's request budget (hosted services only). */
  ledger?: 'groq'
  /** Not a recording's attempt (a phrase of words as you speak): kept out of Troubleshooting. */
  untracked?: boolean
}

const UNTRACKED = { details: {} as Partial<SpeechDiagnostic>, finish() {} }

export async function openTranscription(opts: TranscriptionOptions): Promise<SpeechStream> {
  let chunks: Uint8Array[] = []
  const startedAt = performance.now()
  let controller = new AbortController()
  let cancelled = false
  let requesting = false
  const { service, serviceLabel } = opts
  const fail = (kind: Parameters<typeof speechFailure>[1]) => speechFailure(service, kind, serviceLabel)
  return {
    push(chunk) { if (!opts.audio) chunks.push(chunk) },
    async finalize() {
      if (cancelled) throw fail('network')
      const request = opts.untracked ? UNTRACKED : trackSpeechRequest(service, 'transcription', opts)
      const sentAt = performance.now()
      controller = new AbortController()
      requesting = true
      const deadline = setTimeout(() => controller.abort(), opts.timeoutMs)
      try {
        const form = new FormData()
        const parts = opts.audio ? opts.audio() : chunks
        form.append('file', new Blob(parts.map((c) => new Uint8Array(c)), { type: opts.mimeType }), opts.filename)
        form.append('model', opts.model)
        form.append('response_format', 'json')
        if (opts.ledger) recordLiveRequest(opts.ledger, 'transcription')
        // A server that takes no key gets no Authorization header at all.
        const response = await fetch(opts.url, {
          method: 'POST', headers: opts.key ? { Authorization: `Bearer ${opts.key}` } : {}, body: form, signal: controller.signal,
        })
        request.details.httpStatus = response.status
        request.details.requestId = response.headers.get('x-request-id') ?? undefined
        if (!response.ok) { await response.arrayBuffer().catch(() => {}); throw statusFailure(service, response.status, serviceLabel) }
        const data = await response.json().catch(error => { throw error instanceof SyntaxError ? fail('service') : error }) as { text?: unknown } | null
        if (typeof data?.text !== 'string') throw fail('service')
        request.finish('success')
        return { transcript: data.text.trim(), service, ...(serviceLabel ? { serviceLabel } : {}), model: opts.model,
          audioMs: sentAt - startedAt, finalizeMs: performance.now() - sentAt }
      } catch (error) {
        request.details.networkCode = speechNetworkCode(error)
        const failure = isSpeechFailure(error) ? error : fail(controller.signal.aborted ? 'timeout' : 'network')
        request.finish(cancelled ? 'cancelled' : 'failed', cancelled ? undefined : failure.kind)
        throw failure
      } finally { requesting = false; clearTimeout(deadline) }
    },
    async cancel() { cancelled = true; if (requesting) controller.abort(); return { partial: '' } },
    dispose() { cancelled = true; if (requesting) controller.abort(); chunks = [] },
  }
}
