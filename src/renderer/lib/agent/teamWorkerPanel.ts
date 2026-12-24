import { placementBesideTab, resolvePanelLocation } from '../workspace/canvasAccess'
import { t, englishT } from '../../../shared/i18n'
import type { CateAgentModelRef } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import { useChatsStore } from '../../stores/chatsStore'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { useCodingStore } from '../../../agent/renderer/codingStore'
import { directAgentKey } from '../../../agent/renderer/directChatSession'

/** Main owns process creation; the renderer only allocates its visible host. */
export async function createWorkerPanel(workspaceId: string, args: Record<string, unknown>): Promise<{ panelId: string; sessionId: string }> {
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)
  if (!workspace) throw new Error(englishT('agent:teamWorkerPanel.workspaceMissing'))
  if (typeof args.creatorActorId !== 'string' || !args.creatorActorId) throw new Error(englishT('agent:teamWorkerPanel.creatorActorRequired'))
  await useChatsStore.getState().loadChats(workspace.rootPath)
  const location = typeof args.placementGroupId === 'string' ? resolvePanelLocation(workspaceId, args.placementGroupId) : null
  const dockPlacement = location?.kind === 'dock' && typeof args.placementGroupId === 'string'
    ? placementBesideTab(workspaceId, args.placementGroupId, false) : undefined
  const panelId = useAppStore.getState().createCateAgent(workspaceId, undefined, dockPlacement ?? {
    target: 'canvas', focus: false,
    ...(args.placementBatch ? { placementBatch: args.placementBatch as { id: string; index: number } } : {}),
    ...(location?.kind === 'canvas' ? { canvasPanelId: location.canvasPanelId } : {}),
    ...(typeof args.placementGroupId === 'string' ? { placementGroupId: args.placementGroupId } : {}),
  })
  if (!panelId) throw new Error(englishT('agent:teamWorkerPanel.createFailed'))
  useAppStore.getState().initializePanelCreatorActorId(workspaceId, panelId, args.creatorActorId)
  // An unnamed worker gets the default name; the panel keeps its own title then.
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : t('context:defaults.workerName')
  if (args.name) useAppStore.getState().updatePanelTitle(workspaceId, panelId, name)
  const model = args.model as CateAgentModelRef | undefined
  const chat = useChatsStore.getState().createChat(workspace.rootPath, name, panelId, undefined, {
    workerManaged: true,
    ...(model && typeof model.provider === 'string' && typeof model.model === 'string' ? { model } : {}),
  })
  const sessionId = directAgentKey(chat.id)
  useCodingStore.getState().init(sessionId)
  if (chat.model) useCodingStore.getState().setModel(sessionId, chat.model)
  useCateAgentStore.getState().setPanelActiveChat(panelId, chat.id)
  return { panelId, sessionId }
}

/** Registration and subsequent actor renames share this durable identity path. */
export function updateWorkerIdentity(workspaceId: string, args: Record<string, unknown>): void {
  const workspace = useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId)
  if (!workspace || typeof args.actorId !== 'string'
    || typeof args.displayName !== 'string' || !args.displayName.trim()) throw new Error(englishT('agent:teamWorkerPanel.invalidIdentity'))
  const chat = useChatsStore.getState().getChats(workspace.rootPath)
    .find(candidate => candidate.workerManaged && directAgentKey(candidate.id) === args.sessionId)
  if (!chat) {
    const panel = typeof args.panelId === 'string' ? workspace.panels[args.panelId] : undefined
    if (!panel || panel.type !== 'terminal' || !panel.spawnedAgent) throw new Error(englishT('agent:teamWorkerPanel.chatMissing'))
    useAppStore.getState().updatePanelWorkerIdentity(workspaceId, panel.id, {
      actorId: args.actorId, displayName: args.displayName,
      ...(typeof args.parentActorId === 'string' ? { parentActorId: args.parentActorId } : {}),
    })
    useAppStore.getState().updatePanelTitle(workspaceId, panel.id, args.displayName)
    return
  }
  const prior = chat.workerIdentity
  const workerIdentity = {
    actorId: args.actorId, displayName: args.displayName,
    ...(typeof args.parentActorId === 'string' ? { parentActorId: args.parentActorId } : {}),
  }
  // Main reports the worker's Pi session file with its identity (REQ-035 AC3).
  const sessionFile = typeof args.sessionFile === 'string' && args.sessionFile !== chat.sessionFile ? { sessionFile: args.sessionFile } : {}
  if (prior?.actorId === workerIdentity.actorId && prior.displayName === workerIdentity.displayName
    && prior.parentActorId === workerIdentity.parentActorId) {
    if (sessionFile.sessionFile) useChatsStore.getState().patchChat(workspace.rootPath, chat.id, sessionFile)
    return
  }
  useChatsStore.getState().patchChat(workspace.rootPath, chat.id, {
    workerIdentity,
    ...(!prior || chat.title === prior.displayName ? { title: workerIdentity.displayName } : {}),
    ...sessionFile,
  })
  if (chat.hostPanelId) useAppStore.getState().updatePanelTitle(workspaceId, chat.hostPanelId, workerIdentity.displayName)
}
