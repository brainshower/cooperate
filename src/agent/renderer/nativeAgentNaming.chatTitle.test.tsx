// Navigation Consolidation, "Chat rows" (Rename): an agent renaming itself
// through the CLI changes the agent's name and the Pi window's tab only; the
// chat title stays as you set it. Main reports the new name in the agent
// overview broadcast, which is what reaches the renderer.
import { beforeEach, expect, it, vi, test } from 'vitest'
import { useAppStore } from '../../renderer/stores/appStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useAgentOverviewStore } from '../../renderer/stores/agentOverviewStore'
import { useCateAgentStore } from './agentChatStore'
import { nativeActorId } from './nativeAgentNaming'
import type { Chat } from '../../shared/types'

const root = '/naming-gaps'
const lead: Chat = { id: 'a', title: 'Title I chose', hostPanelId: 'p', createdAt: 1, updatedAt: 1, lastMessageAt: 7 }
const worker: Chat = { id: 'w', title: 'Worker title', hostPanelId: 'pw', createdAt: 1, updatedAt: 1, workerManaged: true,
  workerIdentity: { actorId: 'worker-actor', displayName: 'Researcher', parentActorId: nativeActorId('ws', lead) } }
const panelTitle = (id: string) => useAppStore.getState().workspaces[0].panels[id].title
const chatTitle = (id: string) => useChatsStore.getState().getChat(root, id)?.title
const broadcast = (names: Record<string, string>) => useAgentOverviewStore.getState().put('ws',
  Object.entries(names).map(([id, name]) => ({ actor: { id, name }, status: 'idle' } as never)))

beforeEach(() => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: root, panels: {
    p: { id: 'p', type: 'cateAgent', title: 'Title I chose' },
    pw: { id: 'pw', type: 'cateAgent', title: 'Researcher' },
  } } as never] })
  useChatsStore.setState({ chatsByRoot: { [root]: [lead, worker] }, loadedRoots: { [root]: true } })
  useCateAgentStore.setState({ activeChatByPanel: { p: 'a', pw: 'w' } })
  useAgentOverviewStore.setState({ workspaces: {} })
  ;(globalThis as { window: unknown }).window = { electronAPI: { projectChatsSave: vi.fn(async () => {}), actorRename: vi.fn(), actorList: vi.fn(async () => []) } }
})

test('a self-rename changes the tab and leaves the chat title as set', () => {
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Hunter' })
  expect(panelTitle('p')).toBe('Bug Hunter')
  expect(chatTitle('a')).toBe('Title I chose')
  expect(useChatsStore.getState().getChat(root, 'a')?.pendingActorName).toBeUndefined()
  expect(window.electronAPI.projectChatsSave).not.toHaveBeenCalled()
})

test('a self-rename does not reorder Recents', () => {
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Hunter' })
  expect(useChatsStore.getState().getChat(root, 'a')?.lastMessageAt).toBe(7)
})

test('a worker renaming itself changes its tab only, not its chat title', () => {
  broadcast({ 'worker-actor': 'Deep Researcher' })
  expect(panelTitle('pw')).toBe('Deep Researcher')
  expect(chatTitle('w')).toBe('Worker title')
  expect(panelTitle('p')).toBe('Title I chose')
})

test('a self-rename of a background chat updates its own tab', () => {
  useCateAgentStore.setState({ activeChatByPanel: { pw: 'w' } })
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Hunter' })
  expect(panelTitle('p')).toBe('Bug Hunter')
  expect(chatTitle('a')).toBe('Title I chose')
})

test('a self-rename of a closed chat changes nothing about the chat', () => {
  useChatsStore.getState().moveChat(root, 'a', null)
  vi.mocked(window.electronAPI.projectChatsSave).mockClear()
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Hunter' })
  expect(chatTitle('a')).toBe('Title I chose')
  expect(panelTitle('p')).toBe('Title I chose')
  expect(window.electronAPI.projectChatsSave).not.toHaveBeenCalled()
})

test('a later self-rename still leaves the chat title as set', () => {
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Hunter' })
  broadcast({ [nativeActorId('ws', lead)]: 'Bug Squasher' })
  expect(panelTitle('p')).toBe('Bug Squasher')
  expect(chatTitle('a')).toBe('Title I chose')
})
