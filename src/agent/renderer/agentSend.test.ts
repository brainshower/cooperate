// Test Plan: video-support §4.7.1
import { beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { Chat } from '../../shared/types'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCateAgentStore } from './agentChatStore'
import { promptDirectChat } from './directChatSession'
import { deriveChatTitle, sendDirectAgentMessage } from './agentSend'

vi.mock(import('./directChatSession'), () => ({
  promptDirectChat: vi.fn(),
}))

const ROOT = '/repo'
const WS_ID = 'workspace-1'

beforeEach(() => {
  vi.clearAllMocks()
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      projectChatsSave: vi.fn(),
      projectChatsLoad: vi.fn(async () => [] as Chat[]),
    },
  }
  useChatsStore.setState({
    chatsByRoot: { [ROOT]: [] },
    loadedRoots: { [ROOT]: true },
  })
  useCateAgentStore.setState({ byWs: {} })
})

describe(sendDirectAgentMessage, () => {
  it('creates and selects a sidebar chat for the first message', () => {
    const chatId = sendDirectAgentMessage(WS_ID, ROOT, 'Start here')
    const chat = useChatsStore.getState().getChat(ROOT, chatId)

    expect(chat).toMatchObject({ id: chatId, title: 'Start here' })
    expect(useCateAgentStore.getState().byWs[WS_ID]?.activeChatId).toBe(chatId)
    expect(promptDirectChat).toHaveBeenCalledWith(chat, WS_ID, ROOT, 'Start here', undefined, undefined)
  })

  it('creates the first message in the requesting agent panel', () => {
    const chatId = sendDirectAgentMessage(
      WS_ID,
      ROOT,
      'Panel task',
      undefined,
      undefined,
      undefined,
      'agent-panel-1',
    )
    const chat = useChatsStore.getState().getChat(ROOT, chatId)

    expect(chat?.hostPanelId).toBe('agent-panel-1')
    expect(promptDirectChat).toHaveBeenCalledWith(chat, WS_ID, ROOT, 'Panel task', undefined, undefined)
  })
})

// Video Support (design check B): a chat started by pasting a capture is titled by its label.
test('T-U-061 a pasted context reference reads as its label in the chat title, never as the raw token', () => {
  expect(deriveChatTitle('@context[moment "colors.mp4 at 0:03"] What went wrong here?')).toBe('colors.mp4 at 0:03 What went wrong here?')
  expect(deriveChatTitle('@context[moment "colors.mp4 at 0:03"]')).toBe('colors.mp4 at 0:03')
  expect(deriveChatTitle('  Plain   question  ')).toBe('Plain question')
})
