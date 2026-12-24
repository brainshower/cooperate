import { expect, vi, test } from 'vitest'
import type { SpawnCaller } from '../../shared/teams'
import type { SpawnDependencies, ResolvedWorker } from './spawn'

const fixture = vi.hoisted(() => ({
  intent: undefined as undefined | { parentActorId: string; sessionKey: string },
  claims: [] as Array<{ parentActorId: string; sessionKey: string }>,
  starts: [] as string[],
  releaseFirst: undefined as undefined | (() => void),
  panels: [] as any[],
  titles: [] as string[],
}))
vi.mock('electron', () => ({ app: {} }))
vi.mock('../actorStore', () => ({ actorStore: { onSessionEnded: vi.fn() } }))
vi.mock('../actorCapabilityStore', () => ({ actorCapabilityStore: {} }))
vi.mock('../actorOperations', () => ({ actorOperations: {} }))
vi.mock('../settingsFile', () => ({ getSetting: vi.fn() }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: {} }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => fixture.panels, closeWindowPanel: vi.fn(), upsertWindowPanel: vi.fn() }))
vi.mock('../windowRegistry', () => ({ getWindow: vi.fn(), getActiveMainWindow: vi.fn() }))
vi.mock('../boards/boardService', () => ({ getWorkspaceBoards: vi.fn() }))
vi.mock('../boards/boardOps', () => ({ boardOps: {}, canRead: vi.fn() }))
vi.mock('../../agent/main/profileMirror', () => ({ assembleRolePrompt: vi.fn(), mirrorProfile: vi.fn(), resolveSpawnRole: vi.fn() }))
vi.mock('../../agent/main/extensionInstall', () => ({ findSourceDir: vi.fn() }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { subscribeWorkerEvents: vi.fn() } }))
vi.mock('./spawnAuthorization', () => ({ authorizeSpawn: vi.fn() }))
vi.mock('./spawnTasks', () => ({ prepareWorkerTask: vi.fn() }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../extensions/extensionHostReverse', () => ({ claimWorkerHost: vi.fn() }))
vi.mock('./spawn', () => ({ createSpawnService: (deps: unknown) => deps, teamError: (_code: string, message: string) => new Error(message) }))
vi.mock('../ipc/terminal', () => ({
  prepareTerminalWorker: (_workspace: string, _name: string, metadata: { parentActorId: string }, sessionKey: string) => {
    expect(fixture.intent).toBeUndefined()
    fixture.intent = { parentActorId: metadata.parentActorId, sessionKey }
    fixture.starts.push(metadata.parentActorId)
    return () => { fixture.intent = undefined }
  },
  waitForTerminalWorker: async (_workspace: string, panelId: string) => {
    if (fixture.starts.length === 1) await new Promise<void>(resolve => { fixture.releaseFirst = resolve })
    const claim = { ...fixture.intent! }
    fixture.claims.push(claim)
    return { terminalId: panelId, sessionKey: `worker-${panelId}`, actor: { id: `worker-${panelId}`, displayName: `Registered ${claim.parentActorId}` } }
  },
  writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn(), finishTerminalWorkerProcess: vi.fn(),
}))
vi.mock('../extensions/extensionHostHandlers', () => ({
  dispatchCateInvoke: async () => ({ panelId: `panel-${fixture.intent!.parentActorId}` }),
  forwardToOwner: vi.fn(),
}))

test('serializes same-name terminal allocation so each child keeps its own parent principal', async () => {
  const { getSpawnService, rememberInvocation } = await import('./spawnRuntime')
  const deps = getSpawnService() as unknown as SpawnDependencies
  const first = { workspaceId: 'ws', sessionKey: 'first-session', actor: { id: 'first' } } as SpawnCaller
  const second = { workspaceId: 'ws', sessionKey: 'second-session', actor: { id: 'second' } } as SpawnCaller
  for (const caller of [first, second]) rememberInvocation(caller, { extensionId: 'cate-agent', workspaceId: 'ws', panelId: '',
    forward: async payload => {
      expect(payload.method).toBe('cate.team.updateWorkerIdentity')
      expect(payload.args).toMatchObject({ parentActorId: caller.actor.id, actorId: expect.any(String) })
      fixture.titles.push((payload.args as { displayName: string }).displayName)
      return { ok: true }
    } })
  const spec = { goal: 'Research the assigned sources', name: 'Same name', role: 'researcher', host: 'terminal', lifetime: 'one-shot', tools: [], grants: [], systemPrompt: '', taskText: 'Task' } as ResolvedWorker
  const a = deps.create(first, spec)
  await vi.waitFor(() => expect(fixture.releaseFirst).toBeTypeOf('function'))
  const b = deps.create(second, spec)
  await Promise.resolve()
  expect(fixture.starts).toStrictEqual(['first'])
  fixture.releaseFirst!()
  const workers = await Promise.all([a, b])
  expect(fixture.claims).toStrictEqual([{ parentActorId: 'first', sessionKey: 'first-session' }, { parentActorId: 'second', sessionKey: 'second-session' }])
  expect(workers.map(worker => worker.displayName)).toStrictEqual(['Registered first', 'Registered second'])
  expect(fixture.titles).toStrictEqual(['Registered first', 'Registered second'])
  expect(fixture.intent).toBeUndefined()
})
