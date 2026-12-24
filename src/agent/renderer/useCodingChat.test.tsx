import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
import type { CodingImageAttachment } from '../../shared/types'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { ChatComposer } from '../../renderer/chat/ChatComposer'
import { useCodingChat } from './useCodingChat'
import { handleCodingEvent, useCodingStore } from './codingStore'
import { buildContextHtml, buildContextToken, encodePromptedText, parsePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { useReplyCardsStore } from './replyCardsStore'
import { resetWorkspaceControlForTests, useControlStore } from '../../renderer/lib/workspace/workspaceControl'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
let hostPanelId: string | undefined
let agentKey = 'chat'
let models: Array<{ provider: string; model: string; label: string }> = []
let sessionReady = false
let historyAnchors: Record<string, string> | undefined
const stop = vi.fn()
const onSessionFile = vi.fn()
const pickWorktree = vi.fn()
let submit: () => void
let respond: (response: { id: string; resolution?: 'decline' }) => void
let onChange: (value: string) => void
let onAddImage: (image: CodingImageAttachment) => void
let controls: ReturnType<typeof useCodingChat>
let onPaste: (event: React.ClipboardEvent) => void | Promise<void>
function Chat() {
  controls = useCodingChat({ agentKey, workspaceId: 'ws', rootPath: '/repo', hostPanelId, sessionReady, readyTick: 0,
    onSessionFile, commands: [], onSlashOpen: vi.fn(), modelPickerOpen: false, onModelPickerOpenChange: vi.fn(),
    composerExtras: { availableModels: models as never, refreshModels: vi.fn(), openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: pickWorktree, onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() } })
  const { composerProps, composerPlaceholder, onUiResponse, historyAnchors: nextHistoryAnchors } = controls
  historyAnchors = nextHistoryAnchors
  submit = composerProps.onSubmit
  respond = onUiResponse
  onChange = composerProps.onChange
  onAddImage = composerProps.onAddImage!
  onPaste = composerProps.onPaste!
  return <ChatComposer {...composerProps} placeholder={composerPlaceholder} />
}
beforeEach(() => {
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  hostPanelId = undefined
  agentKey = 'chat'
  models = []
  sessionReady = false
  resetWorkspaceControlForTests()
  useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
  window.electronAPI = { agentStop: stop } as unknown as Window['electronAPI']
  pickWorktree.mockReset()
  stop.mockReset().mockResolvedValue({ steering: [], followUp: [] })
  useCodingStore.setState({ panels: {} })
  handleCodingEvent('chat', { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

test.each([
  { state: 'working', context: 'none' },
  { state: 'settled', context: 'none' },
  { state: 'working', context: 'reply' },
  { state: 'working', context: 'main' },
] as const)('T-I-093 / T-U-4.1.21 $state composer replies to the waiting question without prompt, steer or follow-up (context=$context)', async ({ state, context }) => {
  const replyContext = context === 'reply'
  const mainContext = context === 'main'
  const prompt = vi.fn(), steer = vi.fn(), followUp = vi.fn(), interruptRespond = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { agentPrompt: prompt, agentSteer: steer, agentFollowUp: followUp, interruptRespond })
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft('chat', 'my existing draft')
  const cards = useReplyCardsStore.getState()
  if (replyContext) {
    const cardId = cards.add('chat', { quote: 'The passage', sourceMessageId: 'm1' })
    cards.attachContext('chat', cardId, [capture])
  }
  act(() => handleCodingEvent('chat', { type: 'cate_agent_state', state, openDialogs: 0 }))
  useInterruptStore.setState({ pending: [{ id: 'q', workspaceId: 'ws', actor: { id: 'cate-agent:ws:chat', displayName: 'Joe', kind: 'agent', color: '#123' }, source: 'ask_user', reason: 'disambiguate-input', state: 'pending', createdAt: 1, blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true }, dialogId: 'question', payload: { questions: [{ text: 'Which source?' }] } }] })
  act(() => root.render(<Chat />))
  act(() => handleCodingEvent('chat', { type: 'extension_ui_request', id: 'question', method: 'input', title: 'cate-ask-user:{"questions":[{"question":"Which source?"}]}' }))
  if (mainContext) await act(async () => { await onPaste(referencePaste()) })
  const textarea = host.querySelectorAll('textarea')[replyContext ? 1 : 0]
  expect(textarea.disabled).toBe(false)
  expect(textarea.placeholder).toBe(replyContext ? 'Anything else?' : 'Or reply here instead of answering the questions…')
  await act(async () => { await submit() })
  const expectedText = replyContext
    ? `> The passage\n\n${token}\n\n---\n\n## General comments\n\nmy existing draft`
    : mainContext ? `my existing draft ${token}` : 'my existing draft'
  expect(interruptRespond).toHaveBeenCalledExactlyOnceWith({ id: 'q', resolution: 'reply', answer: { text: expect.any(String) } })
  const sent = interruptRespond.mock.calls[0][0].answer.text
  const { typed, blocks } = parsePromptedText(sent)
  expect(typed).toBe(expectedText)
  expect(blocks.map((block) => block.envelope)).toStrictEqual(replyContext || mainContext ? [capture] : [])
  expect(chips()).toHaveLength(0)
  expect(cards.cards('chat')).toStrictEqual([])
  expect(prompt).not.toHaveBeenCalled(); expect(steer).not.toHaveBeenCalled(); expect(followUp).not.toHaveBeenCalled(); expect(textarea.value).toBe('')
  expect(useCodingStore.getState().panels.chat.messages.some(m => m.type === 'user')).toBe(true)
})

// REQ-035 AC1–4, REQ-036 AC1–3): the existing-chat composer is
// useCodingChat's own paste / sync / encode path, not CateAgentComposer's.
const capture: ContextEnvelope = {
  capturedAt: '2026-09-22T10:00:00.000Z',
  path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Alpha', detail: { truncated: false } }],
  rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
}
const token = buildContextToken(capture)
const chips = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="context-chip"]')]
const clipboardPaste = (html: string) => ({ clipboardData: { items: [], getData: (type: string) => (type === 'text/html' ? html : '') } }) as unknown as React.ClipboardEvent

const referencePaste = (envelope = capture) => ({
  ...clipboardPaste(buildContextHtml(envelope)), preventDefault: vi.fn(),
}) as unknown as React.ClipboardEvent

test('pastes into the main composer as a removable pill and sends or steers with its capture', async () => {
  useReplyCardsStore.getState().clear('chat')
  const prompt = vi.fn().mockResolvedValue(undefined), steer = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { agentPrompt: prompt, agentSteer: steer })
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  act(() => handleCodingEvent('chat', { type: 'cate_agent_state', state: 'settled', openDialogs: 0 }))
  act(() => root.render(<Chat />))
  act(() => onChange('Plan this.'))
  const textarea = host.querySelector('textarea')!
  textarea.focus()
  textarea.setSelectionRange(1, 4)
  const paste = referencePaste()
  await act(async () => { await onPaste(paste); await onPaste(referencePaste()) })
  expect(paste.preventDefault).toHaveBeenCalled()
  expect(textarea.value).toBe('Plan this.')
  expect(document.activeElement).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd]).toStrictEqual([1, 4])
  expect(chips()).toHaveLength(1)
  expect(chips()[0].textContent).toContain('Alpha')
  expect(host.querySelector('[data-reply-card]')).toBeNull()

  act(() => chips()[0].querySelector('button')!.click())
  expect(chips()).toHaveLength(0)
  expect(textarea.value).toBe('Plan this.')
  await act(async () => { await onPaste(referencePaste()) })
  act(() => onChange('Plan this. Thanks.'))
  expect(chips()).toHaveLength(1)
  await act(async () => { await submit() })
  const notes = () => ['Open it with: board_read {"card":"k-1"}', "If you don't have this tool, tell the user instead of guessing."]
  expect(prompt).toHaveBeenCalledExactlyOnceWith('chat', encodePromptedText(`Plan this. Thanks. ${token}`, [capture], notes), undefined)
  expect(chips()).toHaveLength(0)

  act(() => useCodingStore.getState().setRunning('chat', true))
  await act(async () => { await onPaste(referencePaste()) })
  await act(async () => { await submit() })
  expect(steer).toHaveBeenCalledExactlyOnceWith('chat', encodePromptedText(token, [capture], notes), undefined, expect.any(String))
  expect(chips()).toHaveLength(0)
})

test.each([true, false])('waits for human takeover before sending (allowed=%s)', async allowed => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  let resolve!: (value: { ok: boolean }) => void
  const takeOver = vi.fn(() => new Promise<{ ok: boolean }>(done => { resolve = done }))
  const prompt = vi.fn(async () => {}), steer = vi.fn(async () => {})
  Object.assign(window.electronAPI, { panelTakeOver: takeOver, agentPrompt: prompt, agentSteer: steer })
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Human guidance')
  act(() => root.render(<Chat />))
  let pending: unknown
  await act(async () => { pending = submit(); await Promise.resolve() })
  expect(takeOver).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', panelId: 'physical' })
  expect(prompt).not.toHaveBeenCalled()
  expect(steer).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('Human guidance')
  await act(async () => { resolve({ ok: allowed }); await pending })
  expect(prompt.mock.calls.length + steer.mock.calls.length).toBe(allowed ? 1 : 0)
  expect(useCodingStore.getState().panels[agentKey].draft).toBe(allowed ? '' : 'Human guidance')
  expect(stop).not.toHaveBeenCalled()
})

test('sends in a manual Pi panel without transferring ownership', async () => {
  hostPanelId = 'manual-panel'
  agentKey = 'cate-direct:manual'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'manual', title: 'Manual chat', hostPanelId, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  const takeOver = vi.fn(async () => ({ ok: true })), prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { panelTakeOver: takeOver, agentPrompt: prompt })
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Continue my manual chat')
  act(() => root.render(<Chat />))
  await act(async () => { await submit() })
  expect(prompt).toHaveBeenCalledWith(agentKey, 'Continue my manual chat', undefined)
  expect(takeOver).not.toHaveBeenCalled()
})

test('T-U-107 Enter while a direct chat\'s agent is still starting waits for it, then sends once — never before the session exists', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  let created!: (value: { ok: boolean }) => void
  const create = vi.fn(() => new Promise<{ ok: boolean }>(done => { created = done }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  // History opened the chat: its agent is starting.
  const { ensureDirectChatSession } = await import('./directChatSession')
  const starting = ensureDirectChatSession(chat as never, 'ws', '/repo', '/repo')
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  act(() => root.render(<Chat />))
  let pending: unknown
  await act(async () => { pending = submit(); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(create).toHaveBeenCalledTimes(1)
  expect(prompt).not.toHaveBeenCalled()
  await act(async () => { created({ ok: true }); await starting; await pending })
  expect(create).toHaveBeenCalledTimes(1)
  expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, 'Typed early', undefined)
  expect(useCodingStore.getState().panels[agentKey].messages.some(message => message.type === 'system')).toBe(false)
})

test('T-U-107 Enter in a direct chat still starting sends with the model its picker shows, before the start has stored that model', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1, model: { provider: 'test', model: 'saved' } }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  let created!: (value: { ok: boolean }) => void
  const create = vi.fn(() => new Promise<{ ok: boolean }>(done => { created = done }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  const { ensureDirectChatSession } = await import('./directChatSession')
  const starting = ensureDirectChatSession(chat as never, 'ws', '/repo', '/repo')
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  act(() => root.render(<Chat />))
  let pending: unknown
  await act(async () => { pending = submit(); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(prompt).not.toHaveBeenCalled()
  await act(async () => { created({ ok: true }); await starting; await pending })
  expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, 'Typed early', undefined)
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('')
})

test('a worker chat its sign-in holds shows the model it runs on before any start stores it', () => {
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', createdAt: 1, updatedAt: 1, workerManaged: true, model: { provider: 'test', model: 'worker-model' } }] } })
  useCodingStore.getState().init(agentKey)
  act(() => root.render(<Chat />))
  expect(controls.composerProps.selectedModel).toStrictEqual({ provider: 'test', model: 'worker-model' })
})

test('T-U-107 words typed while an early send waits for the agent stay in the draft: only the sent text is cleared', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  let created!: (value: { ok: boolean }) => void
  const create = vi.fn(() => new Promise<{ ok: boolean }>(done => { created = done }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  const { ensureDirectChatSession } = await import('./directChatSession')
  const starting = ensureDirectChatSession(chat as never, 'ws', '/repo', '/repo')
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  act(() => root.render(<Chat />))
  let pending: unknown
  await act(async () => { pending = submit(); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(prompt).not.toHaveBeenCalled()
  // Typing goes on while the agent starts.
  act(() => onChange('Typed early, and more'))
  expect(host.querySelector('textarea')!.value).toBe('Typed early, and more')
  await act(async () => { created({ ok: true }); await starting; await pending })
  expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, 'Typed early', undefined)
  expect(useCodingStore.getState().panels[agentKey].draft).toBe(', and more')
  expect(host.querySelector('textarea')!.value).toBe(', and more')
})

test('T-U-107 an early send whose agent fails to start reports it once: one error row, not two', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  const create = vi.fn(async () => ({ ok: false, error: 'spawn failed' }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  useCodingStore.getState().init(agentKey)
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  act(() => root.render(<Chat />))
  await act(async () => { await submit() })
  expect(create).toHaveBeenCalledTimes(1)
  expect(prompt).not.toHaveBeenCalled()
  const errors = useCodingStore.getState().panels[agentKey].messages.filter(message => message.type === 'system' && message.kind === 'error')
  expect(errors).toHaveLength(1)
  // The draft is still there to try again with.
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('Typed early')
})

test('T-U-107 leading whitespace of words typed during an early-send wait is trimmed', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  let created!: (value: { ok: boolean }) => void
  const create = vi.fn(() => new Promise<{ ok: boolean }>(done => { created = done }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  const { ensureDirectChatSession } = await import('./directChatSession')
  const starting = ensureDirectChatSession(chat as never, 'ws', '/repo', '/repo')
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  act(() => root.render(<Chat />))
  let pending: unknown
  await act(async () => { pending = submit(); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(prompt).not.toHaveBeenCalled()
  // Typing goes on while the agent starts.
  act(() => onChange('Typed early and more'))
  expect(host.querySelector('textarea')!.value).toBe('Typed early and more')
  await act(async () => { created({ ok: true }); await starting; await pending })
  expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, 'Typed early', undefined)
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('and more')
  expect(host.querySelector('textarea')!.value).toBe('and more')
})

test('T-U-107 images and references added during an early-send wait stay in the draft', async () => {
  agentKey = 'cate-direct:typed'
  const chat = { id: 'typed', title: 'Typed chat', sessionFile: '/repo/.cooperate/sessions/typed.jsonl', createdAt: 1, updatedAt: 1 }
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat] } })
  let created!: (value: { ok: boolean }) => void
  const create = vi.fn(() => new Promise<{ ok: boolean }>(done => { created = done }))
  const prompt = vi.fn(async (_key: string, _text: string) => {})
  Object.assign(window.electronAPI, { agentCreate: create, agentPrompt: prompt, agentLoadSessionMessages: vi.fn(async () => []) })
  const { ensureDirectChatSession } = await import('./directChatSession')
  const starting = ensureDirectChatSession(chat as never, 'ws', '/repo', '/repo')
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'Typed early')
  const sentImage = { data: 'c2VudA==', mimeType: 'image/png', fileName: 'sent.png' }
  const addedImage = { data: 'bmV3', mimeType: 'image/png', fileName: 'new.png' }
  useCodingStore.getState().setDraftImages(agentKey, [sentImage])
  act(() => root.render(<Chat />))
  await act(async () => { await onPaste(referencePaste()) })
  const addedCapture = { ...capture, capturedAt: '2026-09-22T10:01:00.000Z' }
  let pending: unknown
  await act(async () => { pending = submit(); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(prompt).not.toHaveBeenCalled()
  act(() => onAddImage(addedImage))
  await act(async () => { await onPaste(referencePaste(addedCapture)) })
  await act(async () => { created({ ok: true }); await starting; await pending })
  expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, expect.any(String), [sentImage])
  const sent = parsePromptedText(prompt.mock.calls[0][1])
  expect(sent.typed).toBe(`Typed early ${token}`)
  expect(sent.blocks.map(block => block.envelope)).toStrictEqual([capture])
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([addedImage])
  expect(useCodingStore.getState().panels[agentKey].draftContext.map(attachment => attachment.envelope)).toStrictEqual([addedCapture])
})

test('T-I-093 ordinary extension dialogs keep the composer blocked with an explanation', async () => {
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  act(() => root.render(<Chat />))
  act(() => handleCodingEvent('chat', { type: 'extension_ui_request', id: 'confirm', method: 'confirm', title: 'Proceed?' }))
  expect(host.querySelector('textarea')!.disabled).toBe(true)
  expect(host.querySelector('textarea')!.placeholder).toContain('question slideout')
})

test.each(['', 'Look at the image'])('T-I-093 unsupported reply attachments preserve the draft and explain the restriction (%s)', async text => {
  const interruptRespond = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { interruptRespond })
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft('chat', text)
  useCodingStore.getState().setDraftImages('chat', [{ id: 'image', mimeType: 'image/png', data: 'abc' } as never])
  useInterruptStore.setState({ pending: [{ id: 'q', workspaceId: 'ws', actor: { id: 'cate-agent:ws:chat' }, source: 'ask_user', dialogId: 'q', state: 'pending', payload: { questions: [] } }] as never })
  act(() => root.render(<Chat />))
  act(() => handleCodingEvent('chat', { type: 'extension_ui_request', id: 'q', method: 'input', title: 'cate-ask-user:{}' }))
  await act(async () => { await submit() })
  expect(interruptRespond).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels.chat.draft).toBe(text)
  expect(JSON.stringify(useCodingStore.getState().panels.chat.messages)).toContain('Remove the images')
})

test('matches saved history only to ordinary and delivered user messages', async () => {
  sessionReady = true
  Object.assign(window.electronAPI, {
    agentTruncateHistory: vi.fn(),
    agentSessionVersion: vi.fn(async () => ({ version: 'r1', bytes: 1 })),
    agentLoadSessionMessages: vi.fn(async () => [
      { type: 'user', id: 's0', entryId: 'p0', text: 'original' },
      { type: 'user', id: 's1', entryId: 'p1', text: 'same' },
      { type: 'user', id: 's2', entryId: 'p2', text: 'later' },
    ]),
    agentGetSessionStats: vi.fn(async () => ({})), agentGetState: vi.fn(async () => ({})),
    agentListModels: vi.fn(async () => []),
  })
  const store = useCodingStore.getState()
  store.loadMessages('chat', [
    { type: 'user', id: 'normal', text: 'original' },
    { type: 'user', id: 'cancelled', text: 'same', delivery: 'cancelled' },
    { type: 'user', id: 'failed', text: 'same', delivery: 'failed' },
    { type: 'user', id: 'sending', text: 'same', delivery: 'sending' },
    { type: 'user', id: 'queued', text: 'same', delivery: 'queued' },
    { type: 'user', id: 'delivered', text: 'same', delivery: 'delivered' },
    { type: 'user', id: 'next', text: 'later' },
  ])
  store.setRunning('chat', false)
  store.setSessionMeta('chat', { sessionFile: '/session.jsonl' })
  await act(async () => root.render(<Chat />))
  expect(historyAnchors).toStrictEqual({ normal: 'p0', delivered: 'p1', next: 'p2' })
})

test('marks a rejected typed steer Failed without adding the prefix', async () => {
  Object.assign(window.electronAPI, { agentSteer: vi.fn(async () => { throw new Error('not accepted') }) })
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft('chat', 'correction')
  await act(async () => { root.render(<Chat />) })
  await act(async () => { await submit() })
  expect(useCodingStore.getState().panels.chat.messages).toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'user', text: 'correction', delivery: 'failed' }),
    expect.objectContaining({ type: 'system', text: 'Send failed: The agent ran into a problem. Try again.' }),
  ]))
})


test.each([true, false])('gates rapid worker draft edits and attachments on takeover (allowed=%s)', async allowed => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  useCodingStore.getState().setDraft(agentKey, '')
  let resolve!: (value: { ok: boolean }) => void
  const takeOver = vi.fn(() => new Promise<{ ok: boolean }>(done => { resolve = done }))
  Object.assign(window.electronAPI, { panelTakeOver: takeOver })
  act(() => root.render(<Chat />))
  const image = { type: 'image', data: 'a', mimeType: 'image/png' } as CodingImageAttachment
  act(() => { onChange('h'); onChange('hi'); onAddImage(image) })
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('')
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([])
  expect(host.querySelector('textarea')!.value).toBe('hi')
  expect(takeOver).toHaveBeenCalledTimes(1)
  await act(async () => { resolve({ ok: allowed }) })
  expect(useCodingStore.getState().panels[agentKey].draft).toBe(allowed ? 'hi' : '')
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual(allowed ? [image] : [])
  expect(host.querySelector('textarea')!.value).toBe(allowed ? 'hi' : '')
  if (!allowed) expect(useCodingStore.getState().panels[agentKey].messages.some(m => m.type === 'system' && m.kind === 'error')).toBe(true)
})


test('does not send the old draft when takeover for a pending edit fails, and retries the next edit', async () => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  useCodingStore.getState().setDraft(agentKey, 'old')
  let resolve!: (value: { ok: boolean }) => void
  const takeOver = vi.fn().mockResolvedValue({ ok: true }).mockReturnValueOnce(new Promise<{ ok: boolean }>(done => { resolve = done }))
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { panelTakeOver: takeOver, agentPrompt: prompt })
  act(() => root.render(<Chat />))
  act(() => { onChange('new') })
  let pending: unknown
  act(() => { pending = submit() })
  await act(async () => { resolve({ ok: false }); await pending })
  expect(takeOver).toHaveBeenCalledTimes(1)
  expect(prompt).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('old')
  await act(async () => { onChange('retry') })
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('retry')
})


test.each(['stop', 'model', 'thinking', 'compact', 'retry', 'autoCompaction'] as const)('denied takeover prevents shared chat control mutation: %s', async action => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  const original = useCodingStore.getState().panels[agentKey]
  const rpc = vi.fn().mockResolvedValue({})
  Object.assign(window.electronAPI, { panelTakeOver: vi.fn(async () => ({ ok: false })), agentSetModel: rpc, agentSetThinkingLevel: rpc, agentFork: rpc, agentCompact: rpc, agentAbortRetry: rpc, agentSetAutoCompaction: rpc })
  act(() => root.render(<Chat />))
  await act(async () => {
    switch (action) {
      case 'stop': await controls.composerProps.onStop(); break
      case 'model': await controls.composerProps.onPickModel!({ provider: 'other', model: 'other' }); break
      case 'thinking': await controls.composerProps.onPickThinkingLevel!('high'); break
      case 'compact': await controls.composerProps.onManualCompact!(); break
      case 'retry': await controls.onAbortRetry(); break
      case 'autoCompaction': await controls.composerProps.onToggleAutoCompaction!(); break
    }
  })
  expect(rpc).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  const current = useCodingStore.getState().panels[agentKey]
  expect(current.model).toStrictEqual(original.model)
  expect(current.thinkingLevel).toStrictEqual(original.thinkingLevel)
  expect(current.stopping).toBe(original.stopping)
  expect(current.compaction).toStrictEqual(original.compaction)
  expect(current.autoCompactionEnabled).toStrictEqual(original.autoCompactionEnabled)
  expect(current.messages.some(m => m.type === 'system' && m.kind === 'error')).toBe(true)
})


test('inserts an internally dragged image as a file reference', async () => {
  act(() => root.render(<Chat />))
  await act(async () => {
    await controls.onDrop({ preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { getData: (type: string) => type === 'application/cate-files' ? '["/repo/image.png"]' : '' } } as unknown as React.DragEvent)
  })
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('@/repo/image.png ')
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([])
})

test('adds an external PDF to the current conversation and sends its original path', async () => {
  const prompt = vi.fn().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { getPathForFile: () => '/Desktop/report.pdf', agentPrompt: prompt })
  useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  act(() => handleCodingEvent('chat', { type: 'cate_agent_state', state: 'settled', openDialogs: 0 }))
  act(() => root.render(<Chat />))
  const pdf = new File(['pdf'], 'report.pdf', { type: 'application/pdf' })
  await act(async () => { await controls.onDrop({ preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { getData: () => '', files: [pdf] } } as unknown as React.DragEvent) })
  expect(host.querySelector('[data-testid="file-attachments"]')?.textContent).toContain('report.pdf')
  await act(async () => { await submit() })
  expect(prompt).toHaveBeenCalledWith('chat', expect.stringContaining('/Desktop/report.pdf'), undefined, ['/Desktop/report.pdf'])
})

test.each([true, false])('gates worker file drops and attachment removals (allowed=%s)', async allowed => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  const image = { type: 'image', data: 'a', mimeType: 'image/png' } as CodingImageAttachment
  useCodingStore.getState().setDraftImages(agentKey, [image])
  let resolve!: (value: { ok: boolean }) => void
  Object.assign(window.electronAPI, { panelTakeOver: vi.fn(() => new Promise<{ ok: boolean }>(done => { resolve = done })) })
  act(() => root.render(<Chat />))
  let drop: Promise<void>
  act(() => {
    controls.composerProps.onRemoveImage!(0)
    drop = controls.onDrop({ preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { getData: (type: string) => type === 'application/cate-files' ? '["/repo/example.ts"]' : '' } } as unknown as React.DragEvent)
  })
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([image])
  expect(useCodingStore.getState().panels[agentKey].draft).toBe('')
  await act(async () => { resolve({ ok: allowed }); await drop })
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual(allowed ? [] : [image])
  expect(useCodingStore.getState().panels[agentKey].draft).toBe(allowed ? '@/repo/example.ts ' : '')
})


test('captures pasted files before waiting for worker takeover while clipboard access is available', async () => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  let resolve!: (value: { ok: boolean }) => void
  Object.assign(window.electronAPI, { panelTakeOver: vi.fn().mockResolvedValue({ ok: true }).mockReturnValueOnce(new Promise<{ ok: boolean }>(done => { resolve = done })) })
  act(() => root.render(<Chat />))
  let available = true
  const file = { type: 'image/png', name: 'pasted.png', arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as File
  const event = { preventDefault: vi.fn(), clipboardData: { getData: (type: string) => type === 'text/html' ? buildContextHtml(capture) : '', items: [{ kind: 'file', type: 'image/png', getAsFile: () => available ? file : null }] } } as unknown as React.ClipboardEvent
  let pending: void | Promise<void>
  act(() => { pending = onPaste(event); available = false })
  await act(async () => { resolve({ ok: true }); await pending })
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([{ data: 'AQID', mimeType: 'image/png', fileName: 'pasted.png' }])
})


test.each([true, false])('awaits takeover before switching the worker worktree (allowed=%s)', async allowed => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  let resolve!: (value: { ok: boolean }) => void
  Object.assign(window.electronAPI, { panelTakeOver: vi.fn(() => new Promise<{ ok: boolean }>(done => { resolve = done })) })
  act(() => root.render(<Chat />))
  let pending: unknown
  act(() => { pending = controls.composerProps.onPickWorktree!('branch') })
  expect(pickWorktree).not.toHaveBeenCalled()
  await act(async () => { resolve({ ok: allowed }); await pending })
  if (allowed) expect(pickWorktree).toHaveBeenCalledExactlyOnceWith('branch')
  else {
    expect(pickWorktree).not.toHaveBeenCalled()
    expect(useCodingStore.getState().panels[agentKey].messages.some(m => m.type === 'system' && m.kind === 'error')).toBe(true)
  }
})

test.each(['select', 'configure'] as const)('shows a visible error when prompt mode %s cannot take over the worker', async action => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:worker'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'worker', title: 'Worker', hostPanelId, workerManaged: true, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'working', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  if (action === 'configure') useCodingStore.getState().setExtensionStatus(agentKey, 'plan-mode', 'Plan')
  const prompt = vi.fn()
  Object.assign(window.electronAPI, { panelTakeOver: vi.fn(async () => ({ ok: false })), agentPrompt: prompt })
  act(() => root.render(<Chat />))
  await act(async () => {
    if (action === 'select') await controls.composerProps.onPromptModeChange!('plan')
    else await controls.configurePromptMode('plan', '/plan configure')
  })
  expect(prompt).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[agentKey].messages.some(m => m.type === 'system' && m.kind === 'error')).toBe(true)
})

test('Smart Agent Replies: queued reply cards go first as > quotes, then the typed text, and are cleared on send', async () => {
  agentKey = 'cate-direct:replies'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'replies', title: 'Replies', createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  const prompt = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentPrompt: prompt })
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  const cards = useReplyCardsStore.getState()
  cards.clear(agentKey)
  const id = cards.add(agentKey, { quote: 'large files', sourceMessageId: 'm1' })
  cards.setReply(agentKey, id, 'How large?')
  useCodingStore.getState().setDraft(agentKey, 'Start with the parser.')
  act(() => root.render(<Chat />))
  expect(host.textContent).toContain('Send 1 reply')
  await act(async () => { await submit() })
  expect(prompt).toHaveBeenCalledWith(agentKey, '> large files\n\nHow large?\n\n---\n\n## General comments\n\nStart with the parser.', undefined)
  expect(useReplyCardsStore.getState().cards(agentKey)).toStrictEqual([])
  expect(localStorage.getItem(`cate.replyCards.${agentKey}`)).toBeNull()
})

test.each([false, true])('sends answer attachments with the quoted reply (steering=%s)', async (running) => {
  agentKey = 'cate-direct:reply-attachment'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'reply-attachment', title: 'Replies', createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: running ? 'working' : 'settled', openDialogs: 0 })
  useCodingStore.getState().setSessionReady(agentKey, true)
  useCodingStore.getState().setModel(agentKey, { provider: 'test', model: 'model' })
  const prompt = vi.fn(async () => {}), steer = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentPrompt: prompt, agentSteer: steer })
  const cards = useReplyCardsStore.getState()
  const id = cards.add(agentKey, { quote: 'The passage', sourceMessageId: 'm1' })
  cards.setReply(agentKey, id, 'Use this context.')
  cards.attachContext(agentKey, id, [capture])
  useCodingStore.getState().setDraft(agentKey, 'Also summarize the outcome.')
  act(() => root.render(<Chat />))
  await act(async () => { await submit() })

  const expected = encodePromptedText(`> The passage\n\nUse this context.\n\n${token}\n\n---\n\n## General comments\n\nAlso summarize the outcome.`, [capture],
    () => ['Open it with: board_read {"card":"k-1"}', "If you don't have this tool, tell the user instead of guessing."])
  if (running) expect(steer).toHaveBeenCalledExactlyOnceWith(agentKey, expected, undefined, expect.any(String))
  else expect(prompt).toHaveBeenCalledExactlyOnceWith(agentKey, expected, undefined)
  expect(cards.cards(agentKey)).toStrictEqual([])
})

// Video Support Test Plan §4.6.7 (REQ-028 AC1).
test.each([
  ['a capture-button paste keeps the saved frame path', true],
  ['an ordinary image paste has no path', false],
] as const)('T-I-027 %s', async (_name, fromCapture) => {
  hostPanelId = 'physical'
  agentKey = 'cate-direct:solo'
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'solo', title: 'Solo', hostPanelId, createdAt: 1, updatedAt: 1 }] } })
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'idle', openDialogs: 0 })
  act(() => root.render(<Chat />))
  const file = { type: 'image/png', name: 'image.png', arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as File
  const html = fromCapture ? `${buildContextHtml(capture)}<span data-cate-frame-path="/repo/rec/colors 0-00-02.png"></span>` : '<img src="x">'
  const event = { preventDefault: vi.fn(), clipboardData: { getData: (type: string) => type === 'text/html' ? html : '', items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] } } as unknown as React.ClipboardEvent
  await act(async () => { await onPaste(event) })
  expect(useCodingStore.getState().panels[agentKey].draftImages).toStrictEqual([
    { data: 'AQID', mimeType: 'image/png', ...(fromCapture ? { fileName: 'colors 0-00-02.png', path: '/repo/rec/colors 0-00-02.png' } : { fileName: 'image.png' }) },
  ])
})

// Always-On Server Fixes REQ-002: a watching screen shows the chat's model and never picks or sends one.
test.each([
  { watching: true, record: true },
  { watching: true, record: false },
  { watching: false, record: true },
])('T-I-23.3.03 shows a saved model without switching the session, watching=$watching record=$record', async ({ watching, record }) => {
  agentKey = 'cate-direct:shared'
  models = [{ provider: 'anthropic', model: 'claude-haiku-4-5', label: 'Haiku' }]
  sessionReady = true
  const recordModel = { provider: 'lab', model: 'qwen3-coder' }
  useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'shared', title: 'Shared', hostPanelId: 'p', createdAt: 1, updatedAt: 1, ...(record ? { model: recordModel } : {}) }] } })
  if (watching) useControlStore.getState().set('/repo', { inControl: false, holderName: 'Server Copy', lost: false })
  const setModel = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentSetModel: setModel, agentListModels: vi.fn(async () => [{ provider: 'anthropic', id: 'claude-haiku-4-5' }]), onAuthChanged: () => () => {} })
  useCodingStore.getState().init(agentKey)
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
  act(() => root.render(<Chat />))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(controls.composerProps.selectedModel).toStrictEqual(record ? recordModel : null)
  expect(setModel).not.toHaveBeenCalled()
})

// Always-On Server Fixes REQ-017 AC1, AC4 — Test Plan T-I-23.3.20. A chat draft is
// this screen's own: it survives control moving away and back, a chat-list reload
// (REQ-001), the selection clear on losing control (REQ-011) and a rejoin (the
// panel drawn again), and nothing carries it to the server.
test('T-I-23.3.20 a draft survives a change of control both ways, a chat-list reload, a selection clear and a rejoin, and is never sent', async () => {
  const { clearSelectionOnLosingControl } = await import('../../renderer/lib/workspace/workspaceControl')
  const sent: unknown[][] = []
  const chats = [{ id: 'chat', title: 'Plan', createdAt: 1, updatedAt: 1 }]
  window.electronAPI = new Proxy({ agentStop: stop, projectChatsLoad: async () => chats } as Record<string, unknown>, {
    get: (target, name: string) => {
      if (name in target) return (...args: unknown[]) => { sent.push([name, ...args]); return (target[name] as (...a: unknown[]) => unknown)(...args) }
      // Subscriptions (`onX`) give back their unsubscribe; the rest answer nothing.
      return (...args: unknown[]) => { sent.push([name, ...args]); return /^on[A-Z]/.test(name) ? () => {} : Promise.resolve(undefined) }
    },
  }) as unknown as Window['electronAPI']
  const DRAFT = 'half a thought, not sent'
  const field = () => host.querySelector('textarea')!
  const draftNow = () => useCodingStore.getState().panels[agentKey].draft
  act(() => root.render(<Chat />))
  act(() => onChange(DRAFT))
  expect(field().value).toBe(DRAFT)

  // Control moves away (this screen watches) and comes back.
  act(() => { useControlStore.getState().set('/repo', { inControl: false, holderName: 'Server Copy', lost: true }) })
  expect(draftNow()).toBe(DRAFT)
  expect(field().value).toBe(DRAFT)
  // Losing control clears the selection: the draft stays (REQ-011 AC4).
  act(() => clearSelectionOnLosingControl('/repo'))
  expect(field().value).toBe(DRAFT)
  act(() => { useControlStore.getState().set('/repo', { inControl: true, holderName: null, lost: false }) })
  expect(field().value).toBe(DRAFT)

  // The chat list is read again (REQ-001), and the chat's rows with it.
  await act(async () => { await useChatsStore.getState().loadChats('/repo', true) })
  act(() => useCodingStore.getState().loadMessages(agentKey, []))
  expect(field().value).toBe(DRAFT)

  // A drop and rejoin: the panel is drawn again, and its state arrives again.
  act(() => root.unmount())
  root = createRoot(host)
  handleCodingEvent(agentKey, { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
  act(() => root.render(<Chat />))
  expect(draftNow()).toBe(DRAFT)
  expect(field().value).toBe(DRAFT)

  // Nothing carried it anywhere.
  expect(JSON.stringify(sent)).not.toContain(DRAFT)
})

test('an idle chat reads its stats once, even when its host re-renders on every stats change with a new session-file callback', async () => {
  sessionReady = true
  // A loop stops answering after a few rounds, so the test fails on the count, not a hang.
  const answer = <T,>(value: T) => (): Promise<T> => getStats.mock.calls.length > 3 ? new Promise<T>(() => {}) : Promise.resolve(value)
  const getStats = vi.fn(answer({ tokens: { total: 1 } }))
  const getState = vi.fn(answer({ sessionFile: '/notes/session.jsonl' }))
  Object.assign(window.electronAPI, { agentGetSessionStats: getStats, agentGetState: getState, agentListModels: vi.fn(async () => []) })
  useCodingStore.getState().setRunning('chat', false)
  const written: string[] = []
  // A host like the direct chat view: it re-renders whenever the panel slice changes,
  // and passes a fresh inline callback each time.
  function Host() {
    useCodingStore(state => state.panels.chat)
    controls = useCodingChat({ agentKey, workspaceId: 'ws', rootPath: '/repo', hostPanelId, sessionReady, readyTick: 0,
      onSessionFile: (_key, file) => { written.push(file) }, commands: [], onSlashOpen: vi.fn(), modelPickerOpen: false, onModelPickerOpenChange: vi.fn(),
      composerExtras: { availableModels: [], refreshModels: vi.fn(), openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: pickWorktree, onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() } })
    return null
  }
  act(() => root.render(<Host />))
  for (let tick = 0; tick < 20; tick++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(getStats).toHaveBeenCalledTimes(1)
  expect(getState).toHaveBeenCalledTimes(1)
  expect(written).toStrictEqual(['/notes/session.jsonl'])
})

test('T-I-26.1.03 view changes leave prompt and transcript bytes alone', async () => {
  sessionReady = false
  agentKey = 'cate-direct:view'
  const prompt = vi.fn(async (..._args:unknown[]) => {})
  Object.assign(window.electronAPI, {agentSetModel:async()=>{},agentListModels:async()=>[],agentPrompt:prompt, agentSteer:prompt, agentLoadSessionMessages: async () => []})
  const bytes = []
  for (const details of ['hidden','shown'] as const) {
    const chat = { id:'view', title:'Example', sessionFile:'/repo/session', createdAt:1, updatedAt:1, view:{ details, width:'medium' as const } }
    act(() => {
      useChatsStore.setState({chatsByRoot:{'/repo':[chat]}})
      const store = useCodingStore.getState()
      store.init(agentKey)
      store.setSessionReady(agentKey,true)
      store.setModel(agentKey,{provider:'test',model:'model'})
      store.setDraft(agentKey,'Compare these notes')
      root.render(<Chat/>)
    })
    await act(async () => { await submit() })
    const row = useCodingStore.getState().panels[agentKey].messages.slice().reverse().find(m=>m.type==='user')
    expect(row?.text).toContain('Compare these notes')
    expect(prompt).toHaveBeenCalledTimes(bytes.length+1)
    bytes.push(JSON.stringify([prompt.mock.calls.at(-1)![1],row?.text]))
  }
  expect(bytes[1]).toBe(bytes[0])
})
