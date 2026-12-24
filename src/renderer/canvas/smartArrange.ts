import type { StoreApi } from 'zustand'

import { buildRelations } from '../lib/canvas/relations/relationModel'
import { getActiveCanvasPanelId, getNodeDockLayout } from '../lib/workspace/canvasAccess'
import { useAppStore } from '../stores/appStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { useChatsStore } from '../stores/chatsStore'
import { peekCanvasStoreForPanel, type CanvasStore } from '../stores/canvasStore'

export function relatedEdges(canvas: StoreApi<CanvasStore>,canvasPanelId?:string|null):string[][] {
  const id=canvasPanelId??getActiveCanvasPanelId()
  if(!id||peekCanvasStoreForPanel(id)!==canvas)return []
  const workspace = useAppStore.getState().workspaces.find(ws => ws.panels[id]?.type === 'canvas')
  if (!workspace) return []
  const state = canvas.getState()
  if (Object.keys(state.nodes).length < 2) return []
  const chats = useChatsStore.getState().getChats(workspace.rootPath ?? '')
  const hosted = new Map(chats.filter(chat => chat.hostPanelId).map(chat => [chat.workerIdentity?.actorId ?? `cate-agent:${workspace.id}:cate-direct:${chat.id}`, chat.hostPanelId!]))
  const overviews = (useAgentOverviewStore.getState().workspaces[workspace.id] ?? []).map(overview => hosted.has(overview.actor.id)
    ? { ...overview, actor: { ...overview.actor, panelId: hosted.get(overview.actor.id) } } : overview)
  const relations = buildRelations({ nodes: state.nodes, panels: workspace.panels, liveLayout: nodeId => getNodeDockLayout(id, nodeId), overviews })
  return relations.connections.map(c => [c.agentNodeId, c.otherNodeId])
}
