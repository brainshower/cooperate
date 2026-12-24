// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../stores/appStore'
import { useChatsStore } from '../../stores/chatsStore'
import { useAgentOverviewStore } from '../../stores/agentOverviewStore'
import { nativeActorId } from '../../../shared/nativeActorId'
import type { Chat } from '../../../shared/types'
import { agentWindowGoal, currentAgentWindowGoal, renameAgentWindow } from './agentWindowTitle'

const root = '/window-title-repo'
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, hostPanelId: 'p', createdAt: 1, updatedAt: 1, ...extra })
const overview = (chatId: string, goal: string) => ({ actor: { id: nativeActorId('ws', chat(chatId)), name: 'Agent' }, status: 'idle', goal }) as never

beforeEach(() => {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: root, panels: { p: { id: 'p', type: 'cateAgent', title: 'Agent 2' } } } as never] })
  useChatsStore.setState({ chatsByRoot: { [root]: [chat('a', { goal: 'Saved goal' })] }, loadedRoots: { [root]: true } })
  useAgentOverviewStore.setState({ workspaces: {} })
  Object.assign(window, { electronAPI: {
    actorList: vi.fn(async () => [{ displayName: 'Agent' }]),
    agentSetGoal: vi.fn(async () => ({ ok: true, previous: null })),
    projectChatsSave: vi.fn(async () => {}),
  } })
})

describe('agent window title', () => {
  it('is the goal alone, preferring the live agent goal over the saved one', () => {
    expect(currentAgentWindowGoal('p')).toBe('Saved goal')
    useAgentOverviewStore.setState({ workspaces: { ws: [overview('a', 'Live goal')] } })
    expect(currentAgentWindowGoal('p')).toBe('Live goal')
  })

  it('uses the goal of the chat owned by each physical panel', () => {
    const chats = [chat('a', { goal: 'First goal' }), chat('b', { goal: 'Second goal', hostPanelId: 'other' })]
    expect(agentWindowGoal({ workspaceId: 'ws', panelId: 'p', chats, overviews: [] })).toBe('First goal')
    expect(agentWindowGoal({ workspaceId: 'ws', panelId: 'other', chats, overviews: [] })).toBe('Second goal')
  })

  it.each([
    ['its chat has no goal yet', [chat('a')]],
    ['it holds no chat', []],
    ['the chat lives in another window', [chat('a', { goal: 'Elsewhere', hostPanelId: 'other' })]],
  ] as const)('is absent when %s, so the window keeps its own title', (_case, chats) => {
    expect(agentWindowGoal({ workspaceId: 'ws', panelId: 'p', chats, overviews: [] })).toBeNull()
  })

  it('is absent for a window that is not an agent', () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: root, panels: { p: { id: 'p', type: 'terminal', title: 'Shell' } } } as never] })
    expect(currentAgentWindowGoal('p')).toBeNull()
  })
})

describe('renaming an agent window', () => {
  it('sets the goal of the panel’s chat, and the agent keeps its name', async () => {
    useChatsStore.setState({ chatsByRoot: { [root]: [chat('a', { hostPanelId: 'other' }), chat('b')] }, loadedRoots: { [root]: true } })
    await useAppStore.getState().renamePanelByUser('ws', 'p', '  Review the test results  ')
    expect(window.electronAPI.agentSetGoal).toHaveBeenCalledWith(nativeActorId('ws', chat('b')), 'Review the test results')
    expect(useChatsStore.getState().getChat(root, 'b')?.goal).toBe('Review the test results')
    expect(useChatsStore.getState().getChat(root, 'a')?.goal).toBeUndefined()
    expect(useAppStore.getState().workspaces[0].panels.p.title).toBe('Agent 2')
  })

  it('a chat whose agent never started keeps the name itself', async () => {
    vi.spyOn(window.electronAPI, 'actorList').mockImplementation(async () => [])
    await renameAgentWindow('ws', 'p', 'Draft ideas')
    expect(window.electronAPI.agentSetGoal).not.toHaveBeenCalled()
    expect(useChatsStore.getState().getChat(root, 'a')?.goal).toBe('Draft ideas')
  })

  it.each([['empty', '   '], ['too long', 'x'.repeat(111)]])('refuses a %s name and changes nothing', async (_case, name) => {
    await expect(renameAgentWindow('ws', 'p', name)).rejects.toThrow('1–110 characters')
    expect(window.electronAPI.agentSetGoal).not.toHaveBeenCalled()
    expect(useChatsStore.getState().getChat(root, 'a')?.goal).toBe('Saved goal')
  })

  it('passes on main\'s refusal and keeps the old goal', async () => {
    vi.spyOn(window.electronAPI, 'agentSetGoal').mockImplementation(async () => { throw new Error('A goal must be 1–110 characters.') })
    await expect(renameAgentWindow('ws', 'p', 'New name')).rejects.toThrow('A goal must be 1–110 characters.')
    expect(useChatsStore.getState().getChat(root, 'a')?.goal).toBe('Saved goal')
  })
})
