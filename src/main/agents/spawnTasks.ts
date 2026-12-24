import { englishT } from '../../shared/i18n'
import type { SpawnCaller, WorkerSpec } from '../../shared/teams'
import type { WorkspaceBoardStore } from '../boards/boardRegistry'
import { canRead, resolveBoardFor } from '../boards/boardOps'
import { teamError } from './spawn'
import { privateAccessError } from '../nodes/errors'

export async function prepareWorkerTask(caller: SpawnCaller, spec: WorkerSpec, getBoards: (workspaceId: string) => Promise<WorkspaceBoardStore>): Promise<string> {
  if (spec.task !== undefined && spec.cardIds === undefined) return spec.task
  const store = await getBoards(caller.workspaceId)
  const cardText = async (id: string): Promise<string> => {
    const board = store.resolveCard(id)
    if (!canRead(caller, board.read().board)) throw teamError('no-such-card', englishT('agent:workerTask.cardMissing'))
    const card = await board.readCard(id)
    if (card.archived_at || board.read().board.archived_at) throw teamError('bad-args', englishT('agent:workerTask.archived'))
    return JSON.stringify({ board: board.read().board.id, boardName: board.read().board.name, columns: board.read().board.columns,
      id: card.id, title: card.title, description: card.description, status: card.status,
      assignee: card.assignee, blocked_on: card.blocked_on, comments: card.comments }, null, 2)
  }
  if (spec.cardIds) {
    const cards = (await Promise.all(spec.cardIds.map(cardText))).join('\n\n')
    const guidance = 'Put findings in card comments and move completed cards to a terminal column.'
    // A written brief leads; the cards follow as the worker's assigned, movable work.
    return spec.task !== undefined
      ? `${spec.task}\n\nYour assigned cards (you hold them, so you can move them). ${guidance}\n${cards}`
      : `Work on these assigned cards. ${guidance}\n${cards}`
  }
  const board = resolveBoardFor(caller, store, spec.board!)
  const config = board.read().board
  if (!canRead(caller, config)) throw privateAccessError('board', config)
  return `Pull work using board_next on board ${config.id}; stop when it returns no card. Put findings in card comments and move completed cards to a terminal column. Report your outcome.\n${JSON.stringify({ board: config, cards: board.read().cards.filter(card => !card.archived_at) }, null, 2)}`
}
