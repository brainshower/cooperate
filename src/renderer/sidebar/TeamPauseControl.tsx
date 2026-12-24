import { Pause, Play } from '@phosphor-icons/react'
import { useAgentOverviews } from '../stores/agentOverviewStore'
import type { TeamNode } from '../../shared/types'
import { EMPTY_TEAM, useTeamStore } from '../stores/teamStore'
import { usePause, usePauseStore } from '../stores/pauseStore'
import type { PauseState } from '../../shared/teams'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { useT } from '../i18n'

export function teamActorIds(nodes: TeamNode[], actorId: string): string[] {
  for (const node of nodes) {
    if (node.actor.id === actorId) return [actorId, ...node.children.flatMap(child => teamActorIds([child], child.actor.id))]
    const found = teamActorIds(node.children, actorId)
    if (found.length) return found
  }
  return []
}
/** Whether the scope is still winding down or fully paused; undefined when it is running. */
export function pauseState(state: PauseState, ids?: string[]): 'pausing' | 'paused' | undefined {
  const paused = state.workspace || !!ids?.some(id => state.teams.includes(id))
  if (!paused) return undefined
  return state.workingActorIds?.some(id => !ids || ids.includes(id)) ? 'pausing' : 'paused'
}
export function TeamPauseControl({ workspaceId, actorId, header = false, compact = false, ownerHeader = false, titleStrip = false }: { workspaceId: string; actorId?: string; header?: boolean; compact?: boolean; ownerHeader?: boolean; titleStrip?: boolean }) {
  const t = useT()
  const state = usePause(workspaceId)
  const team = useTeamStore(store => store.workspaces[workspaceId] ?? EMPTY_TEAM)
  const root = actorId ? team.roots.find(node => teamActorIds([node], node.actor.id).includes(actorId)) : undefined
  // Pausing any orchestrator controls its root team, including terminal hosts.
  const scopeActorId = root?.actor.id ?? actorId
  const ids = scopeActorId ? teamActorIds(team.roots, scopeActorId) : undefined
  if (actorId && (ownerHeader ? ids?.length ?? 0 : teamActorIds(team.roots, actorId).length) < 2) return null
  const ownPaused = actorId ? state.teams.includes(scopeActorId!) : state.workspace
  const pause = pauseState(state, ids)
  const label = pause === 'pausing' ? t('workspace:team.pause.pausing') : pause === 'paused' ? t('workspace:team.pause.paused') : t('workspace:team.pause.pause')
  if (ownerHeader) return <HeaderIconButton data-title-mark={titleStrip || undefined} onMouseDown={titleStrip ? event => event.stopPropagation() : undefined} label={pause === 'pausing' ? label : ownPaused ? t('workspace:team.pause.resumePaused') : label} aria-pressed={ownPaused} onClick={event => {
    event.stopPropagation()
    void window.electronAPI.pauseSet({ workspaceId, scope: { team: scopeActorId! }, paused: !ownPaused }).then(next => usePauseStore.getState().put(workspaceId, next))
  }}>{ownPaused ? <Play size={12} weight="fill" /> : <Pause size={12} weight="fill" />}</HeaderIconButton>
  // Build Spec C-7 (header only): a 10px glyph with "Pause"; icon only at the 360px width.
  return <button type="button" className={header ? 'inline-flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[10.5px] text-muted hover:bg-hover' : 'shrink-0 rounded px-1 text-[10px] text-muted hover:bg-hover'} aria-label={actorId
    ? (ownPaused ? t('workspace:team.pause.resumeTeam') : t('workspace:team.pause.pauseTeam'))
    : (ownPaused ? t('workspace:team.pause.resumeWorkspace') : t('workspace:team.pause.pauseWorkspace'))} onClick={event => {
    event.stopPropagation()
    void window.electronAPI.pauseSet({ workspaceId, scope: actorId ? { team: scopeActorId! } : 'workspace', paused: !ownPaused }).then(next => usePauseStore.getState().put(workspaceId, next))
  }}>{header && (ownPaused ? <Play size={10} /> : <Pause size={10} />)}{!(header && compact) && (ownPaused ? (pause === 'pausing' ? t('workspace:team.pause.resumePausing') : t('workspace:team.pause.resumePaused')) : label)}</button>
}
export function ActorPauseLabel({ workspaceId, actorId }: { workspaceId: string; actorId: string }) {
  const t = useT()
  const overview = useAgentOverviews(workspaceId).find(item => item.actor.id === actorId)
  const label = overview?.pause === 'pausing' ? t('workspace:team.pause.pausing') : overview?.pause === 'paused' ? t('workspace:team.pause.paused') : undefined
  return label ? <span style={{ display: 'inline-flex', alignItems: 'center', height: 18, padding: '0 7px', gap: 4, borderRadius: 9, border: `1px ${overview?.pause === 'pausing' ? 'dashed' : 'solid'} var(--border-subtle)`, fontSize: 10.5, color: 'var(--text-secondary)', background: 'var(--surface-3)' }}><Pause size={10} />{label}</span> : null
}
