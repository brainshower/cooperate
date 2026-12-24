import type { ExtensionFitResult } from '../../shared/extensionData'
import { resolvePanelLocation } from '../lib/workspace/canvasAccess'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { frameCanvasNodeIfOutsideView } from '../lib/workspace/frameCanvasNode'
import { fitCanvasPanel } from './fitCanvasPanel'

const MEASUREMENT_TIMEOUT_MS = 4000

/** The item's guest may still be loading when extension.open returns a panel id. */
export async function fitExtensionPanel(
  workspaceId: string, panelId: string, originPanelId?: string, revealMove = false,
): Promise<ExtensionFitResult> {
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return { status: 'unavailable', reason: 'not-on-canvas' }
  const store = peekCanvasStoreForPanel(location.canvasPanelId)
  if (!store) return { status: 'unavailable', reason: 'not-on-canvas' }
  const deadline = Date.now() + MEASUREMENT_TIMEOUT_MS
  do {
    const canvas = store.getState()
    const nodeId = canvas.nodeForPanel(panelId)
    const node = nodeId ? canvas.nodes[nodeId] : undefined
    if (!node) return { status: 'unavailable', reason: 'not-on-canvas' }
    if (node.preMaximizeOrigin) return { status: 'unavailable', reason: 'maximized' }
    if (node.isPinned) return { status: 'unavailable', reason: 'locked' }
    if (node.dockLayout.type !== 'tabs' || node.dockLayout.panelIds.length !== 1) {
      return { status: 'unavailable', reason: 'shared-window' }
    }

    const frame = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`)
    const result = frame && await fitCanvasPanel(store, node.id, frame, panelId, { allowMove: true })
    const after = store.getState()
    const current = after.nodes[node.id]
    if (result) {
      if (revealMove && result.moved) frameCanvasNodeIfOutsideView(after, node.id, originPanelId)
      return { status: result.changed ? 'fitted' : 'already-fits', capped: result.capped }
    }
    if (current?.origin !== node.origin || current.size !== node.size || current.dockLayout !== node.dockLayout) break
    await new Promise(resolve => setTimeout(resolve, 50))
  } while (Date.now() < deadline)
  return { status: 'unavailable', reason: 'measurement-unavailable' }
}
