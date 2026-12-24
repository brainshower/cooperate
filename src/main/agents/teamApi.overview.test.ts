import { expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
const f = vi.hoisted(() => ({ get: vi.fn((id: string) => ({ actor: { id } })) }))
vi.mock('../actorStore', () => ({ actorStore: {
  actorForSession: (key: string) => key === 'lead-session' ? { id: 'lead', kind: 'agent', workspaceId: 'ws', displayName: 'Lead' } as Actor : undefined,
  listActors: () => [
    { id: 'lead', kind: 'agent', workspaceId: 'ws', displayName: 'Lead' },
    { id: 'worker', kind: 'agent', workspaceId: 'ws', displayName: 'notion-researcher', parentActorId: 'lead' },
  ] as Actor[],
} }))
vi.mock('./agentOverviewRuntime', () => ({ agentOverview: { get: f.get } }))
vi.mock('./workerResults', () => ({ getWorkerResults: async () => ({}) }))
import { dispatchTeamMethod } from './teamApi'
const human = { workspaceId: 'ws' } as InvokeScope

test('T-U-047 T-U-049 a human terminal with no actor identity reads a named agent overview in its workspace', async () => {
  await expect(dispatchTeamMethod(human, 'cate.agent.overview', { actor: 'notion-researcher' })).resolves.toStrictEqual({ actor: { id: 'worker' } })
  await expect(dispatchTeamMethod(human, 'cate.agent.overview', {})).resolves.toMatchObject({ ok: false, code: 'no-actor', message: expect.stringContaining('cooperate agent overview <actor>') })
  await expect(dispatchTeamMethod({ ...human, actorSessionKey: 'lead-session' }, 'cate.agent.overview', {})).resolves.toStrictEqual({ actor: { id: 'lead' } })
  await expect(dispatchTeamMethod(human, 'cate.agent.setGoal', { goal: 'x' })).resolves.toMatchObject({ ok: false, code: 'no-actor' })
})
