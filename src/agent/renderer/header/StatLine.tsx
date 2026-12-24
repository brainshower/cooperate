import { useRef } from 'react'
import { ChartPieSlice } from '@phosphor-icons/react'
import type { AgentStats } from '../../../shared/agentOverview'
import { formatTokenCount } from '../../../shared/agentFormat'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { FOCUS_RING } from './focusRing'
import { jumpTo } from '../chatJump'
import { useCodingStore } from '../codingStore'
import { useT } from '../../../renderer/i18n'

export function ContextRing({ percent, size = 12 }: { percent: number; size?: 12 | 20 }) {
  const radius = size === 20 ? 8.5 : 5
  const strokeWidth = size === 20 ? 3 : 2
  const circumference = 2 * radius * Math.PI
  return <svg data-context-ring width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" style={{ color: size === 20 ? 'var(--text-secondary)' : undefined, flexShrink: 0, transform: 'rotate(-90deg)' }}>
    <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={strokeWidth} opacity=".22" />
    <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeDasharray={`${Math.min(100, Math.max(0, percent)) / 100 * circumference} ${circumference}`} strokeLinecap="round" />
  </svg>
}
export function StatLine({ actorId, stats, closed = false, narrow = false }: { actorId: string; stats: AgentStats; closed?: boolean; narrow?: boolean }) {
  const t = useT()
  const panel = useCodingStore(state => state.panels[actorId.split(':').slice(2).join(':')])
  const final = panel?.messages.slice().reverse().find(row => row.type === 'event' && row.event.kind === 'snapshot' && row.event.trigger === 'final')
  const ref = useRef<HTMLButtonElement>(null)
  if (!stats.tokens) return null
  const percent = stats.context ? Math.round(stats.context.used / stats.context.window * 100) : undefined
  const enabled = !closed || !!final
  const take = async () => {
    if (!enabled) return
    const id = closed ? final?.id : (await window.electronAPI.agentSnapshotStats(actorId)).entryId
    if (!id) return
    const jump = () => jumpTo(ref.current, transcript => [...transcript.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.getAttribute('data-message-id') === id) ?? null)
    if (!jump()) {
      const host = ref.current?.closest('[data-cate-agent-host]')
      if (host) {
        const observer = new MutationObserver(() => { if (jump()) observer.disconnect() })
        observer.observe(host, { childList: true, subtree: true })
        setTimeout(() => observer.disconnect(), 2000)
      }
    }
  }
  const content = <>
    {percent !== undefined && <><ContextRing percent={percent} /><span style={{ color: 'var(--text-primary)', fontWeight: percent >= 85 ? 800 : 600 }}>{percent}%</span></>}
    {narrow
      ? percent === undefined && <ChartPieSlice size={12} aria-hidden="true" />
      : <>{percent !== undefined && <span style={{ color: 'var(--text-muted)' }}>·</span>}<span>{formatTokenCount(stats.tokens.total)}</span></>}
  </>
  const style = { display: 'inline-flex', alignItems: 'center', gap: 5, height: 20, padding: '0 7px', borderRadius: 9, flexShrink: 0, fontSize: 10.5, fontWeight: (percent ?? 0) >= 85 ? 800 : 400, border: `1px solid var(--border-${(percent ?? 0) >= 85 ? 'strong' : 'subtle'})`, color: (percent ?? 0) >= 85 ? 'var(--text-primary)' : 'var(--text-secondary)', background: 'var(--surface-1)' }
  const label = closed ? t('overview:header.stats.goToFinal') : t('overview:header.stats.takeSnapshot')
  if (!enabled) return <span data-stat-line data-testid="stat-line" className="font-mono" style={style}>{content}</span>
  return <Tooltip label={label}><button ref={ref} data-stat-line data-testid="stat-line" aria-label={label} type="button" onClick={() => void take()} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void take() } }} className={`pi-stat-line font-mono ${FOCUS_RING}`} style={style}>{content}</button></Tooltip>
}
