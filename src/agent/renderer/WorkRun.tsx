// =============================================================================
// WorkRun — the thoughts and tool calls between two pieces of Pi's writing.
// Open while the work runs; folded to one summary line once it is done. A
// failure that no later step fixed stays visible under the folded line.
// =============================================================================

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CaretRight } from '@phosphor-icons/react'
import { repeatedFailures, summarizeRun, type RunStep } from './activityGrouping'
import { RepeatCountContext } from './ActivityRow'
import { DiffMeta } from './ToolActivityRow'
import { WorkRunLiveContext } from './SearchParts'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { useT } from '../../renderer/i18n'

interface WorkRunProps {
  steps: RunStep[]
  /** Pi is still working on this run. */
  live: boolean
  /** When the work ended: the next row's start time, if known. */
  endedAt?: number
  renderStep: (step: RunStep) => ReactNode
}

export function formatRunDuration(ms: number, t: ReturnType<typeof useT>): string {
  const total = Math.max(0, Math.round(ms / 1000))
  return total < 60
    ? t('chat:activity.run.seconds', { seconds: total })
    : t('chat:activity.run.minutes', { minutes: Math.floor(total / 60), seconds: total % 60 })
}

export function WorkRun({ steps, live, endedAt, renderStep }: WorkRunProps) {
  const t = useT()
  const collapseWhenDone = useSettingsStore(state => state.agentCollapseFinishedWork)
  // null follows the automatic state; a click pins the user's choice.
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const summary = summarizeRun(steps)
  const working = live
  const open = userOpen ?? (working || !collapseWhenDone)

  // A jump to a row inside a folded run opens the run (chatJump.ts).
  useEffect(() => {
    const element = host.current
    const reveal = () => setUserOpen(true)
    element?.addEventListener('cate-activity-reveal', reveal)
    return () => element?.removeEventListener('cate-activity-reveal', reveal)
  }, [])

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!working || summary.startedAt == null) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [working, summary.startedAt])
  const end = working ? now : endedAt
  const duration = summary.startedAt != null && end != null ? formatRunDuration(end - summary.startedAt, t) : null

  const parts: ReactNode[] = []
  const add = (node: ReactNode) => parts.push(<span key={parts.length}>{parts.length ? ' · ' : ''}{node}</span>)
  if (summary.thoughts) add(t('chat:activity.run.thoughts', { count: summary.thoughts }))
  if (summary.commands) add(t('chat:activity.run.commands', { count: summary.commands }))
  if (summary.searches) add(t('chat:activity.run.searches', { count: summary.searches }))
  if (summary.webSearches) add(t('chat:activity.run.webSearches', { count: summary.webSearches }))
  if (summary.readFiles) add(t('chat:activity.run.reads', { count: summary.readFiles }))
  if (summary.editedFiles) add(<>{t('chat:activity.run.edits', { count: summary.editedFiles })}{(summary.additions || summary.deletions) ? <>{' '}<DiffMeta additions={summary.additions} deletions={summary.deletions} /></> : null}</>)
  if (summary.skills) add(t('chat:activity.run.skills', { count: summary.skills }))
  if (summary.other) add(t('chat:activity.run.other', { count: summary.other }))
  if (summary.failures.size) add(<span className="text-danger">{t('chat:activity.run.failed', { amount: summary.failures.size })}</span>)

  // A folded run keeps only the steps holding a failure nobody fixed.
  const keep = (step: RunStep) => !step.thinkingOnly && step.entry.messages.some(message => summary.failures.has(message.id))
  const anyKept = !open && steps.some(keep)
  // The same failure again and again shows once, with a count.
  const repeats = repeatedFailures(steps)

  return (
    <div ref={host} className="work-run" data-work-run data-testid="work-run" data-work-run-open={open || undefined} data-work-run-live={working || undefined}>
      <button type="button" className="activity-row work-run-head" aria-expanded={open}
        aria-label={open ? t('chat:activity.run.hide') : t('chat:activity.run.show')}
        onClick={() => setUserOpen(!open)}>
        <CaretRight className="activity-icon work-run-caret" size={12} aria-hidden="true" />
        <span className="activity-content">
          <span className={`activity-text${working ? ' cate-notif-pulse' : ''}`}>
            <span className="work-run-verb">{working ? t('chat:activity.run.working') : t('chat:activity.run.worked')}</span>
          </span>
          <span className="work-run-summary">{parts.length ? <> · {parts}</> : null}</span>
        </span>
        {duration && <span className="activity-meta">{duration}</span>}
      </button>
      <WorkRunLiveContext.Provider value={working}>
      <div className="activity-children space-y-1.5" hidden={!open && !anyKept}>
        {steps.map(step => (
          <div key={`${step.thinkingOnly ? 'thought:' : ''}${step.entry.messages[0].id}`} hidden={(!open && !keep(step)) || (!step.thinkingOnly && repeats.folded.has(step.entry.messages[0].id))}>
            <RepeatCountContext.Provider value={step.thinkingOnly ? 1 : repeats.counts.get(step.entry.messages[0].id) ?? 1}>{renderStep(step)}</RepeatCountContext.Provider>
          </div>
        ))}
      </div>
      </WorkRunLiveContext.Provider>
    </div>
  )
}
