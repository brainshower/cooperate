import { useEffect, useRef, useState } from 'react'
import { ActivityRow } from './ActivityRow'
import { ToolCard } from './ChatToolCard'
import { WorkspaceToolCard, WORKSPACE_TOOL_CARD_NAMES } from './ChatWorkspaceToolCard'
import type { ToolMessage } from './codingStore'
import { fileRunSummary } from './activityGrouping'
import { describeToolActivity } from '../../shared/agentActivity'
import { activityPath } from '../../shared/activityPath'
import { DiffMeta } from './ToolActivityRow'
import { useActivityContext, useActivityNavigation } from './activityNavigation'
import { useT } from '../../renderer/i18n'

export function FileActivityGroup({ messages, rootPath, shimmer, forceExpanded = false, nested = false, showHeader = true }: { messages: ToolMessage[]; rootPath: string; shimmer?: boolean; forceExpanded?: boolean; nested?: boolean; showHeader?: boolean }) {
  const t = useT()
  const [expanded, setExpanded] = useState(forceExpanded || nested && !showHeader)
  const host = useRef<HTMLDivElement>(null)
  const context = useActivityContext()
  const summary = fileRunSummary(messages, rootPath, context?.home)
  const first = describeToolActivity(messages[0].name, (messages[0].args ?? {}) as Record<string, unknown>, messages[0].result)
  const row = useActivityNavigation(messages[0])
  useEffect(() => {
    const element = host.current
    const reveal = () => setExpanded(true)
    element?.addEventListener('cate-activity-reveal', reveal)
    return () => element?.removeEventListener('cate-activity-reveal', reveal)
  }, [])
  const grouped = showHeader && messages.length > 1
  const repeated = summary.fileCount === 1
  const count = summary.callCount
  const calls = first.operation === 'edit' ? t('chat:activity.fileGroup.edits', { count }) : first.operation === 'write' ? t('chat:activity.fileGroup.writes', { count }) : first.operation === 'outline' ? t('chat:activity.fileGroup.outlines', { count }) : t('chat:activity.fileGroup.reads', { count })
  const meta = <>{repeated && calls}{summary.additions || summary.deletions ? <>{repeated ? ' · ' : ''}<DiffMeta additions={summary.additions} deletions={summary.deletions} /></> : null}{summary.failures > 0 && <span className="text-danger">{repeated || summary.additions || summary.deletions ? ' · ' : ''}{t('chat:activity.fileGroup.failures', { amount: summary.failures })}</span>}</>
  return <div ref={host} data-activity-group={grouped || undefined} data-testid={grouped && !nested ? `activity-group-${messages[0].id}` : undefined} onClickCapture={event => {
    // Keep an open single call visible when a second call promotes it to a group.
    if (!grouped && (event.target as HTMLElement).closest('button[aria-expanded="false"]')) setExpanded(true)
  }}>
    {grouped && <ActivityRow family="file" groupHeader={!nested} verb={summary.running ? first.runningVerb : first.doneVerb}
      subject={repeated ? row.subject : t('chat:activity.fileGroup.files', { count: summary.fileCount })} subjectInteractive={repeated}
      path={repeated ? row.path : undefined} folder={repeated ? row.folder : undefined}
      onNavigate={repeated ? row.onNavigate : undefined} unavailable={repeated ? row.unavailable : undefined}
      secondary={!repeated ? [...summary.files.keys()].map(path => activityPath(path).filename).join(', ') : undefined}
      meta={meta} sweep={summary.running || shimmer} running={summary.running} expanded={expanded} onToggle={() => setExpanded(value => !value)} />}
    <div className={grouped ? "activity-children" : undefined} hidden={grouped && !expanded}>
      {nested ? messages.map(msg => <div key={msg.id} data-message-id={msg.id} data-message-role="tool" data-entry-id={msg.entryId} data-tool-call-id={msg.toolCallId} data-message-error={msg.status === 'error' || msg.status === 'denied' ? 'true' : undefined} data-testid={msg.toolCallId == null ? undefined : `tool-call-id-${msg.toolCallId}`}>
        {WORKSPACE_TOOL_CARD_NAMES.has(msg.name) ? <WorkspaceToolCard msg={msg} shimmer={shimmer} /> : <ToolCard msg={msg} shimmer={shimmer} />}
      </div>) : [...summary.files.values()].map(calls => <FileActivityGroup key={calls[0].id} messages={calls} rootPath={rootPath} shimmer={shimmer} nested showHeader={!repeated} />)}
    </div>
  </div>
}
