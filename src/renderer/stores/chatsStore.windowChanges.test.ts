// Navigation Consolidation: opening, moving or closing a chat's window never
// changes lastMessageAt, so Recents doesn't reorder; and a voice conversation
// dragged into a Pi window goes back to the Voice view when that window closes.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chat, VoiceChatRecord } from '../../shared/types'
import { chatListOrder } from '../../shared/chatListOrder'
import { closeChatView, isSidebarChat, isVoiceChat, releasePanelChatsToSidebar, useChatsStore } from './chatsStore'

const ROOT = '/repo'
const save = vi.fn()
const load = vi.fn(async () => [] as Chat[])
const voice: VoiceChatRecord = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 5, overviewAutoOpened: false }
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, sessionFile: `/repo/${id}.jsonl`, ...patch })
const getChat = (id: string) => useChatsStore.getState().getChat(ROOT, id)!
const recents = () => chatListOrder(useChatsStore.getState().getChats(ROOT)).recents.map(c => c.id)
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function seed(chats: Chat[], loaded = true) {
  useChatsStore.setState({ chatsByRoot: loaded ? { [ROOT]: chats } : {}, loadedRoots: loaded ? { [ROOT]: true } : {} })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: { projectChatsSave: save, projectChatsLoad: load, agentDispose: vi.fn(async () => {}), agentGetState: vi.fn(async () => ({})) },
  }
})

describe('window changes never touch lastMessageAt', () => {
  beforeEach(() => {
    seed([
      chat('old', { lastMessageAt: 100 }),
      chat('mid', { lastMessageAt: 200, hostPanelId: 'p1' }),
      chat('new', { lastMessageAt: 300, hostPanelId: 'p2' }),
    ])
  })

  it('opening a chat in a window keeps its lastMessageAt and the Recents order', () => {
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
    useChatsStore.getState().moveChat(ROOT, 'old', 'p3')
    expect(getChat('old').hostPanelId).toBe('p3')
    expect(getChat('old').lastMessageAt).toBe(100)
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
  })

  it('moving a chat to another window keeps its lastMessageAt and the Recents order', () => {
    useChatsStore.getState().moveChat(ROOT, 'old', 'p3')
    useChatsStore.getState().moveChat(ROOT, 'old', 'p4')
    expect(getChat('old').lastMessageAt).toBe(100)
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
  })

  it('closing a tab keeps its lastMessageAt and the Recents order', () => {
    closeChatView(ROOT, 'mid')
    expect(getChat('mid').hostPanelId).toBeUndefined()
    expect(getChat('mid').lastMessageAt).toBe(200)
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
  })

  it('closing a window keeps lastMessageAt for every chat in it', () => {
    useChatsStore.getState().moveChat(ROOT, 'old', 'p3')
    useChatsStore.getState().releasePanelChats(ROOT, ['p1', 'p2', 'p3'])
    expect(['old', 'mid', 'new'].map(id => getChat(id).hostPanelId)).toStrictEqual([undefined, undefined, undefined])
    expect(['old', 'mid', 'new'].map(id => getChat(id).lastMessageAt)).toStrictEqual([100, 200, 300])
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
  })

  it('closing a window through the close adapter keeps the order too', async () => {
    releasePanelChatsToSidebar(ROOT, ['p2'])
    await flush()
    expect(getChat('new').hostPanelId).toBeUndefined()
    expect(getChat('new').lastMessageAt).toBe(300)
    expect(recents()).toStrictEqual(['new', 'mid', 'old'])
  })

  it('the saved records keep lastMessageAt after a window change', () => {
    useChatsStore.getState().moveChat(ROOT, 'old', 'p3')
    const saved = save.mock.calls.at(-1)![1] as Chat[]
    expect(saved.find(c => c.id === 'old')?.lastMessageAt).toBe(100)
  })

  it('a move to the window a chat is already in, or of an unknown chat, saves nothing', () => {
    useChatsStore.getState().moveChat(ROOT, 'mid', 'p1')
    useChatsStore.getState().moveChat(ROOT, 'missing', 'p1')
    useChatsStore.getState().releasePanelChats(ROOT, ['no-such-window'])
    closeChatView(ROOT, 'missing')
    expect(save).not.toHaveBeenCalled()
    expect(['old', 'mid', 'new'].map(id => getChat(id).lastMessageAt)).toStrictEqual([100, 200, 300])
  })
})

describe('a voice conversation dragged into a Pi window', () => {
  beforeEach(() => {
    seed([
      chat('v', { voice }),
      chat('typed'),
      chat('other-voice', { voice, hostPanelId: 'pi-other' }),
    ])
  })

  it('leaves the Voice view while it shows in the Pi window', () => {
    expect(isVoiceChat(getChat('v'))).toBe(true)
    useChatsStore.getState().moveChat(ROOT, 'v', 'pi-1')
    expect(isVoiceChat(getChat('v'))).toBe(false)
  })

  it('goes back to the Voice view when that window closes, with its voice record intact', async () => {
    useChatsStore.getState().moveChat(ROOT, 'v', 'pi-1')
    useChatsStore.getState().moveChat(ROOT, 'typed', 'pi-1')
    releasePanelChatsToSidebar(ROOT, ['pi-1'])
    await flush()
    expect(getChat('v').hostPanelId).toBeUndefined()
    expect(isVoiceChat(getChat('v'))).toBe(true)
    expect(getChat('v').voice).toStrictEqual(voice)
    // The typed chat from the same window never joins the Voice view.
    expect(isVoiceChat(getChat('typed'))).toBe(false)
    expect(isSidebarChat(getChat('typed'))).toBe(true)
  })

  it('a voice conversation in another window stays out of the Voice view', async () => {
    useChatsStore.getState().moveChat(ROOT, 'v', 'pi-1')
    releasePanelChatsToSidebar(ROOT, ['pi-1'])
    await flush()
    expect(isVoiceChat(getChat('other-voice'))).toBe(false)
    expect(getChat('other-voice').hostPanelId).toBe('pi-other')
  })

  it('closing its tab also returns it to the Voice view', () => {
    useChatsStore.getState().moveChat(ROOT, 'v', 'pi-1')
    closeChatView(ROOT, 'v')
    expect(isVoiceChat(getChat('v'))).toBe(true)
  })

  it('returns to the Voice view even when the window closes before its chats were loaded', async () => {
    seed([], false)
    load.mockResolvedValueOnce([chat('v', { voice, hostPanelId: 'pi-1' })])
    releasePanelChatsToSidebar(ROOT, ['pi-1'])
    await flush()
    await flush()
    expect(load).toHaveBeenCalledWith(ROOT)
    expect(isVoiceChat(getChat('v'))).toBe(true)
  })
})
