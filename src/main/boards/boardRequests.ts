// =============================================================================
// The person's board requests, done by this app for one of its workspaces: what
// a window asks through `ipcBoards.ts`, and what a joined screen asks the server
// through the `boards` service (boardsServed.ts, Remote Works Like Local
// REQ-001). Both run here, with this app's stores, locks and history.
// =============================================================================

import type { BoardFailure } from '../../shared/boards'
import type { BoardDetailResult, BoardStatePayload } from '../../shared/boardBridge'
import { getInterruptStore } from '../interrupts/ipcInterrupts'
import { executeBoardOperation } from './boardOps'
import { readMarks, markRead } from '../nodes/readMark'
import { readHistory } from './history'
import { BoardError } from './errors'
import { englishT } from '../../shared/i18n'
import { boardState, reconcileBoardReplies, getWorkspaceBoards, humanBoardCaller, runBoardOperation } from './boardService'

export async function boardReadMarks(workspaceId: string, boardId: string) {
  const store = await getWorkspaceBoards(workspaceId)
  return readMarks(store.resolveBoard(boardId).folder, humanBoardCaller().actor.id)
}

export async function boardMarkRead(workspaceId: string, request: { boardId: string; card: string; index: number }): Promise<void> {
  const store = await getWorkspaceBoards(workspaceId)
  const board = store.resolveBoard(request.boardId)
  const card = await board.readCard(request.card)
  if (request.index >= card.comments.length) throw new BoardError('bad-args', englishT('boards:requests.invalidReadMark'))
  await markRead(board.folder, humanBoardCaller().actor.id, card.id, request.index)
  await reconcileBoardReplies(store, board)
}

export async function boardStateFor(workspaceId: string, boardId?: string): Promise<BoardStatePayload> {
  const state = await boardState(await getWorkspaceBoards(workspaceId))
  if (boardId) state.boards = state.boards.filter(snapshot => snapshot.board.id === boardId)
  return state
}

export function boardOperation(workspaceId: string, operation: string, args: unknown) {
  if (typeof operation !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) return Promise.resolve({ ok: false, code: 'bad-args', message: englishT('boards:requests.invalidOperation') })
  return runBoardOperation(workspaceId, humanBoardCaller(), operation as never, args as never, { announceOpen: false, forDisplay: true })
}

/** Open the board in `folder`; its id. */
export async function boardOpen(workspaceId: string, folder: unknown): Promise<{ boardId: string }> {
  if (typeof folder !== 'string') throw new BoardError('bad-args', englishT('boards:requests.folderRequired'))
  const result = await runBoardOperation(workspaceId, humanBoardCaller(), 'open', { path: folder }, { announceOpen: false, forDisplay: true })
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false && 'code' in result && 'message' in result) throw new BoardError(String(result.code), (result as BoardFailure).messageRef ?? String(result.message))
  if (!result || typeof result !== 'object' || !('board' in result) || !result.board) throw new Error(englishT('boards:requests.openFailed'))
  return { boardId: (result.board as { id: string }).id }
}

export async function boardDetail(workspaceId: string, cardReference: string): Promise<BoardDetailResult> {
  const store = await getWorkspaceBoards(workspaceId)
  const result = await executeBoardOperation(humanBoardCaller(), store, 'readCard', { card: cardReference })
  if (!result || typeof result !== 'object' || !('card' in result) || !result.card) throw new BoardError('no-such-card', { key: 'boards:errors.notFound.card' })
  const card = result.card as BoardDetailResult['card']
  const board = store.resolveCard(cardReference)
  return { card, history: await readHistory(board.folder, {}), interrupts: getInterruptStore().list().filter(record => card.linked_interrupts.includes(record.id)) }
}
