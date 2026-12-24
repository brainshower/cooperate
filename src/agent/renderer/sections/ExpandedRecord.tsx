// Build Spec C-18 — the expanded record for an entry that cannot be reopened
// (REQ-035 AC5). Its lines come from the entry's access `history` and
// `closedAt`; clock times use the chat's `formatTime` (REQ-030 AC4).

import type { AccessEvent, FileEntry, ResourceEntry } from '../../../shared/agentOverview'
import { formatTime } from '../chatShared'
import { t, type AppKey } from '../../../shared/i18n'

export interface RecordLine { key: string; value: string }
export interface EntryRecord { lines: RecordLine[]; why: string }

export const whyFileGone = (): string => t('overview:record.why.fileGone')
export const whyTerminalGone = (): string => t('overview:record.why.terminalGone')
export const whyBrowserGone = (): string => t('overview:record.why.browserGone')
export const whyPanelGone = (): string => t('overview:record.why.panelGone')

const clock = (iso: string | undefined) => iso ? formatTime(Date.parse(iso)) : ''
const BEFORE_KEYS: Record<AccessEvent['kind'], AppKey> = { read: 'overview:record.file.before.read', write: 'overview:record.file.before.write', edit: 'overview:record.file.before.edit', delete: 'overview:record.file.before.delete', rename: 'overview:record.file.before.rename', close: 'overview:record.file.before.close' }
// A tool id and its argument, as recorded: not words of ours.
const via = (event: AccessEvent) => `${event.via.tool}${event.via.detail ? ` · ${event.via.detail}` : ''}`

const ACTIVITY_KEYS: Record<'typed' | 'pressed' | 'opened' | 'read' | 'wrote', { plain: AppKey; detail: AppKey }> = {
  typed: { plain: 'overview:record.activity.typed', detail: 'overview:record.activity.typedDetail' },
  pressed: { plain: 'overview:record.activity.pressed', detail: 'overview:record.activity.pressedDetail' },
  opened: { plain: 'overview:record.activity.opened', detail: 'overview:record.activity.openedDetail' },
  read: { plain: 'overview:record.activity.read', detail: 'overview:record.activity.readDetail' },
  wrote: { plain: 'overview:record.activity.wrote', detail: 'overview:record.activity.wroteDetail' },
}

/** A host method or tool as the verb of "Last activity …". */
export function activityVerb(event: AccessEvent): string {
  const action = event.via.tool.split('.').at(-1)?.toLowerCase() ?? ''
  const verb = /type|write|send|paste/.test(action) ? 'typed'
    : /key|press/.test(action) ? 'pressed'
      : /open|navigate|goto|load/.test(action) ? 'opened'
        : /read|screen|scroll|snapshot|get|list|show/.test(action) ? 'read'
          : event.kind === 'write' ? 'wrote' : 'read'
  const keys = ACTIVITY_KEYS[verb]
  return event.via.detail ? t(keys.detail, { detail: event.via.detail }) : t(keys.plain)
}

export function fileRecord(entry: FileEntry): EntryRecord {
  const deleted = entry.history.find(event => event.kind === 'delete')
  const before = deleted ? entry.history[entry.history.indexOf(deleted) + 1] : undefined
  const lines: RecordLine[] = [
    { key: t('overview:record.file.deleted'), value: t(entry.writeDeleted ? 'overview:record.file.deletedCreated' : 'overview:record.file.deletedExisting', { time: clock(deleted?.at ?? entry.lastAt) }) },
  ]
  if (before) lines.push({ key: t('overview:record.file.beforeThat'), value: t(BEFORE_KEYS[before.kind], { time: clock(before.at) }) })
  if (deleted) lines.push({ key: t('overview:record.file.by'), value: via(deleted) })
  return { lines, why: whyFileGone() }
}

export function resourceRecord(entry: ResourceEntry): EntryRecord {
  const last = entry.history.find(event => event.kind !== 'close')
  const lines: RecordLine[] = [{ key: t('overview:record.resource.closed'), value: clock(entry.closedAt ?? entry.lastAt) }]
  if (last) lines.push({ key: t('overview:record.resource.lastActivity'), value: activityVerb(last) })
  lines.push({ key: t('overview:record.resource.access'), value: entry.access === 'write' ? t('overview:record.resource.accessWritten') : t('overview:record.resource.accessRead') })
  const why = entry.type === 'artifact' ? t('overview:record.why.artifactGone') : entry.type === 'terminal' ? whyTerminalGone() : entry.type === 'browser' ? whyBrowserGone() : entry.filePath ? whyFileGone() : whyPanelGone()
  return { lines, why }
}

export function ExpandedRecord({ record }: { record: EntryRecord }) {
  return (
    <div data-expanded-record style={{ margin: '3px 8px 6px 30px', border: '1px solid var(--border-subtle)', background: 'var(--surface-1)', borderRadius: 8, padding: '8px 10px',
      display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', fontSize: 11 }}>
      {record.lines.map(line => [
        <span key={`${line.key}-k`} style={{ color: 'var(--text-muted)' }}>{line.key}</span>,
        <span key={`${line.key}-v`} data-record-value style={{ color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{line.value}</span>,
      ])}
      <div data-record-why style={{ gridColumn: '1 / -1', borderTop: '1px solid var(--border-subtle)', paddingTop: 6, fontSize: 10.5, color: 'var(--text-muted)' }}>{record.why}</div>
    </div>
  )
}
