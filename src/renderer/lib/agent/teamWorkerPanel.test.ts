import { expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({
  createPanel: vi.fn(() => 'physical'), creator: vi.fn(), title: vi.fn(), load: vi.fn(async () => {}),
  createChat: vi.fn((_root, _title, hostPanelId, _worktree, options) => ({ id: 'chat', hostPanelId, ...options })),
  location: vi.fn(() => null as null | { kind: string; canvasPanelId: string }),
  chats: [] as any[], patch: vi.fn(),
  panels: {} as Record<string, any>, identity: vi.fn(),
  init: vi.fn(), model: vi.fn(), active: vi.fn(),
}))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', rootPath: '/repo', panels: h.panels }], createCateAgent: h.createPanel, initializePanelCreatorActorId: h.creator, updatePanelTitle: h.title, updatePanelWorkerIdentity: h.identity }) } }))
vi.mock('../../stores/chatsStore', () => ({ useChatsStore: { getState: () => ({ loadChats: h.load, createChat: h.createChat, getChats: () => h.chats, patchChat: h.patch }) } }))
vi.mock('../../../agent/renderer/agentChatStore', () => ({ useCateAgentStore: { getState: () => ({ setPanelActiveChat: h.active }) } }))
vi.mock('../../../agent/renderer/codingStore', () => ({ useCodingStore: { getState: () => ({ init: h.init, setModel: h.model }) } }))
vi.mock(import('../../../agent/renderer/directChatSession'), () => ({ directAgentKey: (id: string) => `cate-direct:${id}` }))
vi.mock('../workspace/canvasAccess', () => ({ resolvePanelLocation: h.location }))
import { createWorkerPanel, updateWorkerIdentity } from './teamWorkerPanel'

test('persists the registered terminal collision fallback independently of its requested name', () => {
  h.chats = []
  h.panels = { physical: { id: 'physical', type: 'terminal', spawnedAgent: true, requestedActorName: 'Taken name' } }
  updateWorkerIdentity('ws', { panelId: 'physical', actorId: 'registered', displayName: 'Pi 2', parentActorId: 'parent' })
  expect(h.identity).toHaveBeenCalledWith('ws', 'physical', { actorId: 'registered', displayName: 'Pi 2', parentActorId: 'parent' })
  expect(h.title).toHaveBeenCalledWith('ws', 'physical', 'Pi 2')
})

test('REQ-029 allocates an unfocused worker host with managed chat before returning its session key', async () => {
  const model = { provider: 'faux', model: 'faux-1' }
  await expect(createWorkerPanel('ws', { creatorActorId: 'lead', placementGroupId: 'origin', name: 'Researcher', model })).resolves.toEqual({ panelId: 'physical', sessionId: 'cate-direct:chat' })
  expect(h.createPanel).toHaveBeenCalledWith('ws', undefined, { target: 'canvas', focus: false, placementGroupId: 'origin' })
  expect(h.creator).toHaveBeenCalledWith('ws', 'physical', 'lead')
  expect(h.createChat).toHaveBeenCalledWith('/repo', 'Researcher', 'physical', undefined, { workerManaged: true, model })
  expect(h.load.mock.invocationCallOrder[0]).toBeLessThan(h.createPanel.mock.invocationCallOrder[0])
  expect(h.init).toHaveBeenCalledWith('cate-direct:chat')
  expect(h.active).toHaveBeenCalledWith('physical', 'chat')
})

test('REQ029 pins the new worker to its caller canvas even when another canvas is active', async () => {
  h.location.mockReturnValue({ kind: 'canvas', canvasPanelId: 'caller-canvas' })
  await createWorkerPanel('ws', { creatorActorId: 'lead', placementGroupId: 'origin' })
  expect(h.createPanel).toHaveBeenLastCalledWith('ws', undefined, { target: 'canvas', focus: false, placementGroupId: 'origin', canvasPanelId: 'caller-canvas' })
})

test('uses registered identity, then follows actor renames without replacing a custom chat title', () => {
  const chat = { id: 'chat', hostPanelId: 'physical', workerManaged: true, title: 'Worker' }
  h.chats = [chat]
  updateWorkerIdentity('ws', { sessionId: 'cate-direct:chat', actorId: 'actor', displayName: 'Researcher', parentActorId: 'lead' })
  expect(h.patch).toHaveBeenLastCalledWith('/repo', 'chat', {
    title: 'Researcher', workerIdentity: { actorId: 'actor', displayName: 'Researcher', parentActorId: 'lead' },
  })
  h.chats = [{ ...chat, title: 'My notes', workerIdentity: { actorId: 'actor', displayName: 'Researcher', parentActorId: 'lead' } }]
  updateWorkerIdentity('ws', { sessionId: 'cate-direct:chat', actorId: 'actor', displayName: 'Analyst', parentActorId: 'lead' })
  expect(h.patch).toHaveBeenLastCalledWith('/repo', 'chat', { workerIdentity: { actorId: 'actor', displayName: 'Analyst', parentActorId: 'lead' } })
  expect(h.title).toHaveBeenLastCalledWith('ws', 'physical', 'Analyst')
})

test('REQ-035 AC3 stores the Pi session file main reports with the worker identity, so a closed worker can reopen', () => {
  const identity = { actorId: 'actor', displayName: 'Researcher', parentActorId: 'lead' }
  h.chats = [{ id: 'chat', hostPanelId: 'physical', workerManaged: true, title: 'Worker' }]
  updateWorkerIdentity('ws', { sessionId: 'cate-direct:chat', ...identity, sessionFile: '/repo/.cooperate/agent/sessions/worker.jsonl' })
  expect(h.patch).toHaveBeenLastCalledWith('/repo', 'chat', { title: 'Researcher', workerIdentity: identity, sessionFile: '/repo/.cooperate/agent/sessions/worker.jsonl' })
  // Same identity, session file learned later: only the file is written.
  h.chats = [{ id: 'chat', hostPanelId: 'physical', workerManaged: true, title: 'Researcher', workerIdentity: identity }]
  updateWorkerIdentity('ws', { sessionId: 'cate-direct:chat', ...identity, sessionFile: '/repo/.cooperate/agent/sessions/other.jsonl' })
  expect(h.patch).toHaveBeenLastCalledWith('/repo', 'chat', { sessionFile: '/repo/.cooperate/agent/sessions/other.jsonl' })
})
