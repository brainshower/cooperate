import { closeHowRef, type ChatEvent } from '../../../shared/chatEvents'
import { messageText } from '../../../shared/i18n'
import { formatTime } from '../chatShared'
import { ActivityRow } from '../ActivityRow'
import { useT } from '../../../renderer/i18n'
export function CloseLine({ event }: { event: Extract<ChatEvent, { kind: 'close' }> }) {
  const t = useT()
  // Events saved before `cause` existed carry only their English wording.
  const how = event.cause ? messageText(closeHowRef(event.cause)) : event.how
  return <div data-chat-event="close" data-testid="chat-event-close"><ActivityRow family="agents" verb={t('overview:events.close.verb')} subject={event.name}
    meta={t('overview:events.close.meta', { how, time: formatTime(Date.parse(event.at)) })} unavailable={t('overview:events.close.unavailable')} /></div>
}
