import { pulseResourcePanel } from '../lib/workspace/resourceOpen'
import type { MapOpenedPayload } from '../../shared/mapBridge'
import { useAppStore } from '../stores/appStore'
import { placementBesideOrigin, resolveOriginPanel } from '../lib/workspace/besideOrigin'

/** The host targets one window. Placement creates no lifetime or ownership edge.
 *  An agent-opened map lands beside the agent's chat: right of its node on a
 *  canvas, or in a split beside it when the chat is a tab (Artifacts REQ-008.3). */
export async function openMapPanel({ workspaceId, mapId, actorId, panelId }: MapOpenedPayload) {
  const app = useAppStore.getState(), workspace = app.workspaces.find(item => item.id === workspaceId)
  const existing = Object.values(workspace?.panels ?? {}).find(panel => panel.type === 'map' && panel.mapId === mapId)
  if (existing) { pulseResourcePanel(existing.id); return existing.id }
  const origin = await resolveOriginPanel(workspaceId, panelId, actorId)
  return openedBy(workspaceId, app.createMap(workspaceId, mapId, undefined, placementBesideOrigin(workspaceId, origin, 'map')), actorId)
}

/** The same rule for boards. */
export async function openBoardPanel({ workspaceId, boardId, actorId, panelId }: { workspaceId: string; boardId: string; actorId?: string; panelId?: string }) {
  const app = useAppStore.getState(), workspace = app.workspaces.find(item => item.id === workspaceId)
  const existing = Object.values(workspace?.panels ?? {}).find(panel => panel.type === 'kanban' && panel.boardId === boardId)
  if (existing) { pulseResourcePanel(existing.id); return existing.id }
  const origin = await resolveOriginPanel(workspaceId, panelId, actorId)
  return openedBy(workspaceId, app.createKanban(workspaceId, boardId, undefined, placementBesideOrigin(workspaceId, origin, 'kanban')), actorId)
}

/** A new panel records who opened it (main's verified caller), as a new editor or browser
 *  does: an agent's clean finish closes what it opened for its work. */
function openedBy(workspaceId: string, newPanelId: string | null | undefined, actorId: string | undefined) {
  if (newPanelId && actorId) useAppStore.getState().initializePanelCreatorActorId(workspaceId, newPanelId, actorId)
  return newPanelId
}
