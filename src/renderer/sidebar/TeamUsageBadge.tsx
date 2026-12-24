import { useEffect, useState } from 'react'
import type { TeamNode, WorkerUsage } from '../../shared/types'
import { EMPTY_TEAM, observeTeam, useTeamStore } from '../stores/teamStore'
import { t as translate } from '../../shared/i18n'
import { useT } from '../i18n'

const ZERO: WorkerUsage = { input: 0, output: 0, total: 0 }
export function tokenLabel(total: number): string { return translate('workspace:team.usage.tokens', { amount: (total / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) }) }
export function estimateLabel(cost?: number): string {
  if (!cost || cost <= 0 || !Number.isFinite(cost)) return ''
  return cost < 0.005 ? translate('workspace:team.usage.estimateBelowCent') : translate('workspace:team.usage.estimate', { amount: cost.toFixed(2) })
}
const exclusions = (count = 0) => count > 0 ? ` · ${translate('workspace:team.usage.notMetered', { count })}` : ''
function details(usage: WorkerUsage, unmetered = 0): string {
  return `${translate('workspace:team.usage.inputOutput', { input: usage.input.toLocaleString(), output: usage.output.toLocaleString() })}${estimateLabel(usage.cost) ? ` · ${estimateLabel(usage.cost)}` : ''}${exclusions(unmetered)}`
}
function flatten(nodes: TeamNode[]): TeamNode[] { return nodes.flatMap(node => [node, ...flatten(node.children)]) }

export function WorkspaceUsageTotal({ workspaceId }: { workspaceId: string }) {
  useEffect(() => observeTeam(workspaceId), [workspaceId])
  const state = useTeamStore(store => store.workspaces[workspaceId] ?? EMPTY_TEAM)
  return <span data-workspace-usage className="shrink-0 text-[10px] text-muted" title={details(state.usage ?? ZERO, state.unmetered)}>
    {tokenLabel(state.usage?.total ?? 0)}{exclusions(state.unmetered)}
  </span>
}

export function TeamUsageBadge({ workspaceId, actorId }: { workspaceId: string; actorId: string }) {
  const t = useT()
  useEffect(() => observeTeam(workspaceId), [workspaceId])
  const state = useTeamStore(store => store.workspaces[workspaceId] ?? EMPTY_TEAM)
  const [expanded, setExpanded] = useState(false)
  const node = flatten(state.roots).find(candidate => candidate.actor.id === actorId)
  if (!node || !node.children.length) return null
  const workers = flatten(node.children).filter(child => child.actor.kind === 'agent')
  return <div className="relative shrink-0 text-[10px] text-muted" data-team-usage>
    <button type="button" aria-expanded={expanded} onClick={event => { event.stopPropagation(); setExpanded(value => !value) }} className="rounded px-1 hover:bg-hover">
      {t('workspace:team.usage.summary', { count: node.workers ?? workers.length, tokens: tokenLabel(node.usage?.total ?? 0) })}{exclusions(node.unmetered)}
    </button>
    {expanded && <div className="absolute right-0 top-full z-50 mt-1 min-w-64 rounded border border-subtle bg-surface-2 p-2 shadow-lg" role="region" aria-label={t('workspace:team.usage.regionLabel')}>
      <div>{details(node.usage ?? ZERO, node.unmetered)}</div>
      {workers.map(worker => <div key={worker.actor.id} className="mt-1">
        {worker.actor.host === 'terminal'
          ? t('workspace:team.usage.workerNotMetered', { name: worker.actor.displayName })
          : t('workspace:team.usage.worker', { name: worker.actor.displayName, tokens: tokenLabel(worker.ownUsage?.total ?? 0), details: details(worker.ownUsage ?? ZERO) })}
      </div>)}
    </div>}
  </div>
}
