import { CaretDown } from '@phosphor-icons/react'
import { useState } from 'react'
import type { CaptureStatisticsData } from '../../shared/optimizationCapture'
import { useT } from '../i18n'
import { Tooltip } from '../ui/Tooltip'
import { SecondaryButton } from './SettingsComponents'
import { ServerMark } from './SideMark'
import { settingsAnchorMatches, useSettingsSearch } from './SettingsSearchContext'

export function captureSize(bytes: number): string {
  if (bytes < 1e3) {
    const parts = new Intl.NumberFormat(undefined, { style: 'unit', unit: 'byte', unitDisplay: 'narrow' }).formatToParts(bytes)
    return parts.map((part, index) => part.type === 'unit' && parts[index - 1]?.type === 'integer' ? ' ' + part.value : part.value).join('')
  }
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, 'gigabyte']
    : bytes >= 1e6 ? [bytes / 1e6, 'megabyte'] : [bytes / 1e3, 'kilobyte']
  return new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(value)
}

export function captureDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function dateLabel(value: string, year = false): string {
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }), timeZone: 'UTC' }).format(new Date(value))
}

/** "11 Nov" and "10 Dec 2026": the year once, on the last date, unless the range crosses a year. */
function rangeLabels(start: string, end: string): { start: string; end: string } {
  return { start: dateLabel(start, start.slice(0, 4) !== end.slice(0, 4)), end: dateLabel(end, true) }
}

function localDay(value: string): string {
  return new Date(value).toLocaleDateString('sv-SE')
}

function age(value: string): string {
  const minutes = Math.max(0, (Date.now() - Date.parse(value)) / 60000)
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  return minutes >= 1440 ? format.format(-Math.floor(minutes / 1440), 'day')
    : minutes >= 60 ? format.format(-Math.floor(minutes / 60), 'hour')
      : format.format(-Math.floor(minutes), 'minute')
}

function percent(num: number, den: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(den > 0 ? num / den * 100 : 0)
}

function completeDays(data: CaptureStatisticsData) {
  if (!data.days.length) return []
  const lookup = new Map(data.days.map(day => [day.day, day]))
  const firstDay = Date.parse(data.days[0].day)
  // The figures cover the days up to when they were read: while paused they are not stretched
  // to today (REQ-034 AC4).
  const lastDay = Math.max(Date.parse(localDay(data.at)), Date.parse(data.days.at(-1)!.day))
  const count = Math.min(3660, Math.round((lastDay - firstDay) / 86_400_000) + 1)
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(lastDay - (count - i - 1) * 86_400_000).toISOString().slice(0, 10)
    return lookup.get(day) ?? { day, bytes: 0, events: 0 }
  })
}

export function CaptureStatistics({ collected, paused, sizeCap, read, server, unreachable }: {
  collected: CaptureStatisticsData | null
  paused: boolean
  sizeCap: number
  read: () => Promise<CaptureStatisticsData | null>
  server?: string
  unreachable?: string
}) {
  const t = useT()
  const search = useSettingsSearch()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const [figures, setFigures] = useState<CaptureStatisticsData | null>(null)
  const anchor = server ? 'optimization-capture-server-collected' : 'optimization-capture-collected'
  if (!settingsAnchorMatches(anchor, search)) return null
  const hasData = Boolean(collected?.events)
  const displayed = open && hasData
  const dayCount = collected ? completeDays(collected).length : 0
  const summary = hasData && collected
    ? t('settings:advanced.capture.collected.summary', { size: captureSize(collected.bytes), count: dayCount })
    : t('settings:advanced.capture.collected.nothingYet')
  const toggle = () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    setBusy(true)
    setFailure(false)
    // No figures is a failed read too (REQ-034 AC8).
    void read().then(figures => {
      setFigures(figures)
      setFailure(!figures)
    }).catch(() => { setFigures(null); setFailure(true) }).finally(() => setBusy(false))
  }

  return <div data-srow data-anchor={anchor} aria-busy={displayed ? busy : undefined} className="settings-row settings-capture-statistics">
    <div className={`flex items-center justify-between ${server && paused && !displayed ? 'gap-0' : 'gap-8'}`}>
      <div>
        <div className="text-sm font-medium leading-[21px] text-primary">{t('settings:advanced.capture.collected.label')}{server && <ServerMark server={server} />}</div>
        <div className="mt-[3px] text-[13px] leading-[19.5px] text-muted">{t('settings:advanced.capture.collected.description')}</div>
        {unreachable && <p data-side-unreachable className="mt-2 text-[13px] leading-[19.5px] text-status-waiting">{unreachable}</p>}
      </div>
      <fieldset className="contents" disabled={Boolean(unreachable)}>
        <div className="settings-row-control settings-capture-statistics-controls">
          <span className="mr-1.5 text-[13px] leading-[19.5px] text-secondary">
            {paused && collected && hasData ? t('settings:advanced.capture.collected.asOf', { summary, time: captureDateTime(collected.at) }) : summary}
          </span>
          {hasData && <SecondaryButton size="regular" onClick={toggle} aria-expanded={displayed}>
            {t(displayed ? 'settings:advanced.capture.collected.hide' : 'settings:advanced.capture.collected.view')}
            <CaretDown size={12} aria-hidden className={displayed ? 'rotate-180 text-muted' : 'text-muted'} />
          </SecondaryButton>}
        </div>
      </fieldset>
    </div>
    {displayed && <StatisticsTiles sizeCap={sizeCap} data={busy ? null : figures} failed={failure} />}
  </div>
}

function StatisticsTiles({ data, sizeCap, failed }: { data: CaptureStatisticsData | null; sizeCap: number; failed: boolean }) {
  const t = useT()
  const days = data ? completeDays(data) : []
  const number = new Intl.NumberFormat()
  const compact = new Intl.NumberFormat(undefined, { notation: 'compact' })
  const tiles = [
    [t('settings:advanced.capture.stats.dateRange'), () => t('settings:advanced.capture.stats.days', { count: days.length }),
      () => days.length ? t('settings:advanced.capture.stats.range', rangeLabels(days[0].day, days.at(-1)!.day)) : ''],
    [t('settings:advanced.capture.stats.onDisk'), (d: CaptureStatisticsData) => captureSize(d.bytes),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.ofCap', { percent: percent(d.bytes, sizeCap), cap: captureSize(sizeCap) })],
    [t('settings:advanced.capture.stats.sessions'), (d: CaptureStatisticsData) => number.format(d.sessions),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.inWorkspaces', { count: d.workspaces })],
    [t('settings:advanced.capture.stats.flags'), (d: CaptureStatisticsData) => number.format(d.flags),
      (d: CaptureStatisticsData) => d.lastFlagTs ? t('settings:advanced.capture.stats.lastFlag', { ago: age(d.lastFlagTs) }) : ''],
    [t('settings:advanced.capture.stats.events'), (d: CaptureStatisticsData) => compact.format(d.events),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.perDay', { count: compact.format(Math.round(d.events / Math.max(1, days.length))) })],
    [t('settings:advanced.capture.stats.toolErrors'), (d: CaptureStatisticsData) => number.format(d.toolErrors),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.shareOfCalls', { percent: percent(d.toolErrors, d.toolCalls) })],
    [t('settings:advanced.capture.stats.failedCommands'), (d: CaptureStatisticsData) => number.format(d.bashFailed),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.ofCommands', { count: number.format(d.bashCalls) })],
    [t('settings:advanced.capture.stats.crashes'), (d: CaptureStatisticsData) => number.format(d.appCrashes + d.panelCrashes),
      (d: CaptureStatisticsData) => t('settings:advanced.capture.stats.crashSplit', { app: d.appCrashes, panel: d.panelCrashes })]
  ] as const
  const peak = Math.max(1, ...days.map(day => day.bytes))
  const today = new Date().toLocaleDateString('sv-SE')
  const chartLabel = t('settings:advanced.capture.stats.chart.label', { count: days.length })
  return <div>
    {failed && <p role="alert" className="mt-2 text-[13px] text-status-failed">{t('settings:advanced.capture.stats.failed')}</p>}
    <div className="settings-capture-tiles">
      {tiles.map(([label, value, footnote], i) => <div className="settings-capture-tile" key={label}>
        <div className="text-[12px] font-medium text-muted">{label}</div>
        <strong className={`text-xl font-semibold leading-7 tracking-[-0.1px] tabular-nums ${data ? 'text-primary' : 'text-muted'}`}>{data ? value(data) : '—'}</strong>
        {i === 1 && <meter aria-label={label} className="settings-capture-meter" min={0} max={sizeCap} value={Math.min(sizeCap, data?.bytes ?? 0)} />}
        <div className="text-[12px] leading-[18px] text-muted">{data ? footnote(data) : ''}</div>
      </div>)}
    </div>
    <div className="settings-capture-chart">
      <div className="text-[12px] leading-[18px] text-muted">{t('settings:advanced.capture.stats.chart.title')}</div>
      <div className="settings-capture-bars" role="img" aria-label={chartLabel}>
        {days.map(day => {
          const todayBar = day.day === today
          const label = t('settings:advanced.capture.stats.chart.tooltip', {
            date: dateLabel(day.day), size: captureSize(day.bytes), events: number.format(day.events)
          })
          return <Tooltip key={day.day} label={label} placement="top">
            <button type="button" aria-label={label} data-today={todayBar || undefined} className="settings-capture-bar">
              <span aria-hidden style={{ height: `${day.bytes / peak * 100}%` }} />
            </button>
          </Tooltip>
        })}
      </div>
      {days.length > 0 && <div className="settings-capture-chart-axis" aria-hidden>
        <span>{dateLabel(days[0].day)}</span>
        <span>{days.at(-1)!.day === today ? t('settings:advanced.capture.stats.chart.today') : dateLabel(days.at(-1)!.day)}</span>
      </div>}
      <table className="sr-only"><caption>{chartLabel}</caption><thead><tr>
        <th>{t('settings:advanced.capture.stats.chart.tableDate')}</th>
        <th>{t('settings:advanced.capture.stats.chart.tableSize')}</th>
        <th>{t('settings:advanced.capture.stats.chart.tableEvents')}</th>
      </tr></thead><tbody>{days.map(day => <tr key={day.day}>
        <td>{day.day === today ? t('settings:advanced.capture.stats.chart.today') : dateLabel(day.day)}</td>
        <td>{captureSize(day.bytes)}</td><td>{number.format(day.events)}</td>
      </tr>)}</tbody></table>
    </div>
  </div>
}
