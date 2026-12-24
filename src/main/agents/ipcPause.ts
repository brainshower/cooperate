import { englishT } from '../../shared/i18n'
import { ipcMain } from 'electron'
import { PAUSE_SET, PAUSE_STATE } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { broadcastToAll } from '../windowRegistry'
import { actorStore } from '../actorStore'
import { codingManager } from '../../agent/main/codingManager'
import { pauseStore, type PauseScope } from './pauseStore'

export function pauseState(workspaceId: string) {
  const workingActorIds = actorStore.listActors().filter(actor => actor.id.startsWith(`cate-agent:${workspaceId}:`) && !actor.endedAt
    && codingManager.getLifecycle(actor.id.slice(`cate-agent:${workspaceId}:`.length))?.state === 'working').map(actor => actor.id)
  return { ...pauseStore.state(workspaceId), workingActorIds }
}
export function registerPauseHandlers() {
  const broadcast = (workspaceId: string) => broadcastToAll(PAUSE_STATE, { workspaceId, ...pauseState(workspaceId) })
  ipcMain.handle(PAUSE_STATE, (event, workspaceId: string) => { humanWindowSessionKey(event); return pauseState(workspaceId) })
  ipcMain.handle(PAUSE_SET, (event, request: { workspaceId: string; scope: PauseScope; paused: boolean }) => {
    humanWindowSessionKey(event)
    if (!request || typeof request.workspaceId !== 'string' || typeof request.paused !== 'boolean' || !(request.scope === 'workspace' || request.scope && (('team' in request.scope && typeof request.scope.team === 'string') || ('actor' in request.scope && typeof request.scope.actor === 'string')))) throw new Error(englishT('agent:pauseRequests.invalidRequest'))
    if (typeof request.scope === 'object' && 'actor' in request.scope) {
      const id = request.scope.actor
      const actor = actorStore.listActors().find(actor => actor.id === id)
      if (!actor || actor.kind !== 'agent' || !(actor.workspaceId === request.workspaceId || actor.id.startsWith(`cate-agent:${request.workspaceId}:`))) throw new Error(englishT('agent:pauseRequests.invalidActor'))
    }
    pauseStore.set(request.workspaceId, request.scope, request.paused)
    return pauseState(request.workspaceId)
  })
  const off = pauseStore.subscribe(broadcast)
  const offWorker = codingManager.subscribeWorkerEvents(event => { broadcast(event.workspaceId) })
  return () => { off(); offWorker() }
}
