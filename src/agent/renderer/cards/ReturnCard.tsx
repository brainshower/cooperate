import { CheckCircle, XCircle } from '@phosphor-icons/react'
import type { ChatEvent } from '../../../shared/chatEvents'
import { Markdown } from '../ChatMarkdown'
import { formatTime } from '../chatShared'
import { failureHeading } from '../sections/SubAgentsSection'
import { outcomeWord } from '../status/StatusChip'
import { useT } from '../../../renderer/i18n'
export const eventShell = { border: '1px solid var(--border-subtle)', background: 'var(--surface-0)', borderRadius: 10, padding: '9px 11px', display: 'flex', flexDirection: 'column' as const, gap: 7 }
export function ReturnCard({ event }: { event: Extract<ChatEvent, { kind: 'return' }> }) {
  const t = useT()
  const failed = event.outcome === 'failed'
  const Icon = failed ? XCircle : CheckCircle
  return <div data-chat-event="return" style={eventShell} data-testid="chat-event-return">
    <div style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 11, fontWeight: 650, letterSpacing: .3, color: failed ? 'var(--status-failed)' : 'var(--text-secondary)' }}><Icon size={12} />{t('overview:events.return.title', { name: event.name, outcome: outcomeWord(event.outcome) })}<time className="ml-auto font-mono" style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-muted)' }}>{formatTime(Date.parse(event.at))}</time></div>
    <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--text-primary)' }}><Markdown text={event.summary} /></div>
    {failed && event.failure && <><div style={{ fontSize: 10, fontWeight: 650, letterSpacing: 0.4, textTransform: 'uppercase', color: 'var(--status-failed)' }}>{failureHeading(event.failure.source)}</div><pre className="font-mono whitespace-pre-wrap break-words" style={{ background: 'var(--surface-1)', borderRadius: 6, padding: '6px 8px', fontSize: 10.5, color: 'var(--text-secondary)' }}>{event.failure.text}</pre></>}
  </div>
}
