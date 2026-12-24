import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor, Chat, WindowPanelInfo } from '../../shared/types'
const f = vi.hoisted(() => ({
  panels: [] as WindowPanelInfo[], chats: [] as Chat[], actors: [] as Actor[],
  sessions: [] as Array<{ actorId: string; panelId: string; state: string }>,
  claims: [] as Array<{ resource: string; holderActorId: string }>, targets: new Map<string, string>(),
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => f.panels }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { panelCloseSessions: () => f.sessions } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/workspace' }) }))
vi.mock('../projectChatsStore', () => ({ loadChats: async () => f.chats }))
vi.mock('../actorStore', () => ({ actorStore: { listActors: () => f.actors, getActor: (id: string) => f.actors.find(a => a.id === id) } }))
vi.mock('../extensions/extensionHostReverse', () => ({ actorPanelTarget: (_ws: string, id: string) => f.targets.get(id) }))
vi.mock('../locks/lockStore', () => ({ getWorkspaceLockStore: () => ({ list: () => f.claims }) }))
vi.mock('../ipc/terminal', () => ({ terminalActorForPanel: () => undefined }))
vi.mock('./actorWorking', () => ({ isActorWorking: () => false }))
vi.mock('../actorActivity', () => ({ actorActivity: { signal: () => 'idle' } }))
import { checkAgentPanelClose, panelCloseSnapshot } from './panelClose'
const lead = { id: 'lead', kind: 'agent' } as Actor
beforeEach(() => {
  f.panels = [{ panelId: 'host', workspaceId: 'ws', name: 'Larry', type: 'cateAgent', creatorActorId: 'lead', workerIdentity: { actorId: 'worker', displayName: 'Larry', parentActorId: 'lead' } } as WindowPanelInfo]
  f.actors = [lead, { id: 'worker', kind: 'agent', parentActorId: 'lead' } as Actor]
  f.chats = []; f.sessions = []; f.targets.clear()
  f.claims = [{ resource: 'panel:host', holderActorId: 'lead' }]
})
test('Larry: human ownership refuses, handback permits explicit close', async () => {
  f.claims[0].holderActorId = 'human'
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'panel-not-owned' })
  f.claims[0].holderActorId = 'lead'
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toBeUndefined()
})
test('allows the owner to close Tim after handback even when the human still targets his panel', async () => {
  f.actors.push({ id: 'human', kind: 'human' } as Actor)
  f.targets.set('human', 'host')
  f.claims[0].holderActorId = 'human'
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'panel-not-owned' })

  f.claims[0].holderActorId = 'lead' // approved handback
  f.sessions = [{ actorId: 'worker', panelId: 'host', state: 'working' }]
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'agent-running', actorId: 'worker' })

  f.sessions = [] // Tim has been terminated; the human is still viewing the panel
  f.actors[1].endedAt = 'ended'
  expect(f.targets.get('human')).toBe('host')
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toBeUndefined()
})
test('uses Pi lifecycle to protect waiting approvals even when activity says idle', async () => {
  f.sessions = [{ actorId: 'worker', panelId: 'host', state: 'waiting' }]
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'agent-running', actorId: 'worker' })
  await expect(checkAgentPanelClose('ws', lead, 'host', undefined, new Set(['worker']))).resolves.toBeUndefined()
})
test('finds already-ended workers from durable chat attribution without using creator identity', async () => {
  delete f.panels[0].workerIdentity
  f.actors[1].endedAt = 'ended'
  f.chats = [{ id: 'chat', hostPanelId: 'host', workerManaged: true, workerIdentity: { actorId: 'worker', displayName: 'Larry' } } as Chat]
  const snapshot = await panelCloseSnapshot('ws', lead)
  expect(snapshot.panels[0].hostActorIds).toStrictEqual(['worker'])
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toBeUndefined()
})
test('protects multiple hosted chats, even when the panel has no single worker identity', async () => {
  f.chats = [{ id: 'a', hostPanelId: 'host' }, { id: 'b', hostPanelId: 'host' }] as Chat[]
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'panel-shared' })
})
test('protects a physical host when the caller scope refers to a logical session', async () => {
  f.sessions = [{ actorId: 'lead', panelId: 'host', state: 'working' }]
  await expect(checkAgentPanelClose('ws', lead, 'host', 'logical-session')).resolves.toMatchObject({ code: 'self-close' })
})

test('uses the current owner report to protect newly attached chats before disk persistence', async () => {
  f.panels[0].hostedActorIds = ['worker', 'second-chat']
  f.panels[0].hostedChatCount = 2
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'panel-shared' })
})
test('preserves the existing unclaimed-creator exception only for ifUnshared cleanup', async () => {
  f.claims = []
  await expect(checkAgentPanelClose('ws', lead, 'host')).resolves.toMatchObject({ code: 'panel-not-owned' })
  await expect(checkAgentPanelClose('ws', lead, 'host', undefined, undefined, true)).resolves.toBeUndefined()
})
