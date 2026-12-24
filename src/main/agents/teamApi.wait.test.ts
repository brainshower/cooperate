import { expect, vi, test } from 'vitest'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
// Regression: spawn_agent / agent_wait are long-poll HTTP calls from the Pi
// extension (Node fetch, default headers timeout 300 s). A wait past that
// surfaced as "fetch failed". The host must yield `pending` before 300 s.
const state = vi.hoisted(() => ({ waits: [] as number[] }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => ({ id: 'cate-agent:ws:parent', kind: 'agent', displayName: 'Parent' }), updateMetadata: () => {} } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { callerForPanel: () => undefined, activeToolsForActor: () => ['read'], appendActorChatEvent: async () => {} } }))
vi.mock('./workerResults', () => ({ getWorkerResults: async () => ({ waitForWorkers: async (_c: unknown, _ids: string[], ms: number) => { state.waits.push(ms); return { pending: true } } }) }))
vi.mock('./spawnRuntime', () => ({ rememberInvocation: () => {}, getSpawnService: () => ({ spawnBatch: async () => ({ workers: [{ actorId: 'w1', panelId: 'p1', displayName: 'W' }], results: [{ started: true }] }) }) }))
import { dispatchTeamMethod, MAX_WAIT_MS } from './teamApi'
const scope = { workspaceId: 'ws', actorSessionKey: 'native-session' } as InvokeScope

test('caps spawn and wait long-polls below the 300 s fetch headers timeout', async () => {
  expect(MAX_WAIT_MS).toBeLessThan(300_000)
  await dispatchTeamMethod(scope, 'cate.agent.spawnMany', { workers: [{ role: 'researcher', goal: 'Read', task: 'Read' }], _toolCallId: 't1' })
  await dispatchTeamMethod(scope, 'cate.agent.spawnMany', { workers: [{ role: 'researcher', goal: 'Read', task: 'Read' }], timeoutMs: 1_200_000, _toolCallId: 't2' })
  await dispatchTeamMethod(scope, 'cate.agent.wait', { workerIds: ['w1'], timeoutMs: 1_200_000 })
  expect(state.waits).toStrictEqual([MAX_WAIT_MS, MAX_WAIT_MS, MAX_WAIT_MS])
})
