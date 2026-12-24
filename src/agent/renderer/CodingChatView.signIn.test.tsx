// A chat whose provider sign-in has expired still shows its whole conversation;
// only the composer warns, and only for the model that chat will use.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { AuthProviderStatus, ProviderVerification } from '../../shared/types'
import { CodingChatView } from './CodingChatView'
import { useCodingStore, type CodingMessage } from './codingStore'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock(import('../../renderer/lib/perf/perfClient'), async importOriginal => ({ ...await importOriginal<typeof import('../../renderer/lib/perf/perfClient')>(), useRenderCount: () => {} }))
vi.mock('./ChatMessageRow', async () => ({
  MessageRow: ({ msg }: { msg: CodingMessage }) => <p data-row>{'text' in msg ? msg.text : ''}</p>,
  ThreadPanelContext: (await import('react')).createContext(undefined),
}))

const agentKey = 'cate-direct:signin-chat'
const noop = () => {}
let host: HTMLDivElement
let root: Root
let health: Record<string, ProviderVerification['health']>
let statuses: AuthProviderStatus[]

function render(model: { provider: string; model: string } | null, attached?: 'document' | 'item') {
  useCodingStore.getState().init(agentKey)
  if (model) useCodingStore.getState().setModel(agentKey, model)
  act(() => root.render(<CodingChatView
    attached={attached}
    agentKey={agentKey} workspaceId="ws" rootPath="/repo"
    sessionReady={false} readyTick={0} onSessionFile={noop} commands={[]} onSlashOpen={noop}
    modelPickerOpen={false} onModelPickerOpenChange={noop}
    composerExtras={{ availableModels: [], refreshModels: noop, openProviderSettings: noop,
      worktrees: [], selectedWorktreeId: null, onPickWorktree: noop,
      onCreateWorktree: async () => null, onCheckoutPr: async () => null }}
  />))
}
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
const rows = () => [...host.querySelectorAll('[data-row]')].map(row => row.textContent)
const composer = () => host.querySelector('textarea')!
const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent === name)

beforeEach(() => {
  health = { anthropic: 'needsReauth', 'openai-codex': 'ok' }
  statuses = [{ id: 'anthropic', connected: true }, { id: 'openai-codex', connected: true }] as AuthProviderStatus[]
  Object.assign(window.electronAPI, {
    authStatus: vi.fn(async () => statuses),
    authVerify: vi.fn(async (id: string) => ({ id, health: health[id] ?? 'error' })),
  })
  useProviderReadinessStore.setState({ statuses, loaded: true, verifications: {}, authNonce: 0 })
  useCodingStore.setState({ panels: {} })
  useCodingStore.getState().init(agentKey)
  useCodingStore.getState().loadMessages(agentKey, [
    { type: 'user', id: 'u', text: 'Research how Jev is used' },
    { type: 'assistant', id: 'a', text: 'Here is what I found', streaming: false },
  ])
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

test('shows the conversation with a Reconnect banner and a disabled composer when its sign-in has expired', async () => {
  render({ provider: 'anthropic', model: 'claude-opus-5-5' })
  await settle()
  expect(rows()).toEqual(['Research how Jev is used', 'Here is what I found'])
  expect(host.textContent).toContain('Your anthropic sign-in has expired.')
  expect(button('Reconnect')).toBeDefined()
  expect(composer().disabled).toBe(true)
})

test('shows the conversation with a set-up banner when no provider is connected', async () => {
  statuses = []
  useProviderReadinessStore.setState({ statuses })
  render({ provider: 'anthropic', model: 'claude-opus-5-5' })
  await settle()
  expect(rows()).toEqual(['Research how Jev is used', 'Here is what I found'])
  expect(button('Set up in Connections')).toBeDefined()
  expect(composer().disabled).toBe(true)
})

test('warns nothing for a chat whose own provider is signed in, while another needs reconnecting', async () => {
  render({ provider: 'openai-codex', model: 'gpt-5.5' })
  await settle()
  expect(rows()).toEqual(['Research how Jev is used', 'Here is what I found'])
  expect(button('Reconnect')).toBeUndefined()
  expect(composer().disabled).toBe(false)
})

test.each([
  ['document', 'Ask about this document…'],
  ['item', 'Ask about this item…'],
] as const)('shows subject-specific composer copy for an attached %s', async (attached, placeholder) => {
  useCodingStore.getState().loadMessages(agentKey, [])
  render({ provider: 'openai-codex', model: 'gpt-5.5' }, attached)
  await settle()
  expect(composer().placeholder).toBe(placeholder)
})

test('clears the banner and enables the composer once the sign-in is renewed', async () => {
  render({ provider: 'anthropic', model: 'claude-opus-5-5' })
  await settle()
  expect(button('Reconnect')).toBeDefined()
  health.anthropic = 'ok'
  await act(async () => useProviderReadinessStore.setState(state => ({ verifications: {}, authNonce: state.authNonce + 1 })))
  await settle()
  expect(button('Reconnect')).toBeUndefined()
  expect(composer().disabled).toBe(false)
  expect(rows()).toEqual(['Research how Jev is used', 'Here is what I found'])
})
