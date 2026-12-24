import { expect, vi, test } from 'vitest'
import type { SpawnCaller } from '../../shared/teams'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
import { createSpawnService, type ResolvedWorker } from './spawn'
const state = vi.hoisted(() => ({ tools: ['read', 'browser_open'] as string[] | undefined, created: [] as ResolvedWorker[], service: undefined as ReturnType<typeof createSpawnService> | undefined }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => ({ id: 'cate-agent:ws:parent', kind: 'agent', displayName: 'Parent' }) } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { callerForPanel: () => undefined, activeToolsForActor: () => state.tools } }))
vi.mock('./workerResults', () => ({ getWorkerResults: async () => ({}) }))
vi.mock('./spawnRuntime', () => ({ rememberInvocation: () => {}, getSpawnService: () => state.service }))
import { dispatchTeamMethod } from './teamApi'
const scope = { workspaceId: 'ws', actorSessionKey: 'native-session' } as InvokeScope
test('raw API arguments cannot replace the native parent tool snapshot', async () => {
  state.service = createSpawnService({ hasSpawn: () => true, requireSpawn() {},
    resolveRole: async () => ({ name: 'researcher', description: 'Research', tools: [], grants: [], operationalRules: '', defaultPersona: '' }),
    defaultModel: () => 'fixture/model', prepareTask: async () => 'Read', preflight: async () => {}, authorize: async () => ({}),
    create: async (_caller: SpawnCaller, spec: ResolvedWorker) => { state.created.push(spec); return { actorId: 'child', panelId: 'child-panel', displayName: 'Child' } },
    assign: async () => {}, grant() {}, start: async () => {}, log() {},
  })
  const request = { role: 'researcher', goal: 'Read sources', task: 'Read', tools: ['*'], _activeTools: ['write', 'bash', 'mcp_private'] }
  await expect(dispatchTeamMethod(scope, 'cate.agent.spawn', request)).resolves.toMatchObject({ actorId: 'child' })
  expect(state.created[0].tools).toStrictEqual(['read', 'browser_open'])
  state.tools = undefined
  await expect(dispatchTeamMethod(scope, 'cate.agent.spawn', request)).resolves.toMatchObject({ code: 'tools-unavailable' })
  expect(state.created).toHaveLength(1)
})
