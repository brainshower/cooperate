// Test Plan: phase-3b-pi-runtime §4.2
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
import { ChatComposer } from '../../renderer/chat/ChatComposer'
import { useCodingChat } from './useCodingChat'
import { handleCodingEvent, useCodingStore } from './codingStore'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
const stop = vi.fn()
let submit: () => void
function Chat() {
  const { composerProps } = useCodingChat({ agentKey: 'chat', workspaceId: 'ws', rootPath: '/repo', sessionReady: false, readyTick: 0,
    onSessionFile: vi.fn(), commands: [], onSlashOpen: vi.fn(), modelPickerOpen: false, onModelPickerOpenChange: vi.fn(),
    composerExtras: { availableModels: [], refreshModels: vi.fn(), openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: vi.fn(), onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() } })
  submit = composerProps.onSubmit
  return <ChatComposer {...composerProps} canSteer={false} />
}
beforeEach(() => {
  window.electronAPI = { agentStop: stop } as unknown as Window['electronAPI']
  stop.mockReset().mockResolvedValue({ steering: [], followUp: [] })
  useCodingStore.setState({ panels: {} })
  handleCodingEvent('chat', { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test.each([
  ['T-U-3b.2.34', 'A', ['s1'], ['f1', 'f2'], 'A\n\ns1\n\nf1\n\nf2'],
  ['T-U-3b.2.35', '', ['s1'], ['f1'], 's1\n\nf1'],
  ['T-U-3b.2.35', 'A', [], [], 'A'],
])('%s restores returned queue after the current draft', async (_id, draft, steering, followUp, expected) => {
  useCodingStore.getState().setDraft('chat', draft as string)
  stop.mockResolvedValue({ steering, followUp })
  act(() => root.render(<Chat />))
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
  expect(stop).toHaveBeenCalledWith('chat')
  expect(useCodingStore.getState().panels.chat.draft).toBe(expected)
  expect(host.querySelector('textarea')!.value).toBe(expected)
})
test.each(['aborted', 'settled', 'failed'])('T-U-3b.2.38 shows stopping until %s lifecycle arrives', async state => {
  act(() => root.render(<Chat />))
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
  const stopping = host.querySelector<HTMLButtonElement>('[aria-label="Stopping…"]')
  expect(stopping).not.toBeNull(); expect(stopping!.disabled).toBe(true)
  expect(useCodingStore.getState().panels.chat.stopping).toBe(true)
  act(() => handleCodingEvent('chat', { type: 'cate_agent_state', state, openDialogs: 0 }))
  expect(host.querySelector('[aria-label="Stopping…"]')).toBeNull()
  expect(useCodingStore.getState().panels.chat.stopping).toBe(false)
})

test('T-U-3b.2.38 keeps restored text unsent by Enter or a stale callback until settled', async () => {
  const prompt = vi.fn().mockResolvedValue(undefined)
  const steer = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { agentPrompt: prompt, agentSteer: steer })
  useCodingStore.getState().setModel('chat', { provider: 'faux', model: 'faux-1' })
  stop.mockResolvedValue({ steering: ['restored text'], followUp: [] })
  act(() => root.render(<Chat />))
  const staleSubmit = submit
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
  const textarea = host.querySelector('textarea')!
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(textarea.value).toBe('restored text')
  expect(prompt).not.toHaveBeenCalled(); expect(steer).not.toHaveBeenCalled()
  await act(async () => staleSubmit())
  expect(useCodingStore.getState().panels.chat.draft).toBe('restored text')
  expect(prompt).not.toHaveBeenCalled(); expect(steer).not.toHaveBeenCalled()
  act(() => handleCodingEvent('chat', { type: 'cate_agent_state', state: 'settled', openDialogs: 0 }))
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(prompt).toHaveBeenCalledWith('chat', 'restored text', undefined)
  expect(steer).not.toHaveBeenCalled()
  expect(textarea.value).toBe('')
})
