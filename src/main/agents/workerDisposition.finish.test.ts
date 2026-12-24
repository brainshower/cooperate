// A worker's settlement runs its held finish cleanup with the settled outcome, reports what
// closed, and still settles when the cleanup fails.
import { beforeEach, expect, vi, test } from 'vitest'

const f = vi.hoisted(() => ({
  calls: [] as unknown[][],
  impl: (async () => undefined) as (actorId: string, outcome: string) => Promise<unknown>,
}))
vi.mock('../boards/boardService', () => ({ getWorkspaceBoards: async () => ({ list: () => [] }) }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('./workerResourcesRuntime', () => ({ transferFinishedWorkerResources: vi.fn(async () => {}) }))
vi.mock('./finishCleanupRuntime', () => ({ settleWorkerFinish: (actorId: string, outcome: string) => { f.calls.push([actorId, outcome]); return f.impl(actorId, outcome) } }))
import { workerDisposition } from './workerDisposition'

const run = { caller: { actor: { id: 'lead', kind: 'agent', displayName: 'Lead' }, workspaceId: 'ws', sessionKey: 'lead' }, worker: { actorId: 'worker', displayName: 'Researcher' } } as Parameters<typeof workerDisposition>[0]
beforeEach(() => { f.calls = [] })

test('passes the settled outcome to the held cleanup and reports what closed and what was delivered', async () => {
  f.impl = async (_id: string, outcome: string) => outcome === 'done' ? { closed: ['worker-browser'], kept: [], deliverables: ['notes'] } : undefined
  await expect(workerDisposition(run, 'done')).resolves.toStrictEqual({ cardsReleased: [], panelsKept: [], panelsClosed: ['worker-browser'], deliverables: ['notes'] })
  await expect(workerDisposition(run, 'aborted')).resolves.toStrictEqual({ cardsReleased: [], panelsKept: [] })
  expect(f.calls).toStrictEqual([['worker', 'done'], ['worker', 'aborted']])
})

test('a cleanup that fails leaves the panels open and the worker still settles', async () => {
  f.impl = async () => { throw new Error('window gone') }
  await expect(workerDisposition(run, 'done')).resolves.toStrictEqual({ cardsReleased: [], panelsKept: [] })
})
