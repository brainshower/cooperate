// =============================================================================
// Boards of a joined workspace, the joining app's side (Remote Works Like Local
// REQ-001): the server's CoOperate keeps them, so each board request of a window
// (ipcBoards.ts) goes to its `boards` service, and its board state comes back
// in this app's workspace id. Nothing is read from this computer's disk and no
// lock or history is kept here (INV-04).
//
// `servedBoards(workspaceId)`: null for a workspace whose boards are this app's
// own (local, or a folder elsewhere that isn't joined: today's refusal). For a
// joined one, its requests; each fails plainly while the server can't be
// reached, or when its CoOperate is older and has no boards to serve (INV-05).
// =============================================================================

import { BOARD_STATE } from '../../shared/ipc-channels'
import type { BoardStatePayload, BoardDetailResult } from '../../shared/boardBridge'
import { SERVE_BOARDS_FEATURE } from '../runtime/runtimeContract'
import { runtimes } from '../runtime/runtimeManager'
import { broadcastToAll } from '../windowRegistry'
import { SERVE_BOARDS_EVENT } from './boardsServed'
import { onServedEvent, workspaceOfRuntime } from './joinedServer'
import { inWorkspace } from './servedPaths'
import { asFailure, servedAsk } from './workspaceDataRoute'
import log from '../logger'

export interface JoinedBoards {
  state(boardId?: string): Promise<BoardStatePayload>
  /** A failure is returned as a window's refused operation is, never thrown. */
  operation(operation: string, args: unknown): Promise<unknown>
  open(path: string): Promise<{ boardId: string }>
  detail(card: string): Promise<BoardDetailResult>
  readMarks(boardId: string): Promise<unknown>
  markRead(request: { boardId: string; card: string; index: number }): Promise<void>
}

/** The joined server's boards for `workspaceId`, or null when this app's own apply. */
export function servedBoards(workspaceId: string): JoinedBoards | null {
  const ask = servedAsk(workspaceId, SERVE_BOARDS_FEATURE, 'boards', 'main:serve.workspaceData.boardsNeedUpdate')
  if (!ask) return null
  return {
    state: async boardId => await ask('state', boardId ? [boardId] : []) as BoardStatePayload,
    operation: (operation, args) => ask('op', [operation, args]).catch(asFailure),
    open: async path => await ask('open', [path]) as { boardId: string },
    detail: async card => await ask('detail', [card]) as BoardDetailResult,
    readMarks: boardId => ask('readMarks', [boardId]),
    async markRead(request) { await ask('markRead', [request]) },
  }
}

/** Read the joined workspace's boards again from the server and show them (a rejoin). */
async function refresh(runtimeId: string): Promise<void> {
  const workspace = workspaceOfRuntime(runtimeId)
  const boards = workspace ? servedBoards(workspace.id) : null
  if (!boards) return
  try { broadcastToAll(BOARD_STATE, await boards.state()) } catch (error) { log.warn('[joined boards] could not read the server\'s boards again: %O', error) }
}

/** Once, at startup. */
export function installJoinedBoards(): void {
  // Any change on the server, by any screen, its own window or the agent.
  onServedEvent(SERVE_BOARDS_EVENT, (runtimeId, event) => {
    const workspace = workspaceOfRuntime(runtimeId)
    if (workspace && event.args[0]) broadcastToAll(BOARD_STATE, inWorkspace(event.args[0] as BoardStatePayload, workspace.id))
  })
  // A rejoin: nothing stale stays shown.
  runtimes.onConnected(id => { void refresh(id) })
}
