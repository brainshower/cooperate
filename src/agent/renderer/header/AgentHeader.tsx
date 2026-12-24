import { answerSurface } from '../../../renderer/interrupts/interruptSurface'
import { useWindowPanelStore } from '../../../renderer/stores/windowPanelStore'
import { useAppStore } from '../../../renderer/stores/appStore'
import { RoleChip } from './RoleChip'
import { StatLine } from './StatLine'
import { useCodingStore } from '../codingStore'
import { unreachableSentence } from '../modelServerUnreachable'
// The canvas status row and the Voice view's stacked agent header.

import { useState, type ReactNode } from 'react'
import { ListBullets, Globe, Hourglass, Kanban, PencilSimple, Target, TerminalWindow, FileText } from '@phosphor-icons/react'
import type { ActivityKind, AgentOverview } from '../../../shared/agentOverview'
import { formatAgentDuration } from '../../../shared/agentFormat'
import { shownActivity } from '../../../shared/agentActivity'
import { StatusChip } from '../status/StatusChip'
import { StatusDot } from '../status/StatusDot'
import { NeedsYouPill } from '../../../renderer/panels/NeedsYouPill'
import { ActorPauseLabel } from '../../../renderer/sidebar/TeamPauseControl'
import { revealInterrupt } from '../../../renderer/interrupts/NeedsInputSection'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { failureRow, finalAssistantRow, jumpTo } from '../chatJump'
import { GoalEditor } from './GoalEditor'
import { quietDuration, useActorInterrupts, useNow } from './agentHeaderHooks'
import { FOCUS_RING } from './focusRing'
import { Trans } from 'react-i18next'
import { useT } from '../../../renderer/i18n'
import { STATUS_NAME_KEYS } from '../status/StatusChip'

/** Build Spec B.2: tool glyphs are drawn for browsing, board, terminal, file and
 *  wait only; every other kind has none (Requirements §9 follow-up 1). */
export function ActivityGlyph({ kind, size = 12 }: { kind: ActivityKind | null; size?: number }) {
  const Icon = kind === 'browser' ? Globe : kind === 'board' ? Kanban : kind === 'terminal' ? TerminalWindow
    : kind === 'file' ? FileText : kind === 'wait' ? Hourglass : null
  return Icon ? <Icon data-activity-glyph={kind} size={size} style={{ color: 'var(--text-muted)', flexShrink: 0 }} /> : null
}

const mono = 'font-mono'

/** How the Voice view shows this agent's status (Voice Build Spec C-15). Display
 *  only: the derived status is untouched, and no other host passes it. */
export type HeaderDisplayStatus = { kind: 'finished' } | { kind: 'interrupted'; reason: string }

export function AgentHeader({ timeline, hideDetails, workspaceId, actorId, overview, chatRunning = false, narrow = false, stacked = false, readOnly = false, standalone = false, displayStatus, windowControls }: {
  timeline?: { open: boolean; toggle: () => void }
  hideDetails?: boolean
  workspaceId: string
  actorId?: string
  overview?: AgentOverview
  /** The chat's own turn state, for a chat with no overview: on a joined screen the
   *  turn runs on the server, so this computer's overviews don't list it (GAP-054). */
  chatRunning?: boolean
  narrow?: boolean
  stacked?: boolean
  readOnly?: boolean
  standalone?: boolean
  displayStatus?: HeaderDisplayStatus
  windowControls?: ReactNode
}) {
  const t = useT()
  const now = useNow()
  const interrupts = useActorInterrupts(actorId)
  const [editing, setEditing] = useState(false)
  const interrupted = displayStatus?.kind === 'interrupted' ? displayStatus.reason : null
  const target = interrupts[0] ? answerSurface(interrupts[0]).panelId : undefined
  const elsewhere = !!target && target !== overview?.actor.panelId
  const status = interrupted ? 'failed' : elsewhere ? 'waiting-on-user' : overview?.status ?? (chatRunning ? 'working' : 'idle')
  const localTargetName = useAppStore(state => target ? state.workspaces.find(w => w.id === workspaceId)?.panels[target]?.title : undefined)
  const remoteTargetName = useWindowPanelStore(state => state.panels.find(p => p.workspaceId === workspaceId && p.panelId === target)?.title)
  const targetName = localTargetName ?? remoteTargetName ?? interrupts[0]?.concernedWindow?.title ?? target
  const goal = overview?.goal ?? null
  const editable = standalone && !!overview && !!actorId && status !== 'closed' && !readOnly
  const closedFailed = status === 'closed' && overview?.outcome === 'failed'
  // A conversation cut off by a quit has no failed turn to point at.
  const failure = !interrupted && (status === 'failed' || closedFailed) ? overview?.failure : undefined
  const quiet = overview && actorId ? quietDuration(overview.lastActivityAt, overview.stalled, now) : null
  const sinceMs = overview ? now - Date.parse(overview.since) : 0

  const saveGoal = async (next: string) => {
    setEditing(false)
    if (actorId) await window.electronAPI.agentSetGoal(actorId, next).catch(() => {})
  }

  const statusMark = status === 'needs-input'
    ? <NeedsYouPill placement="status-line" panelId={overview?.actor.panelId} onClick={event => {
      event.stopPropagation()
      // REQ-027 AC10: a question-flag-only needs input has no interrupt to reveal.
      if (interrupts.length) void revealInterrupt(interrupts[0].id)
      else jumpTo(event.currentTarget, finalAssistantRow)
    }} />
    : status === 'waiting-on-user'
      ? <button type="button" data-status-chip={status} data-testid="status-chip" className="shrink-0" aria-label={t('overview:status.name.waitingOnUser')} onClick={event => { event.stopPropagation(); if (interrupts.length) void revealInterrupt(interrupts[0].id) }}>{narrow ? <StatusDot status={status} /> : <StatusChip status={status} />}</button>
    : narrow
      ? <Tooltip label={t(STATUS_NAME_KEYS[status])}><span data-status-chip={status} data-testid="status-chip" className="inline-flex flex-shrink-0 items-center" style={{ height: 20 }}><StatusDot status={status} /></span></Tooltip>
      : <span data-status-chip={status} data-testid="status-chip" className="inline-flex flex-shrink-0"><StatusChip status={status} outcome={overview?.outcome} display={displayStatus?.kind === 'finished' ? 'finished' : undefined} /></span>

  // A model server that couldn't be reached (C-8) is said in the card's plain
  // words, as a dropped connection (C-7) already is; the raw error stays in the
  // card's technical details.
  const unreachableRow = useCodingStore(state => {
    if (!actorId || !failure || overview?.activityKind !== 'error') return undefined
    const messages = state.panels[actorId.split(':').slice(2).join(':')]?.messages ?? []
    for (let i = messages.length - 1; i >= 0; i--) {
      const row = messages[i]
      // The chat's latest failure, when it is the one the header shows.
      if (row.type === 'system' && row.kind === 'error') return row.failureCode === 'providerUnreachable' && row.failingModel && row.text === failure.text ? row : undefined
    }
    return undefined
  })
  const plainFailure = unreachableRow?.type === 'system' && unreachableRow.failingModel
    ? unreachableSentence(t, unreachableRow.failingModel, unreachableRow.failurePlace, false) : null
  const activityText = interrupted ?? plainFailure ?? shownActivity(overview)
  const activity = activityText && (
    <Tooltip label={activityText}>
      <span data-header-activity className={`flex min-w-0 items-center ${standalone ? 'flex-1' : ''}`} style={{ gap: 6 }} data-testid="header-activity">
        <ActivityGlyph kind={interrupted ? null : overview?.activityKind ?? null} />
        <span className="min-w-0 truncate" style={{ fontSize: 11.5, lineHeight: '17.25px', color: interrupted ? 'var(--text-secondary)' : status === 'needs-input' ? 'var(--text-primary)' : overview?.activityKind === 'reply' ? 'var(--text-muted)' : 'var(--text-secondary)' }}>
          {activityText}
        </span>
      </span>
    </Tooltip>
  )

  const showTime = status !== 'idle' && (status !== 'failed' || standalone || quiet != null)
  const time = overview && showTime && (status === 'closed'
    ? <span data-header-time data-testid="header-time" className={`${mono} flex-shrink-0`} style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{formatAgentDuration(sinceMs, { ended: true })}</span>
    : quiet != null
      ? <Tooltip label={t('overview:timing.quietTooltip', { duration: formatAgentDuration(quiet) })}><span data-stall-chip className="inline-flex flex-shrink-0 items-center" style={{ height: 18, padding: '0 7px', gap: 4, borderRadius: 9, border: '1px dashed var(--border-strong)', background: 'var(--surface-3)', fontSize: 10.5, color: 'var(--text-secondary)' }} data-testid="stall-chip"><Hourglass size={10} />{t('overview:timing.quiet', { duration: formatAgentDuration(quiet) })}</span></Tooltip>
      : <span data-header-time data-testid="header-time" className={`${mono} flex-shrink-0`} style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{formatAgentDuration(sinceMs)}</span>)

  const whyFailed = failure && (
    <button type="button" data-why-failed className={`flex flex-shrink-0 items-center ${FOCUS_RING}`} style={{ gap: 4, fontSize: 11, color: 'var(--focus-blue)' }}
      onClick={event => { event.stopPropagation(); jumpTo(event.currentTarget, transcript => failureRow(transcript, failure)) }}>
      {t('overview:header.whyFailed')}
    </button>
  )

  // The Voice view keeps its goal and editor above the stacked status.
  const goalRow = standalone && (goal || (editing && editable)) && (
    <div data-testid="goal-row" className="pi-goal-row flex items-start" style={{ gap: 8 }}>
      <Target size={16} style={{ marginTop: 2, color: 'var(--text-muted)', flexShrink: 0 }} />
      {editing && editable
        ? <GoalEditor initial={goal ?? ''} onSave={saveGoal} onCancel={() => setEditing(false)} />
        : <>
          <Tooltip label={goal || t('overview:header.goal.placeholder')}>
            <span
              data-header-goal
              data-editable={editable ? 'true' : undefined}
              role={editable ? 'button' : undefined}
              tabIndex={editable ? 0 : undefined}
              onClick={editable ? event => { event.stopPropagation(); setEditing(true) } : undefined}
              onKeyDown={editable ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setEditing(true) } } : undefined}
              className={`pi-goal-text min-w-0 ${editable ? `cursor-text ${FOCUS_RING}` : ''}`}
              style={{ fontSize: 15, lineHeight: '20.7px', letterSpacing: -0.1, fontWeight: goal ? 600 : 400, color: goal ? 'var(--text-primary)' : 'var(--text-muted)',
                display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden', overflowWrap: 'anywhere' }} data-testid="header-goal"
            >
              {goal || t('overview:header.goal.placeholder')}
            </span>
          </Tooltip>
          {editable && (
            <button type="button" aria-label={t('overview:header.goal.edit')} className={`pi-goal-pencil ml-auto flex-shrink-0 ${FOCUS_RING}`} style={{ marginTop: 3, color: 'var(--text-muted)' }}
              onClick={event => { event.stopPropagation(); setEditing(true) }}>
              <PencilSimple size={13} />
            </button>
          )}
        </>}
    </div>
  )
  // The no-goal form (REQ-044 c4): the same pencil, at the right end of the
  // status line, always shown; it opens the editor with an empty field.
  const voiceGoalControl = !goal && !editing && editable && (
    <Tooltip label={t('overview:header.goal.set')}>
      <button type="button" aria-label={t('overview:header.goal.set')} data-goal-pencil="line" className={`flex flex-shrink-0 items-center ${FOCUS_RING}`} style={{ color: 'var(--text-muted)' }}
        onClick={event => { event.stopPropagation(); setEditing(true) }}>
        <PencilSimple size={13} />
      </button>
    </Tooltip>
  )

  const context = overview?.stats.context
  const showMeter = context && Math.round(100 * context.used / context.window) >= 85
  const statLine = actorId && overview && (!hideDetails || showMeter) && <StatLine actorId={actorId} stats={overview.stats} closed={status === 'closed' || readOnly} narrow={narrow || hideDetails} />
  const statusDetails = <>
    {statusMark}
    {elsewhere && <button type="button" className={standalone ? undefined : 'min-w-0 truncate'} style={{ fontSize: 11, color: 'var(--text-secondary)' }} onClick={() => { void revealInterrupt(interrupts[0].id) }}><Trans ns="overview" i18nKey="header.questionsOn" components={{ target: <span style={{ color: 'rgb(var(--agent-rgb))' }} />, name: <>{targetName}</> }} /></button>}
    {actorId && <RoleChip workspaceId={workspaceId} actorId={actorId} />}
    {actorId && <ActorPauseLabel workspaceId={workspaceId} actorId={actorId} />}
  </>

  if (!standalone) return (
    <div data-agent-header={status} data-testid="agent-header" data-header-line className="flex h-[35px] shrink-0 items-center gap-[9px] border-b border-subtle px-[11px]" style={{ background: 'var(--titlebar-bg)' }}>
      <div data-header-left data-testid="header-left" className="flex min-w-0 flex-1 items-center gap-2">
        {timeline && <button type="button" aria-label={t('agent:header.timeline')} aria-expanded={timeline.open} onClick={timeline.toggle}
          className={`${FOCUS_RING} grid size-[22px] shrink-0 place-items-center rounded-[7px] text-secondary hover:bg-hover-strong aria-expanded:bg-hover-strong aria-expanded:text-primary`}>
          <ListBullets size={13}/>
        </button>}
        {!hideDetails ? statusDetails : (status === 'needs-input' || status === 'waiting-on-user' || status === 'failed' || closedFailed) && statusMark}
        {(!hideDetails || status === 'failed') && activity}
        {!hideDetails && time}
        {whyFailed}
      </div>
      <div data-header-right data-testid="header-right" className="flex shrink-0 items-center gap-[9px]">
        {statLine}{windowControls}
      </div>
    </div>
  )

  return (
    <div data-agent-header={status} data-testid="agent-header" className="flex flex-shrink-0 flex-col" style={{ gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
      {goalRow}
      <div data-header-line data-testid="header-line" className="flex min-w-0 items-center" style={{ gap: 8, minHeight: 24 }}>
        {statusDetails}
        {stacked
          ? <><span className="ml-auto flex items-center" style={{ gap: 8 }}>{whyFailed}{time}</span>{statLine}</>
          : activity
            ? <>{activity}{time}{whyFailed}{statLine}</>
            // P9 C-8: with no activity line to fill the middle, the time and the
            // stat line still sit flush right (Voice DGAP-015).
            : <span data-header-trail className="ml-auto flex min-w-0 items-center" style={{ gap: 8 }}>{time}{whyFailed}{statLine}</span>}
        {voiceGoalControl}
      </div>
      {stacked && activity && <div data-header-activity-line className="flex min-w-0 items-center" data-testid="header-activity-line">{activity}</div>}
    </div>
  )
}
