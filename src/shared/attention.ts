import type { Interrupt } from './types'

/** An FYI never means the human is blocking progress. Tier controls delivery timing only. */
export function requiresAttention(record: { reason?: Interrupt['reason'] }): boolean {
  return !['inform', 'stalled', 'human-took-over'].includes(record.reason ?? '')
}
export function affectsAgentAttention(record: { reason?: Interrupt['reason'] }): boolean {
  return requiresAttention(record) && record.reason !== 'comment-reply'
}
