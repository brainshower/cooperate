// @vitest-environment jsdom
// Navigation Consolidation, phase 1: reopening a closed chat. The chat resumes
// from its sessionFile, and the agent's window link (hostPanelId, and the
// askerPanelId main is given) moves to the NEW Pi window. A chat that never got
// a session file reopens empty with its title, and its next message starts one.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  revealPanel: vi.fn(),
  canvasId: vi.fn<() => string | null>(),
  active: vi.fn<() => unknown>(),
}))
vi.mock('../workspace/panelReveal', () => ({ revealPanel: mocks.revealPanel }))
vi.mock('../workspace/canvasAccess', () => ({ getPreferredWorkspaceCanvasPanelId: mocks.canvasId, placementForActivePanel: mocks.active }))

import { useAppStore } from '../../stores/appStore'
import { closeChatView, releasePanelChatsToSidebar, useChatsStore } from '../../stores/chatsStore'
import { useCodingStore } from '../../../agent/renderer/codingStore'
import { directAgentKey, ensureDirectChatSession, hydrateDirectChatTranscript, persistDirectSessionFile, promptDirectChat } from '../../../agent/renderer/directChatSession'
import type { Chat } from '../../../shared/types'
import { openChat } from './openChat'

const ROOT = '/repo'
const WS = 'ws'
const MODEL = { provider: 'test-provider', model: 'test-model' }
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, model: MODEL, ...patch })
const getChat = (id: string) => useChatsStore.getState().getChat(ROOT, id)!
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

let api: Record<string, ReturnType<typeof vi.fn>>
const createCateAgent = vi.fn()
const setPanelInitialChat = vi.fn()
const setPanelReopenedReadOnly = vi.fn()

function seed(chats: Chat[]) {
  useChatsStore.setState({ chatsByRoot: { [ROOT]: chats }, loadedRoots: { [ROOT]: true } })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.revealPanel.mockResolvedValue(true)
  mocks.canvasId.mockReturnValue('canvas-1')
  mocks.active.mockReturnValue(undefined)
  createCateAgent.mockReturnValue('new-panel')
  useAppStore.setState({
    workspaces: [{ id: WS, rootPath: ROOT, panels: {} }] as never,
    createCateAgent, setPanelInitialChat, setPanelReopenedReadOnly,
  } as never)
  useCodingStore.setState({ panels: {} })
  api = {
    agentCreate: vi.fn(async () => ({ ok: true })),
    agentPrompt: vi.fn(async () => {}),
    agentDispose: vi.fn(async () => {}),
    agentGetState: vi.fn(async () => ({})),
    agentLoadSessionMessages: vi.fn(async () => [{ id: 'm1', type: 'user', text: 'Earlier message' }]),
    agentSetHostPanel: vi.fn(async () => {}),
    projectChatsSave: vi.fn(async () => {}),
    projectChatsLoad: vi.fn(async () => []),
  }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
})

describe('reopening a closed chat', () => {
  it('passes the chat’s session file to the new session and points its window link at the new Pi window', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl', hostPanelId: 'old-panel' })])

    closeChatView(ROOT, 'c1')
    await flush()
    // Closing ends the session and leaves the chat listed, not open anywhere.
    expect(api.agentDispose).toHaveBeenCalledWith(directAgentKey('c1'))
    expect(getChat('c1').hostPanelId).toBeUndefined()
    expect(getChat('c1').sessionFile).toBe('/repo/.cooperate/c1.jsonl')

    await expect(openChat(WS, ROOT, 'c1')).resolves.toBe('new-panel')
    expect(createCateAgent).toHaveBeenCalledTimes(1)
    expect(setPanelInitialChat).toHaveBeenCalledWith(WS, 'new-panel', 'c1')
    expect(getChat('c1').hostPanelId).toBe('new-panel')

    // The new window starts the chat's session from the record it now holds.
    await expect(ensureDirectChatSession(getChat('c1'), WS, ROOT, ROOT)).resolves.toBe(true)
    expect(api.agentCreate).toHaveBeenCalledTimes(1)
    expect(api.agentCreate).toHaveBeenCalledWith(expect.objectContaining({
      panelId: directAgentKey('c1'), sessionFile: '/repo/.cooperate/c1.jsonl', askerPanelId: 'new-panel',
    }))
    expect(api.agentCreate).not.toHaveBeenCalledWith(expect.objectContaining({ askerPanelId: 'old-panel' }))
    // It resumes with its history.
    expect(api.agentLoadSessionMessages).toHaveBeenCalledWith('/repo/.cooperate/c1.jsonl', WS, true)
    expect(useCodingStore.getState().panels[directAgentKey('c1')]?.messages).toMatchObject([{ type: 'user', text: 'Earlier message' }])
  })

  it('a chat whose Pi window closed is linked to the new window when reopened', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl', hostPanelId: 'old-panel' }), chat('c2', { sessionFile: '/repo/.cooperate/c2.jsonl', hostPanelId: 'old-panel' })])
    releasePanelChatsToSidebar(ROOT, ['old-panel'])
    await flush()
    expect(api.agentDispose).toHaveBeenCalledWith(directAgentKey('c1'))
    expect(getChat('c1').hostPanelId).toBeUndefined()

    await openChat(WS, ROOT, 'c1')
    await ensureDirectChatSession(getChat('c1'), WS, ROOT, ROOT)
    expect(api.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ askerPanelId: 'new-panel', sessionFile: '/repo/.cooperate/c1.jsonl' }))
    // The other chat from that window stays closed.
    expect(getChat('c2').hostPanelId).toBeUndefined()
  })

  it('a chat still linked to a window that is gone moves its link to the new window', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl', hostPanelId: 'gone-panel' })])
    mocks.revealPanel.mockResolvedValueOnce(false)

    await expect(openChat(WS, ROOT, 'c1')).resolves.toBe('new-panel')
    expect(getChat('c1').hostPanelId).toBe('new-panel')
    await ensureDirectChatSession(getChat('c1'), WS, ROOT, ROOT)
    expect(api.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ askerPanelId: 'new-panel', sessionFile: '/repo/.cooperate/c1.jsonl' }))
  })

  it('reopening an open chat focuses its window and leaves its link alone', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl', hostPanelId: 'p1' })])
    await expect(openChat(WS, ROOT, 'c1')).resolves.toBe('p1')
    expect(createCateAgent).not.toHaveBeenCalled()
    expect(getChat('c1').hostPanelId).toBe('p1')
  })

  it('a failed session start on reopen keeps the session file and the new window link, so a retry resumes', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl' })])
    api.agentCreate.mockResolvedValueOnce({ ok: false, error: 'boom' })

    await openChat(WS, ROOT, 'c1')
    await expect(ensureDirectChatSession(getChat('c1'), WS, ROOT, ROOT)).resolves.toBe(false)
    expect(getChat('c1').sessionFile).toBe('/repo/.cooperate/c1.jsonl')
    expect(getChat('c1').hostPanelId).toBe('new-panel')

    await expect(ensureDirectChatSession(getChat('c1'), WS, ROOT, ROOT)).resolves.toBe(true)
    expect(api.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ askerPanelId: 'new-panel', sessionFile: '/repo/.cooperate/c1.jsonl' }))
  })

  it('no new window means no link change', async () => {
    seed([chat('c1', { sessionFile: '/repo/.cooperate/c1.jsonl' })])
    createCateAgent.mockReturnValueOnce(null)
    await expect(openChat(WS, ROOT, 'c1')).resolves.toBeNull()
    expect(getChat('c1').hostPanelId).toBeUndefined()
  })
})

describe('reopening a chat that never got a session file', () => {
  it('reopens as an empty chat that keeps its title, and its next message starts a session', async () => {
    seed([chat('c3', { title: 'Plan the launch', hostPanelId: 'old-panel' })])

    closeChatView(ROOT, 'c3')
    await flush()
    expect(api.agentGetState).toHaveBeenCalledWith(directAgentKey('c3'))
    expect(getChat('c3').sessionFile).toBeUndefined()
    expect(getChat('c3').title).toBe('Plan the launch')

    await openChat(WS, ROOT, 'c3')
    expect(getChat('c3').hostPanelId).toBe('new-panel')

    // Nothing to load: the reopened chat is empty.
    await expect(hydrateDirectChatTranscript(getChat('c3'), WS)).resolves.toBe(true)
    expect(api.agentLoadSessionMessages).not.toHaveBeenCalled()
    expect(useCodingStore.getState().panels[directAgentKey('c3')]?.messages ?? []).toStrictEqual([])
    expect(api.agentCreate).not.toHaveBeenCalled()

    // Its next message starts a fresh session in the new window.
    await expect(promptDirectChat(getChat('c3'), WS, ROOT, 'Hello again')).resolves.toBe(true)
    expect(api.agentCreate).toHaveBeenCalledTimes(1)
    const created = api.agentCreate.mock.calls[0][0] as { sessionFile?: string; askerPanelId?: string }
    expect(created.sessionFile).toBeUndefined()
    expect(created.askerPanelId).toBe('new-panel')
    expect(api.agentPrompt).toHaveBeenCalledWith(directAgentKey('c3'), 'Hello again', undefined)
    expect(useCodingStore.getState().panels[directAgentKey('c3')]?.messages).toMatchObject([{ type: 'user', text: 'Hello again' }])

    // Pi's new file is saved on the chat, and the title is still the one it had.
    persistDirectSessionFile(ROOT, 'c3', '/repo/.cooperate/c3-new.jsonl')
    expect(getChat('c3').sessionFile).toBe('/repo/.cooperate/c3-new.jsonl')
    expect(getChat('c3').title).toBe('Plan the launch')
  })

  it('closing still works when the session state cannot be read', async () => {
    seed([chat('c4', { title: 'Untouched', hostPanelId: 'old-panel' })])
    api.agentGetState.mockRejectedValueOnce(new Error('no session'))

    closeChatView(ROOT, 'c4')
    await flush()
    expect(getChat('c4').hostPanelId).toBeUndefined()
    expect(getChat('c4').sessionFile).toBeUndefined()
    expect(api.agentDispose).toHaveBeenCalledWith(directAgentKey('c4'))

    await openChat(WS, ROOT, 'c4')
    await expect(hydrateDirectChatTranscript(getChat('c4'), WS)).resolves.toBe(true)
    expect(api.agentLoadSessionMessages).not.toHaveBeenCalled()
    expect(getChat('c4').title).toBe('Untouched')
  })

  it('a first turn that finished before the close saves Pi’s file, so the reopen resumes it', async () => {
    seed([chat('c5', { title: 'Quick question', hostPanelId: 'old-panel' })])
    api.agentGetState.mockResolvedValueOnce({ sessionFile: '/repo/.cooperate/c5.jsonl' })

    closeChatView(ROOT, 'c5')
    await flush()
    expect(getChat('c5').sessionFile).toBe('/repo/.cooperate/c5.jsonl')

    await openChat(WS, ROOT, 'c5')
    await ensureDirectChatSession(getChat('c5'), WS, ROOT, ROOT)
    expect(api.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ sessionFile: '/repo/.cooperate/c5.jsonl', askerPanelId: 'new-panel' }))
    expect(getChat('c5').title).toBe('Quick question')
  })
})
