import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { BoardOperationRequest } from '../../shared/boards'
import type { BoardDetailResult } from '../../shared/boardBridge'
import { BOARD_READ_MARKS, BOARD_MARK_READ, BOARD_DETAIL, BOARD_OPEN, BOARD_OP, BOARD_STATE } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { getWorkspaceInfo, setWorkspaceBoardLifecycle } from '../workspaceManager'
import { windowFromEvent } from '../windowRegistry'
import { BoardError, shownInWindow } from './errors'
import { t, englishT } from '../../shared/i18n'
import { closeWorkspaceBoards, getWorkspaceBoards } from './boardService'
import { boardDetail, boardMarkRead, boardOpen, boardOperation, boardReadMarks, boardStateFor } from './boardRequests'
import { servedBoards } from '../serve/joinedBoards'
import { chooseAtServer } from '../serve/workspaceDataRoute'

function workspaceIdOf(value: unknown): string {
  if (!value || typeof value !== 'object' || !('workspaceId' in value) || typeof value.workspaceId !== 'string' || !value.workspaceId) throw new BoardError('bad-args', englishT('boards:requests.workspaceRequired'))
  return value.workspaceId
}
/** State and detail are also read by callers that pass the rejection on as
 *  plain English, so only a request that says it shows the error gets the tag. */
const forDisplay = (_event: IpcMainInvokeEvent, request: { forDisplay?: boolean }) => request?.forDisplay === true
// Each request of a workspace joined to a server's CoOperate goes to that server, which
// keeps its boards (Remote Works Like Local REQ-001, Spec §7.2); every other is done here.
export function registerBoardHandlers(): void {
  ipcMain.handle(BOARD_READ_MARKS, shownInWindow(async (event, request: { workspaceId: string; boardId: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    return servedBoards(workspaceId)?.readMarks(request.boardId) ?? boardReadMarks(workspaceId, request.boardId)
  }))
  ipcMain.handle(BOARD_MARK_READ, shownInWindow(async (event, request: { workspaceId: string; boardId: string; card: string; index: number }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    const served = servedBoards(workspaceId)
    if (served) return served.markRead({ boardId: request.boardId, card: request.card, index: request.index })
    return boardMarkRead(workspaceId, request)
  }))
  setWorkspaceBoardLifecycle({ load: getWorkspaceBoards, close: closeWorkspaceBoards })
  ipcMain.handle(BOARD_STATE, shownInWindow(async (event, request: { workspaceId: string; boardId?: string; forDisplay?: boolean }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    return servedBoards(workspaceId)?.state(request.boardId) ?? boardStateFor(workspaceId, request.boardId)
  }, forDisplay))
  ipcMain.handle(BOARD_OP, async (event, request: BoardOperationRequest) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    if (typeof request.operation !== 'string' || !request.args || typeof request.args !== 'object' || Array.isArray(request.args)) return { ok: false, code: 'bad-args', message: englishT('boards:requests.invalidOperation') }
    return servedBoards(workspaceId)?.operation(request.operation, request.args) ?? boardOperation(workspaceId, request.operation, request.args)
  })
  ipcMain.handle(BOARD_OPEN, shownInWindow(async (event, request: { workspaceId: string; path?: string }) => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    const served = servedBoards(workspaceId)
    let folder = request.path
    if (folder === undefined) {
      // This computer's folder dialog can't choose a folder on the server.
      if (served) throw chooseAtServer(workspaceId)
      const chosen = await dialog.showOpenDialog(windowFromEvent(event)!, {
        title: t('boards:board.openDialog.title'), defaultPath: getWorkspaceInfo(workspaceId)?.rootPath, properties: ['openDirectory'],
      })
      if (chosen.canceled || !chosen.filePaths[0]) return null
      folder = chosen.filePaths[0]
    }
    return served ? served.open(folder) : boardOpen(workspaceId, folder)
  }))
  ipcMain.handle(BOARD_DETAIL, shownInWindow(async (event, request: { workspaceId: string; card: string; forDisplay?: boolean }): Promise<BoardDetailResult> => {
    humanWindowSessionKey(event)
    const workspaceId = workspaceIdOf(request)
    return servedBoards(workspaceId)?.detail(request.card) ?? boardDetail(workspaceId, request.card)
  }, forDisplay))
}
