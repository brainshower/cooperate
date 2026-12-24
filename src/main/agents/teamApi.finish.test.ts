// report_outcome `done` as the finish signal (harness review 2026-12-16, cluster 5): the agent is
// the call's own session actor, a top-level chat cleans up at once, a worker when it settles as
// done, and any other outcome closes nothing.
import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
import type { FinishDeps, FinishPanel } from './finishCleanup'

const f = vi.hoisted(() => ({
  session: 'lead' as string,
  actors: new Map<string, { id: string; kind: 'agent'; host: 'pi' }>(),
  workers: new Set<string>(),
  declared: [] as unknown[],
  panels: [] as FinishPanel[],
  closed: [] as string[],
  depsFor: [] as Array<{ scope: unknown; actorId: string }>,
  escalated: vi.fn(async () => {}),
}))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => f.actors.get(f.session), getActor: (id: string) => f.actors.get(id) } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { callerForPanel: () => undefined } }))
vi.mock('./spawnRuntime', () => ({ rememberInvocation: vi.fn(), getSpawnService: vi.fn() }))
vi.mock('./workerEscalation', () => ({ escalateWorker: f.escalated }))
vi.mock('./workerResults', async importOriginal => ({
  ...await importOriginal<typeof import('./workerResults')>(),
  getWorkerResults: async () => ({
    has: (id: string) => f.workers.has(id),
    declare: (_id: string, input: unknown) => { f.declared.push(input); return 'Outcome recorded; finish your message and stop.' },
  }),
}))
vi.mock('./finishCleanupRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('./finishCleanupRuntime')>(),
  finishDepsFor: async (scope: unknown, actor: Actor): Promise<FinishDeps> => {
    f.depsFor.push({ scope, actorId: actor.id })
    return {
      panels: () => f.panels,
      matches: reference => f.panels.filter(panel => panel.panelId === reference).map(panel => panel.panelId),
      open: async () => ({ error: 'file-not-found' }),
      board: async () => undefined,
      close: async panelId => { f.closed.push(panelId); f.panels = f.panels.filter(panel => panel.panelId !== panelId); return { ok: true } },
      earlierDeliverables: () => [],
      rememberDeliverables: () => {},
    }
  },
}))
import { dispatchTeamMethod } from './teamApi'
import { settleWorkerFinish } from './finishCleanupRuntime'

const scope = { actorSessionKey: 'session', panelId: 'chat', workspaceId: 'ws' } as InvokeScope
const panel = (panelId: string, creatorActorId: string) => ({ panelId, type: 'browser', title: panelId, creatorActorId }) as FinishPanel

beforeEach(() => {
  f.session = 'lead'
  f.actors = new Map([['lead', { id: 'lead', kind: 'agent', host: 'pi' }], ['worker', { id: 'worker', kind: 'agent', host: 'pi' }], ['other', { id: 'other', kind: 'agent', host: 'pi' }]])
  f.workers = new Set(['worker'])
  f.declared = []; f.closed = []; f.depsFor = []
  f.panels = [panel('lead-browser', 'lead'), panel('report', 'lead'), panel('other-browser', 'other'), panel('person-browser', 'human:person')]
})

test('a top-level chat reporting done keeps its deliverable and closes its other panels, as its own session actor whatever the arguments say', async () => {
  const reply = await dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'done', summary: 'Wrote the report.', deliverables: ['report'], actorId: 'other', creatorActorId: 'other' })
  expect(f.depsFor).toStrictEqual([{ scope, actorId: 'lead' }])
  expect(f.closed).toStrictEqual(['lead-browser'])
  expect(reply).toBe('Outcome recorded; finish your message and stop. Closed the panels you opened for this work: lead-browser. Kept open: report (deliverable).')
})

test('a top-level escalation, an unknown deliverable or a missing summary closes nothing', async () => {
  await expect(dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'escalate', summary: 'Need a decision.' })).resolves.toContain('Outcome recorded')
  await expect(dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'done', summary: 'Done.', deliverables: ['nowhere.docx'] })).resolves.toMatchObject({ ok: false, code: 'unknown-deliverable' })
  await expect(dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'done', summary: ' ' })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  await expect(dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'failed', summary: 'Broke.' })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  expect(f.closed).toStrictEqual([])
})

test('a worker\'s done closes its panels only when it settles as done; stopped or failed after it, nothing closes', async () => {
  f.session = 'worker'
  f.panels = [panel('worker-browser', 'worker'), panel('worker-notes', 'worker'), panel('lead-browser', 'lead')]
  await expect(dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'done', summary: 'Read the sources.', deliverables: ['worker-notes'] })).resolves.toBe('Outcome recorded; finish your message and stop.')
  expect(f.declared).toStrictEqual([{ outcome: 'done', summary: 'Read the sources.' }])
  expect(f.closed).toStrictEqual([])
  await expect(settleWorkerFinish('worker', 'aborted')).resolves.toBeUndefined()
  expect(f.closed).toStrictEqual([])

  await dispatchTeamMethod(scope, 'cate.agent.return', { outcome: 'done', summary: 'Read the sources.', deliverables: ['worker-notes'] })
  await expect(settleWorkerFinish('worker', 'done')).resolves.toMatchObject({ closed: ['worker-browser'], deliverables: ['worker-notes'] })
  expect(f.closed).toStrictEqual(['worker-browser'])
  // Settled once: a second settlement has nothing held.
  await expect(settleWorkerFinish('worker', 'done')).resolves.toBeUndefined()
})

test('a worker reporting incomplete or failed holds no cleanup', async () => {
  f.session = 'worker'
  f.panels = [panel('worker-browser', 'worker')]
  for (const outcome of ['incomplete', 'failed', 'escalate']) {
    await dispatchTeamMethod(scope, 'cate.agent.return', { outcome, summary: 'Stopped here.' })
    await expect(settleWorkerFinish('worker', 'done')).resolves.toBeUndefined()
  }
  expect(f.depsFor).toStrictEqual([])
  expect(f.closed).toStrictEqual([])
})
