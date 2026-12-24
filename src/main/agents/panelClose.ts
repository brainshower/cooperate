import type { Actor } from '../../shared/types'
import { panelCloseDenial, type CloseSnapshot } from './panelClosePolicy'

/** Combine live sessions with durable attribution: ended workers have no runtime session. */
export async function panelCloseSnapshot(workspaceId: string, actor: Actor, callerPanelId?: string, allowUnclaimedCreator = false): Promise<CloseSnapshot> {
  const [{ knownPanels: getWindowPanels }, { codingManager }, { getWorkspaceInfo }, { loadChats }, { actorStore }, { actorPanelTarget }, { getWorkspaceLockStore }, { actorActivity }, { terminalActorForPanel }, { isActorWorking }] = await Promise.all([
    import('../extensions/panelAccess'), import('../../agent/main/codingManager'), import('../workspaceManager'), import('../projectChatsStore'),
    import('../actorStore'), import('../extensions/extensionHostReverse'), import('../locks/lockStore'), import('../actorActivity'), import('../ipc/terminal'), import('./actorWorking'),
  ])
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  const chats = root ? await loadChats(root) : []
  const sessions = codingManager.panelCloseSessions(workspaceId)
  const actors = actorStore.listActors()
  const locks = getWorkspaceLockStore(workspaceId).list()
  return { callerId: actor.id, callerPanelId: sessions.find(session => session.actorId === actor.id)?.panelId ?? callerPanelId,
    panels: getWindowPanels().filter(panel => panel.workspaceId === workspaceId).map(panel => {
      // The owner report supersedes debounced disk persistence for current placement.
      const hostedChats = panel.hostedActorIds ? [] : chats.filter(chat => chat.hostPanelId === panel.panelId)
      const live = sessions.filter(session => session.panelId === panel.panelId)
      const terminalActor = panel.type === 'terminal' ? terminalActorForPanel(workspaceId, panel.panelId) : undefined
      const hostActorIds = [...new Set([
        ...(panel.hostedActorIds ?? []),
        ...(terminalActor?.kind === 'agent' ? [terminalActor.id] : []),
        ...(panel.workerIdentity ? [panel.workerIdentity.actorId] : []),
        ...hostedChats.map(chat => chat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:cate-direct:${chat.id}`),
        ...live.map(session => session.actorId),
      ])]
      const claims = locks.filter(lock => lock.resource === `panel:${panel.panelId}`)
      const runningActorIds = hostActorIds.filter(id => {
        const session = live.find(session => session.actorId === id)
        if (session) return session.state === 'working' || session.state === 'waiting'
        const target = actorStore.getActor(id)
        return !!target && !target.endedAt && (isActorWorking(target, workspaceId) || actorActivity.signal(id) === 'active' || panel.agentState === 'running' || panel.agentState === 'waitingForInput')
      })
      return { panelId: panel.panelId, name: panel.name, parentCanvasId: panel.parentCanvasId, sourceEditorPanelId: panel.sourceEditorPanelId,
        ownerId: claims[0]?.holderActorId ?? (allowUnclaimedCreator && panel.creatorActorId === actor.id ? actor.id : undefined), otherLock: claims.some(lock => lock.holderActorId !== actor.id),
        hostActorIds, chatCount: panel.hostedChatCount ?? hostedChats.length, runningActorIds,
        targetedBy: actors.filter(other => other.kind === 'agent' && !other.endedAt && actorPanelTarget(workspaceId, other.id) === panel.panelId).map(other => other.id) }
    }) }
}

export async function checkAgentPanelClose(workspaceId: string, actor: Actor, panelId: string, callerPanelId?: string, terminating?: Set<string>, allowUnclaimedCreator = false) {
  if (actor.kind === 'human') return undefined
  return panelCloseDenial(await panelCloseSnapshot(workspaceId, actor, callerPanelId, allowUnclaimedCreator), panelId, terminating)
}
