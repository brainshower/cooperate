import type { WindowPanelInfo } from '../../../shared/types'

export type AgentPanelTarget =
  | { location: 'local' | 'detached'; workspaceId: string; panelId: string }
  | { location: 'none' }

export function resolveAgentPanelOwnership(actorId: string, hint: string | undefined, workspaceId: string,
  localPanelIds: readonly string[], panels: readonly WindowPanelInfo[]): AgentPanelTarget {
  // Union ownership is authoritative; an overview's retained session ID alone
  // never establishes that a physical panel is still open.
  const hinted = panels.find(panel => panel.workspaceId === workspaceId && panel.panelId === hint)
  const owner = panels.find(panel => panel.workspaceId === workspaceId
    && (panel.workerIdentity?.actorId === actorId || panel.hostedActorIds?.includes(actorId)))
    ?? (hinted && !hinted.hostedActorIds && !hinted.workerIdentity ? hinted : undefined)
  const contradicted = hinted && (hinted.hostedActorIds !== undefined || hinted.workerIdentity !== undefined)
  const panelId = owner?.panelId ?? (!contradicted && hint && localPanelIds.includes(hint) ? hint : undefined)
  if (!panelId) return { location: 'none' }
  return { location: localPanelIds.includes(panelId) ? 'local' : 'detached', workspaceId, panelId }
}
