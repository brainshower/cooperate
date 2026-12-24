import { englishT } from '../../shared/i18n'
import type { InterruptReason, InterruptSource, InterruptTier } from '../../shared/types'

export function validateReason(reason?: unknown): InterruptReason {
  if (reason === undefined) return 'disambiguate-input'
  if (reason === 'question' || reason === 'comment-reply' || reason === 'authorize' || reason === 'disambiguate-goal' || reason === 'disambiguate-input' || reason === 'acquire' || reason === 'inform' || reason === 'escalate' || reason === 'stalled' || reason === 'human-took-over' || reason === 'join-request' || reason === 'claim-return-request') return reason
  throw new Error(englishT('context:interruptTier.unknownReason'))
}

export function deriveTier(input: { reason?: unknown; source: InterruptSource; blocking: boolean; reversibility: 'reversible' | 'irreversible'; tier?: unknown }, warn: (message: string) => void = console.warn): InterruptTier {
  const reason = validateReason(input.reason)
  if (input.tier !== undefined) warn('Ignoring caller-supplied interrupt tier')
  if (input.source === 'terminal-hook') return 'passive'
  if (reason === 'inform' || reason === 'stalled' || reason === 'human-took-over') return 'passive'
  if (reason === 'acquire' || reason === 'disambiguate-goal' || (reason === 'authorize' && input.reversibility === 'irreversible')) return 'timeSensitive'
  return 'active'
}
