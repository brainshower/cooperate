// Test Plan: phase-3b-pi-runtime §4.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatComposerProps } from '../../renderer/chat/ChatComposer'

// Keep both owning components and their callbacks real. The shared composer
// leaf exposes its picker callback without mounting unrelated editor menus.
vi.mock(import('../../renderer/chat/ChatComposer'), () => ({
  ChatComposer: ({ thinkingLevel, onPickThinkingLevel }: ChatComposerProps) => (
    <button onClick={() => onPickThinkingLevel?.('high')}>
      Thinking: {thinkingLevel ?? 'default'}
    </button>
  ),
}))
vi.mock(import('../../renderer/chat/useComposerModels'), () => ({
  useComposerModels: () => ({ models: [], refreshModels: vi.fn() }),
}))
vi.mock('../../renderer/chat/useComposerWorktrees', () => ({
  useComposerWorktrees: () => ({
    worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn(),
  }),
}))
vi.mock('../../renderer/stores/providerReadinessStore', () => ({
  useCodingReadiness: () => ({ kind: 'ok' }),
  useProvidersLoaded: () => true,
}))
vi.mock(import('./AgentPanelChrome'), () => ({
  imageMimeForPath: vi.fn(), readFileAsImage: vi.fn(), readPathAsImage: vi.fn(),
}))
vi.mock('./OrchestrationPreflight', () => ({
  OrchestrationPreflight: () => null,
  useOrchestrationPreflight: () => ({ status: null }),
}))

import { ChatComposer } from '../../renderer/chat/ChatComposer'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { CateAgentComposer } from './AgentComposer'
import { useCodingStore } from './codingStore'
import { useCodingChat } from './useCodingChat'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function ExistingChatComposer() {
  const { composerProps } = useCodingChat({
    agentKey: 'active-chat',
    workspaceId: 'workspace',
    rootPath: '/repo',
    sessionReady: false,
    readyTick: 0,
    onSessionFile: vi.fn(),
    commands: [],
    onSlashOpen: vi.fn(),
    modelPickerOpen: false,
    onModelPickerOpenChange: vi.fn(),
    composerExtras: {
      availableModels: [],
      refreshModels: vi.fn(),
      openProviderSettings: vi.fn(),
      worktrees: [],
      selectedWorktreeId: null,
      onPickWorktree: vi.fn(),
      onCreateWorktree: vi.fn(),
      onCheckoutPr: vi.fn(),
    },
  })
  return <ChatComposer {...composerProps} />
}

describe('T-U-3b.1.32 thinking picker persistence', () => {
  let host: HTMLDivElement
  let root: Root
  let originalAPI: Window['electronAPI']
  const settingsSet = vi.fn(async () => {})
  const agentSetThinkingLevel = vi.fn(async () => {})

  beforeEach(() => {
    vi.clearAllMocks()
    originalAPI = window.electronAPI
    window.electronAPI = { settingsSet, agentSetThinkingLevel } as unknown as Window['electronAPI']
    useSettingsStore.setState({ agentDefaultModel: null, agentDefaultThinkingLevel: null })
    useCodingStore.setState({ panels: {} })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    window.electronAPI = originalAPI
  })

  it('remembers a new-chat picker selection through settings IPC and the next composer mount', () => {
    act(() => root.render(<CateAgentComposer wsId="workspace" rootPath="/repo" />))
    expect(host.textContent).toBe('Thinking: default')

    act(() => host.querySelector('button')!.click())

    expect(useSettingsStore.getState().agentDefaultThinkingLevel).toBe('high')
    expect(settingsSet).toHaveBeenCalledWith('agentDefaultThinkingLevel', 'high')
    expect(agentSetThinkingLevel).not.toHaveBeenCalled()
    act(() => root.render(<CateAgentComposer key="next" wsId="workspace" rootPath="/repo" />))
    expect(host.textContent).toBe('Thinking: high')
  })

  it('applies an existing-chat picker selection to that chat and persists it for the next new chat', async () => {
    const store = useCodingStore.getState()
    store.init('active-chat')
    store.init('other-chat')
    store.setThinkingLevel('active-chat', 'medium')
    store.setThinkingLevel('other-chat', 'low')
    act(() => root.render(<ExistingChatComposer />))
    expect(host.textContent).toBe('Thinking: medium')

    await act(async () => host.querySelector('button')!.click())

    expect(agentSetThinkingLevel).toHaveBeenCalledWith('active-chat', 'high')
    expect(useCodingStore.getState().panels['active-chat'].thinkingLevel).toBe('high')
    expect(useCodingStore.getState().panels['other-chat'].thinkingLevel).toBe('low')
    expect(settingsSet).toHaveBeenCalledWith('agentDefaultThinkingLevel', 'high')
    expect(useSettingsStore.getState().agentDefaultThinkingLevel).toBe('high')
    act(() => root.render(<CateAgentComposer wsId="workspace" rootPath="/repo" />))
    expect(host.textContent).toBe('Thinking: high')
  })
})
