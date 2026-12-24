// A running chat can pick a model whose provider is signed out: the pick stays,
// the composer explains the sign-in, and Pi switches once it is renewed.
// Test Plan: always-on-server-fixes §4.2.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
const readiness = vi.hoisted(() => ({ value: { kind: 'needsReauth', message: 'Your anthropic sign-in has expired.' } as { kind: string; message: string } }))
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => readiness.value, useProvidersLoaded: () => true }))
import { useCodingChat, withSignedOutModels } from './useCodingChat'
import { handleCodingEvent, useCodingStore } from './codingStore'
import { useControlStore } from '../../renderer/lib/workspace/workspaceControl'
import type { ChatComposerProps } from '../../renderer/chat/ChatComposer'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const live = [{ provider: 'openai-codex', id: 'gpt-5.5', label: 'GPT-5.5' }]
const everyModel = [
  { provider: 'openai-codex', model: 'gpt-5.5', label: 'GPT-5.5' },
  { provider: 'anthropic', model: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
]
const claude = { provider: 'anthropic', model: 'claude-opus-5-5' }
let host: HTMLDivElement, root: Root, props: ChatComposerProps, shown: { kind: string; message?: string }
let setModel: ReturnType<typeof vi.fn>
const extras = { availableModels: everyModel, refreshModels: vi.fn(), openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: vi.fn(), onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }
const commands: never[] = []
const onSessionFile = vi.fn(), onSlashOpen = vi.fn(), onModelPickerOpenChange = vi.fn()
function Chat() {
  const { composerProps, readiness: banner } = useCodingChat({ agentKey: 'chat', workspaceId: 'ws', rootPath: '/repo', sessionReady: true, readyTick: 0,
    onSessionFile, commands, onSlashOpen, modelPickerOpen: false, onModelPickerOpenChange, composerExtras: extras })
  props = composerProps; shown = banner
  return null
}
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

beforeEach(() => {
  readiness.value = { kind: 'needsReauth', message: 'Your anthropic sign-in has expired.' }
  setModel = vi.fn().mockResolvedValue(undefined)
  window.electronAPI = { agentListModels: vi.fn().mockResolvedValue(live), agentSetModel: setModel, agentSetThinkingLevel: vi.fn(), agentGetState: vi.fn().mockResolvedValue(null), agentGetSessionStats: vi.fn().mockResolvedValue(null), agentGetForkMessages: vi.fn().mockResolvedValue([]) } as unknown as Window['electronAPI']
  useCodingStore.setState({ panels: {} }); useCodingStore.getState().init('chat')
  useControlStore.setState({ views: {}, nudge: null })
  useCodingStore.getState().setSessionReady('chat', true)
  useCodingStore.getState().setModel('chat', { provider: 'openai-codex', model: 'gpt-5.5' })
  host = document.createElement('div'); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()) })

test('lists a signed-out provider\'s models while Pi runs', async () => {
  await act(async () => root.render(<Chat />)); await settle()
  expect(props.models?.map(model => model.model)).toEqual(['gpt-5.5', 'claude-opus-5-5'])
})

test('keeps a pick whose sign-in has expired and explains it in the composer', async () => {
  await act(async () => root.render(<Chat />)); await settle()
  await act(async () => { await props.onPickModel!(claude) })
  await settle()
  // Asking Pi now would fail and clear the pick; it switches after reconnecting.
  expect(setModel).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels.chat.model).toEqual(claude)
  expect(props.selectedModel).toEqual(claude)
  expect(props.disabled).toBe(true)
  expect(shown).toMatchObject({ kind: 'needsReauth', message: expect.stringContaining('sign-in has expired') })
  expect(useCodingStore.getState().panels.chat.modelUnavailable).toBe(false)
})

test('switches Pi to the picked model once the sign-in is renewed, holding the composer until then', async () => {
  await act(async () => root.render(<Chat />)); await settle()
  await act(async () => { await props.onPickModel!(claude) })
  await settle()
  let finish!: () => void
  setModel.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  readiness.value = { kind: 'ok', message: '' }
  await act(async () => root.render(<Chat />)); await settle()
  expect(setModel).toHaveBeenCalledExactlyOnceWith('chat', claude)
  expect(props.disabled).toBe(true)
  ;(window.electronAPI.agentListModels as ReturnType<typeof vi.fn>).mockResolvedValue([...live, { provider: 'anthropic', id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }])
  await act(async () => { finish() }); await settle()
  expect(props.disabled).toBe(false)
  expect(props.selectedModel).toEqual(claude)
})

test('reports a model Pi still refuses after the sign-in is renewed, keeps it chosen, and asks for another (Always-On Server Fixes REQ-006 AC5)', async () => {
  await act(async () => root.render(<Chat />)); await settle()
  setModel.mockRejectedValue(new Error('Model anthropic/claude-opus-5-5 is no longer available. Choose another model.'))
  await act(async () => { await props.onPickModel!(claude) })
  readiness.value = { kind: 'ok', message: '' }
  await act(async () => root.render(<Chat />)); await settle()
  const panel = useCodingStore.getState().panels.chat
  expect(panel.model).toEqual(claude)
  expect(panel.modelUnavailable).toBe(true)
  expect(panel.messages.filter(message => message.type === 'system')).toHaveLength(1)
  // Held, saying the model is gone; the switch is not retried on later renders or sign-in changes.
  expect(props.disabled).toBe(true)
  expect(shown).toMatchObject({ kind: 'modelGone', message: expect.stringContaining('no longer available') })
  await act(async () => root.render(<Chat />)); await settle()
  expect(setModel).toHaveBeenCalledOnce()
})

test('T-I-23.3.05 local: the chosen model\'s key is gone. The model stays chosen, nothing is picked or sent, the provider stays listed with no mark; another pick is used', async () => {
  readiness.value = { kind: 'noProvider', message: 'Connect an AI model to start chatting.' }
  useCodingStore.getState().setModel('chat', claude)
  const prompt = vi.fn()
  Object.assign(window.electronAPI, { agentPrompt: prompt })
  await act(async () => root.render(<Chat />)); await settle()
  // The agent refused the model at start (its key is missing): the error keeps the model.
  act(() => { handleCodingEvent('chat', { type: 'error', message: 'Model anthropic/claude-opus-5-5 is no longer available. Choose another model.', modelUnavailable: true, code: 'modelGone' }) })
  await act(async () => root.render(<Chat />)); await settle()
  expect(props.selectedModel).toEqual(claude)
  expect(useCodingStore.getState().panels.chat.model).toEqual(claude)
  expect(setModel).not.toHaveBeenCalled()
  // The composer is held: nothing can be sent while the key is missing.
  expect(props.disabled).toBe(true)
  expect(prompt).not.toHaveBeenCalled()
  // The provider stays listed and pickable, with today's label only (OQ-3: no "needs a key" mark).
  expect(props.models?.find(model => model.provider === 'anthropic')).toMatchObject({ model: 'claude-opus-5-5', label: 'Claude Opus 5.5' })
  // Picking another model myself uses it.
  readiness.value = { kind: 'ok', message: '' }
  await act(async () => { await props.onPickModel!({ provider: 'openai-codex', model: 'gpt-5.5', label: 'GPT-5.5' } as never) }); await settle()
  expect(useCodingStore.getState().panels.chat.model).toMatchObject({ provider: 'openai-codex', model: 'gpt-5.5' })
  expect(useCodingStore.getState().panels.chat.modelUnavailable).toBe(false)
  expect(setModel).toHaveBeenLastCalledWith('chat', expect.objectContaining({ provider: 'openai-codex', model: 'gpt-5.5' }))
})

// Always-On Server Fixes REQ-005 AC2 (Test Plan §4.2.1, T-I-23.3.05): a switch refused for a key
// missing at the time is asked again once the key is there; the server's half is in chatsServed.test.ts.
describe('T-I-23.3.05 a model refused for its missing key recovers once the key is added', () => {
  const keyRefusal = { type: 'error', message: "The selected model couldn't authenticate. Check its provider connection.", code: 'authFailed', modelUnavailable: true }
  const withClaude = [...live, { provider: 'anthropic', id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]
  async function refusedForKey() {
    readiness.value = { kind: 'noProvider', message: 'Add a key' }
    useCodingStore.getState().setModel('chat', claude)
    useCodingStore.getState().setDraft('chat', 'my unsent words')
    await act(async () => root.render(<Chat />)); await settle()
    act(() => { handleCodingEvent('chat', keyRefusal) })
    await act(async () => root.render(<Chat />)); await settle()
    expect(props.disabled).toBe(true)
    expect(setModel).not.toHaveBeenCalled()
  }

  it('the key is added: the switch is asked once more, the composer frees on the chosen model, and nothing says the model is gone', async () => {
    await refusedForKey()
    ;(window.electronAPI.agentListModels as ReturnType<typeof vi.fn>).mockResolvedValue(withClaude)
    readiness.value = { kind: 'ok', message: '' }
    await act(async () => root.render(<Chat />)); await settle()
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat', claude)
    expect(props.disabled).toBe(false)
    expect(props.selectedModel).toEqual(claude)
    expect(shown.kind).toBe('ok')
    expect(useCodingStore.getState().panels.chat.modelUnavailable).toBe(false)
    expect(useCodingStore.getState().panels.chat.draft).toBe('my unsent words')
  })

  it('the agent already lists the model when the key comes back: the switch is still asked, and the composer waits for it', async () => {
    ;(window.electronAPI.agentListModels as ReturnType<typeof vi.fn>).mockResolvedValue(withClaude)
    await refusedForKey()
    let finish!: () => void
    setModel.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    readiness.value = { kind: 'ok', message: '' }
    await act(async () => root.render(<Chat />)); await settle()
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat', claude)
    expect(props.disabled).toBe(true)
    await act(async () => { finish() }); await settle()
    expect(props.disabled).toBe(false)
  })

  it('refused again after the key is added, the switch is not asked a third time, and the banner names the key, not a gone model', async () => {
    await refusedForKey()
    setModel.mockRejectedValue(Object.assign(new Error("The selected model couldn't authenticate. Check its provider connection."), { code: 'authFailed' }))
    readiness.value = { kind: 'ok', message: '' }
    await act(async () => root.render(<Chat />)); await settle()
    await act(async () => root.render(<Chat />)); await settle()
    expect(setModel).toHaveBeenCalledOnce()
    expect(props.disabled).toBe(true)
    expect(useCodingStore.getState().panels.chat.model).toEqual(claude)
    expect(shown.message).not.toMatch(/no longer available/)
  })

  it('the key is added while this screen watches: nothing is asked until it takes control, then the switch is asked once', async () => {
    useControlStore.getState().set('/repo', { inControl: false, holderName: 'Server Copy', lost: false })
    await refusedForKey()
    ;(window.electronAPI.agentListModels as ReturnType<typeof vi.fn>).mockResolvedValue(withClaude)
    readiness.value = { kind: 'ok', message: '' }
    await act(async () => root.render(<Chat />)); await settle()
    expect(setModel).not.toHaveBeenCalled()
    expect(props.disabled).toBe(true)
    act(() => { useControlStore.getState().set('/repo', { inControl: true, holderName: null, lost: false }) })
    await act(async () => root.render(<Chat />)); await settle()
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat', claude)
    expect(props.disabled).toBe(false)
    expect(useCodingStore.getState().panels.chat.draft).toBe('my unsent words')
  })
})

describe(withSignedOutModels, () => {
  it('adds only providers Pi left out, after its own models', () => {
    const pi = [{ provider: 'openai-codex', model: 'gpt-5.5', label: 'GPT-5.5' }]
    const all = [{ provider: 'openai-codex', model: 'gpt-old', label: 'Old' }, ...everyModel.slice(1)]
    expect(withSignedOutModels(pi, all).map(model => model.model)).toEqual(['gpt-5.5', 'claude-opus-5-5'])
    expect(withSignedOutModels([], all)).toEqual(all)
  })
})
