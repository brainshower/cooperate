// Test Plan: phase-3b-pi-runtime §4.3
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
import { ThinkingLevelPicker } from './AgentPanelChrome'
import { useCodingChat } from './useCodingChat'
import { handleCodingEvent, useCodingStore } from './codingStore'
import { CODING_THINKING_LEVELS } from '../../shared/codingThinkingLevels'
import type { CodingThinkingLevel } from '../../shared/types'
import type { ChatComposerProps } from '../../renderer/chat/ChatComposer'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
let props: ChatComposerProps
const refreshModels = vi.fn()
const onSessionFile = vi.fn()
const extras = { availableModels: [{ provider: 'static', model: 'one', label: 'Static' }], refreshModels, openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: vi.fn(), onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }
function Chat({ ready = false }: { ready?: boolean }) {
  const { composerProps } = useCodingChat({ agentKey: 'chat', workspaceId: 'ws', rootPath: '/repo', sessionReady: ready, readyTick: 0,
    onSessionFile, commands: [], onSlashOpen: vi.fn(), modelPickerOpen: false, onModelPickerOpenChange: vi.fn(), composerExtras: extras })
  props = composerProps
  return <ThinkingLevelPicker level={composerProps.thinkingLevel ?? null} levels={composerProps.availableThinkingLevels} onChange={composerProps.onPickThinkingLevel!} />
}
beforeEach(() => {
  window.electronAPI = { agentListModels: vi.fn().mockResolvedValue([{ provider: 'extension', id: 'live', label: 'Live' }]), agentSetThinkingLevel: vi.fn().mockResolvedValue(undefined), agentSetModel: vi.fn().mockResolvedValue(undefined), agentGetState: vi.fn().mockResolvedValue(null), agentGetSessionStats: vi.fn().mockResolvedValue(null), agentGetForkMessages: vi.fn().mockResolvedValue([]) } as unknown as Window['electronAPI']
  useCodingStore.setState({ panels: {} }); useCodingStore.getState().init('chat')
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
function open() { act(() => host.querySelector<HTMLButtonElement>('[aria-label^="Reasoning effort:"]')!.click()) }
function options() { return [...document.querySelectorAll('button')].map(b => b.textContent).filter(text => CODING_THINKING_LEVELS.includes(text as CodingThinkingLevel)) }
test('T-U-3b.3.06 renders max after xhigh with distinct text and selectable value', () => {
  const pick = vi.fn()
  act(() => root.render(<ThinkingLevelPicker level="xhigh" onChange={pick} />)); open()
  expect(options().slice(-2)).toEqual(['xhigh', 'max'])
  act(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'max')!.click())
  expect(pick).toHaveBeenCalledWith('max')
})
test('T-U-3b.3.07 offers exactly the live levels through the chat store', async () => {
  useCodingStore.getState().setSessionReady('chat', true)
  handleCodingEvent('chat', { type: 'cate_thinking_levels', levels: ['off', 'low', 'high'] })
  await act(async () => root.render(<Chat ready />)); open()
  expect(options()).toEqual(['off', 'low', 'high'])
  expect(window.electronAPI.agentListModels).toHaveBeenCalledWith('chat')
  // Pi's live models, plus those of a provider Pi left out (signed out).
  expect(props.models).toEqual([{ provider: 'extension', model: 'live', label: 'Live · API key', method:undefined }, ...extras.availableModels])
})
test('T-U-3b.3.10 offers the full union without a live session', async () => {
  handleCodingEvent('chat', { type: 'cate_thinking_levels', levels: ['off'] })
  await act(async () => root.render(<Chat />)); open()
  expect(options()).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  expect(props.models).toEqual(extras.availableModels)
})
test('T-U-3b.3.11 mirrors max and then the Pi clamp into the picker selection', async () => {
  handleCodingEvent('chat', { type: 'thinking_level_changed', level: 'max' })
  await act(async () => root.render(<Chat />))
  expect(host.querySelector('[aria-label="Reasoning effort: max"]')).not.toBeNull()
  act(() => handleCodingEvent('chat', { type: 'thinking_level_changed', level: 'off' }))
  expect(host.querySelector('[aria-label="Reasoning effort: off"]')).not.toBeNull()
  expect(useCodingStore.getState().panels.chat.thinkingLevel).toBe('off')
})
// Always-On Server Fixes REQ-006 AC5 changed this: the unavailable model stays chosen (it was cleared).
test('T-U-3b.3.04 keeps an unavailable explicit model chosen and prevents automatic fallback', async () => {
  useCodingStore.getState().setModel('chat', { provider: 'faux', model: 'gone' })
  await act(async () => root.render(<Chat />))
  const message = 'Model faux/gone is no longer available. Choose another model.'
  act(() => handleCodingEvent('chat', { type: 'error', message, modelUnavailable: true }))
  expect(useCodingStore.getState().panels.chat.model).toEqual({ provider: 'faux', model: 'gone' })
  expect(useCodingStore.getState().panels.chat.modelUnavailable).toBe(true)
  expect(useCodingStore.getState().panels.chat.lifecycle.errorMessage).toBe(message)
  expect(props.selectedModel).toEqual({ provider: 'faux', model: 'gone' })
})

test('T-U-3b.3.10 restores all levels and static models after the process exits', async () => {
  useCodingStore.getState().setSessionReady('chat', true)
  handleCodingEvent('chat', { type: 'cate_thinking_levels', levels: ['off'] })
  await act(async () => root.render(<Chat ready />))
  await act(async () => handleCodingEvent('chat', { type: 'cate_session_ended' }))
  open()
  expect(options()).toEqual(CODING_THINKING_LEVELS)
  expect(props.models).toEqual(extras.availableModels)
})
