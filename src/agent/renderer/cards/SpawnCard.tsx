import { ArrowSquareOut, Sparkle, XCircle } from '@phosphor-icons/react'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { revealPanel } from '../../../renderer/lib/workspace/panelReveal'
import type { ChatEvent } from '../../../shared/chatEvents'
import { useCodingStore, type ToolMessage } from '../codingStore'
import { StatusDot } from '../status/StatusDot'
import { formatTime } from '../chatShared'
import { eventShell } from './ReturnCard'
import { useT } from '../../../renderer/i18n'
import type { AppKey } from '../../../shared/i18n'

type Worker = Extract<ChatEvent, { kind: 'spawn' }>['workers'][number] & { panelId?: string }
/** Reasons a person reads, by the result's code. Any other reason is the stored text: it is
 *  written for the agent that asked, or comes from an event saved before codes were kept. */
const REASON_KEYS: Record<string, AppKey> = {
  'spawn-declined': 'context:spawn.reason.declined',
  'provider-unavailable': 'context:spawn.reason.noProvider',
}
export function SpawnCard({ msg }: { msg: ToolMessage }) {
  const t = useT()
  const workspaces = useAgentOverviewStore(state => state.workspaces)
  const panels = useCodingStore(state => state.panels)
  let workers: Worker[] | undefined
  for (const panel of Object.values(panels).filter(panel => panel.messages.includes(msg))) {
    const found = panel.messages.find(row => row.type === 'event' && row.event.kind === 'spawn' && row.event.toolCallId === msg.toolCallId)
    if (found?.type === 'event' && found.event.kind === 'spawn') { workers = found.event.workers; break }
  }
  try { workers ??= JSON.parse(msg.result ?? msg.error ?? '{}').spawnResults } catch { /* Streaming tool. */ }
  const pending = !workers && msg.status === 'running'
  workers ??= ((msg.args as { workers?: Array<{ name?: string; role?: string; goal?: string }> })?.workers ?? []).map(worker => ({ name: worker.name ?? worker.role ?? t('context:defaults.workerName'), role: worker.role ?? '', goal: worker.goal ?? '', started: false, reason: msg.error ?? (pending ? undefined : msg.result ?? t('overview:events.spawn.couldNotStart')) }))
  const count = workers.filter(worker => worker.started).length
  return <div data-spawn-card style={eventShell} data-testid="spawn-card">
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, letterSpacing: .3, fontWeight: 650, color: 'var(--text-secondary)' }}><Sparkle size={13} style={{ color: count === workers.length ? 'var(--focus-blue)' : 'var(--text-muted)' }} />{pending ? t('overview:events.spawn.starting') : count === workers.length ? t('overview:events.spawn.all', { count }) : t('overview:events.spawn.some', { started: count, count: workers.length })}<time className="ml-auto font-mono" style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-muted)' }}>{msg.createdAt ? formatTime(msg.createdAt) : ''}</time></div>
    {workers.map((worker, index) => {
      const live = Object.values(workspaces).flat().find(overview => overview.actor.id === worker.actorId)
      const panelId = live?.actor.panelId ?? worker.panelId
      return <div key={worker.actorId ?? index} data-spawn-worker={worker.actorId} style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: 8, background: 'var(--surface-1)' }} data-testid={worker.actorId == null ? 'spawn-not-started-worker' : `spawn-worker-${worker.actorId}`}>
        <div className="flex items-center" style={{ gap: 7 }}><span>{worker.started ? <StatusDot status={live?.status ?? 'idle'} /> : <XCircle size={12} style={{ color: pending ? 'var(--text-muted)' : 'var(--status-failed)' }} />}</span><span style={{ fontSize: 12, fontWeight: 600, color: worker.started ? 'var(--text-primary)' : 'var(--text-muted)' }}>{worker.name}</span><span style={{ fontSize: 10.5, fontWeight: 450, color: 'var(--text-muted)' }}>{worker.role}</span>
          {worker.started && panelId && live && <button className="ml-auto inline-flex items-center gap-1" style={{ fontSize: 11, color: 'var(--focus-blue)' }} onClick={() => void revealPanel(live.actor.workspaceId, panelId)} data-testid="button">{t('overview:actions.goToWindow')} <ArrowSquareOut size={12} /></button>}
          {!worker.started && !pending && <span className="ml-auto" style={{ color: 'var(--status-failed)', fontSize: 11 }}>{t('overview:events.spawn.notStarted', { reason: worker.code && Object.hasOwn(REASON_KEYS, worker.code) ? t(REASON_KEYS[worker.code]) : worker.reason ?? '' })}</span>}
        </div><div style={{ paddingLeft: 15, fontSize: 11.5, color: 'var(--text-secondary)' }}>{worker.goal}</div>
      </div>
    })}
  </div>
}
