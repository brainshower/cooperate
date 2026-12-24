// A chat whose provider sign-in is unusable loads its saved history without
// starting Pi, and starts Pi once the sign-in is renewed. T-I-23.2.34 (Always-On
// Server REQ-006 AC6): a chat already running, here or in the server app, is
// shown at once, without waiting for the sign-in check.
// Test Plans: always-on-server §4.2.1, always-on-server-fixes §4.1.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { ProviderVerification } from '../../shared/types'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
import { useCodingStore } from './codingStore'
import { CateAgentChatView } from './AgentChatView'
import { holdsForSignIn } from './chatSignInHold'
import { directAgentKey, savedDirectChatModel } from './directChatSession'

vi.mock('../../renderer/chat/useComposerModels', () => ({ useComposerModels: () => ({ models: [], refreshModels: vi.fn() }) }))
vi.mock('../../renderer/chat/useComposerWorktrees', () => ({ useComposerWorktrees: () => ({ worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }) }))
vi.mock('./CodingChatView', () => ({ CodingChatView: ({ agentKey }: { agentKey: string }) => {
  const messages = useCodingStore(state => state.panels[agentKey]?.messages) ?? []
  return <div>{messages.map(message => <p key={message.id}>{'text' in message ? message.text : ''}</p>)}</div>
} }))
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const model = { provider: 'anthropic', model: 'claude-opus-5-5' }
const agentKey = directAgentKey('chat')
let host: HTMLDivElement, root: Root
let create: ReturnType<typeof vi.fn>
let health: ProviderVerification['health']

function signIn(state: { connected?: boolean; health?: ProviderVerification['health'] }) {
  const statuses = state.connected === false ? [] : [{ id: 'anthropic', connected: true }]
  useProviderReadinessStore.setState({ statuses: statuses as never, loaded: true,
    verifications: state.health ? { anthropic: { id: 'anthropic', health: state.health } } : {} })
}
const render = () => act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId="chat" hostPanelId="panel" />))

beforeEach(() => {
  health = 'needsReauth'
  create = vi.fn(async () => ({ ok: true }))
  Object.assign(window.electronAPI, {
    agentCreate: create,
    agentGetState: vi.fn(async () => null),
    agentLoadSessionMessages: vi.fn(async () => [{ id: 'saved', type: 'assistant', text: 'Saved research findings', timestamp: 1 }]),
    agentGetCommands: vi.fn(async () => []),
    agentListModels: vi.fn(async () => []),
    authStatus: vi.fn(async () => useProviderReadinessStore.getState().statuses),
    authVerify: vi.fn(async (id: string) => ({ id, health })),
  })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Research', hostPanelId: 'panel', model, sessionFile: '/repo/saved.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  useProviderReadinessStore.setState({ authNonce: 0 })
  host = document.createElement('div'); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()) })

test('loads the saved history without starting Pi while the sign-in needs reconnecting', async () => {
  signIn({ health: 'needsReauth' })
  await render()
  expect(host.textContent).toContain('Saved research findings')
  expect(create).not.toHaveBeenCalled()
  // The composer's banner speaks about the model this chat will use.
  expect(savedDirectChatModel(useChatsStore.getState().getChat('/repo', 'chat')!, useCodingStore.getState().panels[agentKey])).toStrictEqual(model)
})

test('checks the saved reply model’s sign-in before starting an unpinned chat', async () => {
  signIn({ health: 'needsReauth' })
  const chat = useChatsStore.getState().getChat('/repo', 'chat')!
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ ...chat, model: undefined }] } })
  Object.assign(window.electronAPI, { agentLoadSessionMessages: vi.fn(async () => ({
    messages: [{ id: 'saved', type: 'assistant', text: 'Saved research findings' }],
    lastRespondingModel: model,
  })) })
  await render()
  expect(host.textContent).toContain('Saved research findings')
  expect(create).not.toHaveBeenCalled()
  await act(async () => useProviderReadinessStore.setState({ verifications: { anthropic: { id: 'anthropic', health: 'ok' } } }))
  expect(create).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ model }))
})

test('loads the saved history without starting Pi when no provider is connected', async () => {
  signIn({ connected: false })
  await render()
  expect(host.textContent).toContain('Saved research findings')
  expect(create).not.toHaveBeenCalled()
})

test('starts Pi once the sign-in is renewed, keeping the history', async () => {
  signIn({ health: 'needsReauth' })
  await render()
  expect(create).not.toHaveBeenCalled()
  await act(async () => useProviderReadinessStore.setState({ verifications: { anthropic: { id: 'anthropic', health: 'ok' } } }))
  expect(create).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ panelId: agentKey, model, sessionFile: '/repo/saved.jsonl' }))
  expect(host.textContent).toContain('Saved research findings')
})

test('waits for the sign-in check before starting Pi, then starts when it passes', async () => {
  health = 'ok'
  signIn({})
  await render()
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
  expect(window.electronAPI.authVerify).toHaveBeenCalledWith('anthropic')
  expect(create).toHaveBeenCalledOnce()
})

test('leaves a session that is already running alone when its sign-in expires', async () => {
  signIn({ health: 'needsReauth' })
  useCodingStore.getState().init(agentKey)
  useCodingStore.getState().setSessionReady(agentKey, true)
  await render()
  expect(create).toHaveBeenCalledOnce()
})

test('T-I-23.2.34 a chat already running there is shown at once, with no sign-in of its own and before any check', async () => {
  signIn({ connected: false })
  ;(window.electronAPI.agentGetState as ReturnType<typeof vi.fn>).mockResolvedValue({ sessionFile: '/srv/saved.jsonl' })
  await render()
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
  expect(window.electronAPI.agentGetState).toHaveBeenCalledWith(agentKey, 'ws')
  expect(create).toHaveBeenCalledOnce()
  expect(window.electronAPI.authVerify).not.toHaveBeenCalled()
})

test('T-I-23.2.34 a chat that isn\'t running still waits for a usable sign-in', async () => {
  signIn({ connected: false })
  await render()
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
  expect(window.electronAPI.agentGetState).toHaveBeenCalledWith(agentKey, 'ws')
  expect(create).not.toHaveBeenCalled()
})

// Always-On Server Fixes REQ-001 AC1 (Test Plan §4.1.1): the chat list reaches a screen before
// the server has registered the chat's session, so the first "is it running?" answers no.
describe('T-I-23.3.01 a held chat that starts on the server after its panel asked attaches when the server says it started', () => {
  let chatsChanged: Array<(rootPath: string) => void>
  const tellChatsChanged = (rootPath: string) => act(async () => {
    for (const listener of chatsChanged) listener(rootPath)
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
  beforeEach(() => {
    chatsChanged = []
    Object.assign(window.electronAPI, {
      onProjectChatsChanged: vi.fn((listener: (rootPath: string) => void) => {
        chatsChanged.push(listener)
        return () => { chatsChanged = chatsChanged.filter(each => each !== listener) }
      }),
    })
    // A chat just made at the server's window: nothing saved yet.
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'chat', title: 'Research', hostPanelId: 'panel', model, createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  })
  afterEach(() => { delete (window.electronAPI as Partial<typeof window.electronAPI>).onProjectChatsChanged })

  it('not running when first asked, running by the server\'s start event: the panel attaches, once', async () => {
    signIn({ connected: false })
    const getState = window.electronAPI.agentGetState as ReturnType<typeof vi.fn>
    await render()
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(getState).toHaveBeenCalledWith(agentKey, 'ws')
    expect(create).not.toHaveBeenCalled()
    // The server registers the session, then tells the folder's screens.
    getState.mockResolvedValue({ sessionFile: '/srv/new.jsonl' })
    await tellChatsChanged('/repo')
    expect(create).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ panelId: agentKey, workspaceId: 'ws' }))
    expect(useCodingStore.getState().panels[agentKey]?.sessionReady).toBe(true)
    // Attached: a later list change asks nothing more.
    const asked = getState.mock.calls.length
    await tellChatsChanged('/repo')
    expect(getState).toHaveBeenCalledTimes(asked)
    expect(create).toHaveBeenCalledOnce()
  })

  it('a list change of another folder, or one while the chat still isn\'t running, starts nothing', async () => {
    signIn({ connected: false })
    const getState = window.electronAPI.agentGetState as ReturnType<typeof vi.fn>
    await render()
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    await tellChatsChanged('/elsewhere')
    expect(getState).toHaveBeenCalledOnce()
    await tellChatsChanged('/repo')
    expect(getState).toHaveBeenCalledTimes(2)
    expect(create).not.toHaveBeenCalled()
    expect(useCodingStore.getState().panels[agentKey]?.sessionReady).toBeFalsy()
  })

  it('the start event lands while the first ask is still out: the panel still attaches', async () => {
    signIn({ connected: false })
    const getState = window.electronAPI.agentGetState as ReturnType<typeof vi.fn>
    let answerFirst!: (state: unknown) => void
    getState.mockReturnValueOnce(new Promise(resolve => { answerFirst = resolve }))
    getState.mockResolvedValue({ sessionFile: '/srv/new.jsonl' })
    await render()
    await tellChatsChanged('/repo')
    // The first ask, sent before the session was registered, answers "not running" last.
    await act(async () => { answerFirst(null); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(create).toHaveBeenCalledOnce()
    expect(useCodingStore.getState().panels[agentKey]?.sessionReady).toBe(true)
  })
})

describe(holdsForSignIn, () => {
  it('waits while statuses load, with no provider, and while the provider is unchecked or refused', () => {
    expect(holdsForSignIn(false, true, true, 'ok')).toBe(true)
    expect(holdsForSignIn(true, false, false, undefined)).toBe(true)
    expect(holdsForSignIn(true, true, true, undefined)).toBe(true)
    expect(holdsForSignIn(true, true, true, 'needsReauth')).toBe(true)
  })
  it('starts for a usable sign-in, a failed check, or a provider that is not connected', () => {
    expect(holdsForSignIn(true, true, true, 'ok')).toBe(false)
    expect(holdsForSignIn(true, true, true, 'error')).toBe(false)
    expect(holdsForSignIn(true, true, false, undefined)).toBe(false)
  })
})
