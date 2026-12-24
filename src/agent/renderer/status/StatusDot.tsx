import { HandPalm, XCircle } from '@phosphor-icons/react'
import type { AgentStatus } from '../../../shared/agentOverview'
import type { AppKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'
/** What a screen reader hears for the dot, per status. */
const DOT_LABEL_KEYS: Record<AgentStatus, AppKey> = { working: 'overview:status.dot.working', 'waiting-on-sub-agents': 'overview:status.dot.waitingOnSubAgents', 'needs-input': 'overview:status.dot.needsInput', 'waiting-on-user': 'overview:status.dot.waitingOnUser', failed: 'overview:status.dot.failed', idle: 'overview:status.dot.idle', closed: 'overview:status.dot.closed' }
export const statusColorToken = (status: AgentStatus): string => ({ working: 'var(--status-working)', 'waiting-on-sub-agents': 'var(--status-waiting)', 'needs-input': 'var(--status-needs-input)', 'waiting-on-user': 'var(--status-needs-input)', failed: 'var(--status-failed)', idle: 'var(--text-secondary)', closed: 'var(--text-muted)' })[status]
export function StatusDot({ status, size = 7, ring = false, idleColor, display }: { status: AgentStatus; size?: number; ring?: boolean; idleColor?: string; display?: 'finished' }) {
  const t = useT()
  // The Voice view's Finished: a filled sky-blue dot (Voice Build Spec B.5).
  if (display === 'finished') return <span data-agent-status={status} data-testid={`agent-status-${status}`} data-status-display="finished" aria-label={t('overview:status.dot.finished')} style={{ display: 'inline-block', width: size, height: size, flexShrink: 0, borderRadius: '50%', background: 'var(--status-finished)' }} />
  const color = status === 'idle' && idleColor ? idleColor : statusColorToken(status)
  // A status this build does not know keeps its id, spaced, as before.
  const labelKey: AppKey | undefined = DOT_LABEL_KEYS[status]
  const label = labelKey ? t(labelKey) : status.replaceAll('-', ' ')
  const iconSize = size <= 5 ? 10 : 12
  const markProps = { size: iconSize, 'data-agent-status': status, 'data-testid': `agent-status-${status}`, 'aria-label': label, style: { color, flexShrink: 0 } }
  if (status === 'needs-input' || status === 'waiting-on-user') return <HandPalm {...markProps} />
  if (status === 'failed') return <XCircle {...markProps} weight="fill" />

  return <span data-agent-status={status} data-testid={`agent-status-${status}`} aria-label={label} style={{ display: 'inline-block', width: size, height: size, flexShrink: 0, borderRadius: '50%', background: status === 'idle' ? 'transparent' : color,
    boxShadow: status === 'idle' ? `inset 0 0 0 1.5px ${color}` : ring ? `0 0 0 3px color-mix(in srgb, ${color} 22%, transparent)` : undefined }} />
}
