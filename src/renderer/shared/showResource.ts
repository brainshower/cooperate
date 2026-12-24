import { useAppStore } from '../stores/appStore'
import { revealPanel } from '../lib/workspace/panelReveal'
import { requestResourceRevealConfirmed } from '../shared/resourceReveal'
import { showTargetPlacement } from '../workspaceSearch/pinnedPlacement'
import { fitShownPanel } from '../lib/workspace/fitShownPanel'

export async function showResource(workspaceId: string, kind: 'board' | 'map', id: string, itemId?: string, panelId?: string) {
  try {
    if (kind === 'board') {
      const state = await window.electronAPI.boardState({ workspaceId, boardId: id })
      const board = state.boards.find(value => value.board.id === id)
      if (!board || (itemId && ![...board.columns.flatMap(column => column.cards), ...board.archived].some(card => card.id === itemId))) return null
    } else {
      const state = await window.electronAPI.mapState({ workspaceId, mapId: id })
      const map = state.maps[id]
      if (!map || (itemId && !map.nodes.some(node => node.id === itemId))) return null
    }
  } catch { return null }
  const store = useAppStore.getState()
  const placement = showTargetPlacement(workspaceId, kind === 'board' ? 'kanban' : 'map') ?? { target: 'dock' as const, zone: 'center' as const }
  // A window this renderer already has open for the board or map is used, even when
  // main has not heard of it yet (it was opened a moment ago); only otherwise is one made.
  const field = kind === 'board' ? 'boardId' : 'mapId'
  const openHere = Object.values(store.workspaces.find(ws => ws.id === workspaceId)?.panels ?? {}).find(panel => panel[field] === id)?.id
  const targetPanelId = panelId ?? openHere ?? (kind === 'board'
    ? store.createKanban(workspaceId, id, undefined, placement) : store.createMap(workspaceId, id, undefined, placement))
  const panelShown = await revealPanel(workspaceId, targetPanelId, { retry: true })
  if (panelShown) fitShownPanel(workspaceId, targetPanelId)
  const targetShown = panelShown && itemId ? await requestResourceRevealConfirmed(targetPanelId, itemId) : panelShown
  return { ok: panelShown, panelId: targetPanelId, panelShown, targetShown }
}
