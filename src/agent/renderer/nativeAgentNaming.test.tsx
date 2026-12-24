import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../../renderer/stores/appStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCateAgentStore } from './agentChatStore'
import { useAgentOverviewStore } from '../../renderer/stores/agentOverviewStore'
import { nativeActorId, renameNativeAgentPanel } from './nativeAgentNaming'
import { renameAgentWindow } from '../../renderer/lib/agent/agentWindowTitle'

const root = '/naming-repo'
const chat = { id: 'a', title: 'Conversation subject', hostPanelId: 'p', createdAt: 1, updatedAt: 1 }
beforeEach(() => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: root, panels: { p: { id: 'p', type: 'cateAgent', title: 'Original' }, q: { id: 'q', type: 'cateAgent', title: 'Sibling' } } } as any] })
  useChatsStore.setState({ chatsByRoot: { [root]: [chat, { ...chat, id: 'b', hostPanelId: 'q' }] }, loadedRoots: { [root]: true } })
  useCateAgentStore.setState({ activeChatByPanel: { p: 'a' } })
  useAgentOverviewStore.setState({ workspaces: {} })
  ;(globalThis as any).window = { electronAPI: { actorList: vi.fn(async () => []), actorRename: vi.fn(async () => ({ id: nativeActorId('ws', chat), displayName: 'Investigation' })), projectChatsSave: vi.fn(async () => {}) } }
})
it('uses exact chat actor identity, including a worker override', () => {
  expect(nativeActorId('ws', chat)).toBe('cate-agent:ws:cate-direct:a')
  expect(nativeActorId('ws', { ...chat, workerIdentity: { actorId: 'worker', displayName: 'Worker', parentActorId: 'parent' } })).toBe('worker')
})
it('renames the selected actor before projecting the panel label, and the chat title follows (one name)', async () => {
  let finish!: () => void
  window.electronAPI.actorRename = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  window.electronAPI.actorList = vi.fn(async () => [{ id: nativeActorId('ws', chat), displayName: 'Original' }] as any)
  const renaming = renameNativeAgentPanel('ws', 'p', 'Investigation')
  await Promise.resolve()
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Original')
  finish()
  await renaming
  expect(window.electronAPI.actorRename).toHaveBeenCalledWith(nativeActorId('ws', chat), 'Investigation')
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Investigation')
  expect(useChatsStore.getState().getChat(root, 'a')?.title).toBe('Investigation')
  expect(useChatsStore.getState().getChat(root, 'b')?.title).not.toBe('Investigation')
})
it('keeps the old canonical label on rename conflict', async () => {
  window.electronAPI.actorList = vi.fn(async () => [{ id: nativeActorId('ws', chat), displayName: 'Original' }] as any)
  window.electronAPI.actorRename = vi.fn(async () => { throw new Error('name-taken') })
  await expect(renameNativeAgentPanel('ws', 'p', 'Taken')).rejects.toThrow('name-taken')
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Original')
  expect(useChatsStore.getState().getChat(root, 'a')?.title).toBe('Conversation subject')
})
it('stores a pre-registration name on only its selected chat', async () => {
  await renameNativeAgentPanel('ws', 'p', 'Investigation')
  expect(useChatsStore.getState().getChat(root, 'a')?.pendingActorName).toBe('Investigation')
  expect(useChatsStore.getState().getChat(root, 'a')?.title).toBe('Investigation')
  expect(useChatsStore.getState().getChat(root, 'b')?.pendingActorName).toBeUndefined()
  expect(window.electronAPI.actorRename).not.toHaveBeenCalled()
})
it('a rejected legacy name stays requested so the restored agent does not start under another name', async () => {
  window.electronAPI.actorList = vi.fn(async () => [{ id: 'cate-agent:ws:cate-direct:other', displayName: 'Taken Researcher' }] as any)
  await expect(renameNativeAgentPanel('ws', 'p', 'taken researcher', { keepRejectedName: true })).rejects.toThrow(/already taken/)
  // Main refuses to start this chat under a taken name, so no agent starts under a generated one.
  expect(useChatsStore.getState().getChat(root, 'a')?.pendingActorName).toBe('taken researcher')
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Original')
  expect(window.electronAPI.actorRename).not.toHaveBeenCalled()
})
it('T-U-018 a new title mints and selects a chat that has the requested name from its first write', async () => {
  useChatsStore.setState({ chatsByRoot: { [root]: [] }, loadedRoots: { [root]: true } })
  useCateAgentStore.setState({ activeChatByPanel: {} })
  const seen: Array<string | undefined> = []
  const stop = useChatsStore.subscribe(state => { const current = state.chatsByRoot[root][0]; if (current) seen.push(current.pendingActorName) })
  try {
    await renameAgentWindow('ws', 'p', '  Timeline Researcher  ')
    const [created] = useChatsStore.getState().getChats(root)
    expect(created).toMatchObject({ pendingActorName: 'Timeline Researcher', hostPanelId: 'p' })
    expect(useCateAgentStore.getState().activeChatByPanel.p).toBe(created.id)
    expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Timeline Researcher')
    expect(seen).toStrictEqual(['Timeline Researcher'])
  } finally { stop() }
})
it.each([undefined, 'Existing goal'])('T-U-018 renaming a started agent with goal %s changes the goal and preserves its name', async goal => {
  const actorId = nativeActorId('ws', chat)
  useChatsStore.setState({ chatsByRoot: { [root]: [{ ...chat, goal }] } })
  window.electronAPI.actorList = vi.fn(async (_workspaceId, id) => id === actorId ? [{ id, displayName: 'Original' }] as never : [])
  window.electronAPI.agentSetGoal = vi.fn(async () => ({ ok: true as const, previous: goal ?? null }))
  await renameAgentWindow('ws', 'p', 'Find the source')
  expect(window.electronAPI.agentSetGoal).toHaveBeenCalledExactlyOnceWith(actorId, 'Find the source')
  expect(window.electronAPI.actorRename).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChat(root, 'a')).toMatchObject({ goal: 'Find the source', title: chat.title })
})
it('T-U-018 renaming an unstarted chat reuses it and records the pending name', async () => {
  await renameAgentWindow('ws', 'p', 'Researcher')
  expect(useChatsStore.getState().getChats(root)).toHaveLength(2)
  expect(useChatsStore.getState().getChat(root, 'a')).toMatchObject({ title: 'Researcher', pendingActorName: 'Researcher' })
})
it.each([true, false])('T-U-019 a duplicate title leaves the name and chats intact (has chat=%s)', async hasChat => {
  const initial = hasChat ? [chat] : []
  useChatsStore.setState({ chatsByRoot: { [root]: initial } })
  window.electronAPI.actorList = vi.fn(async (_workspaceId, id) => id ? [] : [{ id: 'other-agent', displayName: 'Taken Researcher' }] as never)
  await expect(renameAgentWindow('ws', 'p', 'taken researcher')).rejects.toThrow(/already taken/)
  expect(useChatsStore.getState().getChats(root)).toStrictEqual(initial)
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Original')
})
it('T-U-019 two unstarted chats cannot reserve the same name', async () => {
  const [first, second] = await Promise.allSettled([
    renameAgentWindow('ws', 'p', 'Researcher'),
    renameAgentWindow('ws', 'q', 'Researcher'),
  ])
  expect(first).toStrictEqual({ status: 'fulfilled', value: undefined })
  expect(second).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(/already taken/) }) })
  expect(useChatsStore.getState().getChat(root, 'a')?.pendingActorName).toBe('Researcher')
  expect(useChatsStore.getState().getChat(root, 'b')?.pendingActorName).toBeUndefined()
})
it('does not project a rename into a panel whose chat moved during the request', async () => {
  let finish!: () => void
  window.electronAPI.actorRename = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  window.electronAPI.actorList = vi.fn(async () => [{ id: nativeActorId('ws', chat), displayName: 'Original' }] as any)
  const renaming = renameNativeAgentPanel('ws', 'p', 'Investigation')
  await Promise.resolve()
  useChatsStore.getState().moveChat(root, 'a', null)
  finish()
  await renaming
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Original')
})
it('refuses an ambiguous legacy panel before it has been restored', async () => {
  useChatsStore.setState({ chatsByRoot: { [root]: [chat, { ...chat, id: 'b' }] } })
  useCateAgentStore.setState({ activeChatByPanel: {} })
  await expect(renameNativeAgentPanel('ws', 'p', 'Investigation')).rejects.toThrow(/select.*chat/i)
  expect(window.electronAPI.actorRename).not.toHaveBeenCalled()
})

it('updates a culled panel label from registry broadcasts while preserving terminal labels', () => {
  useAppStore.setState(state => ({ workspaces: state.workspaces.map(ws => ({ ...ws, panels: { ...ws.panels, terminal: { id: 'terminal', type: 'terminal', title: 'Shell', titleUserOverridden: true } as any } })) }))
  useAgentOverviewStore.getState().put('ws', [{ actor: { id: nativeActorId('ws', chat), name: 'Other window' }, status: 'idle' } as any])
  expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Other window')
  expect(useAppStore.getState().workspaces[0].panels.terminal.title).toBe('Shell')
})

