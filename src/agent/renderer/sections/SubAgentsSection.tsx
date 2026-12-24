// Shared agent records and actions are used by both voice Overview and Workspace.
import { useState } from 'react'
import type { AgentOverview } from '../../../shared/agentOverview'
import { useAgentOverviews } from '../../../renderer/stores/agentOverviewStore'
import { usePause } from '../../../renderer/stores/pauseStore'
import { StatusDot } from '../status/StatusDot'
import { Section } from './Section'
import { SmallChip, SubAgentRow } from './AgentDetailsRow'
export { failureHeading, cannotReopenSubAgent, subAgentPauseControl } from './AgentDetailsRow'
import { useT } from '../../../renderer/i18n'

export function SubAgentsSection({ actorId, workspaceId, showAgentName = false }: { actorId: string; workspaceId: string; showAgentName?: boolean }) {
  const t = useT()
  const overviews = useAgentOverviews(workspaceId)
  const overview = overviews.find(item => item.actor.id === actorId)
  const pause = usePause(workspaceId)
  const [expanded, setExpanded] = useState<string[]>([])
  const subAgents = overview?.subAgents ?? []
  const needs = subAgents.filter(agent => agent.status === 'needs-input').length
  const failed = subAgents.filter(agent => agent.status === 'failed' || agent.outcome === 'failed').length
  const ancestors = lineage(overviews, actorId)
  return (
    <Section kind="sub-agents" title={t('overview:sections.subAgents.title')} count={subAgents.length} agentName={showAgentName ? overview?.actor.name : undefined}
      summary={needs || failed ? <>
        {needs > 0 && <SmallChip tone="needs-input"><StatusDot status="needs-input" />{needs}</SmallChip>}
        {failed > 0 && <SmallChip tone="failed"><StatusDot status="failed" />{failed}</SmallChip>}
      </> : undefined}>
      {subAgents.map(agent => (
        <SubAgentRow key={agent.actor.id} agent={agent} parent={overview!} workspaceId={workspaceId} pause={pause} ancestors={ancestors}
          expanded={expanded.includes(agent.actor.id)}
          onToggle={() => setExpanded(current => current.includes(agent.actor.id) ? current.filter(id => id !== agent.actor.id) : [...current, agent.actor.id])} />
      ))}
    </Section>
  )
}

/** This agent and its ancestors, nearest first, from the overviews it can see. */
export function lineage(overviews: AgentOverview[], actorId: string): { id: string; name: string }[] {
  const chain: { id: string; name: string }[] = []
  let current = overviews.find(item => item.actor.id === actorId)
  while (current && !chain.some(item => item.id === current!.actor.id)) {
    chain.push({ id: current.actor.id, name: current.actor.name })
    const parentId = current.actor.parentId
    current = parentId ? overviews.find(item => item.actor.id === parentId) : undefined
  }
  return chain
}
