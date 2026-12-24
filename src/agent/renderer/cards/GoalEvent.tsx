import { useState } from 'react'
import type { ChatEvent } from '../../../shared/chatEvents'
import { formatTime } from '../chatShared'
import { ActivityRow } from '../ActivityRow'
import { useT } from '../../../renderer/i18n'
export function GoalEvent({ event }: { event: Extract<ChatEvent, { kind: 'goal' }> }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  // Events saved before `by.who` existed carry only the name they were shown with.
  const { subject } = event, { who, name } = event.by
  const by = subject
    ? who === 'you' ? t('overview:events.goal.bySubjectYou', { subject }) : who === 'agent' ? t('overview:events.goal.bySubjectAgent', { subject }) : t('overview:events.goal.bySubject', { subject, name })
    : who === 'you' ? t('overview:events.goal.byYou') : who === 'agent' ? t('overview:events.goal.byAgent') : t('overview:events.goal.by', { name })
  return <div data-chat-event="goal" data-testid="chat-event-goal">
    <ActivityRow family="agents" verb={event.from === null ? t('overview:events.goal.set') : t('overview:events.goal.changed')} subject={event.to}
      meta={<time dateTime={event.at}>{formatTime(Date.parse(event.at))}</time>} expanded={expanded} onToggle={() => setExpanded(value => !value)} />
    {expanded && <div className="activity-detail text-[11px] text-muted">
      <div>{by}</div>
      {event.from !== null && <div style={{ textDecoration: 'line-through' }}>{event.from}</div>}
      <div className="text-primary">{event.to}</div>
    </div>}
  </div>
}
