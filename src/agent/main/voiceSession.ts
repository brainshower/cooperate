// What makes a Pi session a voice conversation (Voice Interface REQ-020, REQ-029).
// Kept apart from CodingManager so the real-Pi harness tests drive exactly the
// arguments, environment and thinking level a voice chat starts with.
import type { CodingCreateOptions, CodingThinkingLevel } from '../../shared/types'
import type { ChatEvent } from '../../shared/chatEvents'
import { VOICE_STATUS_KEY } from '../../shared/voice'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { LIVE_MAX_OUTPUT_TOKENS } from '../../main/voice/liveLedger'

export type VoiceOptions = NonNullable<CodingCreateOptions['voice']>

/** Pi arguments that load `cate-voice` for this chat only. */
export function voiceSessionArgs(extensionEntry: string): string[] {
  return ['--extension', extensionEntry]
}

/** The conversation's last guarded call, handed to the extension at start so
 *  the repeated-write skip survives a restart (REQ-029 c2). */
export function voiceSessionEnv(voice: Pick<VoiceOptions, 'lastGuardedCall'>, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    ...(voice.lastGuardedCall ? { [ENV_NAMES.VOICE_LAST_GUARDED]: JSON.stringify(voice.lastGuardedCall) } : {}),
    ...liveReplyCap(env),
  }
}

/** A live test run caps replies lower than a voice reply (REQ-009 c3). */
export function liveReplyCap(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return env.CATE_LIVE_VOICE === '1' ? { [ENV_NAMES.VOICE_MAX_OUTPUT_TOKENS]: String(LIVE_MAX_OUTPUT_TOKENS) } : {}
}

/** The cap-only extension beside the voice extension's entry. */
export function voiceCapExtension(extensionEntry: string): string {
  return extensionEntry.replace(/index\.ts$/, 'cap.ts')
}

/** The level main sets when a session starts, before any prompt (REQ-020 c3).
 *  A voice chat always gets its own level, new or resumed, and never the global
 *  default; null leaves a model with no thinking levels alone. Any other new
 *  chat gets the global default. */
export function startingThinkingLevel(options: { voice?: Pick<VoiceOptions, 'thinkingLevel'>; resumed: boolean; globalDefault: CodingThinkingLevel | null }): CodingThinkingLevel | null {
  if (options.voice) return options.voice.thinkingLevel
  return options.resumed ? null : options.globalDefault
}

export type VoiceStatus =
  | { kind: 'skip'; toolName: string; toolCallId: string; record: null }
  | { kind: 'guard'; record: { toolName: string; argsHash: string } | null }

/** A `cate-voice` report on its side channel, or null for any other event. */
export function parseVoiceStatus(input: { type?: unknown; method?: unknown; statusKey?: unknown; statusText?: unknown }): VoiceStatus | null {
  if (input.type !== 'extension_ui_request' || input.method !== 'setStatus' || input.statusKey !== VOICE_STATUS_KEY) return null
  try {
    const value = JSON.parse(String(input.statusText)) as Record<string, unknown>
    const record = value.record as { toolName?: unknown; argsHash?: unknown } | null | undefined
    const guard = record && typeof record.toolName === 'string' && typeof record.argsHash === 'string'
      ? { toolName: record.toolName, argsHash: record.argsHash } : null
    if (value.kind === 'skip' && typeof value.toolName === 'string' && typeof value.toolCallId === 'string') {
      return { kind: 'skip', toolName: value.toolName, toolCallId: value.toolCallId, record: null }
    }
    if (value.kind === 'guard') return { kind: 'guard', record: guard }
  } catch { /* Not a report this version understands. */ }
  return null
}

/** What main does with a report: the renderer learns the new record, and a
 *  skip is appended to the thread as a display-only row (REQ-029 c4). */
export async function handleVoiceStatus(status: VoiceStatus, deps: {
  publish(event: { type: 'cate_voice_guard'; record: VoiceStatus['record'] }): void
  append(event: Extract<ChatEvent, { kind: 'voice-skip' }>): Promise<unknown>
  now?(): Date
}): Promise<void> {
  deps.publish({ type: 'cate_voice_guard', record: status.record })
  if (status.kind !== 'skip') return
  await deps.append({ kind: 'voice-skip', at: (deps.now?.() ?? new Date()).toISOString(), toolName: status.toolName, toolCallId: status.toolCallId })
}
