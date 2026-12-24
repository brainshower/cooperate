import { BRAND } from '../../shared/brand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from '../../shared/types'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { useCodingStore } from './codingStore'
import { __resetReadAheadForTest, readChatAhead } from '../../renderer/lib/loading/readAheadStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import {
  directAgentKey,
  disposeDirectChatSession,
  ensureDirectChatSession,
  hydrateDirectChatTranscript,
  promptDirectChat,
  savedDirectChatModel,
} from './directChatSession'

const chat: Chat = {
  id: 'chat-1',
  title: 'New chat',
  createdAt: 1,
  updatedAt: 1,
  model: { provider: 'test-provider', model: 'test-model' },
}

beforeEach(() => {
  vi.clearAllMocks()
  useCodingStore.setState({ panels: {} })
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      agentCreate: vi.fn(async () => ({ ok: true })),
      agentPrompt: vi.fn(async () => {}),
      agentDispose: vi.fn(async () => {}),
    },
  }
})

describe('promptDirectChat', () => {
  it('AUX-2.5.01 forwards the optional UI actor name into pi creation', async () => {
    await ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo', 'Planner')

    expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(
      expect.objectContaining({ actorDisplayName: 'Planner' }),
    )
  })

  it('passes the chat\'s saved name so a new agent takes it as its goal', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...chat, goal: 'Old notes' }] }, loadedRoots: { '/repo': true } })
    await ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo')
    expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ goal: 'Old notes' }))
  })

  it('a chat with no saved name sends no goal', async () => {
    await ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo')
    expect(vi.mocked(window.electronAPI.agentCreate).mock.calls[0][0]).not.toHaveProperty('goal')
  })

  it('AUX-2.5.01 keeps actor naming recoverable after name-taken and retries the edited name', async () => {
    vi.mocked(window.electronAPI.agentCreate)
      .mockResolvedValueOnce({ ok: false, code: 'name-taken', error: "name-taken: Name 'Planner' is already taken" })
      .mockResolvedValueOnce({ ok: true })

    await expect(ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo', 'Planner'))
      .resolves.toBe(false)
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.sessionReady).toBe(false)
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.actorNameError).toContain('name-taken')

    await expect(ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo', 'Architect'))
      .resolves.toBe(true)
    expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorDisplayName: 'Architect' }),
    )
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.sessionReady).toBe(true)
  })

  it('a name refusal is told by its code and worded from its resource', async () => {
    vi.mocked(window.electronAPI.agentCreate).mockResolvedValueOnce({
      ok: false, code: 'name-taken', error: 'English for logs', messageRef: { key: 'agent:errors.processEnded' },
    })
    await expect(ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo', 'Planner')).resolves.toBe(false)
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.actorNameError).toBe('Process ended')

    // Wording alone no longer selects the name field.
    vi.mocked(window.electronAPI.agentCreate).mockResolvedValueOnce({ ok: false, error: 'that name is taken' })
    await expect(ensureDirectChatSession(chat, 'workspace-1', '/repo', '/repo', 'Planner')).resolves.toBe(false)
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.actorNameError).toBeUndefined()
  })

  it('appends a new chat’s first message before asynchronous session startup', async () => {
    const sending = promptDirectChat(chat, 'workspace-1', '/repo', 'First message')
    const agentKey = directAgentKey(chat.id)

    expect(useCodingStore.getState().panels[agentKey]?.messages).toMatchObject([
      { type: 'user', text: 'First message' },
    ])
    await expect(sending).resolves.toBe(true)
  })

  it('enables a prompt mode with its selected extension configuration', async () => {
    await promptDirectChat(
      chat,
      'workspace-1',
      '/repo',
      'Inspect this canvas',
      { promptMode: 'canvas', promptModeCommand: '/canvas inspect' },
    )

    expect(window.electronAPI.agentPrompt).toHaveBeenNthCalledWith(
      1,
      directAgentKey(chat.id),
      '/canvas inspect',
      undefined,
    )
  })

  it('revalidates an existing renderer session before sending', async () => {
    const agentKey = directAgentKey(chat.id)
    useCodingStore.getState().init(agentKey)
    useCodingStore.getState().appendSystem(agentKey, 'Keep this transcript')

    await promptDirectChat(chat, 'workspace-1', '/repo', 'Next message')

    expect(window.electronAPI.agentCreate).toHaveBeenCalledOnce()
    expect(useCodingStore.getState().panels[agentKey]?.messages).toStrictEqual(
      expect.arrayContaining([expect.objectContaining({ text: 'Keep this transcript' })]),
    )
  })
})

describe('disposeDirectChatSession', () => {
  it('requests mission-worker cleanup before dropping the renderer session', () => {
    disposeDirectChatSession(chat.id, 'workspace-1')

    expect(window.electronAPI.agentDispose).toHaveBeenCalledWith(
      directAgentKey(chat.id),
      { stopCodingAgents: true, workspaceId: 'workspace-1', cause: 'view-closed' },
    )
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]).toBeUndefined()
  })
})

it('a chat closed while its session is starting and reopened at once gets a session of its own', async () => {
  // Main runs these in order: the first create, the dispose, then whatever comes next.
  const starts: Array<(result: { ok: boolean }) => void> = []
  vi.mocked(window.electronAPI.agentCreate).mockImplementation(() => new Promise(resolve => { starts.push(resolve as never) }) as never)
  const panelId = directAgentKey('chat-race')
  const racing = { ...chat, id: 'chat-race' }

  const first = ensureDirectChatSession(racing, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(starts).toHaveLength(1))
  disposeDirectChatSession('chat-race', 'workspace-1')
  const second = ensureDirectChatSession(racing, 'workspace-1', '/repo', '/repo')
  // The reopened chat does not ride on the start its close is about to end.
  await vi.waitFor(() => expect(starts).toHaveLength(2))
  expect(second).not.toBe(first)

  starts[0]({ ok: true })
  await expect(first).resolves.toBe(false)
  // The ended session's start does not mark the reopened chat ready.
  expect(useCodingStore.getState().panels[panelId]?.sessionReady).toBe(false)
  expect(useCodingStore.getState().panels[panelId]?.sessionStarting).toBe(true)

  starts[1]({ ok: true })
  await expect(second).resolves.toBe(true)
  expect(useCodingStore.getState().panels[panelId]?.sessionReady).toBe(true)
  expect(useCodingStore.getState().panels[panelId]?.sessionStarting).toBe(false)
  // A third open, with nothing under way, starts nothing new while that session is live.
  expect(window.electronAPI.agentDispose).toHaveBeenCalledTimes(1)
})

it('a start that fails after its chat was closed leaves no failure notice on the reopened chat', async () => {
  const starts: Array<{ resolve(result: { ok: boolean; error?: string }): void }> = []
  vi.mocked(window.electronAPI.agentCreate).mockImplementation(() => new Promise(resolve => { starts.push({ resolve: resolve as never }) }) as never)
  const panelId = directAgentKey('chat-race-fail')
  const racing = { ...chat, id: 'chat-race-fail' }
  const first = ensureDirectChatSession(racing, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(starts).toHaveLength(1))
  disposeDirectChatSession('chat-race-fail', 'workspace-1')
  const second = ensureDirectChatSession(racing, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(starts).toHaveLength(2))
  starts[0].resolve({ ok: false, error: 'stopped' })
  await expect(first).resolves.toBe(false)
  expect(useCodingStore.getState().panels[panelId]?.sessionRecovery).toBeUndefined()
  starts[1].resolve({ ok: true })
  await expect(second).resolves.toBe(true)
})

it('AUX-4.1.24 carries physical host pane separately from direct session identity', async () => {
  await ensureDirectChatSession({ ...chat, hostPanelId: 'physical-pane' }, 'workspace-1', '/repo', '/repo')
  expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ panelId: 'cate-direct:chat-1', askerPanelId: 'physical-pane' }))
})

it('REQ-029 never auto-creates a worker session when its chat mounts or is reopened', async () => {
  const worker = { ...chat, workerManaged: true }
  await expect(ensureDirectChatSession(worker, 'workspace-1', '/repo', '/repo')).resolves.toBe(false)
  expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
  useCodingStore.getState().setSessionReady(directAgentKey(chat.id), true)
  await expect(ensureDirectChatSession(worker, 'workspace-1', '/repo', '/repo')).resolves.toBe(true)
  expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
})

describe('promptDirectChat with context attachments (REQ-036)', () => {
  const envelope: ContextEnvelope = {
    capturedAt: '2026-09-22T10:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Alpha', detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
  }
  const image = { data: 'AAAA', mimeType: 'image/png', fileName: 'shot.png' }

  it('T-I-016 sends the typed text followed by one block per attachment, carries the image, and the thread row holds the same prompted text', async () => {
    const typed = 'Look at @context[card:k-1 "Alpha"] please'
    await promptDirectChat(chat, 'workspace-1', '/repo', typed, { images: [image], contextAttachments: [envelope] })
    const prompt = vi.mocked(window.electronAPI.agentPrompt)
    expect(prompt).toHaveBeenCalledTimes(1)
    const [panelId, prompted, images] = prompt.mock.calls[0] as unknown as [string, string, unknown]
    expect(panelId).toBe(directAgentKey(chat.id))
    expect(images).toStrictEqual([image])
    expect(prompted.startsWith(`${typed}\n\n<cate-context ref="card:k-1" capturedAt="2026-09-22T10:00:00.000Z">\n`)).toBe(true)
    expect(prompted.endsWith('\n</cate-context>')).toBe(true)
    expect(prompted).toContain(`Context: what the user had selected in ${BRAND.name} when they pressed the capture key (captured 2026-09-22T10:00:00.000Z).`)
    expect(prompted).toContain(JSON.stringify(envelope))
    const messages = useCodingStore.getState().panels[directAgentKey(chat.id)]?.messages ?? []
    expect(messages.filter((message) => message.type === 'user').map((message) => (message as { text: string }).text)).toStrictEqual([prompted])
  })

  it('T-I-016 a token-only message sends, and a token with no attachment sends as text alone', async () => {
    await promptDirectChat(chat, 'workspace-1', '/repo', '@context[card:k-1 "Alpha"]', { contextAttachments: [envelope] })
    let [, prompted] = vi.mocked(window.electronAPI.agentPrompt).mock.calls[0] as unknown as [string, string]
    expect(prompted.startsWith('@context[card:k-1 "Alpha"]\n\n<cate-context')).toBe(true)
    vi.mocked(window.electronAPI.agentPrompt).mockClear()
    await promptDirectChat({ ...chat, id: 'chat-2' }, 'workspace-1', '/repo', 'typed @context[card:k-1 "Alpha"]')
    ;[, prompted] = vi.mocked(window.electronAPI.agentPrompt).mock.calls[0] as unknown as [string, string]
    expect(prompted).toBe('typed @context[card:k-1 "Alpha"]')
  })
})

it('resumes a managed worker only for explicit human input with its durable identity', async () => {
  const worker = { ...chat, workerManaged: true, sessionFile: '/repo/worker.jsonl',
    workerIdentity: { actorId: 'worker', displayName: 'Researcher', parentActorId: 'lead' } }
  Object.assign(window.electronAPI, { agentLoadSessionMessages: vi.fn(async () => []) })
  await expect(ensureDirectChatSession(worker, 'ws', '/repo', '/repo')).resolves.toBe(false)
  expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
  await expect(ensureDirectChatSession(worker, 'ws', '/repo', '/repo', undefined, true)).resolves.toBe(true)
  expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({
    panelId: directAgentKey(chat.id), sessionFile: worker.sessionFile, actorDisplayName: 'Researcher',
  }))
})

it('REQ-038 an early display event cannot prevent transcript hydration after renderer reload', async () => {
  const key = directAgentKey(chat.id)
  const event = { type: 'event' as const, id: 'close', event: { kind: 'close' as const, actorId: 'w', name: 'Worker', how: 'window closed by you', at: 'now' } }
  useCodingStore.getState().init(key)
  useCodingStore.getState().loadMessages(key, [event])
  const old = { type: 'user' as const, id: 'u', text: 'Saved message' }
  Object.assign(window.electronAPI, { agentLoadSessionMessages: vi.fn(async () => [old, event]) })
  await ensureDirectChatSession({ ...chat, sessionFile: '/session.jsonl' }, 'workspace-1', '/repo', '/repo')
  expect(useCodingStore.getState().panels[key].messages).toStrictEqual([old, event])
})

it('uses the selected chat pending name before an unrelated panel name', async () => {
  await ensureDirectChatSession({ ...chat, pendingActorName: 'Investigation' }, 'workspace-1', '/repo', '/repo', 'Previous chat')
  expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ actorDisplayName: 'Investigation' }))
})

it('applies a newer per-chat human name chosen while session creation is pending', async () => {
  let created!: () => void
  window.electronAPI.agentCreate = vi.fn(() => new Promise<{ ok: true }>(resolve => { created = () => resolve({ ok: true }) }))
  window.electronAPI.actorRename = vi.fn(async () => {})
  window.electronAPI.projectChatsSave = vi.fn(async () => {})
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...chat, pendingActorName: 'Earlier name' }] }, loadedRoots: { '/repo': true } })
  const starting = ensureDirectChatSession({ ...chat, pendingActorName: 'Earlier name' }, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(created).toBeTypeOf('function'))
  useChatsStore.getState().patchChat('/repo', chat.id, { pendingActorName: 'Human correction' })
  created()
  await expect(starting).resolves.toBe(true)
  expect(window.electronAPI.actorRename).toHaveBeenCalledWith('cate-agent:workspace-1:cate-direct:chat-1', 'Human correction')
  expect(useChatsStore.getState().getChat('/repo', chat.id)?.pendingActorName).toBeUndefined()
})

it('revalidates a conflicting pending name when retrying an already live main session', async () => {
  let created!: () => void
  window.electronAPI.agentCreate = vi.fn().mockImplementationOnce(() => new Promise<{ ok: true }>(resolve => { created = () => resolve({ ok: true }) })).mockResolvedValue({ ok: true })
  window.electronAPI.actorRename = vi.fn(async () => { throw new Error('name-taken: Conflict') })
  window.electronAPI.projectChatsSave = vi.fn(async () => {})
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...chat, pendingActorName: 'Earlier name' }] }, loadedRoots: { '/repo': true } })
  const starting = ensureDirectChatSession({ ...chat, pendingActorName: 'Earlier name' }, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(created).toBeTypeOf('function'))
  useChatsStore.getState().patchChat('/repo', chat.id, { pendingActorName: 'Conflict' })
  created()
  await expect(starting).resolves.toBe(false)
  await expect(ensureDirectChatSession(useChatsStore.getState().getChat('/repo', chat.id)!, 'workspace-1', '/repo', '/repo')).resolves.toBe(false)
  expect(useChatsStore.getState().getChat('/repo', chat.id)?.pendingActorName).toBe('Conflict')
  expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.actorNameError).toContain('name-taken')
  expect(useCodingStore.getState().panels[directAgentKey(chat.id)]?.sessionReady).toBe(false)
})

it('preserves saved history on startup failure and coalesces retries into the original session', async () => {
  const saved = { ...chat, sessionFile: '/repo/.cooperate/agent/sessions/saved.jsonl' }
  const history = [{ id: 'saved-reply', type: 'assistant', text: 'Earlier answer', timestamp: 1 }]
  window.electronAPI.agentLoadSessionMessages = vi.fn(async () => history)
  window.electronAPI.agentCreate = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Access denied: path "/repo/.cooperate" is outside allowed directories' })
  const key = directAgentKey(saved.id)
  expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(false)
  expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledWith(saved.sessionFile, 'workspace-1', true)
  expect(useCodingStore.getState().panels[key].messages[0]).toStrictEqual(history[0])
  expect(useCodingStore.getState().panels[key].sessionRecovery).toBe('startup')
  expect(JSON.stringify(useCodingStore.getState().panels[key].messages)).not.toContain('Start a new chat')
  let finish!: (result: { ok: true }) => void
  vi.mocked(window.electronAPI.agentCreate).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const first = ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')
  const second = ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  expect(useCodingStore.getState().panels[key].sessionStarting).toBe(true)
  finish({ ok: true })
  expect(await Promise.all([first, second])).toStrictEqual([true, true])
  expect(window.electronAPI.agentCreate).toHaveBeenCalledTimes(2)
  expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ panelId: key, sessionFile: saved.sessionFile, model: saved.model }))
  expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledOnce()
  expect(useCodingStore.getState().panels[key]).toMatchObject({ sessionReady: true, sessionStarting: false, sessionRecovery: undefined, messages: history })
})

it('retries a failed history load before starting Pi and deduplicates its notice', async () => {
  const saved = { ...chat, sessionFile: '/repo/.cooperate/agent/sessions/saved.jsonl' }
  const key = directAgentKey(saved.id)
  window.electronAPI.agentLoadSessionMessages = vi.fn().mockRejectedValue(new Error('Access denied'))
  expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(false)
  expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(false)
  expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[key].messages).toHaveLength(1)
  expect(useCodingStore.getState().panels[key].sessionRecovery).toBe('history')
  vi.mocked(window.electronAPI.agentLoadSessionMessages).mockResolvedValue([{ id: 'u', type: 'user', text: 'Original question' }])
  expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(true)
  expect(useCodingStore.getState().panels[key].messages).toMatchObject([{ id: 'u', text: 'Original question' }])
})

it('keeps live messages when adopting an already ready session after its file path was learned', async () => {
  const key = directAgentKey(chat.id)
  const store = useCodingStore.getState()
  store.init(key)
  store.appendUser(key, 'Current turn')
  store.setSessionReady(key, true)
  window.electronAPI.agentLoadSessionMessages = vi.fn(async () => [])
  expect(await ensureDirectChatSession({ ...chat, sessionFile: '/repo/saved.jsonl' }, 'workspace-1', '/repo', '/repo')).toBe(true)
  expect(window.electronAPI.agentLoadSessionMessages).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[key].messages).toMatchObject([{ type: 'user', text: 'Current turn' }])
})

describe('last message time', () => {
  it('stamps the chat when a message is sent and when its reply finishes', async () => {
    let listener: ((envelope: { panelId: string; event: { type: string } }) => void) | undefined
    Object.assign(window.electronAPI, { projectChatsSave: vi.fn(), onAgentEvent: vi.fn((callback: typeof listener) => { listener = callback; return () => {} }) })
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...chat, lastMessageAt: 1 }] }, loadedRoots: { '/repo': true } })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1000)
      await promptDirectChat(chat, 'workspace-1', '/repo', 'hello')
      expect(useChatsStore.getState().getChat('/repo', chat.id)?.lastMessageAt).toBe(1000)
      vi.setSystemTime(2000)
      listener!({ panelId: directAgentKey(chat.id), event: { type: 'message_update' } })
      expect(useChatsStore.getState().getChat('/repo', chat.id)?.lastMessageAt).toBe(1000)
      listener!({ panelId: directAgentKey(chat.id), event: { type: 'agent_end' } })
      expect(useChatsStore.getState().getChat('/repo', chat.id)?.lastMessageAt).toBe(2000)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a chat read before its window was shown', () => {
  const saved = { ...chat, sessionFile: '/repo/chat.jsonl' }
  const version = vi.fn(), load = vi.fn()
  const shown = () => useCodingStore.getState().panels[directAgentKey(chat.id)]?.messages.map(message => 'text' in message ? message.text : message.type)
  const message = (text: string) => ({ type: 'user', id: text, text })
  beforeEach(async () => {
    __resetReadAheadForTest()
    version.mockReset().mockResolvedValue({ bytes: 1, version: 'a' }); load.mockReset().mockResolvedValue([message('ahead')])
    Object.assign(window.electronAPI, { agentSessionVersion: version, agentLoadSessionMessages: load })
    await readChatAhead('panel', saved.sessionFile, 'workspace-1', { remote: false, stillWanted: () => true })
  })

  it('is shown without reading it again, and nothing was started to read it', async () => {
    expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
    expect(useCodingStore.getState().panels).toStrictEqual({})
    expect(await hydrateDirectChatTranscript(saved, 'workspace-1')).toBe(true)
    expect(shown()).toStrictEqual(['ahead'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('is read again when another app changed it meanwhile', async () => {
    version.mockResolvedValue({ bytes: 2, version: 'b' }); load.mockResolvedValue([message('changed')])
    expect(await hydrateDirectChatTranscript(saved, 'workspace-1')).toBe(true)
    expect(shown()).toStrictEqual(['changed'])
  })

  it('says it cannot be read, once, when it no longer can', async () => {
    version.mockRejectedValue(new Error('gone')); load.mockRejectedValue(new Error('gone'))
    expect(await hydrateDirectChatTranscript(saved, 'workspace-1')).toBe(false)
    expect(await hydrateDirectChatTranscript(saved, 'workspace-1')).toBe(false)
    expect(useCodingStore.getState().panels[directAgentKey(chat.id)]).toMatchObject({ sessionRecovery: 'history', messages: [{ code: 'transcriptLoadFailed' }] })
  })
})

describe('REQ-013 a chat whose agent ended during its first message', () => {
  const saved = { ...chat, sessionFile: '/srv/repo/.cooperate/agent/sessions/first.jsonl' }
  const key = directAgentKey(saved.id)
  /** The rows the window held when the connection dropped. */
  function liveRows(answer: 'partial' | 'finished' | 'tool') {
    const store = useCodingStore.getState()
    store.init(key)
    store.appendUser(key, 'Summarize the build log')
    if (answer === 'tool') store.addToolCall(key, 'call-1', 'read', { path: 'build.log' })
    else {
      store.beginAssistant(key)
      store.appendAssistantDelta(key, 'Reading the build log')
      if (answer === 'finished') store.endAssistant(key, { stopReason: 'stop' })
    }
    store.setSessionReady(key, false)
  }

  it('keeps the window\'s rows instead of loading the unwritten file, and asks to start afresh', async () => {
    liveRows('partial')
    window.electronAPI.agentLoadSessionMessages = vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }))
    expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(true)
    expect(window.electronAPI.agentLoadSessionMessages).not.toHaveBeenCalled()
    expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ sessionFile: saved.sessionFile, startIfUnwritten: true }))
    expect(useCodingStore.getState().panels[key].messages).toMatchObject([{ type: 'user', text: 'Summarize the build log' }, { type: 'assistant' }])
  })

  for (const answer of ['finished', 'tool'] as const) {
    it(`a chat with a ${answer === 'tool' ? 'tool step' : 'finished answer'} was saved: its file is loaded, and a missing one is still refused`, async () => {
      liveRows(answer)
      window.electronAPI.agentLoadSessionMessages = vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }))
      expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(false)
      expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledOnce()
      expect(window.electronAPI.agentCreate).not.toHaveBeenCalled()
      expect(useCodingStore.getState().panels[key].sessionRecovery).toBe('history')
    })
  }

  it('a chat reopened with nothing in the window loads its file, never starts afresh', async () => {
    window.electronAPI.agentLoadSessionMessages = vi.fn(async () => [{ id: 'u', type: 'user', text: 'Summarize the build log' }])
    expect(await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')).toBe(true)
    expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledOnce()
    expect(vi.mocked(window.electronAPI.agentCreate).mock.calls[0][0]).not.toHaveProperty('startIfUnwritten')
  })
})

// Always-On Server REQ-018 AC2: the model picker keeps a failed chat's model after a restart.
describe('T-U-23.2.17 a reopened failed chat keeps its model', () => {
  const homeModel = { provider: 'custom-openai-home', model: 'qwen-local' }
  const unpicked: Chat = { id: 'chat-failed', title: 'Home model', createdAt: 1, updatedAt: 1, sessionFile: '/repo/.cooperate/agent/sessions/failed.jsonl' }
  const failedRows = [
    { type: 'user', id: 'u', text: 'hello' },
    { type: 'system', id: 'e', text: 'Connection error.', kind: 'error', failureCode: 'providerUnreachable', failingModel: homeModel },
  ]
  const panelModel = (id: string) => useCodingStore.getState().panels[directAgentKey(id)]?.model
  beforeEach(() => {
    __resetReadAheadForTest()
    Object.assign(window.electronAPI, {
      agentLoadSessionMessages: vi.fn(async () => failedRows),
      agentSessionVersion: vi.fn(async () => ({ bytes: 1, version: 'a' })),
      agentListModels: vi.fn(async () => [{ provider: 'anthropic', id: 'claude-default' }]),
    })
  })

  it('T-U-23.2.17 a chat with no saved pick shows the model its saved failure names, and resumes with it', async () => {
    expect(await hydrateDirectChatTranscript(unpicked, 'workspace-1')).toBe(true)
    expect(savedDirectChatModel(unpicked, useCodingStore.getState().panels[directAgentKey(unpicked.id)])).toStrictEqual(homeModel)
    // One failure row, as saved.
    expect(useCodingStore.getState().panels[directAgentKey(unpicked.id)]?.messages.filter(row => row.type === 'system')).toHaveLength(1)

    useCodingStore.setState({ panels: {} })
    await ensureDirectChatSession(unpicked, 'workspace-1', '/repo', '/repo')
    expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ model: homeModel }))
  })

  it('T-U-23.2.17 a chat\'s own saved pick wins over the failure\'s model', async () => {
    const picked = { ...unpicked, model: { provider: 'test-provider', model: 'test-model' } }
    await ensureDirectChatSession(picked, 'workspace-1', '/repo', '/repo')
    expect(window.electronAPI.agentCreate).toHaveBeenCalledWith(expect.objectContaining({ model: picked.model }))
  })

  it('T-U-23.2.17 a default picked while the transcript loads loses to the failure\'s model, and to the chat\'s own pick', async () => {
    const defaultModel = { provider: 'anthropic', model: 'claude-default' }
    let finishLoad!: (rows: unknown[]) => void
    const pickDefaultMeanwhile = () => new Promise<unknown[]>(resolve => {
      // The composer picks the default as soon as the panel exists without a model.
      useCodingStore.getState().setModel(directAgentKey(unpicked.id), defaultModel)
      finishLoad = resolve
    })
    vi.mocked(window.electronAPI.agentLoadSessionMessages).mockImplementationOnce(pickDefaultMeanwhile)
    const opening = ensureDirectChatSession(unpicked, 'workspace-1', '/repo', '/repo')
    await vi.waitFor(() => expect(finishLoad).toBeTypeOf('function'))
    finishLoad(failedRows)
    await opening
    expect(panelModel(unpicked.id)).toStrictEqual(homeModel)
    expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ model: homeModel }))

    useCodingStore.setState({ panels: {} })
    const picked = { ...unpicked, id: 'chat-picked', model: { provider: 'test-provider', model: 'test-model' } }
    vi.mocked(window.electronAPI.agentLoadSessionMessages).mockImplementationOnce(() => new Promise(resolve => {
      useCodingStore.getState().setModel(directAgentKey(picked.id), defaultModel)
      resolve(failedRows)
    }))
    await ensureDirectChatSession(picked, 'workspace-1', '/repo', '/repo')
    expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ model: picked.model }))
  })

  it('T-U-23.2.17 a chat whose last row is not a failure is left to the usual model choice', async () => {
    vi.mocked(window.electronAPI.agentLoadSessionMessages).mockResolvedValue([...failedRows, { type: 'assistant', id: 'a', text: 'answer', streaming: false }])
    expect(await hydrateDirectChatTranscript(unpicked, 'workspace-1')).toBe(true)
    expect(panelModel(unpicked.id)).toBeNull()
  })
})

describe('restoring a typed chat model', () => {
  const lastRespondingModel = { provider: 'remote', model: 'original' }
  const saved = { ...chat, model: undefined, sessionFile: '/repo/saved.jsonl' }
  const key = directAgentKey(chat.id)
  const newDefault = { provider: 'anthropic', model: 'new-default' }
  const transcript = { messages: [{ type: 'assistant', id: 'reply', text: 'First answer', streaming: false }], lastRespondingModel }

  it('recovers the model from a prefetched transcript and uses the changed default for a fresh chat', async () => {
    const previous = useSettingsStore.getState().agentDefaultModel
    useSettingsStore.setState({ agentDefaultModel: newDefault })
    const read = vi.fn(async () => transcript)
    Object.assign(window.electronAPI, {
      agentLoadSessionMessages: read,
      agentSessionVersion: vi.fn(async () => ({ bytes: 1, version: 'same' })),
      agentListModels: vi.fn(async () => [{ provider: lastRespondingModel.provider, id: lastRespondingModel.model }, { provider: newDefault.provider, id: newDefault.model }]),
    })
    try {
      await readChatAhead('panel', saved.sessionFile, 'workspace-1', { remote: false, stillWanted: () => true })
      useCodingStore.getState().init(key)
      useCodingStore.getState().setModel(key, { provider: 'local', model: 'unused' })
      await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')
      expect(read).toHaveBeenCalledOnce()
      expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ model: lastRespondingModel }))
      expect(useCodingStore.getState().panels[key]?.model).toStrictEqual(lastRespondingModel)
      await ensureDirectChatSession({ ...saved, id: 'fresh', sessionFile: undefined }, 'workspace-1', '/repo', '/repo')
      expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ model: newDefault }))
    } finally {
      useSettingsStore.setState({ agentDefaultModel: previous })
      __resetReadAheadForTest()
    }
  })

  it('uses the manual choice made while the saved conversation loads', async () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [saved] }, loadedRoots: { '/repo': true } })
    Object.assign(window.electronAPI, { agentLoadSessionMessages: vi.fn(async () => {
      useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...saved, model: newDefault }] } })
      return transcript
    }) })
    await ensureDirectChatSession(saved, 'workspace-1', '/repo', '/repo')
    expect(window.electronAPI.agentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ model: newDefault }))
  })
})

describe('REQ-006 a window that opens a chat while its answer is being written', () => {
  const saved = { ...chat, sessionFile: '/srv/repo/.cooperate/agent/sessions/running.jsonl' }
  const key = directAgentKey(saved.id)

  it('shows the transcript so far and keeps the part of the answer that arrived while it loaded', async () => {
    const store = useCodingStore.getState()
    store.init(key)
    store.appendAssistantDelta(key, 'word0 word1 wo')
    Object.assign(window.electronAPI, { agentLoadSessionMessages: vi.fn(async () => [{ type: 'user', id: 'prompt', text: 'Write the long answer' }]) })
    expect(await hydrateDirectChatTranscript(saved, 'workspace-1')).toBe(true)
    useCodingStore.getState().appendAssistantDelta(key, 'rd2')
    expect(useCodingStore.getState().panels[key].messages.map(row => 'text' in row ? row.text : row.type)).toStrictEqual(['Write the long answer', 'word0 word1 word2'])
  })

  // T-E-23.2.07's unit: the chat's panel came by a live layout change, before this window's chat list had its file.
  describe('joined while running, with no saved file known here', () => {
    const unsaved = { ...chat, id: 'chat-running' }
    const runningKey = directAgentKey(unsaved.id)
    const running = '/srv/repo/.cooperate/agent/sessions/running.jsonl'
    const rows = () => useCodingStore.getState().panels[runningKey].messages.map(row => 'text' in row ? row.text : row.type)

    it('shows what was said before it joined (the prompt, once) ahead of the answer so far', async () => {
      Object.assign(window.electronAPI, {
        // Joining gives the answer so far, as its start.
        agentCreate: vi.fn(async () => ({ ok: true })).mockImplementationOnce(async () => { useCodingStore.getState().appendAssistantDelta(runningKey, 'word0 wo'); return { ok: true } }),
        agentGetState: vi.fn(async () => ({ sessionFile: running })),
        agentLoadSessionMessages: vi.fn(async () => [{ type: 'user', id: 'prompt', text: 'Write the long answer' }]),
      })
      expect(await ensureDirectChatSession(unsaved, 'workspace-1', '/repo', '/repo')).toBe(true)
      expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledWith(running, 'workspace-1')
      useCodingStore.getState().appendAssistantDelta(runningKey, 'rd1')
      expect(rows()).toStrictEqual(['Write the long answer', 'word0 word1'])
      // Opened again (the chat list's Open): nothing is read twice, the prompt stays once.
      expect(await ensureDirectChatSession(unsaved, 'workspace-1', '/repo', '/repo')).toBe(true)
      expect(window.electronAPI.agentLoadSessionMessages).toHaveBeenCalledTimes(1)
      expect(rows()).toStrictEqual(['Write the long answer', 'word0 word1'])
    })

    it('joined before its first prompt: nothing is shown until its answer starts, then the prompt is read', async () => {
      // A fresh module, so this test's window gets the chat event listener.
      vi.resetModules()
      const session = await import('./directChatSession')
      const { useCodingStore: store } = await import('./codingStore')
      let listener: ((envelope: { panelId: string; event: Record<string, unknown> }) => void) | undefined
      const load = vi.fn(async (): Promise<unknown[]> => [])
      Object.assign(window.electronAPI, {
        onAgentEvent: vi.fn((callback: typeof listener) => { listener = callback; return () => {} }),
        agentGetState: vi.fn(async () => ({ sessionFile: running })),
        agentLoadSessionMessages: load,
      })
      const shown = () => store.getState().panels[runningKey].messages.map(row => 'text' in row ? row.text : row.type)
      expect(await session.ensureDirectChatSession(unsaved, 'workspace-1', '/repo', '/repo')).toBe(true)
      expect(load).toHaveBeenCalledTimes(1)
      expect(store.getState().panels[runningKey].transcriptLoaded).toBeFalsy()
      expect(shown()).toStrictEqual([])
      // The prompt reaches the agent; its answer starts.
      load.mockResolvedValue([{ type: 'user', id: 'prompt', text: 'Write the long answer' }])
      store.getState().appendAssistantDelta(runningKey, 'word0')
      listener!({ panelId: runningKey, event: { type: 'message_start', message: { role: 'assistant' } } })
      await vi.waitFor(() => expect(shown()).toStrictEqual(['Write the long answer', 'word0']))
      // Read once: the next answer reads nothing again.
      listener!({ panelId: runningKey, event: { type: 'message_start', message: { role: 'assistant' } } })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(load).toHaveBeenCalledTimes(2)
    })

    it('a chat started in this window keeps its own first message: nothing is read over it', async () => {
      Object.assign(window.electronAPI, {
        agentGetState: vi.fn(async () => ({ sessionFile: running })),
        agentLoadSessionMessages: vi.fn(async () => []),
      })
      const own = { ...chat, id: 'chat-own' }
      expect(await promptDirectChat(own, 'workspace-1', '/repo', 'First message')).toBe(true)
      expect(window.electronAPI.agentLoadSessionMessages).not.toHaveBeenCalled()
      expect(useCodingStore.getState().panels[directAgentKey(own.id)].messages).toMatchObject([{ type: 'user', text: 'First message' }])
    })
  })
})

it('T-I-26.2.02 skips transcript hydration before the first quick message, including during restore',async()=>{
  const {directChatNeedsTranscript}=await import('./directChatSession')
  const empty={...chat,quick:true,sessionFile:'/repo/reserved.jsonl',lastMessageAt:0}
  expect(directChatNeedsTranscript(empty,undefined)).toBe(false)
  expect(directChatNeedsTranscript({...empty,lastMessageAt:100},undefined)).toBe(true)
  expect(directChatNeedsTranscript({...empty,quick:false},undefined)).toBe(true)
})
