// =============================================================================
// Open a board or map search result at its item.
//
// A board or map that is already open — on a canvas, in a tab, in another
// window — is brought forward and reused. Otherwise it opens where search
// opens files: on the current canvas, or as a tab when there is no canvas or
// the user chose "Open in new tab". The card or map item is then revealed
// (selected, details open) and, for a comment result, the comment is brought
// into view. A result whose item was deleted after the search opens nothing
// and returns a notice for the search to show.
// =============================================================================

import type { PanelPlacement } from '../stores/appStore'
import { useAppStore } from '../stores/appStore'
import { findResourcePanel } from '../lib/workspace/panelNavigation'
import { revealPanel } from '../lib/workspace/panelReveal'
import { requestBoardReveal } from '../kanban/boardReveal'
import type { PanelRevealTarget } from '../../shared/panelRevealTarget'
import { boardMapItem, type WorkspaceSearchHit, type WorkspaceSearchItem } from '../../shared/workspaceSearch'
import { t } from '../../shared/i18n'
import { searchHitPlacement } from './pinnedPlacement'

export interface OpenItemContext {
  workspaceId: string
  target?: 'canvas' | 'tab'
}

export interface OpenItemDependencies {
  exists: (workspaceId: string, item: WorkspaceSearchItem) => Promise<boolean>
  findPanel: (workspaceId: string, kind: 'board' | 'map', id: string) => string | undefined
  /** Bring a panel on screen (focusing its canvas node) and deliver the target. */
  reveal: (workspaceId: string, panelId: string, target?: PanelRevealTarget) => Promise<boolean>
  create: (workspaceId: string, kind: 'board' | 'map', id: string, placement: PanelPlacement) => string
  requestReveal: (panelId: string, itemId: string, comment?: number) => void
  canvasPlacement: (workspaceId: string, kind: 'board' | 'map') => PanelPlacement | undefined
}

/** A new tab beside the canvas: Cate's centre dock. */
const NEW_TAB: PanelPlacement = { target: 'dock', zone: 'center' }

async function itemExists(workspaceId: string, item: WorkspaceSearchItem): Promise<boolean> {
  try {
    if (item.container.kind === 'board') {
      const state = await window.electronAPI.boardState({ workspaceId, boardId: item.container.id })
      const board = state.boards.find(snapshot => snapshot.board.id === item.container.id)
      if (!board) return false
      return !item.id || [...board.columns.flatMap(column => column.cards), ...board.archived].some(card => card.id === item.id)
    }
    const state = await window.electronAPI.mapState({ workspaceId, mapId: item.container.id })
    const map = state.maps[item.container.id]
    if (!map) return false
    return !item.id || map.nodes.some(node => node.id === item.id)
  } catch {
    return false
  }
}

function defaultDependencies(): OpenItemDependencies {
  return {
    exists: itemExists,
    findPanel: findResourcePanel,
    reveal: (workspaceId, panelId, target) => revealPanel(workspaceId, panelId, { retry: true, ...(target ? { target } : {}) }),
    create: (workspaceId, kind, id, placement) => kind === 'board'
      ? useAppStore.getState().createKanban(workspaceId, id, undefined, placement)
      : useAppStore.getState().createMap(workspaceId, id, undefined, placement),
    requestReveal: (panelId, itemId, comment) => requestBoardReveal(panelId, itemId, comment !== undefined ? { comment } : undefined),
    canvasPlacement: (workspaceId, kind) => searchHitPlacement(workspaceId, kind === 'board' ? 'kanban' : 'map'),
  }
}

/** Open a board or map hit. Resolves to a notice when the item is gone. */
export async function openSearchItem(hit: WorkspaceSearchHit, context: OpenItemContext, dependencies?: OpenItemDependencies): Promise<{ notice?: string }> {
  const item = boardMapItem(hit)
  if (!item) return {}
  const deps = dependencies ?? defaultDependencies()
  if (!(await deps.exists(context.workspaceId, item))) return { notice: t(`workspace:search.item.gone.${item.kind}`) }
  const kind = item.container.kind
  const comment = item.comment?.index
  const target: PanelRevealTarget | undefined = item.id
    ? { ...(kind === 'board' ? { cardId: item.id } : { nodeId: item.id }), ...(comment !== undefined ? { comment } : {}) }
    : undefined
  const existing = deps.findPanel(context.workspaceId, kind, item.container.id)
  if (existing) {
    await deps.reveal(context.workspaceId, existing, target)
    return {}
  }
  const placement = (context.target === 'tab' ? undefined : deps.canvasPlacement(context.workspaceId, kind)) ?? NEW_TAB
  const panelId = deps.create(context.workspaceId, kind, item.container.id, placement)
  // Bring the new panel into view like an open one; if it cannot be located
  // yet, the request still waits for the panel to mount.
  if (!(await deps.reveal(context.workspaceId, panelId, target)) && item.id) deps.requestReveal(panelId, item.id, comment)
  return {}
}
