import { beforeEach, expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({
  handle: vi.fn(), authorize: vi.fn(), remember: vi.fn(), forward: vi.fn(async () => ({})),
  spawn: vi.fn(async (..._args: unknown[]) => ({ workers: [{ actorId: 'worker', panelId: 'panel', displayName: 'Worker' }] })),
  save: vi.fn(), mirror: vi.fn(async () => '/prompt'),
}))
vi.mock('electron', () => ({ app: { getAppPath: () => '/app', getPath: () => '/data' }, ipcMain: { handle: h.handle } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: h.authorize }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => ({ id: 'human:test', kind: 'human', displayName: 'Matt', createdAt: 'now', color: '#fff' }) } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/repo' }) }))
vi.mock('../settingsFile', () => ({ getSetting: () => undefined, setSetting: h.save }))
const rt = vi.hoisted(() => ({ readFile: vi.fn(async (..._args: unknown[]) => '[]') }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ file: { readFile: rt.readFile } }) } }))
vi.mock('../../agent/main/authManager', () => ({ authManager: { listAvailableModels: async () => [{ provider: 'faux', id: 'faux-1', label: 'Faux', contextWindow: 1000, reasoning: false }] } }))
vi.mock('../../agent/main/profileMirror', () => ({ mirrorProfile: h.mirror, readProfileRoles: async () => [{ name: 'researcher', description: 'Research' }], resolveSpawnRole: async () => ({ name: 'researcher', description: 'Research' }) }))
vi.mock('../../agent/main/profileSeed', () => ({ profileFolder: () => '/profile' }))
vi.mock('../../agent/main/extensionInstall', () => ({ findSourceDir: () => '/profile' }))
vi.mock('../extensions/extensionHostHandlers', () => ({ forwardToOwner: h.forward }))
vi.mock('./spawnRuntime', () => ({ getSpawnService: () => ({ spawnBatch: h.spawn }), rememberInvocation: h.remember }))
import { registerSpawnHandlers } from './ipcSpawn'
import { messageText } from '../../shared/i18n'
import { shownText, untaggedText } from '../../shared/i18n/messageError'
beforeEach(() => vi.clearAllMocks())
test('T-U-5.2.31/T-U-5.2.32 authenticates the human window and forwards its real sender to the shared spawn service', async () => {
  registerSpawnHandlers()
  const handler = h.handle.mock.calls.find(([channel]) => channel === 'team:spawn')![1]
  const sender = { id: 7 }
  const request = { workspaceId: 'ws', count: 1, spec: { goal: 'Complete the assigned research', role: 'researcher', task: 'Research', model: 'faux/faux-1' } }
  await expect(handler({ sender }, request)).resolves.toMatchObject({ ok: true, workers: [{ actorId: 'worker' }] })
  expect(h.authorize).toHaveBeenCalledWith({ sender })
  expect(h.spawn.mock.calls[0][0]).toMatchObject({ actor: { id: 'human:test', kind: 'human' }, workspaceId: 'ws' })
  const scope = h.remember.mock.calls[0][1]
  expect(scope.ownerWebContents).toBe(sender)
  await scope.forward({ method: 'test' })
  expect(h.forward).toHaveBeenCalledWith(sender, { method: 'test' })
  expect(h.save).toHaveBeenCalledWith('agentDefaultModel', { provider: 'faux', model: 'faux-1' })
})
test('REQ-052 refuses a non-window caller before profile or model work', async () => {
  registerSpawnHandlers()
  const handler = h.handle.mock.calls.find(([channel]) => channel === 'team:spawnOptions')![1]
  h.authorize.mockImplementationOnce(() => { throw new Error('Only a Cate window') })
  await expect(handler({ sender: {} }, { workspaceId: 'ws' })).rejects.toThrow('Only a Cate window')
  expect(h.mirror).not.toHaveBeenCalled()
})
test('a refused spawn replies with its code, the English message and a message ref', async () => {
  registerSpawnHandlers()
  const handler = h.handle.mock.calls.find(([channel]) => channel === 'team:spawn')![1]
  const reply = await handler({ sender: { id: 7 } }, { workspaceId: 'ws', count: 1, spec: { goal: 'Complete the assigned research', role: 'researcher', task: 'Research', model: 'faux/missing' } })
  expect(reply).toMatchObject({ ok: false, code: 'model-unresolved', message: 'Choose an available model before spawning workers' })
  expect(messageText(reply.messageRef)).toBe('Choose an available model before spawning workers')
})
test('a rejected options request leaves with its message ref, which the windows turn back into the same text', async () => {
  registerSpawnHandlers()
  const handler = h.handle.mock.calls.find(([channel]) => channel === 'team:spawnOptions')![1]
  const error = await handler({ sender: {} }, { workspaceId: '' }).catch((reason: Error) => reason)
  expect(error.code).toBe('bad-args')
  expect(untaggedText(error.message)).toBe('A workspace is required')
  expect(shownText(error.message)).toBe('A workspace is required')
  expect(error.message).not.toBe('A workspace is required')
})

test('reads the agent profile through the workspace file scope, not the unscoped runtime', async () => {
  // Regression: unscoped reads of .cooperate/agent/agents/.profile-mirror.json failed path
  // validation ("outside allowed directories") and every spawn returned access-denied.
  h.mirror.mockImplementationOnce(async (...args: unknown[]) => {
    const runtime = args[0] as { file: { readFile(p: string): Promise<string> } }
    await runtime.file.readFile('/repo/.cooperate/agent/agents/.profile-mirror.json')
    return '/prompt'
  })
  registerSpawnHandlers()
  const handler = h.handle.mock.calls.find(([channel]) => channel === 'team:spawnOptions')![1]
  await handler({ sender: {} }, { workspaceId: 'ws' })
  expect(rt.readFile).toHaveBeenCalledWith('/repo/.cooperate/agent/agents/.profile-mirror.json', expect.objectContaining({ scopeId: 'ws' }))
})
