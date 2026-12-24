import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Stack, CaretDown, CaretRight } from '@phosphor-icons/react'
import type { ChatEvent } from '../../../shared/chatEvents'
import { formatAgentDuration, formatEstimatedCost, formatTokenCount as tokens } from '../../../shared/agentFormat'
import { getActiveTheme, subscribeTheme } from '../../../renderer/lib/themeManager'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { formatTime } from '../chatShared'
import { FOCUS_RING } from '../header/focusRing'
import { ContextRing } from '../header/StatLine'
import { statsPalette } from './statsPalette'
import { Trans } from 'react-i18next'
import type { AppKey, NsKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'
import { outcomeWord } from '../status/StatusChip'
const time = (at: string) => formatTime(Date.parse(at))
const pill = { display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: 22, padding: '0 9px', borderRadius: 11, background: 'var(--surface-3)', fontSize: 11, color: 'var(--text-secondary)' }
const SUB_AGENT_FILL = 'var(--surface-5)'
/** The token series: `id` names the segment for tests and styles, apart from its label. */
const TOKEN_PARTS = [
  { id: 'Input', series: 'input', legend: 'snapshot.mix.legend.input', tooltip: 'overview:snapshot.mix.tooltip.input' },
  { id: 'Output', series: 'output', legend: 'snapshot.mix.legend.output', tooltip: 'overview:snapshot.mix.tooltip.output' },
  { id: 'Cache', series: 'cache', legend: 'snapshot.mix.legend.cache', tooltip: 'overview:snapshot.mix.tooltip.cache' },
] as const satisfies readonly { id: string; series: 'input' | 'output' | 'cache'; legend: NsKey<'overview'>; tooltip: AppKey }[]
function Tile({ id, label, value, sub, subIsChange = false, wrap = false, muted = false }: { id: 'Context' | 'Tokens' | 'Cost' | 'Running'; label: string; value: ReactNode; sub: string; subIsChange?: boolean; wrap?: boolean; muted?: boolean }) {
  return <div data-stats-tile={id} style={{ display: 'flex', flexDirection: 'column', gap: 3, background: 'var(--surface-0)', border: '1px solid var(--border-subtle)', borderRadius: 9, padding: '8px 9px', minWidth: 0 }}><span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{label}</span><span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 17, fontWeight: 650, letterSpacing: -0.2, color: muted ? 'var(--text-muted)' : 'var(--text-primary)' }}>{value}</span><Tooltip label={sub}><span style={{ display: 'block', fontSize: 10, color: subIsChange ? 'var(--text-secondary)' : 'var(--text-muted)', whiteSpace: wrap ? 'normal' : 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', overflowWrap: wrap ? 'anywhere' : undefined }}>{sub}</span></Tooltip></div>
}
export function SnapshotCard({ event }: { event: Extract<ChatEvent, { kind: 'snapshot' }> }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const theme = useSyncExternalStore(subscribeTheme, getActiveTheme)
  const palette = statsPalette[theme.type]
  const { stats, tree, previous } = event
  const total = stats.tokens?.total ?? 0
  const percent = stats.context ? Math.round(stats.context.used / stats.context.window * 100) : undefined
  const change = total - (previous?.tokens ?? 0)
  const delta = previous ? t('overview:snapshot.delta.since', { change: `${change >= 0 ? '+' : ''}${tokens(change)}`, time: time(previous.at) }) : t('overview:snapshot.delta.sinceStart')
  const costDelta = (stats.cost?.usd ?? 0) - (previous?.costUsd ?? 0)
  const automatic = event.trigger !== 'click'
  const legacyTitle = event.trigger === 'final' ? t('overview:snapshot.title.final', { outcome: outcomeWord(event.outcome ?? 'incomplete') }) : event.trigger === 'before-compaction' ? t('overview:snapshot.title.beforeCompaction') : t('overview:snapshot.title.manual')
  const ending = event.ending
  const title = event.trigger !== 'final' || !ending ? legacyTitle
    : ending.cause === 'terminated' ? ending.by?.kind === 'human' ? t('overview:snapshot.title.endedByYou')
      : ending.by ? t('overview:snapshot.title.endedBy', { name: ending.by.name }) : t('overview:snapshot.title.ended')
    : ending.cause === 'window-closed' ? t('overview:snapshot.title.windowClosed')
    : ending.cause === 'process-exited' ? t('overview:snapshot.title.processExited')
    : event.outcome === 'done' ? t('overview:snapshot.title.completed')
    : event.outcome === 'failed' ? t('overview:snapshot.title.failed')
    : event.outcome === 'escalated' ? t('overview:snapshot.title.escalated')
    : event.outcome === 'handed-off' ? t('overview:snapshot.title.handedOff')
    : event.outcome === 'stopped' ? t('overview:snapshot.title.stopped') : t('overview:snapshot.title.incomplete')
  const counts = { input: stats.tokens?.input ?? 0, output: stats.tokens?.output ?? 0, cache: (stats.tokens?.cacheRead ?? 0) + (stats.tokens?.cacheWrite ?? 0) }
  const parts = TOKEN_PARTS.map(part => ({ ...part, count: counts[part.series], color: palette[part.series] }))
  const bold = <b className="font-mono" style={{ fontWeight: 650, color: 'var(--text-primary)' }} />
  const swatch = (color: string) => <i style={{ width: 8, height: 8, borderRadius: 2, background: color }} />
  return <div data-chat-event="snapshot" data-snapshot-trigger={event.trigger} data-expanded={expanded || undefined} style={{ display: 'flex', flexDirection: 'column', gap: expanded ? 12 : 9, border: `1px ${automatic ? 'dashed' : 'solid'} var(--border-${expanded ? 'strong' : 'subtle'})`, background: expanded ? 'linear-gradient(180deg, var(--surface-2), var(--surface-1))' : 'var(--surface-1)', borderRadius: 12, padding: expanded ? '10px 12px 12px' : '9px 12px' }} data-testid="chat-event-snapshot">
    <button type="button" aria-expanded={expanded} className={`flex items-center text-left ${FOCUS_RING}`} onClick={() => setExpanded(!expanded)} style={{ gap: 7, fontSize: 11, color: 'var(--text-muted)' }}><Stack size={13} style={{ color: 'var(--focus-blue)' }} /><span style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--text-primary)' }}>{title}</span>{event.trigger !== 'final' && <span>{automatic ? t('overview:snapshot.trigger.automatic') : t('overview:snapshot.trigger.manual')}</span>}<time className="ml-auto font-mono" style={{ fontSize: 10 }}>{time(event.at)}</time>{expanded ? <CaretDown size={12} /> : <CaretRight size={12} />}</button>
    {!expanded && <div data-snapshot-summary className="flex flex-wrap" style={{ gap: 6 }}>
      {percent !== undefined && event.trigger !== 'final' && <span style={pill}><ContextRing percent={percent} /><b className="font-mono" style={{ fontWeight: 650, color: 'var(--text-primary)' }}>{percent}%</b></span>}
      <span style={pill}><b className="font-mono" style={{ fontWeight: 650, color: 'var(--text-primary)' }}>{event.trigger === 'final' ? t('overview:snapshot.summary.tokensTotal', { tokens: tokens(total) }) : tokens(total)}</b></span>
      {event.trigger !== 'final' && event.compactedTo === undefined && <span className="font-mono" style={{ ...pill, background: 'transparent', border: '1px solid var(--border-subtle)', fontSize: 10.5 }}>{delta}</span>}
      {stats.cost && event.compactedTo === undefined && <span style={pill}><Trans ns="overview" i18nKey="snapshot.summary.cost" values={{ cost: `~$${stats.cost.usd.toFixed(2)}` }} components={{ b: bold }} /></span>}
      {event.compactedTo !== undefined && <span className="font-mono" style={{ ...pill, background: 'transparent', border: '1px solid var(--border-subtle)', fontSize: 10.5 }}>{t('overview:snapshot.summary.compacted', { before: tokens(stats.context?.used ?? 0), after: tokens(event.compactedTo) })}</span>}
    </div>}
    {expanded && <>
      {event.trigger === 'final' && <p style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('overview:snapshot.explanation')}</p>}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${stats.cost || stats.costAbsentReason === 'account' ? 4 : 3}, minmax(0, 1fr))`, gap: 6 }}>
        <Tile id="Context" label={t('overview:snapshot.tiles.context')} value={percent === undefined ? '—' : <><ContextRing percent={percent} size={20} />{percent}%</>} sub={stats.context ? t('overview:snapshot.tiles.contextUsage', { used: tokens(stats.context.used), window: tokens(stats.context.window) }) : t('overview:snapshot.tiles.windowUnknown')} />
        <Tile id="Tokens" label={t('overview:snapshot.tiles.tokens')} value={tokens(total)} sub={delta} subIsChange={!!previous} />
        {stats.cost ? <Tile id="Cost" label={t('overview:snapshot.tiles.cost')} value={`~$${stats.cost.usd.toFixed(2)}`} sub={t('overview:snapshot.tiles.costChange', { change: `${costDelta >= 0 ? '+' : ''}$${costDelta.toFixed(2)}` })} /> : stats.costAbsentReason === 'account' ? <Tile id="Cost" label={t('overview:snapshot.tiles.cost')} wrap muted value="—" sub={t('overview:snapshot.tiles.costAccount', { provider: String(stats.costAbsentProvider) })} /> : null}
        <Tile id="Running" label={t('overview:snapshot.tiles.running')} value={formatAgentDuration(Date.parse(event.at) - Date.parse(stats.startedAt))} sub={t('overview:snapshot.tiles.runningSince', { time: time(stats.startedAt) })} />
      </div>
      <div className="flex flex-col" style={{ gap: 6 }}><span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>{t('overview:snapshot.mix.title')}</span>
        <div data-token-mix className="flex overflow-hidden" style={{ height: 10, gap: 2, borderRadius: 5 }} data-testid="token-mix">{parts.filter(part => part.count > 0).map(part => <Tooltip key={part.id} label={t(part.tooltip, { amount: part.count.toLocaleString() })}><span data-token-segment={part.id} style={{ background: part.color, flex: part.count, minWidth: 2 }} data-testid={part.id == null ? undefined : 'token-segment-' + String(part.id)} /></Tooltip>)}</div>
        <div className="flex flex-wrap" style={{ gap: 12, fontSize: 10.5, color: 'var(--text-muted)' }}>{parts.map(part => <span key={part.id} className="inline-flex items-center gap-1">{swatch(part.color)}<Trans ns="overview" i18nKey={part.legend} values={{ amount: tokens(part.count), read: tokens(stats.tokens?.cacheRead ?? 0), write: tokens(stats.tokens?.cacheWrite ?? 0) }} components={{ b: <b className="font-mono" style={{ fontWeight: 600, color: 'var(--text-primary)' }} />, em: <em className="font-mono" style={{ fontSize: 10, fontStyle: 'normal' }} /> }} /></span>)}</div>
      </div>
      {tree.subAgents > 0 && <div className="flex flex-col" style={{ gap: 6, fontSize: 11, color: 'var(--text-secondary)' }}>
        <span style={{ fontSize: 10.5, fontWeight: 600 }}>{t('overview:snapshot.tree.title', { amount: tree.subAgents })}</span>
        <div className="flex items-center" style={{ gap: 10 }}><div className="flex overflow-hidden" style={{ flex: 1, height: 10, gap: 2, borderRadius: 5 }}><span style={{ background: palette.input, flex: total }} /><span style={{ background: SUB_AGENT_FILL, flex: Math.max(0, tree.tokens - total) }} /></div><span>{tree.costUsd
          ? <Trans ns="overview" i18nKey="snapshot.tree.totalWithCost" values={{ tokens: tokens(tree.tokens), cost: formatEstimatedCost(tree.costUsd) }} components={{ b: bold }} />
          : <Trans ns="overview" i18nKey="snapshot.tree.total" values={{ tokens: tokens(tree.tokens) }} components={{ b: bold }} />}</span></div>
        <div className="flex flex-wrap" style={{ gap: 12, fontSize: 10.5, color: 'var(--text-muted)' }}>
          <span className="inline-flex items-center gap-1">{swatch(palette.input)}<Trans ns="overview" i18nKey="snapshot.tree.legend.self" values={{ amount: tokens(total) }} components={{ b: bold }} /></span>
          <span className="inline-flex items-center gap-1">{swatch(SUB_AGENT_FILL)}<Trans ns="overview" i18nKey="snapshot.tree.legend.subAgents" values={{ amount: tokens(Math.max(0, tree.tokens - total)) }} components={{ b: bold }} /></span>
          {tree.notMetered > 0 && <i>{t('overview:snapshot.tree.notMetered', { count: tree.notMetered })}</i>}
        </div>
      </div>}
      <div className="flex flex-wrap" style={{ gap: '6px 14px', borderTop: '1px solid var(--border-subtle)', paddingTop: 8, fontSize: 10.5, color: 'var(--text-muted)' }}><span className="font-mono">{stats.models.join(', ')}</span><span>{t('overview:snapshot.footer.messages', { count: stats.messages.user, agent: stats.messages.agent })}</span><span>{t('overview:snapshot.footer.toolCalls', { count: stats.toolCalls })}</span></div>
    </>}
  </div>
}
