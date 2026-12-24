import { englishText, messageText, t, type AppKey, type MessageRef } from './i18n'
/** Voice contracts contain no credentials and cross only Cate's trusted IPC bridge. */
/** `speech-server`: a speech model on one of the user's AI-models Custom endpoints. */
export type SpeechServiceId = 'deepgram' | 'groq' | 'speech-server'
/** The services with their own fixed model and key. */
export type HostedSpeechServiceId = Exclude<SpeechServiceId, 'speech-server'>
export const SPEECH_SERVICE_IDS: readonly SpeechServiceId[] = ['deepgram', 'groq', 'speech-server']
export type VoiceMode = 'new' | 'continue' | 'dictate'
export type VoiceSound = 'start' | 'stop' | 'cancel' | 'finished' | 'failed' | 'needs-you'
export type FinishedChime = 'soft' | 'bright' | 'wood'
export type MicAccess = 'granted' | 'denied' | 'not-determined' | 'restricted'
export interface SpeechResult {
  transcript: string
  service: SpeechServiceId
  /** The endpoint's name, for a speech server. */
  serviceLabel?: string
  model: string
  audioMs: number
  firstWordMs?: number
  finalizeMs: number
  attempts?: SpeechDiagnostic[]
}
export type SpeechFailureKind = 'auth' | 'rate-limit' | 'network' | 'timeout' | 'service' | 'mic-blocked' | 'not-set-up'
/** The kind, the service and the detail are what a failure is; the words are
 *  made from them. `reason` is those words where the failure was made: English
 *  from the main process (`speechFailureEnglish`), which the window that shows
 *  it replaces with its own (`shownSpeechFailure`). */
export interface SpeechFailure {
  kind: SpeechFailureKind
  service?: SpeechServiceId
  /** The endpoint's name, for a speech server: the failure is worded with it. */
  serviceLabel?: string
  /** Narrower than the kind: the app-wide recording slot was taken. */
  detail?: 'busy'
  /** The Primary's failure, when the fallbacks failed too. */
  primary?: SpeechFailurePart
  reason: string
  attempts?: SpeechDiagnostic[]
}
export type SpeechFailurePart = Pick<SpeechFailure, 'kind' | 'service' | 'serviceLabel' | 'detail'>
export interface SpeechDiagnostic {
  id: string
  at: string
  service: SpeechServiceId
  /** The endpoint's name, for a speech server. */
  serviceLabel?: string
  model?: string
  stage: 'stream' | 'prerecorded' | 'transcription'
  durationMs: number
  outcome: 'success' | 'failed' | 'cancelled'
  failure?: SpeechFailureKind
  httpStatus?: number
  closeCode?: number
  networkCode?: string
  requestId?: string
}
export interface VoiceDiagnostics { appVersion: string; attempts: SpeechDiagnostic[] }
export function speechRecoveryNotice(result: SpeechResult): string | undefined {
  const failed = result.attempts?.find(attempt => attempt.outcome === 'failed' && !sameSpeechSource(attempt, result))
  return failed ? t('voice:recovery.notice', { service: speechServiceName(result.service, result.serviceLabel),
    failed: speechServiceName(failed.service, failed.serviceLabel) }) : undefined
}
function sameSpeechSource(attempt: SpeechDiagnostic, result: SpeechResult): boolean {
  return attempt.service === result.service && attempt.serviceLabel === result.serviceLabel
    && (attempt.model === undefined || attempt.model === result.model)
}
/** Whether a service's key is saved. `endpoints` are the AI-models Custom endpoints with their
 *  speech models; an endpoint needs no key to be set up. Never carries a key. */
export interface SpeechKeyStatus { deepgram: 'stored' | 'missing'; groq: 'stored' | 'env' | 'missing'; endpoints?: SpeechEndpointStatus[] }
export interface SpeechEndpointStatus { id: string; name: string; speechModels: string[]; hasKey: boolean }
/** One slot of the speech chain: Deepgram or Groq, or an endpoint's speech model. */
export interface SpeechChainEntry { service: SpeechServiceId; endpointId?: string; model?: string }
/** A session runs the chain in order: index 0 is the Primary, the rest are fallbacks.
 *  `liveWords`: send the window the words while the person speaks (Show words as you speak). */
export interface SpeechStart { sessionId: string; chain: SpeechChainEntry[]; mode: VoiceMode | 'test'; mimeType?: string; liveWords?: boolean }
/** Words so far, while recording: `settled` words won't change before the final text; the
 *  `unsettled` tail may. Numbered in the order they were made; the final text replaces them. */
export interface SpeechWords { sessionId: string; seq: number; settled: string; unsettled: string }
/** What a stream reports while recording, before the session numbers it. */
export type SpeechWordsUpdate = Pick<SpeechWords, 'settled' | 'unsettled'>
/** Whether a service and model can show words as you speak: Deepgram streams them, every model on
 *  the person's own server does it phrase by phrase, Groq sends text only after you stop. */
export function speechEntryShowsWords(entry: SpeechChainEntry): boolean {
  return entry.service !== 'groq'
}
/** The words as one line: the settled words, then the tail. */
export function speechWordsText(words: SpeechWordsUpdate): string {
  return [words.settled, words.unsettled].map(part => part.trim()).filter(Boolean).join(' ')
}
export interface SpeechStream {
  push(chunk: Uint8Array): void
  /** 16 kHz mono 16-bit PCM, as it arrives; only streams that use it take it. */
  pushPcm?(frame: Uint8Array): void
  finalize(): Promise<SpeechResult>
  cancel(): Promise<{ partial: string }>
  dispose(): void
}
export const SPEECH_MODELS: Record<HostedSpeechServiceId, string> = { deepgram: 'nova-3', groq: 'whisper-large-v3-turbo' }
/** The services' own names: not translated. */
export const SPEECH_LABELS: Record<HostedSpeechServiceId, string> = { deepgram: 'Deepgram', groq: 'Groq' }

/** A service's name: Deepgram or Groq, or the endpoint's own name for a speech server
 *  (undefined when it isn't known). */
export function speechServiceName(service: SpeechServiceId, label?: string): string | undefined {
  if (service !== 'speech-server') return SPEECH_LABELS[service]
  return label?.trim() || undefined
}
/** An entry's model: the fixed one for Deepgram and Groq, the chosen one for an endpoint. */
export function speechEntryModel(entry: SpeechChainEntry): string {
  return entry.service === 'speech-server' ? entry.model ?? '' : SPEECH_MODELS[entry.service]
}
export const SPEECH_CHAIN_MAX = 8
const ENDPOINT_ID = /^custom-openai(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/
const MODEL_NAME_MAX = 256
/** One string per entry, equal for entries that name the same service and model. */
export function speechEntryKey(entry: SpeechChainEntry): string {
  return entry.service === 'speech-server' ? `speech-server\u0000${entry.endpointId}\u0000${entry.model}` : entry.service
}
/** A model name as a server knows it: not blank, at most 256 characters, no control characters. */
export function isSpeechModelName(value: unknown): value is string {
  // eslint-disable-next-line no-control-regex
  return typeof value === 'string' && !!value.trim() && value.length <= MODEL_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(value)
}
/** What checking a typed speech model name found (Build Spec C-07): the server has the model and
 *  took the key; it refused the key; it has no model by that name; it couldn't be reached (or
 *  didn't answer in time); or it answered with another error. The window words it. */
export type SpeechModelCheck =
  | { result: 'ready' | 'rejected' | 'no-model' | 'unreachable' }
  | { result: 'error'; status: number }
function isSpeechChainEntry(value: unknown): value is SpeechChainEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  if (!Object.keys(entry).every(key => key === 'service' || key === 'endpointId' || key === 'model')) return false
  if (entry.service === 'deepgram' || entry.service === 'groq') return entry.endpointId === undefined && entry.model === undefined
  if (entry.service !== 'speech-server') return false
  return typeof entry.endpointId === 'string' && ENDPOINT_ID.test(entry.endpointId) && isSpeechModelName(entry.model)
}
/** A well-formed chain: one to SPEECH_CHAIN_MAX known entries, none twice. */
export function isSpeechChain(value: unknown): value is SpeechChainEntry[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > SPEECH_CHAIN_MAX || !value.every(isSpeechChainEntry)) return false
  return new Set(value.map(speechEntryKey)).size === value.length
}
/** The chain carried over once from the two settings it replaced: the chosen service is
 *  the Primary and, with Automatic fallback on, the other service is Fallback 1. */
export function speechChainFromLegacy(service: unknown, autoFallback: unknown): SpeechChainEntry[] {
  const primary: HostedSpeechServiceId = service === 'groq' ? 'groq' : 'deepgram'
  const other: HostedSpeechServiceId = primary === 'groq' ? 'deepgram' : 'groq'
  return autoFallback === true ? [{ service: primary }, { service: other }] : [{ service: primary }]
}
/** Why an entry can't be used right now; null when it can. It is skipped, never replaced. */
export type SpeechEntryProblem = 'key-missing' | 'endpoint-removed' | 'model-gone'
export function speechEntryProblem(entry: SpeechChainEntry, status: SpeechKeyStatus): SpeechEntryProblem | null {
  if (entry.service !== 'speech-server') return status[entry.service] === 'missing' ? 'key-missing' : null
  const endpoint = status.endpoints?.find(candidate => candidate.id === entry.endpointId)
  if (!endpoint) return 'endpoint-removed'
  return entry.model && endpoint.speechModels.includes(entry.model) ? null : 'model-gone'
}
/** Whether a recording can start: some entry of the chain can be used. */
export function speechChainReady(chain: readonly SpeechChainEntry[], status: SpeechKeyStatus): boolean {
  return chain.some(entry => speechEntryProblem(entry, status) === null)
}

type ServiceFailureKind = Exclude<SpeechFailureKind, 'mic-blocked' | 'not-set-up'>
const NAMED_FAILURE: Record<ServiceFailureKind, AppKey> = {
  auth: 'voice:failure.named.auth', 'rate-limit': 'voice:failure.named.rateLimit', network: 'voice:failure.named.network',
  timeout: 'voice:failure.named.timeout', service: 'voice:failure.named.service',
}
const UNNAMED_FAILURE: Record<ServiceFailureKind, AppKey> = {
  auth: 'voice:failure.unnamed.auth', 'rate-limit': 'voice:failure.unnamed.rateLimit', network: 'voice:failure.unnamed.network',
  timeout: 'voice:failure.unnamed.timeout', service: 'voice:failure.unnamed.service',
}

/** A failure kind as a message, with the service's name when there is one. */
export function speechKindMessage(kind: SpeechFailureKind, service?: SpeechServiceId, serviceLabel?: string): MessageRef {
  if (kind === 'mic-blocked') return { key: 'context:dictation.failure.micBlocked' }
  if (kind === 'not-set-up') return { key: 'context:dictation.failure.notSetUp' }
  const name = service ? speechServiceName(service, serviceLabel) : undefined
  return name ? { key: NAMED_FAILURE[kind], params: { service: name } } : { key: UNNAMED_FAILURE[kind] }
}

type FailureWording = Pick<SpeechFailure, 'kind' | 'service' | 'serviceLabel' | 'detail' | 'primary'>
function failureWords(failure: FailureWording, text: (ref: MessageRef) => string): string {
  const words = (part: SpeechFailurePart) =>
    text(part.detail === 'busy' ? { key: 'voice:failure.busy' } : speechKindMessage(part.kind, part.service, part.serviceLabel))
  return failure.primary
    ? text({ key: 'voice:failure.afterFallback', params: { primary: words(failure.primary), fallback: words(failure) } })
    : words(failure)
}

/** A failure in words for the screen, from its kind, service and detail. */
export function speechFailureText(failure: FailureWording): string {
  return failureWords(failure, messageText)
}

/** The same words in English, whatever the display language: the `reason` the
 *  main process writes. Never for text shown on screen. */
export function speechFailureEnglish(failure: FailureWording): string {
  return failureWords(failure, englishText)
}

/** A failure that came from the main process, worded for the window showing it. */
export function shownSpeechFailure(failure: SpeechFailure): SpeechFailure {
  return { ...failure, reason: speechFailureText(failure) }
}

/** What a speech call answered, with a failure worded for this window. */
export function shownSpeechOutcome<T extends SpeechResult | SpeechFailure>(outcome: T): T {
  return outcome && typeof outcome === 'object' && 'kind' in outcome ? shownSpeechFailure(outcome) as T : outcome
}

/** Why a speech key was not saved. The main process answers with the code;
 *  the window words it. */
export type SpeechKeyError = 'empty' | 'unavailable'
const KEY_ERRORS: Record<SpeechKeyError, AppKey> = { empty: 'voice:key.empty', unavailable: 'voice:key.unavailable' }
const isSpeechKeyError = (value: string): value is SpeechKeyError => value === 'empty' || value === 'unavailable'

export function speechKeyErrorText(error: string, service: HostedSpeechServiceId): string {
  return messageText({ key: isSpeechKeyError(error) ? KEY_ERRORS[error] : 'settings:voice.key.saveFailed', params: { service: SPEECH_LABELS[service] } })
}

export interface VoiceTurnRow {
  v: 1
  at: string
  mode: VoiceMode
  service: SpeechServiceId
  /** The endpoint's name, for a speech server. */
  sttServiceLabel?: string
  sttModel: string
  model?: string
  thinkingLevel?: string | null
  chatId?: string
  transcript: string
  context: import('./contextCapture').ContextEnvelope | null
  contextSent?: boolean
  toolCalls?: { name: string; args: unknown; outcome: 'ok' | 'error' | 'skipped' }[]
  timings: { audioMs: number; firstWordMs?: number; finalizeMs?: number; sendToFirstActionMs?: number | null; turnMs?: number }
  outcome: 'finished' | 'failed' | 'needs-input' | 'inserted' | 'popup' | 'cancelled' | 'empty' | 'auto-stopped'
  failure?: SpeechFailureKind | 'agent'
  attempts?: SpeechDiagnostic[]
}

/** The reason shown for a conversation that was working when Cate quit (REQ-031 c1). */
export function interruptedReason(): string {
  return t('agent:voice.interruptedReason')
}
/** The reserved extension status key `cate-voice` reports skips and guard changes on. */
export const VOICE_STATUS_KEY = 'cate:voice:v1'
/** Per-turn summary length, for history search (REQ-032 c1). */
export const VOICE_SUMMARY_MAX = 140
/** Private app-renderer operations on a target captured by a guest shortcut. */
export type GuestDictationRequest =
  | { id: string; action: 'retain' | 'release' }
  | { id: string; action: 'insert'; text: string }
  /** Words as you speak typed at the captured target in place of the last ones; the target stays.
   *  The last `tail` characters (the words that may still change) are tinted in `tint`, the
   *  dictation colour as the window resolved it (a page has no app colours). */
  | { id: string; action: 'live'; text: string; tail?: number; tint?: string }
