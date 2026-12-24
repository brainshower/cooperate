import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
const f = vi.hoisted(() => ({
  actors: new Map<string, Actor>(), terminate: vi.fn(), check: vi.fn(), dispatch: vi.fn(), authorize: vi.fn(),
  panels: [] as Array<{ panelId: string; hostActorIds: string[] }>,
}))
vi.mock('../actorStore', () => ({ actorStore: {
  actorForSession: () => f.actors.get('lead'), getActor: (id: string) => f.actors.get(id),
} }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { callerForPanel: () => ({ physicalPanelId: 'lead-panel' }) } }))
vi.mock('./workerResults', () => ({ getWorkerResults: async () => ({}) }))
vi.mock('./spawnRuntime', () => ({ rememberInvocation: vi.fn(), getSpawnService: vi.fn() }))
vi.mock('./termination', () => ({ terminateTeamActor: f.terminate }))
vi.mock('./teamStore', () => ({ teamStore: { teamOf: (id: string) => [...f.actors.values()].filter(actor => actor.id === id || actor.parentActorId === id) } }))
vi.mock('./panelClose', () => ({ panelCloseSnapshot: async () => ({ panels: f.panels }), checkAgentPanelClose: f.check }))
vi.mock('../extensions/extensionHostHandlers', () => ({ dispatchCateInvoke: f.dispatch, authorizeCateInvoke: f.authorize }))
import { dispatchTeamMethod } from './teamApi'
const scope = { actorSessionKey: 'session', actorId: 'lead', panelId: 'logical', workspaceId: 'ws' } as InvokeScope
beforeEach(() => {
  f.actors = new Map([
    ['lead', { id: 'lead', kind: 'agent' } as Actor],
    ['worker', { id: 'worker', kind: 'agent', parentActorId: 'lead' } as Actor],
    ['child', { id: 'child', kind: 'agent', parentActorId: 'worker' } as Actor],
  ])
  f.panels = [{ panelId: 'host', hostActorIds: ['worker'] }, { panelId: 'child-host', hostActorIds: ['child'] }]
  f.terminate.mockReset().mockResolvedValue({ ended: ['worker'], panelsKept: [], cardsReleased: [] })
  f.check.mockReset().mockResolvedValue(undefined)
  f.dispatch.mockReset().mockResolvedValue({ ok: true })
  f.authorize.mockReset().mockReturnValue(null)
})
test('default terminate does not inspect or close hosts', async () => {
  await expect(dispatchTeamMethod(scope, 'cate.agent.terminate', { actorId: 'worker' })).resolves.toMatchObject({ ended: ['worker'] })
  expect(f.check).not.toHaveBeenCalled(); expect(f.dispatch).not.toHaveBeenCalled()
})
test('closes the worker host through the same authorized dispatch, including an ended worker', async () => {
  f.actors.get('worker')!.endedAt = 'ended'
  f.terminate.mockResolvedValue({ ended: [] })
  await expect(dispatchTeamMethod(scope, 'cate.agent.terminate', { actorId: 'worker', closePanel: true })).resolves
    .toMatchObject({ ended: [], panelsClosed: ['host'] })
  expect(f.dispatch).toHaveBeenCalledWith(scope, 'cate.panel.close', { panelId: 'host' })
  expect(f.check).toHaveBeenNthCalledWith(1, 'ws', f.actors.get('lead'), 'host', 'lead-panel', new Set(['worker']))
  expect(f.check).toHaveBeenNthCalledWith(2, 'ws', f.actors.get('lead'), 'host', 'lead-panel', undefined)
})
test('cascade closes only selected subtree hosts', async () => {
  const result = await dispatchTeamMethod(scope, 'cate.agent.terminate', { actorId: 'worker', cascade: true, closePanel: true })
  expect(result).toMatchObject({ panelsClosed: ['host', 'child-host'] })
})
test('self or unrelated targets are rejected before panel inspection or termination', async () => {
  for (const actorId of ['lead', 'outsider']) {
    await expect(dispatchTeamMethod(scope, 'cate.agent.terminate', { actorId, closePanel: true })).resolves.toMatchObject({ code: 'no-such-actor' })
  }
  expect(f.check).not.toHaveBeenCalled(); expect(f.terminate).not.toHaveBeenCalled()
})
test('requires panel capability before stopping the worker', async () => {
  f.authorize.mockReturnValue({ error: 'scope-denied' })
  await expect(dispatchTeamMethod(scope, 'cate.agent.terminate', { actorId: 'worker', closePanel: true })).resolves.toMatchObject({ ok: false, code: 'scope-denied' })
  expect(f.terminate).not.toHaveBeenCalled()
})
