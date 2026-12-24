// Status display in the Voice view (Requirements §7.6, Build Spec B.5).
//
// The derived status is Phase 9's and is never changed. The Voice view shows
// an idle conversation as Finished, and one that was cut off by a quit as
// Failed. Every other surface keeps Idle (REQ-027 c3).
import type { AgentStatus, ClosedOutcome } from '../../../shared/agentOverview'
import type { VoiceChatRecord } from '../../../shared/types'
import { interruptedReason } from '../../../shared/voice'
import { t, type AppKey } from '../../../shared/i18n'

export type VoiceDisplay = 'working' | 'waiting-on-sub-agents' | 'needs-input' | 'waiting-on-user' | 'failed' | 'finished' | 'closed'

export interface VoiceStatusDisplay {
  display: VoiceDisplay
  label: string
  /** Set when the conversation was working when Cate quit (REQ-031 c1). */
  interrupted?: string
}

const LABELS: Record<VoiceDisplay, AppKey> = {
  working: 'voice:status.working', 'waiting-on-sub-agents': 'voice:status.waitingOnSubAgents', 'needs-input': 'voice:status.needsInput', 'waiting-on-user': 'voice:status.waitingOnUser',
  failed: 'voice:status.failed', finished: 'voice:status.finished', closed: 'voice:status.closed',
}

const SUCCESS: ClosedOutcome[] = ['done']

export function voiceStatus(status: AgentStatus, options: { outcome?: ClosedOutcome; voice?: Pick<VoiceChatRecord, 'interrupted'> | null } = {}): VoiceStatusDisplay {
  if (options.voice?.interrupted) return { display: 'failed', label: t(LABELS.failed), interrupted: interruptedReason() }
  const display: VoiceDisplay = status === 'idle' ? 'finished'
    : status === 'closed' ? (options.outcome && SUCCESS.includes(options.outcome) ? 'finished' : options.outcome === 'failed' ? 'failed' : 'closed')
      : status
  return { display, label: t(LABELS[display]) }
}

/** The colour token of a displayed status. */
export function voiceStatusColor(display: VoiceDisplay): string {
  return ({ working: 'var(--status-working)', 'waiting-on-sub-agents': 'var(--status-waiting)', 'needs-input': 'var(--status-needs-input)', 'waiting-on-user': 'var(--text-muted)',
    failed: 'var(--status-failed)', finished: 'var(--status-finished)', closed: 'var(--text-muted)' })[display]
}
