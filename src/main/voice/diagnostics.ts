import { randomUUID } from 'node:crypto'
import { SPEECH_SERVICE_IDS, type SpeechDiagnostic, type SpeechServiceId } from '../../shared/voice'
import type { SpeechOptions } from './speechFailure'

const history: SpeechDiagnostic[] = []
const listeners = new Set<(attempt: SpeechDiagnostic) => void>()
const networkCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'EPROTO', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'])
export function speechNetworkCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const value = error as { code?: string; cause?: { code?: string } }
  const code = value.cause?.code ?? value.code
  return code && networkCodes.has(code) ? code : undefined
}
/** Construct a whitelist, never copy provider errors, headers, audio or transcripts. */
export function cleanSpeechDiagnostic(value: SpeechDiagnostic): SpeechDiagnostic | null {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/.test(value.id)
    || typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at))
    || !SPEECH_SERVICE_IDS.includes(value.service) || !['stream', 'prerecorded', 'transcription'].includes(value.stage)
    || !['success', 'failed', 'cancelled'].includes(value.outcome) || !Number.isFinite(value.durationMs)) return null
  const clean: SpeechDiagnostic = { id: value.id, at: new Date(value.at).toISOString(), service: value.service,
    stage: value.stage, durationMs: Math.max(0, Math.round(value.durationMs)), outcome: value.outcome }
  if (value.failure && ['auth', 'rate-limit', 'network', 'timeout', 'service', 'mic-blocked', 'not-set-up'].includes(value.failure)) clean.failure = value.failure
  if (Number.isInteger(value.httpStatus) && value.httpStatus! >= 100 && value.httpStatus! <= 599) clean.httpStatus = value.httpStatus
  if (Number.isInteger(value.closeCode) && value.closeCode! >= 1000 && value.closeCode! <= 4999) clean.closeCode = value.closeCode
  if (typeof value.networkCode === 'string' && networkCodes.has(value.networkCode)) clean.networkCode = value.networkCode
  if (typeof value.requestId === 'string' && /^(?:[a-f0-9-]{36}|req_[a-zA-Z0-9]{8,100})$/.test(value.requestId)) clean.requestId = value.requestId
  const label = speechName(value.serviceLabel), model = speechName(value.model)
  if (label) clean.serviceLabel = label
  if (model) clean.model = model
  return clean
}
/** An endpoint's name or a model id: a short line of plain text, or nothing. */
export function speechName(value: unknown): string | undefined {
  // eslint-disable-next-line no-control-regex
  return typeof value === 'string' && value.trim() && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : undefined
}
export function readSpeechDiagnostics(): SpeechDiagnostic[] { return history.map(attempt => ({ ...attempt })) }
export function subscribeSpeechDiagnostics(listener: (attempt: SpeechDiagnostic) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function trackSpeechRequest(service: SpeechServiceId, stage: SpeechDiagnostic['stage'], opts: SpeechOptions) {
  const started = performance.now()
  const at = new Date().toISOString()
  const details: Partial<SpeechDiagnostic> = {}
  let completed = false
  return {
    details,
    finish(outcome: SpeechDiagnostic['outcome'], failure?: SpeechDiagnostic['failure']) {
      if (completed) return
      completed = true
      if (opts.key && details.requestId?.includes(opts.key)) delete details.requestId
      const attempt = cleanSpeechDiagnostic({ ...details, id: randomUUID(), at, service, stage,
        serviceLabel: opts.serviceLabel, model: opts.model, durationMs: performance.now() - started, outcome, failure })
      if (!attempt) return
      history.unshift(attempt)
      history.splice(20)
      opts.diagnostic?.(attempt)
      for (const listener of listeners) listener(attempt)
    },
  }
}
