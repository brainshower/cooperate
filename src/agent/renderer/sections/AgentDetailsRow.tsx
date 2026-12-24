import { useCodingStore } from '../codingStore'
import { jumpTo, transcriptFor } from '../chatJump'
// Build Spec C-13 / C-14 — the Sub-agents section (REQ-033). One row per direct
// sub-agent, in the overview's order; a row expands to its record and actions.
// Rows offer Go to window / Reopen window and Pause / Resume — never Stop.

import { useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode } from 'react'
import { ArrowSquareOut, CaretRight, CheckCircle, Hourglass, Pause, Play, TerminalWindow, XCircle } from '@phosphor-icons/react'
import type { AgentOverview, AgentStatus, FailureSource, SubAgentSummary } from '../../../shared/agentOverview'
import type { PauseState } from '../../../shared/teams'
import { formatAgentDuration, formatTokenCount } from '../../../shared/agentFormat'
import { shownActivity, shownFailureText } from '../../../shared/agentActivity'
import { usePauseStore } from '../../../renderer/stores/pauseStore'
import { useAppStore } from '../../../renderer/stores/appStore'
import { dismissNeedsYou, useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { revealInterrupt } from '../../../renderer/interrupts/NeedsInputSection'
import { revealPanel } from '../../../renderer/lib/workspace/panelReveal'
import { NeedsYouPill } from '../../../renderer/panels/NeedsYouPill'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { StatusDot, statusColorToken } from '../status/StatusDot'
import { ActivityGlyph } from '../header/AgentHeader'
import { quietDuration, useNow, useElementWidth } from '../header/agentHeaderHooks'
import { FOCUS_RING } from '../header/focusRing'
import { performAction, subAgentWindowAction } from './navigation'
import { t as translate, type AppKey } from '../../../shared/i18n'
import { shownText } from '../../../shared/i18n/messageError'
import { useT } from '../../../renderer/i18n'
import { outcomeWord } from '../status/StatusChip'

const FAILURE_HEADING_KEYS: Record<FailureSource, AppKey> = {
  reported: 'overview:failure.heading.reported', 'turn-error': 'overview:failure.heading.turnError', 'tool-call': 'overview:failure.heading.toolCall',
}
/** The heading over a failure's text: "Why it failed" and where the reason came from. */
export const failureHeading = (source: FailureSource): string => translate(FAILURE_HEADING_KEYS[source])
export const cannotReopenSubAgent = (): string => translate('overview:subAgents.cannotReopen')

/** REQ-033 AC11: the row's pause button acts on the actor scope only. */
export function subAgentPauseControl(agent: { actor: { id: string } }, pause: PauseState, ancestors: { id: string; name: string }[]):
  { action: 'pause' | 'resume'; enabled: boolean; tooltip?: string } {
  if (pause.actors.includes(agent.actor.id)) return { action: 'resume', enabled: true }
  const ancestor = ancestors.find(candidate => pause.actors.includes(candidate.id))
  if (ancestor) return { action: 'resume', enabled: false, tooltip: translate('overview:subAgents.pause.withAncestor', { name: ancestor.name }) }
  if ([agent.actor.id, ...ancestors.map(candidate => candidate.id)].some(id => pause.teams.includes(id))) return { action: 'resume', enabled: false, tooltip: translate('overview:subAgents.pause.withTeam') }
  if (pause.workspace) return { action: 'resume', enabled: false, tooltip: translate('overview:subAgents.pause.withWorkspace') }
  return { action: 'pause', enabled: true }
}

export function SmallChip({ tone, children, dashed = false }: { tone: 'failed' | 'muted' | 'pause' | AgentStatus; children: React.ReactNode; dashed?: boolean }) {
  const base = { display: 'inline-flex', alignItems: 'center', gap: 4, height: 16, padding: '0 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, whiteSpace: 'nowrap' as const, flexShrink: 0 }
  const style = tone === 'failed' ? { color: 'var(--status-failed)', background: 'color-mix(in srgb, var(--status-failed) 13%, transparent)' }
    : tone === 'muted' ? { color: 'var(--text-muted)', background: 'var(--surface-hover)', fontWeight: 550 }
      : tone === 'pause' ? { color: 'var(--text-secondary)', background: 'var(--surface-3)', border: `1px ${dashed ? 'dashed' : 'solid'} var(--border-subtle)`, fontWeight: 500 }
        : { color: statusColorToken(tone), background: `color-mix(in srgb, ${statusColorToken(tone)} 13%, transparent)` }
  return <span data-small-chip={tone} data-testid={`small-chip-${tone}`} style={{ ...base, ...style }}>{children}</span>
}

export function SubAgentRow({ agent, parent, workspaceId, pause, ancestors, expanded, onToggle, readableHistory = false, onContextMenu, nameContent }: {
  agent: SubAgentSummary
  parent: AgentOverview
  workspaceId: string
  pause: PauseState
  ancestors: { id: string; name: string }[]
  expanded: boolean
  onToggle: () => void
  readableHistory?: boolean
  onContextMenu?: MouseEventHandler<HTMLDivElement>
  nameContent?: ReactNode
}) {
  const t = useT()
  const now = useNow()
  const [rowRef, rowWidth] = useElementWidth<HTMLDivElement>()
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? '')
  const questions = useInterruptStore(state => state.pending).filter(record => record.state === 'pending' && !record.mergedInto && record.actor.id === agent.actor.id)
  const closed = agent.status === 'closed'
  const [navigationError, setNavigationError] = useState<string>()
  const [opening, setOpening] = useState(false)
  const openingRef = useRef(false)
  const reachable = agent.windowOpen || agent.canReopen
  const goLabel = agent.windowOpen ? t('overview:actions.goToWindow') : t('overview:actions.reopenWindow')
  const quiet = quietDuration(agent.lastActivityAt, agent.stalled, now)
  const goTo = (event: React.SyntheticEvent) => {
    event.stopPropagation()
    if (openingRef.current) return
    openingRef.current = true; setOpening(true); setNavigationError(undefined)
    const failed = (error?: unknown) => {
      setNavigationError(error instanceof Error ? shownText(error.message) : agent.windowOpen ? t('overview:subAgents.openFailed') : cannotReopenSubAgent())
      if (!expanded) onToggle()
    }
    void performAction(subAgentWindowAction(agent), { workspaceId, rootPath, agentPanelId: parent.actor.panelId })
      .then(ok => { if (!ok) failed() }).catch(failed)
      .finally(() => { openingRef.current = false; setOpening(false) })
  }

  const label = agent.status === 'needs-input'
    ? <NeedsYouPill narrow={rowWidth > 0 && rowWidth < 250} onDismiss={() => { void dismissNeedsYou({ actorId: agent.actor.id, workspaceId }) }} onClick={event => {
      // REQ-033 AC9: reveal the question; the row neither expands nor collapses.
      event.stopPropagation()
      if (questions.length) void revealInterrupt(questions[0].id)
      else if (agent.actor.panelId) void revealPanel(workspaceId, agent.actor.panelId)
    }} />
    : agent.status === 'waiting-on-user' ? <button type="button" className="min-w-0 truncate whitespace-nowrap text-muted" style={{ fontSize: 12, fontWeight: 400, flexShrink: 1 }} onClick={event => { event.stopPropagation(); if (questions.length) void revealInterrupt(questions[0].id) }}>{t('overview:status.name.waitingOnUser')}</button>
    : agent.status === 'failed' ? <SmallChip tone="failed">{t('overview:subAgents.failed')}</SmallChip>
      : closed && agent.outcome ? <SmallChip tone={agent.outcome === 'failed' ? 'failed' : 'muted'}>{outcomeWord(agent.outcome)}</SmallChip>
        : agent.pause ? <SmallChip tone="pause" dashed={agent.pause === 'pausing'}>{agent.pause === 'pausing' ? t('workspace:team.pause.pausing') : t('workspace:team.pause.paused')}</SmallChip>
          : null

  return (
    <div ref={rowRef} data-sub-agent-row={agent.actor.id} data-expanded={expanded ? 'true' : undefined}
      style={expanded ? { borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border-subtle)', margin: '2px 0' } : undefined} data-testid={agent.actor.id == null ? undefined : 'sub-agent-row-' + String(agent.actor.id)}>
      <div
        role="button"
        data-testid="sub-agent-toggle"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggle}
        onContextMenu={onContextMenu}
        onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onToggle() } }}
        className={`pi-row flex min-w-0 cursor-pointer items-center ${FOCUS_RING}`}
        style={{ height: 30, gap: 7, padding: '0 6px 0 8px', borderRadius: expanded ? '8px 8px 0 0' : 7 }}
      >
        <StatusDot status={closed ? 'closed' : agent.status} />
        <Tooltip label={agent.actor.name}>
          <span data-sub-agent-name className="min-w-0 flex-1 truncate" style={{ minWidth: agent.status === 'waiting-on-user' ? 70 : 50, flexShrink: 0, paddingRight: 20, fontSize: 12, fontWeight: closed ? 550 : 600, color: closed && !readableHistory ? 'var(--text-muted)' : 'var(--text-primary)' }}>{nameContent ?? agent.actor.name}</span>
        </Tooltip>
        {agent.actor.host === 'terminal' && <TerminalWindow data-terminal-glyph size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />}
        {label}
        {quiet != null && <Tooltip label={t('overview:timing.quiet', { duration: formatAgentDuration(quiet) })}><span data-stall-hourglass className="inline-flex flex-shrink-0"><Hourglass size={10} style={{ color: 'var(--text-secondary)' }} /></span></Tooltip>}
        <span className="ml-auto flex flex-shrink-0 items-center" style={{ gap: 4 }}>
          {reachable && (
            <Tooltip label={goLabel}>
              <span className="inline-flex h-[22px] w-[22px] shrink-0">
              <button type="button" aria-label={goLabel} disabled={opening} aria-busy={opening} data-go-to-shortcut onClick={goTo} className={`pi-row-hover items-center justify-center ${FOCUS_RING}`}
                style={{ width: 22, height: 22, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--surface-3)', color: 'var(--text-primary)' }} data-testid="go-to-shortcut">
                <ArrowSquareOut size={12} />
              </button>
              </span>
            </Tooltip>
          )}
          <CaretRight size={12} style={{ color: 'var(--text-muted)', transform: expanded ? 'rotate(90deg)' : undefined }} />
        </span>
      </div>
      {expanded && <SubAgentBody agent={agent} now={now} quiet={quiet} pause={pause} ancestors={ancestors} workspaceId={workspaceId} goTo={goTo} goLabel={goLabel} reachable={reachable} opening={opening} />}
      {navigationError && <div role="alert" data-navigation-error className="px-3 pb-2 text-xs text-red-400">{navigationError}</div>}
    </div>
  )
}

function SubAgentBody({ agent, now, quiet, pause, ancestors, workspaceId, goTo, goLabel, reachable, opening }: {
  agent: SubAgentSummary
  now: number
  quiet: number | null
  pause: PauseState
  ancestors: { id: string; name: string }[]
  workspaceId: string
  goTo: (event: React.SyntheticEvent) => void
  goLabel: string
  reachable: boolean
  opening: boolean
}) {
  const t = useT()
  const closed = agent.status === 'closed'
  const since = now - Date.parse(agent.since)
  const tokens = agent.notMetered ? t('overview:subAgents.meta.notMetered') : t('overview:subAgents.meta.tokens', { tokens: formatTokenCount(agent.tokens?.total ?? 0) })
  const meta = closed
    ? [t('overview:subAgents.meta.closed', { duration: formatAgentDuration(since, { ended: true }) }), tokens, t('overview:subAgents.meta.ran', { duration: formatAgentDuration(Date.parse(agent.since) - Date.parse(agent.startedAt)) })]
    : [quiet != null ? t('overview:timing.quiet', { duration: formatAgentDuration(quiet) }) : t('overview:subAgents.meta.inState', { duration: formatAgentDuration(since) }), tokens, t('overview:subAgents.meta.age', { duration: formatAgentDuration(now - Date.parse(agent.startedAt)) })]
  const activityColor = agent.status === 'needs-input' ? 'var(--status-needs-input)' : agent.status === 'failed' ? 'var(--status-failed)' : 'var(--text-muted)'
  const activity = shownActivity(agent)
  const showFailure = agent.failure && (agent.status === 'failed' || agent.outcome === 'failed')
  const control = closed ? null : subAgentPauseControl(agent, pause, ancestors)
  const setPaused = (paused: boolean) => void window.electronAPI.pauseSet({ workspaceId, scope: { actor: agent.actor.id }, paused })
    .then(next => usePauseStore.getState().put(workspaceId, next)).catch(() => {})
  const pauseLabel = control?.action === 'pause' ? t('workspace:team.tree.pause') : t('workspace:team.tree.resume')
  const failureBlock = agent.failure && (
    <div data-row-failure data-testid="row-failure" className="flex flex-col" style={{ gap: 5, ...(agent.result?.outcome === 'failed' ? {} : { border: '1px solid var(--border-subtle)', background: 'var(--surface-1)', borderRadius: 7, padding: '7px 8px' }) }}>
      <div style={{ fontSize: 10, fontWeight: 650, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--status-failed)' }}>{failureHeading(agent.failure.source)}</div>
      <pre className="font-mono" style={{ margin: 0, fontSize: 10.5, whiteSpace: 'pre-wrap', background: 'var(--surface-0)', borderRadius: 6, padding: '6px 7px', color: 'var(--text-secondary)' }}>{shownFailureText(agent.failure)}</pre>
    </div>
  )
  return (
    <div data-sub-agent-body className="flex flex-col" style={{ gap: 7, padding: '2px 10px 10px 23px' }} onClick={event => event.stopPropagation()}>
      {agent.goal && <div data-row-goal style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{agent.goal}</div>}
      {activity && (
        <div data-row-activity className="flex items-start" style={{ gap: 6, fontSize: 11, lineHeight: 1.4, color: activityColor }}>
          <span style={{ marginTop: 2 }}><ActivityGlyph kind={agent.activityKind} /></span>
          <span style={{ overflowWrap: 'anywhere' }}>{agent.status === 'needs-input' ? t('overview:subAgents.quotedActivity', { text: activity }) : activity}</span>
        </div>
      )}
      <div data-row-meta className="flex flex-wrap font-mono" style={{ columnGap: 10, fontSize: 10, color: 'var(--text-muted)' }}>
        {meta.map(item => <span key={item}>{item}</span>)}
      </div>
      {agent.result && (
        <div data-row-result data-testid="row-result" className="flex flex-col" style={{ gap: 5, border: '1px solid var(--border-subtle)', background: 'var(--surface-1)', borderRadius: 7, padding: '7px 8px' }}>
          <div className="flex items-center" style={{ gap: 5, fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--text-muted)' }}>
            {agent.result.outcome === 'failed' ? <XCircle size={12} style={{ color: 'var(--status-failed)' }} /> : <CheckCircle size={12} />}
            {t('overview:subAgents.result', { outcome: outcomeWord(agent.result.outcome) })}
          </div>
          <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{agent.result.summary}</div>
          {showFailure && agent.result.outcome === 'failed' && failureBlock}
        </div>
      )}
      {showFailure && agent.result?.outcome !== 'failed' && failureBlock}
      <div className="flex flex-wrap items-center" style={{ gap: 5 }}>
        <EventJumpActions agent={agent} />
        {reachable && (
          <button type="button" data-go-to-button disabled={opening} aria-busy={opening} onClick={goTo} className={`inline-flex items-center ${FOCUS_RING}`}
            style={{ height: 22, padding: '0 8px', gap: 5, borderRadius: 6, fontSize: 11, fontWeight: 550, background: 'var(--surface-4)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }} data-testid="go-to-button">
            <ArrowSquareOut size={12} />{goLabel}
          </button>
        )}
        {control && (
          <Tooltip label={control.tooltip ?? pauseLabel}>
            {/* A disabled button gets no hover; its wrapper carries the tooltip. */}
            <span data-row-pause-wrap={control.action} className="inline-flex"><button type="button" data-row-pause={control.action} data-testid={`row-pause-${control.action}`} aria-label={pauseLabel} disabled={!control.enabled}
              onClick={() => setPaused(control.action === 'pause')} className={`inline-flex items-center ${FOCUS_RING}`}
              style={{ height: 22, padding: '0 6px', borderRadius: 6, background: 'var(--surface-4)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)', ...(control.enabled ? {} : { opacity: 0.4, cursor: 'default', pointerEvents: 'none' }) }}>
              {control.action === 'pause' ? <Pause size={12} /> : <Play size={12} />}
            </button></span>
          </Tooltip>
        )}
      </div>
      {!reachable && closed && (
        <div data-cannot-reopen style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, fontSize: 10.5, color: 'var(--text-muted)' }}>{cannotReopenSubAgent()}</div>
      )}
    </div>
  )
}

const JUMP_KINDS = ['spawn', 'return'] as const

function EventJumpActions({ agent }: { agent: SubAgentSummary }) {
  const t = useT()
  const panels = useCodingStore(state => state.panels)
  const ref = useRef<HTMLSpanElement>(null)
  const [available, setAvailable] = useState({ spawn: false, return: false })
  useLayoutEffect(() => {
    const transcript = transcriptFor(ref.current)
    const spawn = !!transcript && [...transcript.querySelectorAll('[data-spawn-worker], [data-work-mark] [data-tool-call-id]')].some(row =>
      row.getAttribute('data-spawn-worker') === agent.actor.id || row.getAttribute('data-tool-call-id') === agent.spawnEvent?.toolCallId)
    const returned = !!transcript && [...transcript.querySelectorAll('[data-message-id]')].some(row => row.getAttribute('data-message-id') === agent.returnEvent?.entryId)
    setAvailable(old => old.spawn === spawn && old.return === returned ? old : { spawn, return: returned })
  }, [panels, agent.actor.id, agent.spawnEvent?.toolCallId, agent.returnEvent?.entryId])
  return <span ref={ref} className="inline-flex gap-1">{JUMP_KINDS.map(kind => {
    const id = kind === 'spawn' ? agent.spawnEvent?.toolCallId : agent.returnEvent?.entryId
    if (!id) return null
    const loaded = available[kind]
    const label = kind === 'spawn' ? t('overview:subAgents.jump.spawn') : t('overview:subAgents.jump.return')
    return <Tooltip key={kind} label={loaded ? label : t('overview:subAgents.jump.notLoaded')}><span><button aria-label={label} disabled={!loaded} className={FOCUS_RING} style={{ height: 22, width: 24, borderRadius: 6, background: 'var(--surface-4)', border: '1px solid var(--border-strong)', color: 'var(--text-primary)', opacity: loaded ? 1 : .4 }}
      onClick={event => jumpTo(event.currentTarget, transcript => [...transcript.querySelectorAll<HTMLElement>(kind === 'spawn' ? '[data-spawn-worker], [data-work-mark] [data-tool-call-id]' : '[data-message-id]')].find(row => (kind === 'spawn' && row.dataset.toolCallId === id) || row.getAttribute(kind === 'spawn' ? 'data-spawn-worker' : 'data-message-id') === (kind === 'spawn' ? agent.actor.id : id)) ?? null)}>{kind === 'spawn' ? t('overview:subAgents.jump.spawnLetter') : t('overview:subAgents.jump.returnLetter')}</button></span></Tooltip>
  })}</span>
}
