// A live chat dragged to another Pi window: main is told its new window.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from '../../shared/types'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCodingStore } from './codingStore'
import { ensureDirectChatSession, movedChats } from './directChatSession'

const chat = (id: string, hostPanelId?: string): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, ...(hostPanelId ? { hostPanelId } : {}) })
const setHostPanel = vi.fn(async () => true)

describe(movedChats, () => {
  it('reports a chat that moved from one window to another', () => {
    expect(movedChats({ '/r': [chat('a', 'p1'), chat('b', 'p1')] }, { '/r': [chat('a', 'p2'), chat('b', 'p1')] }))
      .toStrictEqual([{ chatId: 'a', panelId: 'p2' }])
  })

  it('a chat that closed, or opened for the first time, is not a move', () => {
    expect(movedChats({ '/r': [chat('a', 'p1'), chat('b')] }, { '/r': [chat('a'), chat('b', 'p1')] })).toStrictEqual([])
  })

  it('new chats, new roots and unchanged lists report nothing', () => {
    const same = [chat('a', 'p1')]
    expect(movedChats({ '/r': same }, { '/r': same, '/other': [chat('x', 'p9')] })).toStrictEqual([])
    expect(movedChats({ '/r': [] }, { '/r': [chat('n', 'p1')] })).toStrictEqual([])
  })
})

describe('the move watcher', () => {
  beforeEach(async () => {
    setHostPanel.mockClear()
    useCodingStore.setState({ panels: {} })
    ;(globalThis as unknown as { window: unknown }).window = {
      electronAPI: { agentCreate: vi.fn(async () => ({ ok: true })), agentPrompt: vi.fn(), agentDispose: vi.fn(), projectChatsSave: vi.fn(), agentSetHostPanel: setHostPanel },
    }
    useChatsStore.setState({ chatsByRoot: { '/r': [chat('a', 'p1')] }, loadedRoots: { '/r': true } })
    // The watcher starts with the first chat session.
    await ensureDirectChatSession(chat('a', 'p1'), 'ws', '/r', '/r')
    // Resetting the store between tests looks like a move; start clean.
    setHostPanel.mockClear()
  })

  it('tells main the chat session now lives in the new window', () => {
    useChatsStore.getState().moveChat('/r', 'a', 'p2')
    expect(setHostPanel).toHaveBeenCalledWith('cate-direct:a', 'p2')
  })

  it('closing a chat sends nothing; closing ends its session instead', () => {
    useChatsStore.getState().moveChat('/r', 'a', null)
    expect(setHostPanel).not.toHaveBeenCalled()
  })

  it('a failed call is logged, not thrown', async () => {
    setHostPanel.mockRejectedValueOnce(new Error('main gone'))
    expect(() => useChatsStore.getState().moveChat('/r', 'a', 'p3')).not.toThrow()
    await Promise.resolve()
  })
})
