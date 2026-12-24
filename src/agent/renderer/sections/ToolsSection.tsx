import { useMemo } from 'react'
import type { ToolCallEvent } from '../../../shared/externalTools/types'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useT } from '../../../renderer/i18n'
import { useCodingStore, type CodingMessage } from '../codingStore'
import { ExternalToolMark } from '../../../renderer/ui/ExternalToolMark'
import { NeedsYouPill } from '../../../renderer/panels/NeedsYouPill'
import { highlightChatRow, jumpTo } from '../chatJump'
import { Section } from './Section'

const NO_MESSAGES: CodingMessage[] = []
const NO_EVENTS: ToolCallEvent[] = []

export function summarizeTools(actorId: string, events: readonly ToolCallEvent[], messages: readonly CodingMessage[]) {
  type Call = Pick<ToolCallEvent, 'toolId' | 'service' | 'galleryId' | 'icon' | 'action' | 'phase' | 'at' | 'callRef' | 'outcome'>
  const calls = new Map<string, Call>()
  for (const message of messages) {
    if (message.type !== 'tool' || !message.externalTool) continue
    const { externalTool } = message
    calls.set(message.toolCallId, { ...externalTool, at: message.createdAt ?? 0, callRef: message.toolCallId,
      phase: externalTool.outcome === 'failed' ? 'failed' : 'end' })
  }
  for (const event of events) {
    if (event.actorId === actorId && event.callerKind === 'agent') calls.set(event.callRef ?? event.id, event)
  }
  const tools = new Map<string, { latest: Call; count: number; live: boolean; waiting: boolean; failed: number }>()
  for (const call of calls.values()) {
    const previous = tools.get(call.toolId)
    tools.set(call.toolId, {
      latest: previous && previous.latest.at > call.at ? previous.latest : call,
      count: (previous?.count ?? 0) + 1,
      live: !!previous?.live || call.phase === 'start' || call.phase === 'waiting-question',
      waiting: !!previous?.waiting || call.phase === 'waiting-approval' || call.phase === 'waiting-question',
      failed: (previous?.failed ?? 0) + Number(call.phase === 'failed'),
    })
  }
  return [...tools.values()].sort((a, b) => b.latest.at - a.latest.at)
}

export function useToolOverviewRows(actorId: string | undefined, workspaceId: string) {
  const events = useAgentOverviewStore(state => state.toolsByWorkspace[workspaceId] ?? NO_EVENTS)
  const key = actorId?.startsWith(`cate-agent:${workspaceId}:`) ? actorId.slice(`cate-agent:${workspaceId}:`.length) : undefined
  const messages = useCodingStore(state => (key && state.panels[key]?.messages) || NO_MESSAGES)
  return useMemo(() => actorId ? summarizeTools(actorId, events, messages) : [], [actorId, events, messages])
}

export function ToolsSection({ rows, host }: { rows: ReturnType<typeof summarizeTools>; host?: HTMLElement | null }) {
  const t = useT()
  const live = rows.filter(row => row.live).length
  return <Section kind="tools" title={t('externalTools:overview.title')} count={rows.length}
    summary={live ? <span className="overview-tool-meta">{t('externalTools:overview.inUse', { count: live })}</span> : undefined}>
    {rows.map(row => {
      const { latest } = row
      return <button type="button" key={latest.toolId} data-overview-tool={latest.toolId} data-live={row.live || undefined}
        className="pi-row overview-tool-row" aria-label={t('externalTools:overview.jump', { service: latest.service })}
        onClick={event => {
          const find = (transcript: HTMLElement) => {
            const exact = [...transcript.querySelectorAll<HTMLElement>('[data-tool-call-id]')].find(element => element.dataset.toolCallId === latest.callRef)
            return exact ?? [...transcript.querySelectorAll<HTMLElement>('[data-external-tool-row]')]
              .findLast(element => element.dataset.externalToolRow === latest.toolId)?.closest<HTMLElement>('[data-message-id]') ?? null
          }
          const transcript = host?.querySelector<HTMLElement>('[data-pi-transcript]')
          const row = transcript ? find(transcript) : null
          if (row) highlightChatRow(row)
          else jumpTo(event.currentTarget, find)
        }}>
        <ExternalToolMark {...latest} />
        <span className="overview-tool-name">{latest.service}</span>
        <span className="overview-tool-action">{latest.action.replace(/[_-]/g, ' ')}</span>
        {row.waiting && <NeedsYouPill narrow />}
        {!!row.failed && <span className="overview-tool-failed">{t('externalTools:overview.failed', { count: row.failed })}</span>}
        <span className="overview-tool-meta">{row.live ? t('externalTools:overview.now') : t('externalTools:overview.count', { count: row.count })}</span>
      </button>
    })}
  </Section>
}
