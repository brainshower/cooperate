import { formatPaneTime, formatPaneTimestamp } from './paneTimestamp'
import { useT } from '../i18n'
export default function CreatedLine({ created, updated }: { created: string; updated: string }) {
  const t = useT()
  return <div data-created-line className="mt-[6px] text-[10px] leading-[1.6] tabular-nums text-muted">{new Date(updated).getTime() > new Date(created).getTime() ? t('boards:shared.createdLine.createdEdited', { created: formatPaneTimestamp(created), updated: formatPaneTime(updated) }) : t('boards:shared.createdLine.created', { created: formatPaneTimestamp(created) })}</div>
}
