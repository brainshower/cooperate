import { useT } from '../../renderer/i18n'
import { formatTime } from './chatShared'

export function ChatDate({ at }: { at: number }) {
  const t = useT()
  const date = new Date(at)
  const time = formatTime(at)
  return <time dateTime={date.toISOString()} className="text-[13px] tabular-nums text-muted">
    {date.toDateString() === new Date().toDateString()
      ? t('workspace:chooser.sessions.today', { time })
      : t('workspace:chooser.sessions.date', { time, date: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) })}
  </time>
}
