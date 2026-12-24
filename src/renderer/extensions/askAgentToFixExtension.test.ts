// Extensions REQ-018.2 (and REQ-035.3): Ask the agent to fix — what it says,
// which chat it goes to, and when the button is off.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type ChatRow = { id: string; title: string; hostPanelId?: string }
type Session = { sessionReady?: boolean; sessionStarting?: boolean; running?: boolean }

const h = vi.hoisted(() => ({
  chats: [] as ChatRow[],
  sessions: {} as Record<string, Session>,
  located: new Set<string>(),
  remote: [] as Array<{ workspaceId: string; panelId: string }>,
  loadChats: vi.fn(async () => undefined),
  createChat: vi.fn(),
  removeChat: vi.fn(),
  openChat: vi.fn(),
  promptDirectChat: vi.fn(),
  appendUser: vi.fn((_key: string, _text: string, _delivery?: string) => 'm1'),
  setUserDelivery: vi.fn(),
  steer: vi.fn(async () => undefined),
  prompt: vi.fn(async () => undefined),
}))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', rootPath: '/work', panels: {} }] }) } }))
vi.mock('../stores/chatsStore', () => ({ useChatsStore: { getState: () => ({
  loadedRoots: { '/work': true }, loadChats: h.loadChats, getChats: () => h.chats, getChat: (_root: string, id: string) => h.chats.find(chat => chat.id === id),
  createChat: h.createChat, removeChat: h.removeChat,
}) } }))
vi.mock('../stores/windowPanelStore', () => ({ useWindowPanelStore: { getState: () => ({ panels: h.remote }) } }))
vi.mock('../lib/agent/openChat', () => ({ openChat: h.openChat }))
vi.mock('../lib/workspace/panelReveal', () => ({ resolvePanelLocation: (_ws: string, id: string) => (h.located.has(id) ? { kind: 'dock' } : null) }))
vi.mock('../lib/workspace/besideOrigin', () => ({ placementBesideOrigin: (_ws: string, origin: string, type: string) => ({ beside: origin, type }) }))
vi.mock('../../agent/renderer/codingStore', () => ({ forgetOwnSend: () => {}, useCodingStore: {
  getState: () => ({ panels: h.sessions, appendUser: h.appendUser, setUserDelivery: h.setUserDelivery }),
  subscribe: () => () => {},
} }))
vi.mock('../../agent/renderer/codingClient', () => ({ codingClient: { steer: h.steer, prompt: h.prompt } }))
vi.mock('../../agent/renderer/directChatSession', () => ({ directAgentKey: (id: string) => `cate-direct:${id}`, promptDirectChat: h.promptDirectChat }))

import { t } from '../../shared/i18n'
import { askAgentToFixExtension, deliverToBuildChat, extensionFixMessage, fixAlreadyAsked, forgetExtensionFix, upgradeFixMessage, useExtensionFixRequests } from './askAgentToFixExtension'

const BUILD_CHAT = 'cate-agent:ws:cate-direct:c1'
const TEXT = "Sticky Board didn't load: Unexpected token. Please fix it."
const request = { extensionId: 'sticky-board', version: 3, error: 'Unexpected token.\n  at board.js:12', workspaceId: 'ws', name: 'Sticky Board', buildChat: BUILD_CHAT as string | null, originPanelId: 'panel-1' }
const asked = () => fixAlreadyAsked(useExtensionFixRequests.getState(), 'sticky-board', 3)

beforeEach(() => {
  vi.useRealTimers()
  h.chats = [{ id: 'c1', title: 'Build a sticky board', hostPanelId: 'chat-panel' }]
  h.sessions = { 'cate-direct:c1': { sessionReady: true, running: false } }
  h.located = new Set(['chat-panel', 'panel-1']); h.remote = []
  for (const mock of [h.loadChats, h.createChat, h.removeChat, h.openChat, h.promptDirectChat, h.appendUser, h.setUserDelivery, h.steer, h.prompt]) mock.mockReset()
  h.openChat.mockResolvedValue('new-chat-panel')
  h.promptDirectChat.mockResolvedValue(true)
  h.appendUser.mockReturnValue('m1')
  h.steer.mockResolvedValue(undefined); h.prompt.mockResolvedValue(undefined)
  h.createChat.mockImplementation((_root: string, title: string) => { const chat = { id: 'new1', title }; h.chats = [...h.chats, chat]; return chat })
  useExtensionFixRequests.setState({ asked: {}, sending: {} })
})

describe('the message', () => {
  it('T-U-055 reads "<Name> didn’t load: <error>. Please fix it.", with the first line of the error', () => {
    expect(extensionFixMessage('Sticky Board', 'Unexpected token.\n  at board.js:12')).toBe(TEXT)
    expect(extensionFixMessage('Sticky Board', 'Unexpected token')).toBe(t('extensions:states.broken.fixMessage', { name: 'Sticky Board', error: 'Unexpected token' }))
  })

  it('T-U-093 a failed upgrade’s message names the extension, the item, the version, both formats and the error', () => {
    const text = upgradeFixMessage({ extensionName: 'Sticky Board', itemName: 'Q1 planning', version: 4, fromFormat: 1, toFormat: 2, error: 'upgrade.js: note.colour is missing.\nstack' })
    expect(text).toBe("Sticky Board version 4 couldn't update “Q1 planning” from format 1 to format 2: upgrade.js: note.colour is missing. Please fix it.")
  })
})

describe('where it goes', () => {
  it('T-U-055 to the chat that built the extension when that chat is in this workspace, as the user’s own message', async () => {
    await expect(askAgentToFixExtension(request)).resolves.toBe(true)
    expect(h.appendUser).toHaveBeenCalledWith('cate-direct:c1', TEXT, undefined)
    expect(h.prompt).toHaveBeenCalledWith('cate-direct:c1', TEXT)
    expect(h.createChat).not.toHaveBeenCalled()
    expect(h.openChat).not.toHaveBeenCalled()
  })

  it('T-U-055 a building chat in the middle of a turn is steered', async () => {
    h.sessions = { 'cate-direct:c1': { sessionReady: true, running: true } }
    await expect(askAgentToFixExtension(request)).resolves.toBe(true)
    expect(h.appendUser).toHaveBeenCalledWith('cate-direct:c1', TEXT, 'sending')
    expect(h.steer).toHaveBeenCalledWith('cate-direct:c1', TEXT, undefined, 'm1')
  })

  it('T-U-055 a building chat whose window was closed is reopened beside the panel, then sent the message', async () => {
    h.located = new Set(['panel-1']); h.sessions = {}
    vi.useFakeTimers()
    const sending = askAgentToFixExtension(request)
    await vi.advanceTimersByTimeAsync(2500)
    await expect(sending).resolves.toBe(true)
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'c1', { placement: { beside: 'panel-1', type: 'cateAgent' } })
    expect(h.promptDirectChat).toHaveBeenCalledWith(h.chats[0], 'ws', '/work', TEXT)
    expect(h.createChat).not.toHaveBeenCalled()
  })

  it.each([
    ['was built in another workspace', 'cate-agent:other-ws:cate-direct:c1'],
    ['was deleted', 'cate-agent:ws:cate-direct:gone'],
    ['is not known', null],
  ])('T-U-055 when the building chat %s, a new chat in this workspace gets the message', async (_why, buildChat) => {
    h.sessions = {}
    vi.useFakeTimers()
    const sending = askAgentToFixExtension({ ...request, buildChat })
    await vi.advanceTimersByTimeAsync(2500)
    await expect(sending).resolves.toBe(true)
    expect(h.createChat).toHaveBeenCalledWith('/work', 'Sticky Board')
    expect(h.openChat).toHaveBeenCalledWith('ws', '/work', 'new1', { placement: { beside: 'panel-1', type: 'cateAgent' } })
    expect(h.promptDirectChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'new1' }), 'ws', '/work', TEXT)
    expect(h.prompt).not.toHaveBeenCalled()
  })

  it('T-U-055 a new chat that cannot be opened is not left behind, and nothing counts as sent', async () => {
    h.openChat.mockResolvedValue(null)
    await expect(askAgentToFixExtension({ ...request, buildChat: null })).resolves.toBe(false)
    expect(h.removeChat).toHaveBeenCalledWith('/work', 'new1')
    expect(asked()).toBe(false)
  })

  it('T-U-055 a workspace this window does not have sends nothing', async () => {
    await expect(deliverToBuildChat({ workspaceId: 'elsewhere', name: 'Sticky Board', buildChat: BUILD_CHAT }, TEXT)).resolves.toBe(false)
    expect(h.prompt).not.toHaveBeenCalled()
  })
})

describe('the button', () => {
  it('T-U-055 is off once the message was sent, until the extension is reloaded', async () => {
    expect(asked()).toBe(false)
    await askAgentToFixExtension(request)
    expect(asked()).toBe(true)
    forgetExtensionFix('sticky-board')
    expect(asked()).toBe(false)
  })

  it('T-U-055 is on again once the extension is replaced by another version', async () => {
    await askAgentToFixExtension(request)
    expect(fixAlreadyAsked(useExtensionFixRequests.getState(), 'sticky-board', 4)).toBe(false)
    expect(fixAlreadyAsked(useExtensionFixRequests.getState(), 'another-extension', 3)).toBe(false)
  })

  it('T-U-055 is off while a message is on its way, and a second press then sends nothing', async () => {
    let finish: () => void = () => {}
    h.prompt.mockReturnValue(new Promise<undefined>(resolve => { finish = () => resolve(undefined) }))
    const first = askAgentToFixExtension(request)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(asked()).toBe(true)
    await expect(askAgentToFixExtension(request)).resolves.toBe(false)
    finish()
    await expect(first).resolves.toBe(true)
    expect(h.prompt).toHaveBeenCalledTimes(1)
  })

  it('T-U-055 stays on when the message could not be sent', async () => {
    h.prompt.mockRejectedValue(new Error('offline'))
    await expect(askAgentToFixExtension(request)).resolves.toBe(false)
    expect(asked()).toBe(false)
  })
})
