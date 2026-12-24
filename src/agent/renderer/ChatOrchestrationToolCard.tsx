import { describeToolActivity } from '../../shared/agentActivity'
import { ToolActivityRow } from './ToolActivityRow'
import { useState } from 'react'
import type { ToolMessage } from './codingStore'
import {
  codingAgentDisplayName,
  parseCodingAgentId,
} from '../../shared/codingAgentRuns'
import { t as translate, type AppKey } from '../../shared/i18n'
import { useT } from '../../renderer/i18n'

export const ORCHESTRATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'send_to_coding_agent',
  'wait_for_coding_agents',
  'inspect_coding_agent',
  'review_coding_agent',
  'stop_coding_agent',
])

// A coding-agent run's status, as the model's tool result reports it, to the
// word the card shows for it.
const RUN_STATUS_KEYS: Readonly<Record<string, AppKey>> = {
  starting: 'workspace:codingAgentRun.status.starting',
  working: 'workspace:codingAgentRun.status.working',
  waiting: 'workspace:codingAgentRun.status.waiting',
  ready: 'workspace:codingAgentRun.status.ready',
  stopped: 'workspace:codingAgentRun.status.stopped',
  failed: 'workspace:codingAgentRun.status.failed',
}

function runStatusLabel(status: unknown): string {
  const key = typeof status === 'string' ? RUN_STATUS_KEYS[status] : undefined
  return key ? translate(key) : text(status)
}

// Why a worktree review cannot be applied, from its reason code.
const REVIEW_REASON_KEYS: Readonly<Record<string, AppKey>> = {
  'compare-failed': 'workspace:git.errors.review.compareFailed',
  detached: 'workspace:git.errors.review.detached',
  dirty: 'workspace:git.errors.review.dirty',
  'no-commits': 'workspace:git.errors.review.noCommits',
}

/** The message a worktree review carries, in the display language. A review
 *  without a reason code (an older saved tool result) shows its own text. */
export function reviewMessage(review: { reason?: unknown; message?: unknown; baseBranch?: unknown }): string {
  const key = typeof review.reason === 'string' ? REVIEW_REASON_KEYS[review.reason] : undefined
  return key ? (translate(key, { base: text(review.baseBranch) }) as string) : text(review.message)
}

function resultObject(result: string | undefined): Record<string, unknown> {
  if (!result) return {}
  try {
    const parsed = JSON.parse(result)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function agentLabel(value: unknown): string {
  const agentId = parseCodingAgentId(value)
  return agentId ? codingAgentDisplayName(agentId) : text(value) || translate('chat:codingAgent.fallbackName')
}

function DetailField({
  label,
  value,
  mono = false,
}: {
  label: string
  value: string
  mono?: boolean
}) {
  if (!value) return null
  return (
    <div className="grid grid-cols-[68px_minmax(0,1fr)] gap-2 text-[11px] leading-snug">
      <span className="text-muted/75">{label}</span>
      <span className={`min-w-0 whitespace-pre-wrap break-words text-primary/80 ${
        mono ? 'font-mono' : ''
      }`}>
        {value}
      </span>
    </div>
  )
}

function RunDetails({ run }: { run: Record<string, unknown> }) {
  const t = useT()
  const agent = text(run.agentName) || agentLabel(run.agentId)
  return (
    <div className="space-y-1">
      <DetailField label={t('chat:orchestration.field.agent')} value={agent} />
      <DetailField label={t('chat:orchestration.field.state')} value={runStatusLabel(run.status)} />
      <DetailField label={t('chat:orchestration.field.run')} value={text(run.id)} mono />
      <DetailField label={t('chat:orchestration.field.worktree')} value={text(run.worktreeId)} mono />
      <DetailField label={t('chat:orchestration.field.directory')} value={text(run.cwd)} mono />
      <DetailField label={t('chat:orchestration.field.activity')} value={text(run.statusLine)} mono />
    </div>
  )
}

function InputDetails({
  name,
  args,
}: {
  name: string
  args: Record<string, unknown>
}) {
  const t = useT()
  if (name === 'create_coding_agent') {
    return (
      <>
        <DetailField label={t('chat:orchestration.field.agent')} value={agentLabel(args.agentId)} />
        <DetailField label={t('chat:orchestration.field.role')} value={text(args.title)} />
        <DetailField label={t('chat:orchestration.field.task')} value={text(args.prompt)} />
        <DetailField
          label={t('chat:orchestration.field.worktree')}
          value={text(args.newWorktree) || text(args.worktreeId) || t('chat:orchestration.value.currentCheckout')}
          mono
        />
        <DetailField label={t('chat:orchestration.field.baseRef')} value={text(args.baseRef)} mono />
        <DetailField
          label={t('chat:orchestration.field.monitoring')}
          value={args.background === false ? t('chat:orchestration.value.waitExplicitly') : t('chat:orchestration.value.wakeWhenReady')}
        />
      </>
    )
  }
  if (name === 'send_to_coding_agent') {
    return (
      <>
        <DetailField label={t('chat:orchestration.field.run')} value={text(args.runId)} mono />
        <DetailField label={t('chat:orchestration.field.message')} value={text(args.prompt)} />
      </>
    )
  }
  if (name === 'wait_for_coding_agents') {
    const runIds = Array.isArray(args.runIds)
      ? args.runIds.filter((id): id is string => typeof id === 'string')
      : []
    return (
      <>
        <DetailField
          label={t('chat:orchestration.field.targets')}
          value={runIds.length > 0 ? runIds.join('\n') : t('chat:orchestration.value.allActive')}
          mono={runIds.length > 0}
        />
        <DetailField
          label={t('chat:orchestration.field.timeout')}
          value={t('chat:orchestration.value.timeoutSeconds', { seconds: String(Number(args.timeoutSeconds ?? 10)) })}
        />
      </>
    )
  }
  return <DetailField label={t('chat:orchestration.field.run')} value={text(args.runId)} mono />
}

function OutputDetails({
  name,
  result,
  rawResult,
}: {
  name: string
  result: Record<string, unknown>
  rawResult?: string
}) {
  const t = useT()
  if (name === 'review_coding_agent') {
    const review = result.review && typeof result.review === 'object'
      ? result.review as Record<string, unknown>
      : {}
    const files = Array.isArray(review.files)
      ? review.files.filter((file): file is Record<string, unknown> => !!file && typeof file === 'object')
      : []
    const commits = Array.isArray(review.commits) ? review.commits.length : 0
    return (
      <>
        <RunDetails run={result} />
        <DetailField label={t('chat:orchestration.field.target')} value={text(review.baseBranch)} mono />
        <DetailField label={t('chat:orchestration.field.review')} value={`${t('chat:codingAgent.review.commits', { count: commits })} · ${t('chat:codingAgent.review.changedFiles', { count: files.length })}`} />
        <DetailField label={t('chat:orchestration.field.apply')} value={review.canApply === true ? t('chat:orchestration.value.readyForApproval') : reviewMessage(review)} />
      </>
    )
  }
  if (name === 'wait_for_coding_agents') {
    const runs = Array.isArray(result.runs)
      ? result.runs.filter((run): run is Record<string, unknown> =>
          !!run && typeof run === 'object')
      : []
    const changed = Array.isArray(result.changedRunIds)
      ? result.changedRunIds.filter((id) => typeof id === 'string').length
      : 0
    return (
      <>
        <DetailField
          label={t('chat:orchestration.field.outcome')}
          value={
            result.timedOut === true
              ? t('chat:orchestration.value.timedOut')
              : changed > 0
                ? t('chat:orchestration.value.needAttention', { count: changed })
                : t('chat:orchestration.value.noneActive')
          }
        />
        <div>
          {runs.map((run, index) => (
            <div
              key={text(run.id) || index}
              className={index > 0 ? 'mt-2 border-t border-strong/40 pt-2' : ''}
            >
              <RunDetails run={run} />
            </div>
          ))}
        </div>
      </>
    )
  }
  if (Object.keys(result).length > 0) {
    return (
      <>
        <RunDetails run={result} />
        {typeof result.recentOutput === 'string' && result.recentOutput && (
          <div>
            <div className="mb-0.5 text-muted/75">{t('chat:orchestration.terminalOutput')}</div>
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-primary/80">
              {result.recentOutput}
            </pre>
          </div>
        )}
      </>
    )
  }
  return rawResult ? (
    <div className="whitespace-pre-wrap break-words text-[11px] text-primary/80">
      {rawResult}
    </div>
  ) : null
}

export function OrchestrationToolDetails({ msg }: { msg: ToolMessage }) {
  const args = (msg.args ?? {}) as Record<string, unknown>
  const result = resultObject(msg.result)
  const parsed = Object.keys(result).length > 0
  const t = useT()
  return (
    <div className="space-y-2 select-text cursor-text">
      <div>
        <div className="mb-1 text-[9.5px] font-medium uppercase tracking-wide text-muted/70">
          {t('chat:orchestration.section.input')}
        </div>
        <div className="space-y-1">
          <InputDetails name={msg.name} args={args} />
        </div>
      </div>
      {(msg.result || msg.error) && (
        <div>
          <div className="mb-1 text-[9.5px] font-medium uppercase tracking-wide text-muted/70">
            {t('chat:orchestration.section.output')}
          </div>
          <div className="space-y-1.5">
            <OutputDetails
              name={msg.name}
              result={result}
              rawResult={parsed ? undefined : msg.result}
            />
            {msg.error && <div className="text-[11px] text-danger">{msg.error}</div>}
          </div>
        </div>
      )}
    </div>
  )
}

export function orchestrationToolSummary(msg: ToolMessage): { verb: string; detail: string } {
  const row = describeToolActivity(msg.name, (msg.args ?? {}) as Record<string, unknown>, msg.result)
  const running = msg.status === 'running' || msg.status === 'pending'
  return { verb: running ? row.runningVerb : row.doneVerb, detail: `${row.subject}${row.meta ? ` · ${row.meta}` : ''}` }
}

export function OrchestrationToolCard({
  msg,
  shimmer,
}: {
  msg: ToolMessage
  shimmer?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const hasDetails = msg.args != null || !!msg.result || !!msg.error

  return (
    <div className="text-[12px] cate-fade-in" data-tool-name={msg.name}>
      <ToolActivityRow msg={msg} shimmer={shimmer} expanded={expanded} onToggle={hasDetails ? () => setExpanded(value => !value) : undefined} />
      {expanded && hasDetails && (
        <div className="mt-1 pl-4">
          <OrchestrationToolDetails msg={msg} />
        </div>
      )}
    </div>
  )
}
