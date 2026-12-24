// Test Plan: voice-interface §4.3.3
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { act } from 'react'
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { handleCodingEvent, useCodingStore } from '../codingStore'
import { installVoiceConversations } from './voiceConversations'
import { voiceComposerPlaceholder, VoiceComposer } from './VoiceComposer'
import { VoiceView } from './VoiceView'
import { overviewFor, panelOf, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Rendered } from './test-support/voiceFixtures'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { click, MODEL } from './test-support/voiceFixtures'

let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }

test('a typed HUD message waits for the newly selected brain before prompting', async () => {
  const api = stubVoiceElectron()
  const sonnet = { provider: 'anthropic', id: 'claude-sonnet-4-6', label: 'Claude', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low'] as const }
  api.agentListModels.mockResolvedValue([MODEL, sonnet])
  const key = panelOf('c1')
  useCodingStore.getState().init(key)
  useCodingStore.getState().setModel(key, { provider: MODEL.provider, model: MODEL.id })
  useCodingStore.getState().setSessionReady(key, true)
  useCodingStore.getState().setDraft(key, 'Continue with Claude.')
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(20)
  act(() => useSettingsStore.setState({ voiceModel: { provider: sonnet.provider, id: sonnet.id } }))
  let acknowledge!: () => void
  api.agentSetModel.mockReturnValue(new Promise<void>(resolve => { acknowledge = resolve }))
  click(host.querySelector('[aria-label="Send"]'))
  await settle(20)
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(useChatsStore.getState().getChat(ROOT, 'c1')?.voice?.model.id).toBe(MODEL.id)
  acknowledge()
  await settle(20)
  expect(api.agentPrompt).toHaveBeenCalledWith(key, 'Continue with Claude.', undefined)
  expect(api.agentSetThinkingLevel).toHaveBeenCalledWith(key, 'off')
  expect(api.agentSetThinkingLevel.mock.invocationCallOrder[0]).toBeLessThan(api.agentPrompt.mock.invocationCallOrder[0])
  expect(useCodingStore.getState().panels[key].model).toStrictEqual({ provider: sonnet.provider, model: sonnet.id })
  expect(useChatsStore.getState().getChat(ROOT, 'c1')?.voice?.model.id).toBe(sonnet.id)
})

test.each(['model', 'thinking'])('a typed HUD %s switch failure preserves the draft and saved model, and can be retried', async failure => {
  const api = stubVoiceElectron()
  const sonnet = { provider: 'anthropic', id: 'claude-sonnet-4-6', label: 'Claude', contextWindow: 200_000, reasoning: true, thinkingLevels: ['off', 'low'] as const }
  api.agentListModels.mockResolvedValue([MODEL, sonnet])
  const key = panelOf('c1')
  useCodingStore.getState().init(key)
  useCodingStore.getState().setModel(key, { provider: MODEL.provider, model: MODEL.id })
  useCodingStore.getState().setSessionReady(key, true)
  useCodingStore.getState().setDraft(key, 'Keep these words.')
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(20)
  act(() => useSettingsStore.setState({ voiceModel: { provider: sonnet.provider, id: sonnet.id } }))
  if (failure === 'model') api.agentSetModel.mockImplementationOnce(async () => {
    handleCodingEvent(key, { type: 'error', message: 'Model unavailable', modelUnavailable: true })
    throw new Error('Model unavailable')
  })
  else api.agentSetThinkingLevel.mockRejectedValueOnce(new Error('Thinking rejected'))
  click(host.querySelector('[aria-label="Send"]'))
  await settle(20)
  expect(api.agentPrompt).not.toHaveBeenCalled()
  expect(useCodingStore.getState().panels[key].draft).toBe('Keep these words.')
  expect(useChatsStore.getState().getChat(ROOT, 'c1')).toMatchObject({ model: { provider: MODEL.provider, model: MODEL.id }, voice: { model: { provider: MODEL.provider, id: MODEL.id } } })
  click(host.querySelector('[aria-label="Send"]'))
  await settle(20)
  expect(api.agentPrompt).toHaveBeenCalledOnce()
  expect(api.agentPrompt).toHaveBeenCalledWith(key, 'Keep these words.', undefined)
  expect(useCodingStore.getState().panels[key].modelUnavailable).toBe(false)
})

/** Every control a composer can offer besides its text and its send button. */
function extras(host: Element): string[] {
  const found: string[] = []
  const text = host.textContent ?? ''
  if (/gemini|claude|sonnet|flash|gpt|faux/i.test(text)) found.push('model name')
  if (host.querySelector('[title="Model for this chat"]')) found.push('model pill')
  if (host.querySelector('[aria-label*="hinking" i], [title*="hinking" i]')) found.push('thinking picker')
  if (/\b(off|minimal|low|medium|high|xhigh)\b/i.test(text)) found.push('thinking level')
  if (host.querySelector('[aria-label*="mage" i], input[type="file"]')) found.push('image button')
  if (host.querySelector('[aria-label*="mode" i], [title*="prompt mode" i]')) found.push('prompt mode')
  if (host.querySelector('[title*="working directory" i]') || /Work in…/.test(text)) found.push('worktree')
  if (host.querySelector('[aria-label*="ompact" i], [title*="ompact" i]')) found.push('compaction')
  return found
}

test('T-U-072 the voice composer has no model picker and no thinking picker', () => {
  const host = show(<VoiceComposer draft="" onChange={() => {}} onSubmit={() => {}} onStop={() => {}} disabled={false} running={false} />)
  const composer = host.querySelector('[data-voice-composer]')!
  expect(extras(composer)).toStrictEqual([])
  expect(composer.querySelector('textarea')!.placeholder).toBe('Message…')
  expect(voiceComposerPlaceholder()).toBe('Message…')
  // Only the text field and one button: send.
  expect(composer.querySelectorAll('textarea')).toHaveLength(1)
  expect(composer.querySelectorAll('button')).toHaveLength(1)
})

test('T-U-072 in the Voice view, a voice chat with a model and thinking levels still shows neither picker', async () => {
  useCodingStore.getState().init(panelOf('c1'))
  useCodingStore.getState().setModel(panelOf('c1'), { provider: 'google', model: 'gemini-3.6-flash' })
  useCodingStore.setState(state => ({ panels: { ...state.panels, [panelOf('c1')]: { ...state.panels[panelOf('c1')], sessionReady: true, thinkingLevel: 'low', availableThinkingLevels: ['low', 'medium', 'high'] } } }))
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { goal: null })] } })
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(20)
  const composer = host.querySelector('[data-voice-composer]')!
  expect(composer.querySelector('textarea')!.placeholder).toBe('Message…')
  expect(extras(composer)).toStrictEqual([])
  expect(composer.querySelectorAll('button')).toHaveLength(1)
  // While the turn runs the same slot steers; still no pickers.
  useCodingStore.getState().setLifecycle(panelOf('c1'), { state: 'working', openDialogs: 0 })
  await settle(10)
  expect(extras(host.querySelector('[data-voice-composer]')!)).toStrictEqual([])
  expect(host.querySelector<HTMLTextAreaElement>('[data-voice-composer] textarea')!.placeholder).toBe('Message…')
})
