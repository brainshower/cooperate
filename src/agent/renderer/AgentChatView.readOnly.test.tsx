import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, vi, test } from 'vitest'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useCodingStore } from './codingStore'
import { CateAgentChatView } from './AgentChatView'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
vi.mock('../../renderer/chat/useComposerModels', () => ({ useComposerModels: () => ({ models: [], refreshModels: vi.fn() }) }))
vi.mock('../../renderer/chat/useComposerWorktrees', () => ({ useComposerWorktrees: () => ({ worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }) }))
vi.mock('./CodingChatView', () => ({ CodingChatView: ({ agentKey, readOnlySlot }: { agentKey: string; readOnlySlot?: React.ReactNode }) => {
  const messages = useCodingStore(state => state.panels[agentKey]?.messages) ?? []
  return <div>{messages.map(message => <p key={message.id}>{'text' in message ? message.text : ''}</p>)}{readOnlySlot ?? <textarea />}</div>
} }))
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
// A signed-in provider, so a chat that is not read-only starts Pi.
beforeEach(() => {
  const statuses = [{ id: 'anthropic', connected: true }]
  Object.assign(window.electronAPI, { authStatus: vi.fn(async () => statuses), authVerify: vi.fn(async (id: string) => ({ id, health: 'ok' })) })
  useProviderReadinessStore.setState({ statuses: statuses as never, loaded: true, verifications: { anthropic: { id: 'anthropic', health: 'ok' } }, authNonce: 0 })
})
test('hydrates a saved ordinary transcript in read-only mode without creating a Pi session', async () => {
  const create = vi.fn(async () => ({ ok: true }))
  const load = vi.fn(async () => [{ id: 'saved', type: 'assistant', text: 'Saved investigation findings', timestamp: 1 }])
  Object.assign(window.electronAPI, { agentCreate: create, agentLoadSessionMessages: load, agentGetCommands: vi.fn(async () => []) })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'saved-chat', title: 'Subject', hostPanelId: 'panel', sessionFile: '/repo/saved.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId="saved-chat" hostPanelId="panel" readOnlySlot={<button>Continue this agent</button>} />))
    expect(host.textContent).toContain('Saved investigation findings')
    expect(host.querySelector('textarea')).toBeNull()
    expect(load).toHaveBeenCalledWith('/repo/saved.jsonl', 'ws', true)
    expect(create).not.toHaveBeenCalled()
  } finally { act(() => root.unmount()) }
})

test('shows a failed saved transcript load and permits another read-only hydration without starting Pi', async () => {
  const create = vi.fn(async () => ({ ok: true }))
  const load = vi.fn().mockRejectedValue(new Error('Saved file unavailable'))
  Object.assign(window.electronAPI, { agentCreate: create, agentLoadSessionMessages: load, agentGetCommands: vi.fn(async () => []) })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'failed-chat', title: 'Subject', hostPanelId: 'panel', sessionFile: '/repo/missing.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  const host = document.createElement('div'); const root = createRoot(host)
  const { hydrateDirectChatTranscript } = await import('./directChatSession')
  const chat = useChatsStore.getState().getChat('/repo', 'failed-chat')!
  try {
    await act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId="failed-chat" hostPanelId="panel" readOnlySlot={<button>Continue this agent</button>} />))
    expect(host.textContent).toContain('Could not load this saved conversation.')
    await act(async () => hydrateDirectChatTranscript(chat, 'ws'))
    expect([...host.querySelectorAll('p')].filter(row => row.textContent?.includes('Could not load this saved conversation.'))).toHaveLength(1)
    load.mockResolvedValueOnce([{ id: 'saved', type: 'assistant', text: 'Recovered findings', timestamp: 1 }])
    const retry = [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry')!
    expect(retry).toBeDefined()
    await act(async () => retry.click())
    expect(host.textContent).toContain('Recovered findings')
    expect(host.textContent).not.toContain('Could not load this saved conversation.')
    expect(host.querySelector('textarea')).toBeNull()
    expect(create).not.toHaveBeenCalled()
  } finally { act(() => root.unmount()) }
})

test('offers a disabled Retry while restarting the same saved chat, retaining its history', async () => {
  let complete!: (result: { ok: true }) => void
  const create = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Startup preparation failed' })
    .mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
  const load = vi.fn(async () => [{ id: 'saved', type: 'assistant', text: 'Saved investigation findings', timestamp: 1 }])
  Object.assign(window.electronAPI, { agentCreate: create, agentLoadSessionMessages: load, agentGetCommands: vi.fn(async () => []) })
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'retry-chat', title: 'Subject', sessionFile: '/repo/saved.jsonl', createdAt: 1, updatedAt: 1 }] }, loadedRoots: { '/repo': true } })
  useCodingStore.setState({ panels: {} })
  const host = document.createElement('div'); const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId="retry-chat" />))
    expect(host.textContent).toContain('Saved investigation findings')
    expect(host.textContent).not.toContain('Start a new chat')
    const retry = [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry')!
    expect(retry).toBeDefined()
    await act(async () => { retry.click() })
    expect(retry.disabled).toBe(true)
    expect(host.textContent).toContain('Saved investigation findings')
    await act(async () => complete({ ok: true }))
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(host.textContent).toContain('Saved investigation findings')
    expect(host.textContent).not.toContain('The agent could not start')
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ panelId: 'cate-direct:retry-chat', sessionFile: '/repo/saved.jsonl', workspaceId: 'ws' }))
    expect(load).toHaveBeenCalledOnce()
  } finally { act(() => root.unmount()) }
})
