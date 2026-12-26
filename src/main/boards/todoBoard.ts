// Phase 12 D5–D8: one to-do board per Pi chat.
//
//   • An ordinary chat's board is recorded on its actor (actors persist, so it
//     survives resume) and created on first need.
//   • A worker inherits its spawner's board (D7): it gets participant access
//     without a join request, and never creates a board of its own.
//   • Voice conversations share one voice board per workspace (D8).
//
// `cate.board.todo` with `create: false` only reports the board; the cate-kanban
// extension asks that way every turn to name the board in its prompt section.
import { createHash, randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Actor, ActorMetadata } from '../../shared/types'
import type { BoardCaller } from '../../shared/boards'
import type { WorkspaceBoardStore } from './boardRegistry'
import type { BoardStore } from './boardStore'
import { grantInheritedParticipant } from './boardOps'
import { t, englishT } from '../../shared/i18n'
import { PROJECT_DIR } from '../../shared/brandFolders'

export const VOICE_TODO_FOLDER = `${PROJECT_DIR}/boards/voice-todo`
// A to-do board's name and description come from the resources when the board
// is created; from then on they are the board's own data.
export const voiceTodoName = () => t('boards:todoBoard.voice.name')
export const todoName = (agentName: string) => t('boards:todoBoard.name', { agent: agentName })
/** Phase 12.2 R5: to-do boards describe themselves. */
export const voiceTodoDescription = () => t('boards:todoBoard.voice.description')
export const todoDescription = (agentName: string) => t('boards:todoBoard.description', { agent: agentName })

export interface TodoBoardDeps {
  store: WorkspaceBoardStore
  getActor(id: string): Actor | undefined
  updateActor(id: string, metadata: ActorMetadata): void
  isVoice(id: string): boolean
  human(): BoardCaller
  /** Create through the ordinary board operation, so the board opens for the user. */
  create(caller: BoardCaller, args: { name: string; at: string; temporary?: boolean; visibility?: 'private' | 'workspace'; description?: string }): Promise<unknown>
  /** The board's kanban panel, when the human holds its claim (D6). */
  humanHeldPanel?(boardId: string): string | undefined
}

export type TodoScope = 'chat' | 'inherited' | 'voice'
export interface TodoBoardResult {
  ok: true
  board: { id: string; name: string; path: string } | null
  scope: TodoScope
  created: boolean
  heldByHuman?: { panelId: string }
  message: string
}
type Failure = { ok: false; code: string; message: string }

function live(store: WorkspaceBoardStore, id: string | undefined): BoardStore | undefined {
  if (!id) return undefined
  const found = store.list().find(board => board.read().board.id === id)
  return found && !found.read().board.archived_at ? found : undefined
}

function inFolder(store: WorkspaceBoardStore, folder: string): BoardStore | undefined {
  const target = path.resolve(store.workspacePath, folder)
  return store.list().filter(board => !board.read().board.archived_at)
    .find(board => path.resolve(board.folder) === target || path.basename(board.folder).startsWith(`${path.basename(target)}-`) && path.dirname(path.resolve(board.folder)) === path.dirname(target))
}

/** A fresh folder: the base path, or the base with a suffix when an archived board holds it. */
function freeFolder(store: WorkspaceBoardStore, base: string): string {
  const taken = (folder: string) => fs.existsSync(path.join(store.workspacePath, folder, 'board.yaml'))
  return taken(base) ? `${base}-${randomBytes(3).toString('hex')}` : base
}

/** The board an actor uses without creating one: its own record, else its spawner's. */
function effectiveBoard(deps: TodoBoardDeps, actor: Actor, seen = new Set<string>()): { board: BoardStore; scope: TodoScope } | undefined {
  if (seen.has(actor.id)) return undefined
  seen.add(actor.id)
  if (deps.isVoice(actor.id)) {
    const board = inFolder(deps.store, VOICE_TODO_FOLDER)
    return board ? { board, scope: 'voice' } : undefined
  }
  const own = live(deps.store, actor.todoBoardId)
  if (own) return { board: own, scope: actor.parentActorId ? 'inherited' : 'chat' }
  const parent = actor.parentActorId ? deps.getActor(actor.parentActorId) : undefined
  const inherited = parent ? effectiveBoard(deps, parent, seen) : undefined
  return inherited && { board: inherited.board, scope: 'inherited' }
}

function describe(store: WorkspaceBoardStore, board: BoardStore) {
  const record = store.record(board)
  return { id: record.id, name: record.name, path: record.path }
}

function reclaim(deps: TodoBoardDeps, boardId: string): { heldByHuman?: { panelId: string }; note: string } {
  const panelId = deps.humanHeldPanel?.(boardId)
  return panelId
    ? { heldByHuman: { panelId }, note: englishT('boards:agentTodoBoard.humanTookOver', { panel: String(panelId), panelId: String(panelId) }) }
    : { note: '' }
}

export async function resolveTodoBoard(caller: BoardCaller, options: { create: boolean }, deps: TodoBoardDeps): Promise<TodoBoardResult | Failure> {
  const actor = deps.getActor(caller.actor.id)
  if (!actor || actor.kind !== 'agent') return { ok: false, code: 'bad-args', message: englishT('boards:agentTodoBoard.onlyAgent') }
  const voice = deps.isVoice(actor.id)
  const worker = !voice && !!actor.parentActorId
  const existing = effectiveBoard(deps, actor)

  if (existing) {
    const id = existing.board.read().board.id
    const config = existing.board.read().board
    // D7/D8: inherited and shared boards come with participation, no join request.
    if (config.owner !== actor.id && !config.participants.includes(actor.id)) {
      const granted = await grantInheritedParticipant(deps.human(), deps.store, { board: id, actor: actor.id })
      if (!granted.ok) return { ok: false, code: 'bad-args', message: englishT('boards:agentTodoBoard.shareFailed') }
    }
    if (actor.todoBoardId !== id) deps.updateActor(actor.id, { todoBoardId: id })
    const board = describe(deps.store, existing.board)
    const { heldByHuman, note } = reclaim(deps, id)
    const message = existing.scope === 'voice'
      ? englishT('boards:agentTodoBoard.sharedVoiceBoard', { name: String(board.name), id: String(board.id) })
      : existing.scope === 'inherited'
        ? englishT('boards:agentTodoBoard.sharedWorkerBoard', { name: String(board.name), id: String(board.id) })
        : englishT('boards:agentTodoBoard.yourBoard', { name: String(board.name), id: String(board.id) })
    return { ok: true, board, scope: existing.scope, created: false, ...(heldByHuman ? { heldByHuman } : {}), message: message + note }
  }

  if (worker) return { ok: true, board: null, scope: 'inherited', created: false,
    message: englishT('boards:agentTodoBoard.parentHasNoBoard') }
  if (!options.create) return { ok: true, board: null, scope: voice ? 'voice' : 'chat', created: false,
    message: englishT('boards:agentTodoBoard.noBoard') }

  const at = voice ? freeFolder(deps.store, VOICE_TODO_FOLDER)
    : freeFolder(deps.store, `${PROJECT_DIR}/boards/todo-${createHash('sha256').update(actor.id).digest('hex').slice(0, 10)}`)
  const name = voice ? voiceTodoName() : todoName(actor.displayName)
  const description = voice ? voiceTodoDescription() : todoDescription(actor.displayName)
  const result = await deps.create(caller, { name, at, description, ...(voice ? { visibility: 'workspace' as const } : { temporary: true }) }) as { ok?: boolean; board?: { id?: string }; code?: string; message?: string }
  const id = result?.board?.id
  const board = live(deps.store, id)
  if (!result?.ok || !id || !board) return { ok: false, code: result?.code ?? 'bad-args', message: result?.message ?? englishT('boards:agentTodoBoard.createFailed') }
  deps.updateActor(actor.id, { todoBoardId: id })
  const described = describe(deps.store, board)
  return { ok: true, board: described, scope: voice ? 'voice' : 'chat', created: true,
    message: voice
      ? englishT('boards:agentTodoBoard.createdVoiceBoard', { name: String(described.name), id: String(described.id) })
      : englishT('boards:agentTodoBoard.createdBoard', { name: String(described.name), id: String(described.id) }) }
}
