// Artifacts REQ-024: the creator chat — open, closed or deleted — for Open its
// chat and for a message sent to it (Ask the agent to fix; Send uses the same).
import { beforeEach, describe, expect, it, vi } from 'vitest'

type ChatRow = { id: string; title: string; hostPanelId?: string; sessionFile?: string }
type Session = { sessionReady?: boolean; sessionStarting?: boolean; running?: boolean }

const h = vi.hoisted(() => ({
  chats: [] as ChatRow[],
  loaded: true,
  sessions: {} as Record<string, Session>,
  located: new Set<string>(),
  remote: [] as Array<{ workspaceId: string; panelId: string; type?: string; artifactId?: string; ownerWindowId?: number }>,
  panels: {} as Record<string, { id: string; type: string; artifactId?: string }>,
  loadChats: vi.fn(async () => undefined),
  createChat: vi.fn(),
  removeChat: vi.fn(),
  openChat: vi.fn(),
  promptDirectChat: vi.fn(),
  ensureSession: vi.fn(),
  appendUser: vi.fn((_key: string, _text: string, _delivery?: string) => 'm1'),
  setUserDelivery: vi.fn(),
  steer: vi.fn(async () => undefined),
  prompt: vi.fn(async () => undefined),
  listeners: new Set<() => void>(),
}))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', rootPath: '/work', panels: h.panels }] }) } }))
vi.mock('../stores/chatsStore', () => ({ useChatsStore: { getState: () => ({
  loadedRoots: h.loaded ? { '/work': true } : {}, loadChats: h.loadChats, getChats: () => h.chats, getChat: (_root: string, id: string) => h.chats.find(chat => chat.id === id),
  createChat: h.createChat, removeChat: h.removeChat,
}) } }))
vi.mock('../stores/windowPanelStore', () => ({ useWindowPanelStore: { getState: () => ({ panels: h.remote }) } }))
vi.mock('../lib/agent/openChat', () => ({ openChat: h.openChat }))
vi.mock('../lib/workspace/panelReveal', () => ({ resolvePanelLocation: (_ws: string, id: string) => (h.located.has(id) ? { kind: 'dock' } : null), revealPanel: vi.fn(async () => true) }))
vi.mock('../lib/workspace/besideOrigin', () => ({ placementBesideOrigin: (_ws: string, origin: string, type: string) => ({ beside: origin, type }), resolveOriginPanel: vi.fn() }))
vi.mock('../lib/activePanel', () => ({ getActivePanelId: () => null }))
vi.mock('../../agent/renderer/codingStore', () => ({ forgetOwnSend: () => {}, useCodingStore: {
  getState: () => ({ panels: h.sessions, appendUser: h.appendUser, setUserDelivery: h.setUserDelivery }),
  subscribe: (listener: () => void) => { h.listeners.add(listener); return () => { h.listeners.delete(listener) } },
} }))
vi.mock('../../agent/renderer/codingClient', () => ({ codingClient: { steer: h.steer, prompt: h.prompt } }))
vi.mock('../../agent/renderer/directChatSession', () => ({ directAgentKey: (id: string) => `cate-direct:${id}`, promptDirectChat: h.promptDirectChat, ensureDirectChatSession: h.ensureSession }))

import { CHAT_START_WAIT_MS, creatorChatOf, deliverToCreatorChat, openCreatorChat, readyCreatorChat, type CreatorChatTarget } from './creatorChat'

const ACTOR = 'cate-agent:ws:cate-direct:c1'
const target: CreatorChatTarget = { workspaceId: 'ws', artifactId: 'art_1a2b3c', label: 'Vendor comparison', creatorChat: ACTOR }
const TEXT = "Vendor comparison didn't load: Unexpected token. Please fix it."
/** Main takes the chat it is given, unless a test says otherwise. */
const adopt = async (request: unknown): Promise<unknown> => ({ ok: true, creatorChat: (request as { actorId: string }).actorId })
const artifactSetCreatorChat = vi.fn(adopt)

beforeEach(() => {
  vi.useRealTimers()
  h.chats = [{ id: 'c1', title: 'Compare vendors', hostPanelId: 'chat-panel', sessionFile: '/s/c1.jsonl' }]
  h.loaded = true; h.sessions = {}; h.located = new Set(['chat-panel']); h.remote = []; h.panels = {}; h.listeners.clear()
  for (const mock of [h.loadChats, h.createChat, h.removeChat, h.openChat, h.promptDirectChat, h.ensureSession, h.appendUser, h.setUserDelivery, h.steer, h.prompt, artifactSetCreatorChat]) mock.mockReset()
  h.loadChats.mockResolvedValue(undefined)
  h.openChat.mockResolvedValue('reopened-panel')
  h.promptDirectChat.mockResolvedValue(true)
  h.ensureSession.mockResolvedValue(true)
  h.appendUser.mockReturnValue('m1')
  h.steer.mockResolvedValue(undefined); h.prompt.mockResolvedValue(undefined)
  h.createChat.mockImplementation((_root: string, title: string) => { const chat = { id: 'new1', title }; h.chats = [...h.chats, chat]; return chat })
  artifactSetCreatorChat.mockImplementation(adopt)
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { artifactSetCreatorChat, contextWindowId: () => 1 } }
})

describe('the creator chat is open', () => {
  it('an idle live session takes the message as a typed one, without reopening or moving anything', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true, running: false } }
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.appendUser).toHaveBeenCalledWith('cate-direct:c1', TEXT, undefined)
    expect(h.prompt).toHaveBeenCalledWith('cate-direct:c1', TEXT)
    expect(h.openChat).not.toHaveBeenCalled()
    expect(h.createChat).not.toHaveBeenCalled()
    expect(artifactSetCreatorChat).not.toHaveBeenCalled()
  })

  it('a running agent is steered, and the bubble shows it is being sent', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true, running: true } }
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.appendUser).toHaveBeenCalledWith('cate-direct:c1', TEXT, 'sending')
    expect(h.steer).toHaveBeenCalledWith('cate-direct:c1', TEXT, undefined, 'm1')
    expect(h.prompt).not.toHaveBeenCalled()
  })

  it('a chat shown in another app window counts as open', async () => {
    h.located = new Set(); h.remote = [{ workspaceId: 'ws', panelId: 'chat-panel' }]
    h.sessions = { 'cate-direct:c1': { sessionReady: true } }
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.openChat).not.toHaveBeenCalled()
  })

  it('an open chat whose session has not started yet starts it with the message', async () => {
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.promptDirectChat).toHaveBeenCalledWith(h.chats[0], 'ws', '/work', TEXT)
    expect(h.openChat).not.toHaveBeenCalled()
  })

  it('Open its chat brings its window forward', async () => {
    await expect(openCreatorChat(target)).resolves.toBe(true)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', {})
  })
})

describe('the creator chat is closed', () => {
  beforeEach(() => { h.chats = [{ id: 'c1', title: 'Compare vendors', sessionFile: '/s/c1.jsonl' }]; h.located = new Set() })

  it('reopens the chat, waits for its window to start the session, then delivers the message', async () => {
    h.openChat.mockImplementation(async () => {
      // The reopened window starts the chat's session a moment later.
      setTimeout(() => { h.sessions = { 'cate-direct:c1': { sessionStarting: true } }; for (const listener of h.listeners) listener() }, 5)
      return 'reopened-panel'
    })
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', {})
    expect(h.promptDirectChat).toHaveBeenCalledWith(h.chats[0], 'ws', '/work', TEXT)
    expect(h.openChat.mock.invocationCallOrder[0]).toBeLessThan(h.promptDirectChat.mock.invocationCallOrder[0])
    expect(h.listeners.size).toBe(0)
    expect(h.createChat).not.toHaveBeenCalled()
  })

  it('reopens beside the artifact when its viewer is open', async () => {
    h.panels = { viewer: { id: 'viewer', type: 'artifact', artifactId: 'art_1a2b3c' } }
    h.located = new Set(['viewer'])
    h.sessions = { 'cate-direct:c1': { sessionStarting: true } }
    await deliverToCreatorChat(target, TEXT)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', { placement: { beside: 'viewer', type: 'cateAgent' } })
  })

  it('a window that never starts the session does not hold the message back for ever', async () => {
    vi.useFakeTimers()
    const sent = deliverToCreatorChat(target, TEXT)
    await vi.advanceTimersByTimeAsync(CHAT_START_WAIT_MS + 1)
    await expect(sent).resolves.toBe(true)
    expect(h.promptDirectChat).toHaveBeenCalledTimes(1)
  })

  it('a chat whose remembered window is gone is treated as closed', async () => {
    h.chats = [{ id: 'c1', title: 'Compare vendors', hostPanelId: 'stale-panel', sessionFile: '/s/c1.jsonl' }]
    h.sessions = { 'cate-direct:c1': { sessionStarting: true } }
    await deliverToCreatorChat(target, TEXT)
    expect(h.openChat).toHaveBeenCalledTimes(1)
  })

  it('Open its chat reopens it', async () => {
    await expect(openCreatorChat(target)).resolves.toBe(true)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', {})
  })

  it('chats not loaded yet are loaded first', async () => {
    h.loaded = false
    h.sessions = { 'cate-direct:c1': { sessionStarting: true } }
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.loadChats).toHaveBeenCalledWith('/work')
  })
})

describe('the creator chat was deleted', () => {
  beforeEach(() => { h.chats = []; h.located = new Set() })

  it('starts a new chat about the artifact, makes it the creator chat, and delivers the message there', async () => {
    h.openChat.mockImplementation(async () => { h.sessions = { 'cate-direct:new1': { sessionStarting: true } }; return 'new-panel' })
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.createChat).toHaveBeenCalledWith('/work', 'Vendor comparison')
    expect(artifactSetCreatorChat).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', actorId: 'cate-agent:ws:cate-direct:new1' })
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'new1', {})
    expect(h.promptDirectChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'new1' }), 'ws', '/work', TEXT)
  })

  it('an artifact that never had a creator chat gets one the same way', async () => {
    h.sessions = { 'cate-direct:new1': { sessionStarting: true } }
    await expect(deliverToCreatorChat({ ...target, creatorChat: null }, TEXT)).resolves.toBe(true)
    expect(h.createChat).toHaveBeenCalledTimes(1)
    expect(artifactSetCreatorChat).toHaveBeenCalledTimes(1)
  })

  it('Open its chat has nothing to open', async () => {
    await expect(openCreatorChat(target)).resolves.toBe(false)
    await expect(openCreatorChat({ ...target, creatorChat: null })).resolves.toBe(false)
    expect(h.openChat).not.toHaveBeenCalled()
    expect(creatorChatOf('ws', ACTOR)).toBeUndefined()
    expect(creatorChatOf('ws', null)).toBeUndefined()
  })

  it('T-U-051 two deliveries at once with no creator chat make one chat, and both messages go to it', async () => {
    h.sessions = { 'cate-direct:new1': { sessionStarting: true } }
    let made = 0
    h.createChat.mockImplementation((_root: string, title: string) => { const chat = { id: `new${++made}`, title }; h.chats = [...h.chats, chat]; return chat })
    const [first, second] = await Promise.all([deliverToCreatorChat(target, TEXT), deliverToCreatorChat(target, 'the second one')])
    expect([first, second]).toStrictEqual([true, true])
    expect(h.createChat).toHaveBeenCalledTimes(1)
    expect(artifactSetCreatorChat).toHaveBeenCalledTimes(1)
    expect(h.promptDirectChat.mock.calls.map(call => (call[0] as { id: string }).id)).toStrictEqual(['new1', 'new1'])
  })

  it('T-U-051 when main keeps a creator chat another window just made, the chat made here is dropped and that one gets the message', async () => {
    const other = { id: 'other1', title: 'Vendor comparison' }
    artifactSetCreatorChat.mockResolvedValue({ ok: true, creatorChat: 'cate-agent:ws:cate-direct:other1' })
    // This window learns of the other window's chat only when it reads the chats again.
    h.loadChats.mockImplementation(async () => { h.chats = [...h.chats.filter(chat => chat.id !== other.id), other] })
    h.located = new Set(['other1'])
    h.sessions = { 'cate-direct:other1': { sessionReady: true } }
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(true)
    expect(h.removeChat).toHaveBeenCalledExactlyOnceWith('/work', 'new1')
    expect(h.appendUser).toHaveBeenCalledWith('cate-direct:other1', TEXT, undefined)
  })

  it('when the artifact is gone too, no chat is left behind and nothing is sent', async () => {
    artifactSetCreatorChat.mockResolvedValue({ ok: false, code: 'not-found', message: 'No artifact' })
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
    expect(h.removeChat).toHaveBeenCalledWith('/work', 'new1')
    expect(h.openChat).not.toHaveBeenCalled()
    expect(h.promptDirectChat).not.toHaveBeenCalled()
  })
})

describe('sending fails', () => {
  it('a prompt the agent refuses resolves false', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true } }
    h.prompt.mockRejectedValue(new Error('no provider'))
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
  })

  it('a steer that fails marks the bubble failed and resolves false', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true, running: true } }
    h.steer.mockRejectedValue(new Error('gone'))
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
    expect(h.setUserDelivery).toHaveBeenCalledWith('cate-direct:c1', 'm1', 'failed')
  })

  it('a session that cannot start resolves false', async () => {
    h.promptDirectChat.mockResolvedValue(false)
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
  })

  it('a chat that cannot be reopened, or chats that cannot be read, resolve false and send nothing', async () => {
    h.chats = [{ id: 'c1', title: 'Compare vendors' }]; h.located = new Set()
    h.openChat.mockResolvedValue(null)
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
    h.loaded = false; h.loadChats.mockRejectedValue(new Error('disk'))
    await expect(deliverToCreatorChat(target, TEXT)).resolves.toBe(false)
    await expect(openCreatorChat(target)).resolves.toBe(false)
    expect(h.promptDirectChat).not.toHaveBeenCalled()
    expect(h.prompt).not.toHaveBeenCalled()
  })

  it('a workspace with no folder has no chats to send to', async () => {
    await expect(deliverToCreatorChat({ ...target, workspaceId: 'other' }, TEXT)).resolves.toBe(false)
  })
})

describe('the creator chat for a menu', () => {
  it('is found among the loaded chats by its actor id', () => {
    expect(creatorChatOf('ws', ACTOR)).toMatchObject({ id: 'c1' })
    expect(creatorChatOf('ws', 'cate-agent:ws:cate-direct:other')).toBeUndefined()
  })
})

// Send (REQ-029.6): the release brief is delivered by the main process, which
// can only reach a chat whose session runs. The same rules get it there.
describe('readying the creator chat for Send', () => {
  it('an open chat with a live session is ready as it is: nothing is opened, started or typed into it', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true, running: true } }
    await expect(readyCreatorChat(target)).resolves.toBe(ACTOR)
    expect(h.openChat).not.toHaveBeenCalled()
    expect(h.ensureSession).not.toHaveBeenCalled()
    expect(h.appendUser).not.toHaveBeenCalled()
    expect(h.prompt).not.toHaveBeenCalled()
    expect(h.steer).not.toHaveBeenCalled()
    expect(h.promptDirectChat).not.toHaveBeenCalled()
  })

  it('an open chat whose session has not started gets one, without a message', async () => {
    await expect(readyCreatorChat(target)).resolves.toBe(ACTOR)
    expect(h.ensureSession).toHaveBeenCalledExactlyOnceWith(h.chats[0], 'ws', '/work', '/work')
    expect(h.openChat).not.toHaveBeenCalled()
    expect(h.promptDirectChat).not.toHaveBeenCalled()
  })

  it('a closed chat reopens beside the artifact, and its window\'s own session start is joined', async () => {
    vi.useFakeTimers()
    h.located = new Set(['viewer-1'])
    h.panels = { 'viewer-1': { id: 'viewer-1', type: 'artifact', artifactId: 'art_1a2b3c' } }
    const ready = readyCreatorChat(target)
    await vi.advanceTimersByTimeAsync(10)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', { placement: { beside: 'viewer-1', type: 'cateAgent' } })
    expect(h.ensureSession).not.toHaveBeenCalled()
    h.sessions = { 'cate-direct:c1': { sessionStarting: true } }
    for (const listener of h.listeners) listener()
    await expect(ready).resolves.toBe(ACTOR)
    // Still starting: the start already under way is the one that is awaited.
    expect(h.ensureSession).toHaveBeenCalledTimes(1)
  })

  it('a reopened chat whose window never starts a session has one started after the wait', async () => {
    vi.useFakeTimers()
    h.located = new Set()
    const ready = readyCreatorChat(target)
    await vi.advanceTimersByTimeAsync(CHAT_START_WAIT_MS + 10)
    await expect(ready).resolves.toBe(ACTOR)
    expect(h.ensureSession).toHaveBeenCalledTimes(1)
  })

  it('a deleted chat is replaced by a new chat about the artifact, which becomes its creator chat', async () => {
    h.chats = []
    await expect(readyCreatorChat(target)).resolves.toBe('cate-agent:ws:cate-direct:new1')
    expect(h.createChat).toHaveBeenCalledWith('/work', 'Vendor comparison')
    expect(artifactSetCreatorChat).toHaveBeenCalledWith({ workspaceId: 'ws', artifactId: 'art_1a2b3c', actorId: 'cate-agent:ws:cate-direct:new1' })
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'new1', expect.anything())
  })

  it('an artifact that never had a creator chat gets one the same way', async () => {
    await expect(readyCreatorChat({ ...target, creatorChat: null })).resolves.toBe('cate-agent:ws:cate-direct:new1')
    expect(artifactSetCreatorChat).toHaveBeenCalledTimes(1)
  })

  it('resolves null when the session cannot start, the chat cannot be reopened, the artifact is gone or the workspace has no folder', async () => {
    h.ensureSession.mockResolvedValueOnce(false)
    await expect(readyCreatorChat(target)).resolves.toBeNull()

    h.located = new Set(); h.openChat.mockResolvedValueOnce(null)
    await expect(readyCreatorChat(target)).resolves.toBeNull()

    h.chats = []; artifactSetCreatorChat.mockResolvedValueOnce({ ok: false, code: 'not-found', message: 'gone' })
    await expect(readyCreatorChat(target)).resolves.toBeNull()
    expect(h.removeChat).toHaveBeenCalledWith('/work', 'new1')

    h.ensureSession.mockRejectedValueOnce(new Error('boom'))
    h.chats = [{ id: 'c1', title: 'Compare vendors', hostPanelId: 'chat-panel' }]; h.located = new Set(['chat-panel'])
    await expect(readyCreatorChat(target)).resolves.toBeNull()
    await expect(readyCreatorChat({ ...target, workspaceId: 'elsewhere' })).resolves.toBeNull()
  })
})
