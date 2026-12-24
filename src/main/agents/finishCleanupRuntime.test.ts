// The finish cleanup's wiring: closes are the ordinary agent close on the caller's own scope,
// a refusal stops before any close, and a board's ownership and unfinished cards are read
// from the board itself.
import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { InvokeScope } from '../extensions/extensionHostHandlers'

const f = vi.hoisted(() => ({
  denied: null as unknown,
  access: { ok: true } as { ok: boolean; error?: unknown },
  dispatched: [] as Array<{ scope: unknown; method: string; args: unknown }>,
  boards: [] as Array<{ read: () => unknown }>,
  todoBoardId: undefined as string | undefined,
  updated: [] as unknown[],
}))
vi.mock('../extensions/extensionHostHandlers', () => ({
  authorizeCateInvoke: () => f.denied,
  dispatchCateInvoke: async (scope: unknown, method: string, args: unknown) => { f.dispatched.push({ scope, method, args }); return { ok: true } },
}))
vi.mock('../extensions/panelAccess', () => ({
  knownPanels: () => [{ panelId: 'browser', workspaceId: 'ws' }, { panelId: 'elsewhere', workspaceId: 'other-ws' }],
  visiblePanelMatches: () => [],
  resolvePanelAccess: () => f.access,
  withPanelAccessProof: (scope: object, proof: object) => ({ ...scope, proof }),
}))
vi.mock('../boards/boardService', () => ({ getWorkspaceBoards: async () => ({ list: () => f.boards }) }))
vi.mock('../actorStore', () => ({ actorStore: {
  getActor: () => ({ id: 'lead', todoBoardId: f.todoBoardId, deliverablePanelIds: ['old-report', 'gone'] }),
  updateMetadata: (id: string, patch: unknown) => { f.updated.push({ id, patch }) },
} }))
import { finishDepsFor } from './finishCleanupRuntime'

const scope = { actorSessionKey: 'session', panelId: 'chat', workspaceId: 'ws', caller: 'terminal' } as InvokeScope
const actor = { id: 'lead', kind: 'agent' } as Actor
const board = (id: string, owner: string, statuses: string[]) => ({ read: () => ({
  board: { id, owner, created_by: owner, columns: [{ id: 'to-do', terminal: false }, { id: 'done', terminal: true }] },
  cards: statuses.map(status => ({ status })),
}) })

beforeEach(() => { f.denied = null; f.access = { ok: true }; f.dispatched = []; f.boards = []; f.todoBoardId = undefined; f.updated = [] })

test('closes as the agent through the ordinary panel close on its own scope', async () => {
  const deps = await finishDepsFor(scope, actor)
  await expect(deps.close('browser')).resolves.toStrictEqual({ ok: true })
  expect(f.dispatched).toStrictEqual([{ scope: { ...scope, proof: { panelId: 'browser', action: 'write' } }, method: 'cate.panel.close', args: { panelId: 'browser', ifUnshared: true } }])
  expect(deps.panels().map(panel => panel.panelId)).toStrictEqual(['browser'])
})

test('a refused call or a panel it cannot see returns the refusal and closes nothing', async () => {
  const deps = await finishDepsFor(scope, actor)
  f.denied = { ok: false, code: 'paused', message: 'Paused' }
  await expect(deps.close('browser')).resolves.toStrictEqual({ ok: false, code: 'paused', message: 'Paused' })
  f.denied = null
  f.access = { ok: false, error: { ok: false, code: 'no-such-panel', message: 'Missing' } }
  await expect(deps.close('browser')).resolves.toStrictEqual({ ok: false, code: 'no-such-panel', message: 'Missing' })
  expect(f.dispatched).toStrictEqual([])
})

test('reads a board\'s ownership and unfinished cards from the board', async () => {
  f.boards = [board('mine', 'lead', ['done']), board('busy', 'lead', ['done', 'to-do']), board('theirs', 'human:person', []), board('todo', 'human:person', [])]
  f.todoBoardId = 'todo'
  const deps = await finishDepsFor(scope, actor)
  await expect(deps.board('mine')).resolves.toStrictEqual({ own: true, unfinished: false })
  await expect(deps.board('busy')).resolves.toStrictEqual({ own: true, unfinished: true })
  await expect(deps.board('theirs')).resolves.toStrictEqual({ own: false, unfinished: false })
  await expect(deps.board('todo')).resolves.toStrictEqual({ own: true, unfinished: false })
  await expect(deps.board('missing')).resolves.toBeUndefined()
})

test('opens a deliverable file through the editor, a Markdown one rendered, and remembers only open deliverables', async () => {
  const deps = await finishDepsFor(scope, actor)
  await deps.open('notes/report.md')
  await deps.open('data/table.csv')
  expect(f.dispatched.map(call => [call.method, call.args])).toStrictEqual([
    ['cate.editor.openFile', { path: 'notes/report.md', preview: true }],
    ['cate.editor.openFile', { path: 'data/table.csv' }],
  ])
  expect(f.dispatched.every(call => call.scope === scope)).toBe(true)
  deps.rememberDeliverables(['browser'])
  expect(f.updated).toStrictEqual([{ id: 'lead', patch: { deliverablePanelIds: ['browser'] } }])
})
