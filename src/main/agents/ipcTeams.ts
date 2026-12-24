import { englishT } from '../../shared/i18n'
import { ipcMain } from 'electron'
import { TEAM_STATE, PANEL_TAKE_OVER, WORKER_PANEL_RESTORE } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { broadcastToAll } from '../windowRegistry'
import { actorStore } from '../actorStore'
import { teamStore } from './teamStore'
import { getWindowPanels, subscribeWindowPanels } from '../windowPanels'
import { readPanelAttribution } from '../ipc/panelAttribution'
import { subscribeWorkspaceLocks } from '../locks/lockStore'
import { subscribePanelHistory } from '../panelWriteHistory'

export function registerTeamHandlers(): () => void {
  const workspaces = new Set<string>()
  const previous = new Map<string, string>()
  const snapshot = (workspaceId: string) => ({ ...teamStore.state(workspaceId), panelAttributions: Object.fromEntries(getWindowPanels().filter(panel => panel.workspaceId === workspaceId).map(panel => [panel.panelId, readPanelAttribution(workspaceId, panel.panelId)])) })
  ipcMain.handle(WORKER_PANEL_RESTORE, async (event, request: { workspaceId: string; panelId: string; parentActorId?: string }) => {
    humanWindowSessionKey(event)
    if (!request || typeof request.workspaceId !== 'string' || !request.workspaceId
      || typeof request.panelId !== 'string' || !request.panelId
      || (request.parentActorId !== undefined && typeof request.parentActorId !== 'string')) throw new Error(englishT('agent:teamRequests.invalidWorkerPanel'))
    const { restoreWorkerHostAsHuman } = await import('../extensions/extensionHostReverse')
    return restoreWorkerHostAsHuman(request.workspaceId, request.panelId, request.parentActorId)
  })
  ipcMain.handle(PANEL_TAKE_OVER, async (event, request: { workspaceId: string; panelId: string }) => {
    const sessionKey = humanWindowSessionKey(event)
    if (!request || typeof request.workspaceId !== 'string' || typeof request.panelId !== 'string') throw new Error(englishT('agent:teamRequests.invalidPanel'))
    const { getTakeOver } = await import('./takeOver')
    return (await getTakeOver()).takeOver(request.workspaceId, request.panelId, sessionKey)
  })
  ipcMain.handle(TEAM_STATE, (event, workspaceId: string) => {
    humanWindowSessionKey(event)
    if (typeof workspaceId !== 'string' || !workspaceId) throw new Error(englishT('agent:teamRequests.invalidWorkspace'))
    workspaces.add(workspaceId)
    const state = snapshot(workspaceId)
    previous.set(workspaceId, JSON.stringify(state))
    return state
  })
  const broadcast = () => {
    for (const panel of getWindowPanels()) workspaces.add(panel.workspaceId)
    for (const actor of actorStore.listActors()) if (actor.workspaceId) workspaces.add(actor.workspaceId)
    for (const workspaceId of workspaces) {
      const state = snapshot(workspaceId)
      const encoded = JSON.stringify(state)
      if (previous.get(workspaceId) === encoded) continue
      previous.set(workspaceId, encoded)
      broadcastToAll(TEAM_STATE, { workspaceId, ...state })
    }
  }
  const offTeam = teamStore.subscribe(broadcast)
  const offPanels = subscribeWindowPanels(broadcast)
  const offHistory = subscribePanelHistory(broadcast)
  const offLocks = subscribeWorkspaceLocks((workspaceId) => { workspaces.add(workspaceId); broadcast() })
  return () => { offTeam?.(); offPanels?.(); offHistory?.(); offLocks?.() }
}
