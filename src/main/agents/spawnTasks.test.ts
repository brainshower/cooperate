// Test Plan: phase-5-multi-agent-research §4.2
import { expect, vi, test } from 'vitest'
import type { SpawnCaller } from '../../shared/teams'
import type { WorkspaceBoardStore } from '../boards/boardRegistry'
import { prepareWorkerTask } from './spawnTasks'
const caller = { actor: { id: 'lead', kind: 'agent' }, workspaceId: 'workspace', sessionKey: 'session' } as SpawnCaller
function fixture(visible = true) {
  const board = { id: 'brd_111111', name: 'Research comparison', owner: visible ? 'lead' : 'other', created_by: 'other', visibility: 'private', participants: [], columns: [{ id: 'todo', name: 'To investigate' }, { id: 'done', name: 'Finished', terminal: true }] }
  const card = { id: 'card-id', title: 'Compare evidence', description: 'Compare the two reports.', status: 'todo', assignee: null, blocked_on: null, comments: [{ author: 'source-reader', text: 'The earlier report disagrees.' }] }
  const source = { read: () => ({ board, cards: [card] }), readCard: vi.fn(async () => card) }
  const store = { list: () => [source], resolveCard: vi.fn(() => source), resolveBoard: vi.fn(() => source) } as unknown as WorkspaceBoardStore
  const getBoards = vi.fn(async () => store)
  return { getBoards, source, board, card }
}
test('T-U-5.2.11 passes an inline task verbatim without reading a board', async () => {
  const f = fixture()
  const task = '  Preserve this exact task.\nIncluding spacing.\n'
  await expect(prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', task }, f.getBoards)).resolves.toBe(task)
  expect(f.getBoards).not.toHaveBeenCalled()
})
test('T-U-5.2.11 supplies card title, description, comments, board/column names and operational completion guidance', async () => {
  const f = fixture()
  const prompt = await prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', cardIds: ['card-id'] }, f.getBoards)
  for (const text of ['Compare evidence', 'Compare the two reports.', 'The earlier report disagrees.', 'Research comparison', 'To investigate', 'Finished', 'Put findings in card comments', 'move completed cards to a terminal column']) expect(prompt).toContain(text)
  expect(f.source.readCard).toHaveBeenCalledWith('card-id')
})
test('T-U-5.2.11 includes the board summary and explicit pull-until-empty guidance', async () => {
  const f = fixture()
  const prompt = await prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', board: 'brd_111111' }, f.getBoards)
  for (const text of ['board_next', 'stop when it returns no card', 'Research comparison', 'Compare evidence', 'Report your outcome']) expect(prompt).toContain(text)
})
test('does not leak private card content before authorization to read the board', async () => {
  const f = fixture(false)
  await expect(prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', cardIds: ['card-id'] }, f.getBoards)).rejects.toMatchObject({ code: 'no-such-card' })
  expect(f.source.readCard).not.toHaveBeenCalled()
  await expect(prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', board: 'brd_111111' }, f.getBoards)).rejects.toMatchObject({ code: 'not-participant', message: 'Board "Research comparison" (brd_111111) is private; request access with board_join (CLI: cooperate board join) and provide a narrative. Access requires human approval.' })
})

test('combines a written task with assigned cards: the brief leads, then the card details', async () => {
  const f = fixture()
  const prompt = await prepareWorkerTask(caller, { goal: 'Research the assigned sources', role: 'researcher', task: 'Read phases 1-5 and report built/deferred/open.', cardIds: ['card-id'] }, f.getBoards)
  expect(prompt.startsWith('Read phases 1-5 and report built/deferred/open.')).toBe(true)
  for (const text of ['Your assigned cards', 'you hold them', 'Compare evidence', 'move completed cards to a terminal column']) expect(prompt).toContain(text)
})
