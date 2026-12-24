// A voice-mode turn as the turn log records it (Voice Interface §7.8, REQ-033).
import type { ContextEnvelope } from './contextCapture'
import type { SpeechDiagnostic, SpeechFailureKind, SpeechResult, SpeechServiceId, VoiceTurnRow } from './voice'

/** A value with every object's keys sorted, so a logged tool call reads the
 *  same whatever order the model wrote its arguments in (Research §3.5). */
export function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key]
    if (entry !== undefined) out[key] = canonicalValue(entry)
  }
  return out
}

export interface VoiceToolCall { name: string; args: unknown; outcome: 'ok' | 'error' | 'skipped' }

export interface VoiceTurnFacts {
  mode: 'new' | 'continue'
  /** When the user sent (or cancelled, or the recording stopped itself). */
  sentAt: number
  service: SpeechServiceId
  /** The endpoint's name, for a speech server. */
  sttServiceLabel?: string
  sttModel: string
  speech?: Pick<SpeechResult, 'audioMs' | 'firstWordMs' | 'finalizeMs' | 'attempts'>
  /** Used when the speech service returned no timings (cancel, failure). */
  audioMs?: number
  model?: string
  thinkingLevel?: string | null
  chatId?: string
  transcript: string
  /** The capture taken at key-down, logged whether or not it was sent. */
  capture: ContextEnvelope | null
  contextSent: boolean
  toolCalls?: VoiceToolCall[]
  /** Start of the first tool call of the turn; null when the turn made none. */
  firstActionAt?: number | null
  settledAt?: number
  /** REQ-033 c1's outcomes; `auto-stopped` belongs to dictation rows only. */
  outcome: Extract<VoiceTurnRow['outcome'], 'finished' | 'failed' | 'needs-input' | 'cancelled' | 'empty'>
  attempts?: SpeechDiagnostic[]
  failure?: SpeechFailureKind | 'agent'
}

export function buildVoiceTurnRow(facts: VoiceTurnFacts): VoiceTurnRow {
  const reachedAgent = facts.settledAt !== undefined
  return {
    v: 1,
    at: new Date(facts.sentAt).toISOString(),
    mode: facts.mode,
    service: facts.service,
    ...(facts.sttServiceLabel ? { sttServiceLabel: facts.sttServiceLabel } : {}),
    sttModel: facts.sttModel,
    ...((facts.attempts ?? facts.speech?.attempts) ? { attempts: facts.attempts ?? facts.speech?.attempts } : {}),
    ...(facts.model ? { model: facts.model } : {}),
    ...(facts.model ? { thinkingLevel: facts.thinkingLevel ?? null } : {}),
    ...(facts.chatId ? { chatId: facts.chatId } : {}),
    transcript: facts.transcript,
    context: facts.capture,
    contextSent: facts.contextSent,
    toolCalls: (facts.toolCalls ?? []).map(call => ({ name: call.name, args: canonicalValue(call.args), outcome: call.outcome })),
    timings: {
      audioMs: Math.max(0, facts.speech?.audioMs ?? facts.audioMs ?? 0),
      ...(facts.speech?.firstWordMs !== undefined ? { firstWordMs: facts.speech.firstWordMs } : {}),
      ...(facts.speech ? { finalizeMs: facts.speech.finalizeMs } : {}),
      ...(reachedAgent ? { sendToFirstActionMs: facts.firstActionAt == null ? null : Math.max(0, facts.firstActionAt - facts.sentAt) } : {}),
      ...(reachedAgent ? { turnMs: Math.max(0, facts.settledAt! - facts.sentAt) } : {}),
    },
    outcome: facts.outcome,
    ...(facts.failure ? { failure: facts.failure } : {}),
  }
}
