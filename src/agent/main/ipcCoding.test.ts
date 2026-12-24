vi.mock('../../main/workspaceManager', () => ({ getWorkspaceInfo: (id: string) => id === 'ws' ? { id, rootPath: 'cooperate-runtime://server/work' } : undefined }))
vi.mock('../../main/windowRegistry', async importOriginal => ({ ...await importOriginal<typeof import('../../main/windowRegistry')>(), windowFromEvent: () => ({ id: 41 }) }))
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (event: { sender: FakeSender }, ...args: unknown[]) => unknown

interface FakeSender {
  id: number
  once: ReturnType<typeof vi.fn>
}

const h = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>(),
  shellOpenPath: vi.fn(),
  sendEvent: vi.fn(),
  listSessions: vi.fn(),
  readSessionTranscript: vi.fn(),
  deleteSession: vi.fn(),
  readCustomOpenAIProviders: vi.fn(),
  saveCustomOpenAIProvider: vi.fn(),
  deleteCustomOpenAIProvider: vi.fn(),
  listRemoteModels: vi.fn(async () => ({ result: 'ok', models: [] })),
}))
vi.mock('../../main/remoteModels', () => ({ listRemoteModels: h.listRemoteModels }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp') },
  ipcMain: {
    handle: (channel: string, handler: Handler) => h.handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => h.listeners.set(channel, handler),
  },
  shell: { openPath: h.shellOpenPath },
}))
vi.mock('../../main/analytics', () => ({ sendEvent: h.sendEvent }))
vi.mock('./sessionFiles', () => ({
  listSessions: h.listSessions,
  readSessionTranscript: h.readSessionTranscript,
  deleteSession: h.deleteSession,
}))
vi.mock('../../main/runtime/runtimeManager', () => ({
  runtimes: { resolve: vi.fn() },
}))
// T-U-23.4.34's caller path: a joined chat's attachments reach the server's real grants
// service (grantsServed.ts) through joinedGrants.ts, routed as the real route does.
const grantRoute = vi.hoisted(() => ({ call: null as null | ((method: string, args: unknown[]) => Promise<unknown>), served: true }))
vi.mock('../../main/serve/workspaceDataRoute', () => ({
  servedAsk: (workspaceId: string) => grantRoute.served && workspaceId === 'ws'
    ? async (method: string, args: unknown[]) => grantRoute.call!(method, args)
    : null,
}))
const speechRefresh = vi.hoisted(() => vi.fn(async (_id?: string, _options?: { adopt?: boolean }) => {}))
vi.mock('../../main/voice/speechModelRefresh', () => ({ refreshSpeechModels: speechRefresh }))
vi.mock('../../main/serviceChoice', () => ({ adoptFirstSpeechService: vi.fn(async () => {}) }))
vi.mock('./customModels', () => ({
  readCustomOpenAIProviders: h.readCustomOpenAIProviders,
  saveCustomOpenAIProvider: h.saveCustomOpenAIProvider,
  deleteCustomOpenAIProvider: h.deleteCustomOpenAIProvider,
}))

import { registerCodingHandlers } from './ipcCoding'
import {
  CODING_CREATE,
  CODING_LIST_MODELS,
  CODING_STOP,
  CODING_DISPOSE,
  CODING_CUSTOM_MODELS_DELETE,
  CODING_CUSTOM_MODELS_GET,
  CODING_CUSTOM_MODELS_LIST_REMOTE,
  CODING_CUSTOM_MODELS_SAVE,
  CODING_DELETE_SESSION,
  CODING_LIST_SESSIONS,
  CODING_LOAD_SESSION_MESSAGES,
  CODING_PROMPT,
  CODING_STEER,
  CODING_SET_HOST_PANEL,
  CODING_TRUNCATE_HISTORY,
} from '../../shared/ipc-channels'
import { forgetRelayedChat, showRelayedChat } from '../../main/serve/joinedServer'
import { createGrantsService, type ServedGrants } from '../../main/serve/grantsServed'
import { inWorkspace } from '../../main/serve/servedPaths'
import type { CodingManager } from './codingManager'
import type { AuthManager } from './authManager'

function makeManager(): CodingManager {
  return {
    callerForPanel: vi.fn(() => undefined),
    create: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
    disposeForWebContents: vi.fn(),
    recordPersonMessage: vi.fn(),
    prompt: vi.fn(async () => {}),
    steer: vi.fn(async () => {}),
    stop: vi.fn(async () => ({ steering: ['s'], followUp: ['f'] })),
  } as unknown as CodingManager
}

function makeSender(id: number): { sender: FakeSender; destroy: () => void } {
  let destroyed: (() => void) | undefined
  const sender: FakeSender = {
    id,
    once: vi.fn((event: string, callback: () => void) => {
      if (event === 'destroyed') destroyed = callback
    }),
  }
  return { sender, destroy: () => destroyed?.() }
}

function invoke(channel: string, sender: FakeSender, ...args: unknown[]): unknown {
  const handler = h.handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for ${channel}`)
  return handler({ sender }, ...args)
}

beforeEach(() => {
  h.handlers.clear()
  h.listeners.clear()
  h.sendEvent.mockReset()
  h.listSessions.mockReset()
  h.readSessionTranscript.mockReset()
  h.deleteSession.mockReset()
  h.readCustomOpenAIProviders.mockReset()
  h.saveCustomOpenAIProvider.mockReset()
  h.deleteCustomOpenAIProvider.mockReset()
})

describe('agent IPC ownership and session routing', () => {
  it('forwards mission cleanup context with the owning renderer', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(42).sender
    const options = { stopCodingAgents: true, workspaceId: 'ws-1' }

    await invoke(CODING_DISPOSE, owner, 'cate-direct:chat-1', options)

    expect(manager.dispose).toHaveBeenCalledWith('cate-direct:chat-1', options, owner)
  })

  it('hooks each owner window once and disposes all of its sessions when destroyed', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(42)

    await expect(invoke(CODING_CREATE, owner.sender, { panelId: 'one', cwd: '/work' })).resolves.toStrictEqual({ ok: true })
    await expect(invoke(CODING_CREATE, owner.sender, { panelId: 'two', cwd: '/work' })).resolves.toStrictEqual({ ok: true })

    expect(owner.sender.once).toHaveBeenCalledTimes(1)
    expect(owner.sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function))
    expect(manager.create).toHaveBeenCalledTimes(2)

    owner.destroy()
    expect(manager.disposeForWebContents).toHaveBeenCalledOnce()
    expect(manager.disposeForWebContents).toHaveBeenCalledWith(42)
  })

  it('releases destroyed sender ids so a replacement sender with the same id gets cleanup ownership', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const first = makeSender(7)
    await invoke(CODING_CREATE, first.sender, { panelId: 'first', cwd: '/work' })
    first.destroy()

    const replacement = makeSender(7)
    await invoke(CODING_CREATE, replacement.sender, { panelId: 'replacement', cwd: '/work' })

    expect(replacement.sender.once).toHaveBeenCalledOnce()
    replacement.destroy()
    expect(manager.disposeForWebContents).toHaveBeenNthCalledWith(1, 7)
    expect(manager.disposeForWebContents).toHaveBeenNthCalledWith(2, 7)
  })

  it('returns create failures as serializable results without rejecting IPC', async () => {
    const manager = makeManager()
    vi.mocked(manager.create).mockRejectedValueOnce(new Error('provider unavailable'))
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(3)

    await expect(invoke(CODING_CREATE, owner.sender, { panelId: 'one', cwd: '/work' })).resolves.toStrictEqual({
      ok: false,
      error: 'provider unavailable',
    })
  })

  it('a coded create failure carries its code and resource beside the same English', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(3)
    const { AgentFailure } = await import('../../shared/agentErrorMessage')
    const { messageText } = await import('../../shared/i18n')

    vi.mocked(manager.create).mockRejectedValueOnce(new AgentFailure('modelGone', { provider: 'faux', model: 'gone' }))
    const gone = await invoke(CODING_CREATE, owner.sender, { panelId: 'one', cwd: '/work' }) as { error: string; code: string; messageRef: Parameters<typeof messageText>[0] }
    expect(gone).toStrictEqual({ ok: false, error: 'Model faux/gone is no longer available. Choose another model.', code: 'modelGone',
      messageRef: { key: 'agent:errors.modelGone', params: { provider: 'faux', model: 'gone' } } })
    expect(messageText(gone.messageRef)).toBe(gone.error)

    // Another owner's coded error (the actor store's name refusal) passes through the same way.
    const taken = Object.assign(new Error("Name 'Planner' is already taken by a1"), { code: 'name-taken', ref: { key: 'agent:errors.generic' } })
    vi.mocked(manager.create).mockRejectedValueOnce(taken)
    await expect(invoke(CODING_CREATE, owner.sender, { panelId: 'one', cwd: '/work' })).resolves.toStrictEqual({
      ok: false, error: "Name 'Planner' is already taken by a1", code: 'name-taken', messageRef: { key: 'agent:errors.generic' },
    })
  })

  it('a coded prompt failure rejects with its English and a tag the window reads the code from', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(1).sender
    const { AgentFailure, failureOf } = await import('../../shared/agentErrorMessage')
    const original = new AgentFailure('noSession', { panelId: 'panel-1' })
    vi.mocked(manager.prompt).mockRejectedValueOnce(original)

    const rejected = await (invoke(CODING_PROMPT, owner, 'panel-1', 'hi') as Promise<void>).catch((error: Error) => error) as Error
    expect(rejected.message.startsWith("This chat's agent session is gone.")).toBe(true)
    expect(failureOf(rejected.message)).toStrictEqual({ code: 'noSession', messageRef: { key: 'agent:errors.noSession', params: { panelId: 'panel-1' } } })
    // The error other code still holds is left as it was.
    expect(original.message).toBe("This chat's agent session is gone.")

    vi.mocked(manager.prompt).mockRejectedValueOnce(new Error('provider said no'))
    await expect(invoke(CODING_PROMPT, owner, 'panel-1', 'hi')).rejects.toThrow(/^provider said no$/)
  })

  it('short-circuits empty session arguments and delegates non-empty paths unchanged', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(1).sender
    h.listSessions.mockResolvedValue([{ id: 'session' }])
    h.readSessionTranscript.mockResolvedValue({ messages: [{ type: 'user', text: 'hello' }], lastRespondingModel: { provider: 'made-up', id: 'model-1' } })

    await expect(invoke(CODING_LIST_SESSIONS, owner, '')).resolves.toStrictEqual([])
    await expect(invoke(CODING_LOAD_SESSION_MESSAGES, owner, '')).resolves.toStrictEqual([])
    await expect(invoke(CODING_DELETE_SESSION, owner, '')).resolves.toBeUndefined()
    expect(h.listSessions).not.toHaveBeenCalled()
    expect(h.readSessionTranscript).not.toHaveBeenCalled()
    expect(h.deleteSession).not.toHaveBeenCalled()

    await expect(invoke(CODING_LIST_SESSIONS, owner, 'cooperate-runtime://server/work', 'ws')).resolves.toStrictEqual([{ id: 'session' }])
    await expect(invoke(CODING_LOAD_SESSION_MESSAGES, owner, 'cooperate-runtime://server/session.jsonl', 'ws')).resolves.toStrictEqual([
      { type: 'user', text: 'hello' },
    ])
    // Asked with the model, the same read answers the messages with the chat's last responding model.
    await expect(invoke(CODING_LOAD_SESSION_MESSAGES, owner, 'cooperate-runtime://server/session.jsonl', 'ws', true)).resolves.toStrictEqual({
      messages: [{ type: 'user', text: 'hello' }], lastRespondingModel: { provider: 'made-up', id: 'model-1' },
    })
    await invoke(CODING_DELETE_SESSION, owner, 'cooperate-runtime://server/session.jsonl', 'ws')

    expect(h.listSessions).toHaveBeenCalledWith('cooperate-runtime://server/work', { scopeId: 'ws', ownerWindowId: 41 })
    expect(h.readSessionTranscript).toHaveBeenCalledWith('cooperate-runtime://server/session.jsonl', { scopeId: 'ws', ownerWindowId: 41 }, expect.any(Function))
    expect(h.deleteSession).toHaveBeenCalledWith('cooperate-runtime://server/session.jsonl', { scopeId: 'ws', ownerWindowId: 41 })
  })

  it('routes prompts and records only anonymous message metadata', async () => {
    const manager = makeManager()
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(1).sender
    const images = [{ mimeType: 'image/png', data: 'secret-image-data' }]

    await invoke(CODING_PROMPT, owner, 'panel-1', 'do not log this prompt', images)

    expect(manager.prompt).toHaveBeenCalledWith('panel-1', 'do not log this prompt', images, undefined)
    expect(h.sendEvent).toHaveBeenCalledWith('agent_message_sent', {
      kind: 'prompt', chars: 22, has_images: true,
    })
    expect(JSON.stringify(h.sendEvent.mock.calls)).not.toContain('do not log this prompt')
    expect(JSON.stringify(h.sendEvent.mock.calls)).not.toContain('secret-image-data')
  })

  it('lists, saves, and deletes custom providers through IPC', async () => {
    const manager = makeManager()
    manager.syncCustomModelsToOpenSessions = vi.fn(async () => {})
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(1).sender
    const provider = {
      id: 'custom-openai-team',
      name: 'Team Proxy',
      baseUrl: 'https://team.example/v1',
      apiKey: 'secret',
      models: ['team-model'],
    }
    h.readCustomOpenAIProviders.mockResolvedValue([provider])

    await expect(invoke(CODING_CUSTOM_MODELS_GET, owner)).resolves.toStrictEqual([{ ...provider,apiKey:'' }])
    await invoke(CODING_CUSTOM_MODELS_SAVE, owner, provider)
    await invoke(CODING_CUSTOM_MODELS_DELETE, owner, provider.id)

    expect(h.saveCustomOpenAIProvider).toHaveBeenCalledWith(provider)
    expect(h.deleteCustomOpenAIProvider).toHaveBeenCalledWith(provider.id)
    expect(manager.syncCustomModelsToOpenSessions).toHaveBeenCalledTimes(2)
    // Voice Models T-U-025: saved with no speech models yet, the list read after this save may
    // bring the first ones, and counts as set up by the save; one saved with them needs no read.
    expect(speechRefresh).toHaveBeenCalledTimes(1)
    expect(speechRefresh).toHaveBeenCalledWith(provider.id, { adopt: true })
    await invoke(CODING_CUSTOM_MODELS_SAVE, owner, { ...provider, speechModels: ['speech-model-small'] })
    expect(speechRefresh).toHaveBeenCalledTimes(1)
  })

  // Voice Models Plan §7 Decision 9: on Edit, an address changed with the key field left empty
  // keeps the saved key for the model list on the person's own act (leaving the field, Refresh
  // list), as for Check and Save; a typed key replaces it. The form's lookup while typing sends the
  // saved key only to the saved address, so a half-typed address never receives it (GAP-035).
  it('T-I-027 the model list of an edited address uses the endpoint\'s saved key on the person\'s act, never on the lookup while typing', async () => {
    const manager = makeManager()
    manager.syncCustomModelsToOpenSessions = vi.fn(async () => {})
    registerCodingHandlers({} as AuthManager, manager)
    const owner = makeSender(1).sender
    h.readCustomOpenAIProviders.mockResolvedValue([{ id: 'custom-openai-team', name: 'Team Proxy', baseUrl: 'https://team.example/v1', apiKey: 'saved-team-key', models: [] }])
    // While typing: the saved address (as typed, with or without /v1) gets the key; any other doesn't.
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://team.example', providerId: 'custom-openai-team' })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://team.example', 'saved-team-key')
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://moved.exam', providerId: 'custom-openai-team' })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://moved.exam', undefined)
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://moved.example/v1', providerId: 'custom-openai-team', explicit: false })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://moved.example/v1', undefined)
    // The person's act: the edited address gets the saved key.
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://moved.example/v1', providerId: 'custom-openai-team', explicit: true })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://moved.example/v1', 'saved-team-key')
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://moved.example/v1', providerId: 'custom-openai-team', apiKey: 'typed-key' })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://moved.example/v1', 'typed-key')
    // A new endpoint (no id) has no saved key to send.
    await invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, owner, { baseUrl: 'https://moved.example/v1', explicit: true })
    expect(h.listRemoteModels).toHaveBeenLastCalledWith('https://moved.example/v1', undefined)
    // Save keeps the saved key with the new address when the field is empty.
    await invoke(CODING_CUSTOM_MODELS_SAVE, owner, { id: 'custom-openai-team', name: 'Team Proxy', baseUrl: 'https://moved.example/v1', apiKey: '', models: [] })
    expect(h.saveCustomOpenAIProvider).toHaveBeenLastCalledWith(expect.objectContaining({ baseUrl: 'https://moved.example/v1', apiKey: 'saved-team-key' }))
  })
})

it('T-U-3b.2.33 stop IPC returns queued text and removes the interrupt channel', async () => {
  const manager = makeManager()
  registerCodingHandlers({} as AuthManager, manager)
  const { sender } = makeSender(3)
  expect(await invoke(CODING_STOP, sender, 'chat')).toStrictEqual({ steering: ['s'], followUp: ['f'] })
  expect(manager.stop).toHaveBeenCalledWith('chat')
  expect(h.handlers.has('coding:interrupt')).toBe(false)
})


it('T-U-3b.3.01 T-U-3b.3.02 forwards the optional panel key through model-list IPC', async () => {
  const manager = makeManager()
  manager.listModels = vi.fn().mockResolvedValue([{ provider: 'live', id: 'one' }])
  registerCodingHandlers({} as AuthManager, manager)
  const { sender } = makeSender(1)
  expect(await invoke(CODING_LIST_MODELS, sender, 'chat')).toStrictEqual([{ provider: 'live', id: 'one' }])
  expect(manager.listModels).toHaveBeenLastCalledWith('chat')
  await invoke(CODING_LIST_MODELS, sender)
  expect(manager.listModels).toHaveBeenLastCalledWith(undefined)
})


it('forwards Cate-local steering IDs and image attachments through IPC', async () => {
  const manager = makeManager()
  registerCodingHandlers({} as AuthManager, manager)
  const { sender } = makeSender(1)
  const images = [{ data: 'image', mimeType: 'image/png' }]
  await invoke(CODING_STEER, sender, 'chat', 'correction', images, 'u1')
  expect(manager.steer).toHaveBeenCalledWith('chat', 'correction', images, 'u1', undefined)
  await invoke(CODING_STEER, sender, 'chat', 'internal correction')
  expect(manager.steer).toHaveBeenLastCalledWith('chat', 'internal correction', undefined, undefined, undefined)
})

it('rejects missing workspaces and mismatched runtimes before delegating transcript reads', async () => {
  registerCodingHandlers({} as AuthManager, makeManager())
  const owner = makeSender(1).sender
  await expect(invoke(CODING_LOAD_SESSION_MESSAGES, owner, 'cooperate-runtime://server/work/saved.jsonl', 'missing')).rejects.toThrow('Unknown agent workspace')
  await expect(invoke(CODING_LOAD_SESSION_MESSAGES, owner, 'cooperate-runtime://other-server/work/saved.jsonl', 'ws')).rejects.toThrow('runtime does not match')
  expect(h.readSessionTranscript).not.toHaveBeenCalled()
})

it('reads a bare path from a server\'s chat list on that server, never on this computer', async () => {
  registerCodingHandlers({} as AuthManager, makeManager())
  h.readSessionTranscript.mockResolvedValue({ messages: [] })
  await invoke(CODING_LOAD_SESSION_MESSAGES, makeSender(1).sender, '/work/.cooperate/agent/sessions/saved.jsonl', 'ws')
  expect(h.readSessionTranscript).toHaveBeenCalledWith('cooperate-runtime://server/work/.cooperate/agent/sessions/saved.jsonl', { scopeId: 'ws', ownerWindowId: 41 }, expect.any(Function))
})

describe('a joined server\'s chat: history removal and a panel move go to the server (Always-On Server REQ-006, GAP-008, GAP-009)', () => {
  it('T-I-23.2.08 truncate history and set host panel are relayed with the chat\'s own words back; nothing is done here', async () => {
    const manager = makeManager()
    const truncateHistory = vi.fn()
    const setHostPanel = vi.fn()
    Object.assign(manager, { truncateHistory, setHostPanel })
    registerCodingHandlers({} as AuthManager, manager)
    const owner = { ...makeSender(7).sender, isDestroyed: () => false }
    const cut = { sessionFile: '/work/.cooperate/agent/sessions/a-cut.jsonl', lastMessageAt: 1, messages: [] }
    const call = vi.fn(async (_service: string, method: string) => method === 'truncateHistory'
      ? { ok: true, value: cut } : { ok: true, value: true })
    showRelayedChat('cate-direct:joined', { runtimeId: 'srv_home', workspaceId: 'ws', serve: { call, subscribe: vi.fn(async () => {}) } as never }, owner as never)
    try {
      expect(await invoke(CODING_TRUNCATE_HISTORY, owner, 'cate-direct:joined', 'entry-3', 'rev-9')).toStrictEqual(cut)
      expect(call).toHaveBeenCalledWith('chat', 'truncateHistory', ['cate-direct:joined', 'entry-3', 'rev-9'])
      expect(await invoke(CODING_SET_HOST_PANEL, owner, 'cate-direct:joined', 'panel-2')).toBe(true)
      expect(call).toHaveBeenCalledWith('chat', 'setHostPanel', ['cate-direct:joined', 'panel-2'])
      expect(truncateHistory).not.toHaveBeenCalled()
      expect(setHostPanel).not.toHaveBeenCalled()

      // The server says it couldn't: its own words come back, with no id in them.
      call.mockResolvedValueOnce({ ok: false, error: { message: 'The chat changed. Try again.' } } as never)
      const failed = await (invoke(CODING_TRUNCATE_HISTORY, owner, 'cate-direct:joined', 'entry-3', 'rev-9') as Promise<unknown>).catch((error: Error) => error) as Error
      expect(failed.message).toBe('The chat changed. Try again.')
      expect(failed.message).not.toMatch(/cate-direct|srv_/)
    } finally { forgetRelayedChat('cate-direct:joined') }

    // A chat of this app is answered here, as before.
    await invoke(CODING_TRUNCATE_HISTORY, owner, 'cate-direct:here', 'e', 'r')
    expect(truncateHistory).toHaveBeenCalledWith('cate-direct:here', 'e', 'r', owner)
    await invoke(CODING_SET_HOST_PANEL, owner, 'cate-direct:here', 'p')
    expect(setHostPanel).toHaveBeenCalledWith('cate-direct:here', 'p', owner)
  })
})

// Agent UI Redesign REQ-045, GAP-034: a quick chat closed while it asks on a joined screen
// sends its close to the server, so the server records the question as closed.
describe('AUX-joined-close-relay a joined chat\'s stop goes to the server with its cause', () => {
  it('a close is relayed as close, and a plain Stop or an unknown cause without one; nothing is stopped here', async () => {
    const manager = makeManager()
    const stop = vi.fn()
    Object.assign(manager, { stop })
    registerCodingHandlers({} as AuthManager, manager)
    const owner = { ...makeSender(7).sender, isDestroyed: () => false }
    const call = vi.fn(async () => ({ ok: true, value: null }))
    showRelayedChat('cate-direct:joined', { runtimeId: 'srv_home', workspaceId: 'ws', serve: { call, subscribe: vi.fn(async () => {}) } as never }, owner as never)
    try {
      await invoke(CODING_STOP, owner, 'cate-direct:joined', 'close')
      await invoke(CODING_STOP, owner, 'cate-direct:joined')
      await invoke(CODING_STOP, owner, 'cate-direct:joined', 'something-else')
      expect(call.mock.calls).toStrictEqual([
        ['chat', 'stop', ['cate-direct:joined', 'close']],
        ['chat', 'stop', ['cate-direct:joined']],
        ['chat', 'stop', ['cate-direct:joined']],
      ])
      expect(stop).not.toHaveBeenCalled()
    } finally { forgetRelayedChat('cate-direct:joined') }
  })
})

describe('T-U-23.4.34 a joined chat\'s attached files are the server\'s grants (Remote Works Like Local REQ-040 AC2, AC3)', () => {
  const SERVER_WS = 'server-ws'
  function joinedChat(manager: CodingManager, { inControl = true } = {}) {
    registerCodingHandlers({} as AuthManager, manager)
    // The server's own grants store, behind its real service.
    const kept: Record<string, string[]> = {}
    const grants: ServedGrants = {
      async list() { return kept },
      async grant(actorId, files) {
        for (const file of files) if (!file.startsWith('/Users/sam/')) throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${file}'`), { code: 'ENOENT', path: file })
        kept[actorId] = [...kept[actorId] ?? [], ...files]
      },
      async remove() {},
    }
    const service = createGrantsService({ grants, here: async () => ({ id: SERVER_WS }), mayChange: () => inControl })
    grantRoute.call = async (method, args) => inWorkspace(await service.call(method, args), 'ws')
    const order: string[] = []
    const call = vi.fn(async (_service: string, method: string) => { order.push(method); return { ok: true, value: null } })
    const owner = { ...makeSender(9).sender, isDestroyed: () => false }
    showRelayedChat('cate-direct:chat-1', { runtimeId: 'srv_home', workspaceId: 'ws', serve: { call, subscribe: vi.fn(async () => {}) } as never }, owner as never)
    const grantSpy = vi.spyOn(service, 'call')
    return { kept, call, owner, order, grantSpy }
  }
  beforeEach(() => { grantRoute.served = true })

  it('a prompt and a steer with files give the server\'s agent access on the server first, then go to the server; nothing is granted here', async () => {
    const manager = makeManager()
    const { kept, call, owner, grantSpy } = joinedChat(manager)
    try {
      await invoke(CODING_PROMPT, owner, 'cate-direct:chat-1', 'read this', undefined, ['/Users/sam/Documents/brief.pdf'])
      // Kept under the agent as the server names it (its own workspace id), before the message went.
      expect(kept).toStrictEqual({ [`cate-agent:${SERVER_WS}:cate-direct:chat-1`]: ['/Users/sam/Documents/brief.pdf'] })
      expect(grantSpy.mock.invocationCallOrder[0]).toBeLessThan(call.mock.invocationCallOrder[0])
      expect(call).toHaveBeenCalledWith('chat', 'prompt', ['cate-direct:chat-1', 'read this', undefined])
      await invoke(CODING_STEER, owner, 'cate-direct:chat-1', 'and this', undefined, 'm-2', ['/Users/sam/plan.md'])
      expect(kept[`cate-agent:${SERVER_WS}:cate-direct:chat-1`]).toStrictEqual(['/Users/sam/Documents/brief.pdf', '/Users/sam/plan.md'])
      expect(call).toHaveBeenCalledWith('chat', 'steer', ['cate-direct:chat-1', 'and this', undefined, 'm-2'])
      expect(manager.prompt).not.toHaveBeenCalled()
      expect(manager.callerForPanel).not.toHaveBeenCalled()
    } finally { forgetRelayedChat('cate-direct:chat-1') }
  })

  it('a file the server doesn\'t have, a watching screen, or a server with no grants route: refused in words, and the message isn\'t sent', async () => {
    const manager = makeManager()
    const { kept, call, owner } = joinedChat(manager)
    try {
      const missing = await (invoke(CODING_PROMPT, owner, 'cate-direct:chat-1', 'read this', undefined, ['/Volumes/Laptop/notes.txt']) as Promise<unknown>).catch((error: Error) => error) as Error
      expect(missing.message).toBe('notes.txt isn\'t on the server, so the agent there can\'t read it.')
      expect(missing.message).not.toMatch(/ENOENT|realpath|\/Volumes/)
      expect(call).not.toHaveBeenCalled()
      expect(kept).toStrictEqual({})
    } finally { forgetRelayedChat('cate-direct:chat-1') }

    const watching = joinedChat(makeManager(), { inControl: false })
    try {
      await expect(invoke(CODING_STEER, watching.owner, 'cate-direct:chat-1', 'x', undefined, 'm', ['/Users/sam/a.md'])).rejects.toMatchObject({ code: 'not-in-control' })
      expect(watching.call).not.toHaveBeenCalled()
    } finally { forgetRelayedChat('cate-direct:chat-1') }

    const older = joinedChat(makeManager())
    grantRoute.served = false
    try {
      await expect(invoke(CODING_PROMPT, older.owner, 'cate-direct:chat-1', 'x', undefined, ['/Users/sam/a.md'])).rejects.toThrow('External files are unavailable in remote workspaces')
      expect(older.call).not.toHaveBeenCalled()
    } finally { forgetRelayedChat('cate-direct:chat-1') }
  })

  it('a message with no files goes straight to the server, asking nothing of the grants', async () => {
    const { call, owner, grantSpy } = joinedChat(makeManager())
    try {
      await invoke(CODING_PROMPT, owner, 'cate-direct:chat-1', 'hello')
      expect(grantSpy).not.toHaveBeenCalled()
      expect(call).toHaveBeenCalledWith('chat', 'prompt', ['cate-direct:chat-1', 'hello', undefined])
    } finally { forgetRelayedChat('cate-direct:chat-1') }
  })
})
