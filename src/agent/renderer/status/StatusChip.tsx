import { Trans } from 'react-i18next'
import type { AgentStatus, ClosedOutcome } from '../../../shared/agentOverview'
import { t as translate, type AppKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'
import { StatusDot, statusColorToken } from './StatusDot'

/** The name of each status, as the chip and the header's tooltip show it. */
export const STATUS_NAME_KEYS: Record<AgentStatus, AppKey> = { working: 'overview:status.name.working', 'waiting-on-sub-agents': 'overview:status.name.waitingOnSubAgents', 'needs-input': 'panels:needsYou.label', 'waiting-on-user': 'overview:status.name.waitingOnUser', failed: 'overview:status.name.failed', idle: 'overview:status.name.idle', closed: 'overview:status.name.closed' }

const OUTCOME_KEYS: Record<ClosedOutcome, AppKey> = { done: 'overview:outcome.done', failed: 'overview:outcome.failed', stopped: 'overview:outcome.stopped', incomplete: 'overview:outcome.incomplete', escalated: 'overview:outcome.escalated', 'handed-off': 'overview:outcome.handedOff' }
/** How a closed agent ended, in words. An outcome this build does not know
 *  (a session saved by a newer one) keeps its id, spaced, as before. */
export function outcomeWord(outcome: ClosedOutcome): string {
  const key: AppKey | undefined = OUTCOME_KEYS[outcome]
  return key ? translate(key) : outcome.replaceAll('-', ' ')
}

type ChipStatus = Exclude<AgentStatus, 'needs-input'>
/** `display="finished"` is the Voice view's mapping (Voice Build Spec B.5, C-15):
 *  an idle agent reads Finished in sky blue with a filled dot. Display only; no
 *  other surface passes it, so every other surface keeps Idle. */
export function StatusChip({ status, outcome, small = false, display }: { status: ChipStatus; outcome?: ClosedOutcome; small?: boolean; display?: 'finished' }) {
  const t = useT()
  if (display === 'finished') {
    const finished = 'var(--status-finished)'
    return <span data-status-display="finished" style={{ display: 'inline-flex', alignItems: 'center', height: small ? 16 : 20, gap: 6, padding: '0 8px 0 7px', borderRadius: 10, fontSize: small ? 10 : 11, lineHeight: '16.5px', fontWeight: 600, color: finished, background: `color-mix(in srgb, ${finished} 13%, transparent)`, whiteSpace: 'nowrap', flexShrink: 0 }}><StatusDot status={status} display="finished" />{t('overview:status.name.finished')}</span>
  }
  const color = status === 'waiting-on-user' ? 'var(--text-secondary)' : status === 'closed' && outcome === 'failed' ? 'var(--status-failed)' : statusColorToken(status)
  return <span style={{ display: 'inline-flex', alignItems: 'center', height: small ? 16 : 20, gap: 6, padding: '0 8px 0 7px', borderRadius: status === 'waiting-on-user' ? 6 : 10, fontSize: status === 'waiting-on-user' ? 10.5 : small ? 10 : 11, lineHeight: '16.5px', fontWeight: status === 'closed' ? 550 : 600, color, background: status === 'waiting-on-user' ? 'var(--surface-3)' : status === 'idle' || status === 'closed' ? 'var(--surface-hover)' : `color-mix(in srgb, ${color} 13%, transparent)`, whiteSpace: 'nowrap', flexShrink: 0 }}><StatusDot status={status} size={status === 'waiting-on-user' ? 6 : 7} />{status === 'closed' && outcome
    ? <Trans ns="overview" i18nKey="status.closedWithOutcome" values={{ outcome: outcomeWord(outcome) }} components={{ detail: <span style={{ fontWeight: 450, opacity: .85 }} /> }} />
    : t(STATUS_NAME_KEYS[status])}</span>
}
