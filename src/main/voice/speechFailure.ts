import { speechFailureEnglish, type SpeechWordsUpdate, type SpeechFailure, type SpeechFailureKind, type SpeechServiceId, type SpeechDiagnostic } from '../../shared/voice'
export function speechFailure(service: SpeechServiceId, kind: SpeechFailureKind, serviceLabel?: string): SpeechFailure {
  // The kind and the service (with an endpoint's name) cross to the window, which words them
  // itself; `reason` is the English of the same message.
  const label = serviceLabel ? { serviceLabel } : {}
  return { kind, service, ...label, reason: speechFailureEnglish({ kind, service, ...label }) }
}
export function statusFailure(service: SpeechServiceId, status: number, serviceLabel?: string): SpeechFailure {
  return speechFailure(service, status === 401 || status === 403 || status === 1008 ? 'auth'
    : status === 429 ? 'rate-limit' : 'service', serviceLabel)
}
export function isSpeechFailure(value: unknown): value is SpeechFailure {
  return typeof value === 'object' && value !== null && 'kind' in value && 'reason' in value
}
/** `key` is empty for a server that takes none. `serviceLabel` and `model` name an endpoint's
 *  entry in diagnostics. */
export interface SpeechOptions {
  key: string; mimeType: string; endpoint?: string; diagnostic?: (attempt: SpeechDiagnostic) => void
  serviceLabel?: string; model?: string
  /** Words as you speak: the stream reports the words so far while recording. */
  words?: (words: SpeechWordsUpdate) => void
}
