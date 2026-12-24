import { dialog, ipcMain } from 'electron'
import type { MapTransportRequest } from '../../shared/mapBridge'
import { MAP_READ_MARKS, MAP_MARK_READ, MAP_OPEN, MAP_OP, MAP_STATE, MAP_DISMISS_HANDOFF } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { getWorkspaceInfo, setWorkspaceMapLifecycle } from '../workspaceManager'
import { windowFromEvent } from '../windowRegistry'
import { BoardError, shownInWindow } from '../nodes/errors'
import { t, englishT } from '../../shared/i18n'
import { closeWorkspaceMaps, getWorkspaceMaps } from './mapService'
import { mapDismissHandoff, mapMarkRead, mapOpen, mapOperation, mapReadMarks, mapStateFor } from './mapRequests'
import { servedMaps } from '../serve/joinedMaps'
import { chooseAtServer } from '../serve/workspaceDataRoute'

function workspaceIdOf(value: unknown): string {
  if (!value || typeof value !== 'object' || !('workspaceId' in value) || typeof value.workspaceId !== 'string' || !value.workspaceId) throw new BoardError('bad-args', englishT('canvas:mapRequests.workspaceRequired'))
  return value.workspaceId
}
// Each request of a workspace joined to a server's CoOperate goes to that server, which
// keeps its maps (Remote Works Like Local REQ-002, Spec §7.2); every other is done here.
export function registerMapHandlers(): void {
  setWorkspaceMapLifecycle({ load: getWorkspaceMaps, close: closeWorkspaceMaps })
  ipcMain.handle(MAP_STATE, shownInWindow(async (event, request: { workspaceId: string; mapId?: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    return servedMaps(workspaceId)?.state(request.mapId) ?? mapStateFor(workspaceId, request.mapId)
  }))
  ipcMain.handle(MAP_OP, async (event, request: MapTransportRequest) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    if (typeof request.operation !== 'string' || !request.args || typeof request.args !== 'object' || Array.isArray(request.args)) return { ok: false, code: 'bad-args', message: englishT('canvas:mapRequests.invalidOperation') }
    return servedMaps(workspaceId)?.operation(request.operation, request.args) ?? mapOperation(workspaceId, request.operation, request.args)
  })
  ipcMain.handle(MAP_OPEN, async (event, request: { workspaceId: string; path?: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    const served = servedMaps(workspaceId)
    let folder = request.path
    if (folder === undefined) {
      // This computer's folder dialog can't choose a folder on the server.
      if (served) { const refusal = chooseAtServer(workspaceId); return { ok: false, code: refusal.code, message: refusal.message, messageRef: refusal.ref } }
      const chosen = await dialog.showOpenDialog(windowFromEvent(event)!, { title: t('boards:map.openDialog.title'), defaultPath: getWorkspaceInfo(workspaceId)?.rootPath, properties: ['openDirectory'] })
      if (chosen.canceled || !chosen.filePaths[0]) return null
      folder = chosen.filePaths[0]
    }
    return served ? served.open(folder) : mapOpen(workspaceId, folder)
  })
  ipcMain.handle(MAP_READ_MARKS, async (event, request: { workspaceId: string; mapId: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    return servedMaps(workspaceId)?.readMarks(request.mapId) ?? mapReadMarks(workspaceId, request.mapId)
  })
  ipcMain.handle(MAP_MARK_READ, shownInWindow(async (event, request: { workspaceId: string; mapId: string; node: string; index: number }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    const served = servedMaps(workspaceId)
    if (served) return served.markRead({ mapId: request.mapId, node: request.node, index: request.index })
    return mapMarkRead(workspaceId, request)
  }))
  ipcMain.handle(MAP_DISMISS_HANDOFF, shownInWindow(async (event, request: { workspaceId: string; mapId: string; cursor: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    const served = servedMaps(workspaceId)
    if (served) return served.dismissHandoff({ mapId: request.mapId, cursor: request.cursor })
    return mapDismissHandoff(workspaceId, request)
  }))
}
