import { Tooltip } from '../../renderer/ui/Tooltip'
import { ChatFailureCard, FailurePrimaryButton } from './ChatErrorCard'
import { useActivityContext } from './activityNavigation'
import { useUIStore } from '../../renderer/stores/uiStore'
import { useT } from '../../renderer/i18n'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { StatusDot } from './status/StatusDot'
import { CaretDown, ChatCircle } from '@phosphor-icons/react'
import type { ToolMessage } from './codingStore'
import { useAppStore } from '../../renderer/stores/appStore'
import { revealPanel } from '../../renderer/lib/workspace/panelReveal'
import { useAgentTerminalStatus, codingAgentStatusLabel } from './useAgentTerminalStatus'
import {
  codingAgentDisplayName,
  parseCodingAgentId,
  type CodingAgentRunStatus,
} from '../../shared/codingAgentRuns'
import { getAgentLogoById } from '../../renderer/lib/agent/agentLogos'
import { OrchestrationToolDetails, reviewMessage } from './ChatOrchestrationToolCard'
import { shownText } from '../../shared/i18n/messageError'
import { failureText } from '../../renderer/shared/operationError'
import {
  applyCodingAgentWorktree,
  discardCodingAgentWorktree,
  keepCodingAgentWorktree,
  reviewCodingAgentWorktree,
  type CodingAgentWorktreeReview,
} from '../../renderer/lib/agent/codingAgentIntegration'
import { worktreeTitleStyle } from '../../renderer/lib/worktreeTitleStyle'

function resultObject(result: string | undefined): Record<string, unknown> {
  if (!result) return {}
  try {
    const parsed = JSON.parse(result)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function resultStatus(value: unknown): CodingAgentRunStatus | null {
  return value === 'starting' || value === 'working' || value === 'waiting'
    || value === 'ready' || value === 'stopped' || value === 'failed'
    ? value
    : null
}

/** Native card for a worker created by Cate Agent. The terminal remains a real,
 * visible canvas panel; this is its live mission-level summary and jump target. */
export function CodingAgentCard({ msg }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const result = useMemo(() => resultObject(msg.result), [msg.result])
  const args = (msg.args ?? {}) as Record<string, unknown>
  const panelId = typeof result.panelId === 'string' ? result.panelId : ''
  const agentId = parseCodingAgentId(result.agentId ?? args.agentId)
  const agentLogo = getAgentLogoById(agentId)
  const prompt = typeof args.prompt === 'string' ? args.prompt : t('chat:codingAgent.fallbackTask')
  const fallbackTitle = typeof result.title === 'string'
    ? result.title
    : typeof args.title === 'string'
      ? args.title
      : prompt.replace(/\s+/g, ' ').slice(0, 54)
  const activityContext = useActivityContext()
  const workspace = useAppStore((state) => state.workspaces.find(ws => activityContext?.workspaceId ? ws.id === activityContext.workspaceId : panelId && ws.panels[panelId]))
  const workspaceId = workspace?.id ?? ''
  const panel = workspace?.panels[panelId]
  const run = panel?.codingAgentRun
  const title = panel?.title || fallbackTitle
  const terminalStatus = useAgentTerminalStatus(workspaceId, panelId)
  const [expanded, setExpanded] = useState(false)
  const running = msg.status === 'running' || msg.status === 'pending'
  const agentLabel = agentId ? codingAgentDisplayName(agentId) : t('chat:codingAgent.fallbackName')
  const canonicalStatus = terminalStatus.runStatus ?? resultStatus(result.status)
  const status = msg.error
    ? t('chat:codingAgent.status.failed')
    : canonicalStatus
      ? codingAgentStatusLabel(canonicalStatus)
      : running ? t('chat:codingAgent.status.starting') : t('chat:codingAgent.status.created')
  const canOpenTerminal = Boolean(panelId && workspaceId)
  const canReview = Boolean(canOpenTerminal && run?.worktreeId)
  const titleShimmers = canonicalStatus === 'working' || (!canonicalStatus && running)
  const worktreeColor = (workspace?.worktrees?.length ?? 0) >= 2
    ? workspace?.worktrees?.find((worktree) => worktree.id === run?.worktreeId)?.color
    : undefined

  const refusal = /agent-hooks-not-ready:([a-z-]+):(off|not-reporting):/.exec(msg.error ?? msg.result ?? '')
  const noneReporting = refusal?.[1] === 'none'
  if (refusal && (agentId || noneReporting)) return <div data-agent-status-card><ChatFailureCard
    icon={false}
    actions={<FailurePrimaryButton onClick={() => useUIStore.getState().openSettings({
      screen: 'workspace', workspaceId, section: 'terminal-agents',
      ...(noneReporting ? {} : { anchor: agentId! }),
    })}>{t('chat:codingAgent.openTerminalAgents')}</FailurePrimaryButton>}
  >
    {t(noneReporting ? 'chat:codingAgent.noneReporting' : refusal[2] === 'off' ? 'chat:codingAgent.statusOff' : 'chat:codingAgent.statusMissing', {agent:agentLabel})}
  </ChatFailureCard></div>
  return (
    <div
      className="text-[12px] cate-fade-in"
      data-tool-name="create_coding_agent"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ChatCircle
          size={15}
          aria-label={t('agent:name')}
          className="shrink-0 text-[rgb(var(--agent-rgb))]"
        />
        <button
          data-coding-agent-terminal-link
          aria-label={t('chat:codingAgent.openTerminal', { title, agent: agentLabel })}
          title={canOpenTerminal ? t('chat:codingAgent.openTerminalTitle', { status }) : status}
          disabled={!canOpenTerminal}
          className={`inline-flex h-6 min-w-0 max-w-[280px] items-center gap-1.5 text-[11px] text-primary transition-colors ${
            canOpenTerminal ? 'hover:text-primary' : 'cursor-default'
          }`}
          onClick={() => { void revealPanel(workspaceId, panelId) }}
        >
          {agentLogo && (
            <img
              src={agentLogo}
              alt=""
              width={11}
              height={11}
              draggable={false}
              className="shrink-0"
            />
          )}
          <span
            className={`truncate min-w-0 ${titleShimmers ? 'cate-notif-pulse' : ''}`}
            style={worktreeTitleStyle(worktreeColor, titleShimmers)}
          >
            {title}
          </span>
          {canonicalStatus === 'waiting' && (
            <span className="cate-await-indicator shrink-0" aria-label={t('chat:codingAgent.awaitingInput')}>
              <StatusDot status="needs-input" />
            </span>
          )}
        </button>
        <button
          aria-label={t('chat:codingAgent.showDetails')}
          aria-expanded={expanded}
          className="flex h-6 w-5 shrink-0 items-center justify-center text-muted hover:text-primary"
          onClick={() => setExpanded((value) => !value)}
        >
          <CaretDown size={11} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {expanded && (
        <div className="mt-2 space-y-2 pl-[23px]">
          <OrchestrationToolDetails msg={msg} />
          {terminalStatus.line && (
            <div className="truncate font-mono text-[10.5px] text-muted">
              {terminalStatus.line}
            </div>
          )}
        </div>
      )}
      {canReview && canonicalStatus === 'ready' && (
        <CodingAgentIntegrationActions
          workspaceId={workspaceId}
          panelId={panelId}
          title={title}
          ownsWorktree={Boolean(run?.ownsWorktree)}
          appliedToBranch={run?.appliedToBranch}
          kept={Boolean(run?.keptAt)}
        />
      )}
    </div>
  )
}

function CodingAgentIntegrationActions({
  workspaceId,
  panelId,
  title,
  ownsWorktree,
  appliedToBranch,
  kept,
}: {
  workspaceId: string
  panelId: string
  title: string
  ownsWorktree: boolean
  appliedToBranch?: string
  kept: boolean
}) {
  const t = useT()
  const [review, setReview] = useState<CodingAgentWorktreeReview | null>(null)
  const [reviewExpanded, setReviewExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const loadReview = useCallback(async (expand = false) => {
    setBusy(true)
    setError(null)
    try {
      setReview(await reviewCodingAgentWorktree(workspaceId, panelId))
      if (expand) setReviewExpanded(true)
    } catch (cause) {
      setError(cause instanceof Error ? shownText(cause.message) : t('chat:codingAgent.review.failed'))
    } finally {
      setBusy(false)
    }
  }, [panelId, workspaceId, t])

  // The run's worktree as this window knows it: on a joined screen the server's
  // list can arrive after the card draws (GAP-039), and the review is read again then.
  const worktreeKnown = useAppStore(state => {
    const ws = state.workspaces.find(candidate => candidate.id === workspaceId)
    const worktreeId = ws?.panels[panelId]?.codingAgentRun?.worktreeId
    return !!worktreeId && !!ws?.worktrees?.some(worktree => worktree.id === worktreeId)
  })

  useEffect(() => {
    if (!review && !appliedToBranch) void loadReview()
  }, [appliedToBranch, loadReview, review, worktreeKnown])

  const apply = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const current = review ?? await reviewCodingAgentWorktree(workspaceId, panelId)
      setReview(current)
      if (!current.canApply) {
        setError(reviewMessage(current) || t('chat:codingAgent.apply.notReady'))
        setReviewExpanded(true)
        return
      }
      if (!window.confirm(
        t('chat:codingAgent.apply.confirm', { title, baseBranch: current.baseBranch, branch: current.branch }),
      )) return
      const result = await applyCodingAgentWorktree(workspaceId, panelId, current.baseBranch)
      if (!result.ok) {
        setError(failureText(result, result.message))
        return
      }
      setNotice(t('chat:codingAgent.apply.notice', { branch: result.branch }))
      setReview(await reviewCodingAgentWorktree(workspaceId, panelId))
    } catch (cause) {
      setError(cause instanceof Error ? shownText(cause.message) : t('chat:codingAgent.apply.failed'))
    } finally {
      setBusy(false)
    }
  }

  const discard = async (): Promise<void> => {
    const question = appliedToBranch
      ? review?.dirty
        ? t('chat:codingAgent.cleanUp.confirmDirty', { title, branch: appliedToBranch })
        : t('chat:codingAgent.cleanUp.confirm', { title, branch: appliedToBranch })
      : review?.dirty
        ? t('chat:codingAgent.discard.confirmDirty', { title })
        : t('chat:codingAgent.discard.confirm', { title })
    if (!window.confirm(question)) return
    setBusy(true)
    setError(null)
    try {
      await discardCodingAgentWorktree(workspaceId, panelId)
    } catch (cause) {
      setError(cause instanceof Error ? shownText(cause.message) : t('chat:codingAgent.discard.failed'))
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 ml-[23px] rounded-md border border-subtle bg-surface-1 p-2 text-[10.5px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          className="rounded bg-surface-2 px-2 py-1 text-primary hover:bg-hover-strong disabled:opacity-50"
          disabled={busy}
          onClick={() => { void loadReview(true) }}
        >
          {busy && !review ? t('chat:codingAgent.review.busy') : t('chat:codingAgent.review.action')}
        </button>
        {!appliedToBranch && (
          <Tooltip label={review?.canApply === false ? reviewMessage(review) || undefined : undefined}>
            <button
              className="rounded contrast-fill [--contrast-fill:rgb(var(--agent-rgb))] hover:[--contrast-fill:rgb(var(--agent-light-rgb))] px-2 py-1 disabled:opacity-50"
              disabled={busy || review?.canApply === false}
              aria-label={review?.canApply === false ? reviewMessage(review) || undefined : undefined}
              onClick={() => { void apply() }}
            >
              {review?.baseBranch != null ? t('chat:codingAgent.apply.toBranch', { branch: review.baseBranch }) : t('chat:codingAgent.apply.toCurrentBranch')}
            </button>
          </Tooltip>
        )}
        {!appliedToBranch && !kept && (
          <button
            className="rounded bg-surface-2 px-2 py-1 text-primary hover:bg-hover-strong disabled:opacity-50"
            disabled={busy}
            onClick={() => keepCodingAgentWorktree(workspaceId, panelId)}
          >
            {t('chat:codingAgent.keep.action')}
          </button>
        )}
        {ownsWorktree && (
          <button
            className="rounded px-2 py-1 text-danger hover:bg-danger/10 disabled:opacity-50"
            disabled={busy}
            onClick={() => { void discard() }}
          >
            {appliedToBranch ? t('chat:codingAgent.cleanUp.action') : t('chat:codingAgent.discard.action')}
          </button>
        )}
        {appliedToBranch && <span className="text-[#34C759]">{t('chat:codingAgent.apply.applied', { branch: appliedToBranch })}</span>}
        {!appliedToBranch && kept && <span className="text-muted">{t('chat:codingAgent.keep.kept')}</span>}
      </div>
      {notice && <div className="mt-1.5 text-[#34C759]">{notice}</div>}
      {error && <div className="mt-1.5 text-danger">{error}</div>}
      {reviewExpanded && review && (
        <div className="mt-2 space-y-1 border-t border-subtle pt-2 text-muted">
          <div>
            {t('chat:codingAgent.review.commits', { count: review.commits.length })} · {' '}
            {t('chat:codingAgent.review.changedFiles', { count: review.files.length })}
            {review.dirty ? ` · ${t('chat:codingAgent.review.uncommitted', { amount: review.workingFiles.length })}` : ''}
          </div>
          {review.message && <div className="text-warning">{reviewMessage(review)}</div>}
          {review.commits.length > 0 && (
            <ul className="space-y-0.5 font-mono">
              {review.commits.map((commit) => (
                <li key={commit.hash}>{commit.hash.slice(0, 8)} {commit.message}</li>
              ))}
            </ul>
          )}
          {review.files.length > 0 && (
            <div className="font-mono">{review.files.map((file) => `${file.status} ${file.path}`).join('\n')}</div>
          )}
          {review.diff && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-2 text-[10px] text-primary">
              {review.diff}
            </pre>
          )}
          {review.truncated && <div>{t('chat:codingAgent.review.diffTruncated')}</div>}
        </div>
      )}
    </div>
  )
}
