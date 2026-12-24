// =============================================================================
// The boards of a joined screen's workspace (Remote Works Like Local REQ-001,
// Spec §7.2): the `boards` service. The server's CoOperate does the work with
// its own stores, locks and history (INV-04); the screen asks.
//
//   - `state(boardId?)`, `detail(card)`, `readMarks(boardId)`: read.
//   - `op(operation, args)`: a board operation, as a window's; a read operation
//     (`show`, `list`, `readCard`, …) reads.
//   - `open(path)`, `markRead(request)`, and every other operation: change, so
//     only from the screen in control (INV-06): another screen gets `not-in-control`.
//
// Only the screen's own workspace: a workspace id the screen sends is never
// used. Paths it names are put in the server's terms (servedPaths.ts), and so
// are its direct chat ids. Every screen of the workspace gets `SERVE_BOARDS_EVENT`
// with the workspace's new board state when any board in it changes, made from
// any screen, the server's own window or the agent.
// Plain node: the board requests are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { hereFrom, inWorkspace } from './servedPaths'

/** The event a screen gets when its workspace's boards changed (args: the board state). */
export const SERVE_BOARDS_EVENT = 'serve:boards'

/** Board operations that change nothing. */
export const BOARD_READ_OPERATIONS: ReadonlySet<string> = new Set(['list', 'show', 'readCard', 'history', 'changes'])

export interface ServedBoards {
  state(workspaceId: string, boardId?: string): Promise<{ workspaceId: string }>
  operation(workspaceId: string, operation: string, args: unknown): Promise<unknown>
  open(workspaceId: string, path: string): Promise<{ boardId: string }>
  detail(workspaceId: string, card: string): Promise<unknown>
  readMarks(workspaceId: string, boardId: string): Promise<unknown>
  markRead(workspaceId: string, request: { boardId: string; card: string; index: number }): Promise<void>
  /** Told of each workspace's new board state, until the returned stop. */
  subscribe(listener: (state: { workspaceId: string }) => void): () => void
}

export class BoardsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

interface Screen {
  boards: ServedBoards
  here(): Promise<{ id: string; rootPath: string }>
  mayChange(): boolean
  /** The folder as the screen names it. */
  screenFolder: string
}

/** The board operation's arguments in the server's terms: its paths, its chat ids. */
function argsHere(args: unknown, screenFolder: string, workspace: { id: string; rootPath: string }): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const copy = inWorkspace({ ...(args as Record<string, unknown>) }, workspace.id)
  for (const key of ['path', 'at'] as const) {
    if (typeof copy[key] === 'string') copy[key] = hereFrom(screenFolder, workspace.rootPath, copy[key] as string)
  }
  return copy
}

/** The boards service of one screen. */
export function createBoardsService({ boards, here, mayChange, screenFolder }: Screen) {
  const refuseUnlessInControl = () => {
    if (!mayChange()) throw new BoardsRefusal('not-in-control', englishT('main:serve.notInControl'))
  }
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      const workspace = await here()
      if (method === 'state') return boards.state(workspace.id, typeof args[0] === 'string' && args[0] ? args[0] : undefined)
      if (method === 'detail') return boards.detail(workspace.id, String(args[0] ?? ''))
      if (method === 'readMarks') return boards.readMarks(workspace.id, String(args[0] ?? ''))
      if (method === 'op') {
        const operation = String(args[0] ?? '')
        if (!BOARD_READ_OPERATIONS.has(operation)) refuseUnlessInControl()
        return boards.operation(workspace.id, operation, argsHere(args[1], screenFolder, workspace))
      }
      if (method === 'open') {
        refuseUnlessInControl()
        return boards.open(workspace.id, hereFrom(screenFolder, workspace.rootPath, String(args[0] ?? '')) ?? '')
      }
      if (method === 'markRead') {
        refuseUnlessInControl()
        const request = (args[0] ?? {}) as { boardId?: unknown; card?: unknown; index?: unknown }
        return boards.markRead(workspace.id, { boardId: String(request.boardId ?? ''), card: String(request.card ?? ''), index: Number(request.index) })
      }
      throw new BoardsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `boards.${method}` }))
    },
    subscribe(listener: (state: unknown) => void): () => void {
      let workspaceId: string | undefined
      void here().then(workspace => { workspaceId = workspace.id }, () => {})
      return boards.subscribe(state => { if (workspaceId && state.workspaceId === workspaceId) listener(state) })
    },
  }
}
