// Test Plan: voice-interface §4.3.2
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
vi.mock('../../../renderer/context/liveReads', () => ({ liveReads: () => ({}) }))
vi.mock('../../../renderer/context/capture', () => ({ capture: vi.fn(async () => null) }))
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useUIStore } from '../../../renderer/stores/uiStore'
import { installVoiceConversations, voiceInternals } from './voiceConversations'
import { readVoiceSetup, useVoiceSetupStore } from './voiceSetup'
import { useVoiceModeStore } from './voiceStore'
import { VoiceView } from './VoiceView'
import { act } from 'react'
import { detectShortcutPlatform, resolveShortcuts, storedShortcut } from '../../../shared/types'
import { platformKeyLabel } from '../../../shared/shortcutPlatform'
import { click, MODEL, overviewFor, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { api = stubVoiceElectron(); seedVoice([]); useVoiceSetupStore.setState({ setup: { state: 'loading', model: null, thinkingLevel: null } }); uninstall = installVoiceConversations(); tones.play.mockClear() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = [] })
const startKey = () => platformKeyLabel(resolveShortcuts(undefined).voiceNew, detectShortcutPlatform())
async function view() { const rendered = render(<VoiceView wsId={WS} rootPath={ROOT} />); views.push(rendered); await settle(20); return rendered.host }

const STATES = [
  { name: 'no key', arrange: () => api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'missing' }), state: 'no-key', title: 'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models.', action: 'Set up in Connections', opens: 'voice' },
  { name: 'mic blocked', arrange: () => api.voiceMicAccess.mockResolvedValue('denied'), state: 'mic-blocked', title: 'Microphone blocked', action: 'Mic settings', opens: 'mic' },
  { name: 'no model', arrange: () => api.agentListModels.mockResolvedValue([]), state: 'no-model', title: 'Voice needs a model', action: 'Set up in Connections', opens: 'voice' },
] as const

for (const item of STATES) {
  test(`T-U-069 ${item.name}: its words, one action, and the deep link resolves`, async () => {
    item.arrange()
    const host = await view()
    const state = host.querySelector<HTMLElement>('[data-voice-setup]')!
    expect(state.getAttribute('data-voice-setup')).toBe(item.state)
    // One icon tile, one line, one button — and no other text (Design §13).
    expect(state.querySelector('.voice-setup-title')!.textContent).toBe(item.title)
    expect([...state.querySelectorAll('button')].map(button => button.textContent)).toEqual([item.action])
    expect(state.textContent).toBe(`${item.title}${item.action}`)
    expect(state.querySelectorAll('.voice-setup-tile svg')).toHaveLength(1)
    // No composer, no header, no thread, no strip in a setup state.
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.querySelector('[data-voice-header], [data-agent-header], [data-voice-strip], [data-voice-card]')).toBeNull()
    // Row one stays.
    expect(host.querySelector('[data-voice-row-one] .voice-row-title')!.textContent).toBe('Voice')
    useUIStore.setState({ showSettings: false, settingsTarget: null })
    click(state.querySelector('button'))
    await settle()
    if (item.opens === 'voice') {
      expect(useUIStore.getState()).toMatchObject({ showSettings: true, settingsTarget: { screen: 'global', section: 'connections', anchor: item.state === 'no-key' ? 'voice' : 'ai-models' } })
      expect(api.voiceOpenMicSettings).not.toHaveBeenCalled()
    } else {
      // macOS Privacy → Microphone, opened by main.
      expect(api.voiceOpenMicSettings).toHaveBeenCalledExactlyOnceWith()
      expect(useUIStore.getState().showSettings).toBe(false)
    }
  })
}

test('phase17 T-I-105 voice mode with no speech key says so and [Set up in Connections] ' +
  'lands on the Voice group', async () => {
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'missing' })
  const state = (await view()).querySelector<HTMLElement>('[data-voice-setup]')!
  expect(state.getAttribute('data-voice-setup')).toBe('no-key')
  expect(state.querySelector('.voice-setup-title')!.textContent)
    .toBe('Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models.')
  const action = state.querySelector('button')!
  expect(action.textContent).toBe('Set up in Connections')
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  click(action)
  await settle()
  expect(useUIStore.getState()).toMatchObject({
    showSettings: true,
    settingsTarget: { screen: 'global', section: 'connections', anchor: 'voice' },
  })
})

test('T-U-069 the states follow the selected service and its key; restricted access is blocked too', async () => {
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'stored' })
  expect((await readVoiceSetup({ voiceSpeechChain: [{ service: 'deepgram' }], voiceModel: null })).state).toBe('no-key')
  expect((await readVoiceSetup({ voiceSpeechChain: [{ service: 'groq' }], voiceModel: null })).state).toBe('ready')
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'env' })
  expect((await readVoiceSetup({ voiceSpeechChain: [{ service: 'groq' }], voiceModel: null })).state).toBe('ready')
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'stored', groq: 'missing' })
  for (const [access, state] of [['restricted', 'mic-blocked'], ['denied', 'mic-blocked'], ['not-determined', 'ready'], ['granted', 'ready']] as const) {
    api.voiceMicAccess.mockResolvedValue(access)
    expect((await readVoiceSetup({ voiceSpeechChain: [{ service: 'deepgram' }], voiceModel: null })).state, access).toBe(state)
  }
  // A model that cannot turn thinking down is not a voice model (REQ-008 c3).
  api.agentListModels.mockResolvedValue([{ ...MODEL, thinkingLevels: ['medium', 'high'] }])
  await expect(readVoiceSetup({ voiceSpeechChain: [{ service: 'deepgram' }], voiceModel: null })).resolves.toEqual({ state: 'no-model', model: null, thinkingLevel: null })
  api.agentListModels.mockResolvedValue([{ ...MODEL, thinkingLevels: ['medium', 'high'] }, MODEL])
  await expect(readVoiceSetup({ voiceSpeechChain: [{ service: 'deepgram' }], voiceModel: null })).resolves.toMatchObject({ state: 'ready', model: { id: MODEL.id }, thinkingLevel: 'low' })
  // The key comes first: it is the first thing to fix.
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'missing' }); api.voiceMicAccess.mockResolvedValue('denied'); api.agentListModels.mockResolvedValue([])
  expect((await readVoiceSetup({ voiceSpeechChain: [{ service: 'deepgram' }], voiceModel: null })).state).toBe('no-key')
})

test('T-U-069 the view leaves the state once the key is saved', async () => {
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'missing', groq: 'missing' })
  const host = await view()
  expect(host.querySelector('[data-voice-setup]')).not.toBeNull()
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'stored', groq: 'missing' })
  const changed = api.onVoiceKeyStatusChanged.mock.calls.at(-1)![0] as () => void
  changed()
  await settle(20)
  expect(host.querySelector('[data-voice-setup]')).toBeNull()
  expect(host.querySelector('[data-voice-composer] textarea')).not.toBeNull()
  // Switching to a service with no key brings the state back.
  api.voiceKeyStatus.mockResolvedValue({ deepgram: 'stored', groq: 'missing' })
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }] })
  await settle(20)
  expect(host.querySelector('[data-voice-setup]')!.getAttribute('data-voice-setup')).toBe('no-key')
})

test('T-U-069 a voice key with no model: no recording starts, the failed tone plays, and the sidebar opens on the state', async () => {
  api.agentListModels.mockResolvedValue([])
  expect(useUIStore.getState().rightSidebarHidden).toBe(true)
  await expect(voiceInternals.bridge.begin('new', WS)).resolves.toBeNull()
  expect(tones.play.mock.calls.map(([name]) => name)).toEqual(['failed'])
  expect(useVoiceModeStore.getState().recording).toBeNull()
  expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
  expect(useVoiceSetupStore.getState().setup.state).toBe('no-model')
  const host = await view()
  expect(host.querySelector('[data-voice-setup]')!.getAttribute('data-voice-setup')).toBe('no-model')
})

test('T-U-070 set up with no conversations: row one, the start-key hint and the composer', async () => {
  const host = await view()
  expect(host.querySelector('[data-voice-setup]')).toBeNull()
  const parts = [...host.querySelector('[data-voice-view]')!.children].map(child => child.getAttribute('class'))
  expect(parts).toEqual(['voice-row-one', 'voice-body'])
  const conversation = host.querySelector('[data-voice-conversation=""]')!
  expect([...conversation.children].map(child => child.hasAttribute('data-voice-thread-empty') ? 'empty' : child.hasAttribute('data-voice-composer') ? 'composer' : child.tagName)).toEqual(['empty', 'composer'])
  // The one line in the empty area names the key that starts a conversation.
  const hint = conversation.querySelector('[data-voice-thread-empty] [data-voice-start-hint]')!
  expect(hint.textContent).toBe(`Press ${startKey()} to start a voice conversation`)
  expect(hint.querySelector('kbd')!.textContent).toBe(startKey())
  expect(host.textContent).toBe(`VoicePress ${startKey()} to start a voice conversation`)
  expect(host.querySelector('textarea')!.placeholder).toBe('Message…')
  for (const words of ['No conversations', 'What should we work on', 'No goal yet', 'Nothing selected', 'Say something']) expect(host.innerHTML).not.toContain(words)
  expect(host.querySelector('[data-voice-header], [data-agent-header]')).toBeNull()
  expect(host.querySelector('[data-voice-strip]')).toBeNull()
})

test('T-U-070 the hint shows the user\'s own key for a new voice conversation', async () => {
  const custom = { voiceNew: { ...storedShortcut('j', { command: true, option: true }), platform: detectShortcutPlatform() } }
  seedVoice([], { settings: { customShortcuts: custom } })
  const host = await view()
  const expected = platformKeyLabel(resolveShortcuts(custom).voiceNew, detectShortcutPlatform())
  expect(expected).not.toBe(startKey())
  expect(host.querySelector('[data-voice-start-hint] kbd')!.textContent).toBe(expected)
})

test('T-U-070 with no key for a new voice conversation, the hint says where to set one', async () => {
  seedVoice([], { settings: { customShortcuts: { voiceNew: { key: '', platform: detectShortcutPlatform() } } } as never })
  const host = await view()
  expect(host.querySelector('[data-voice-start-hint]')!.textContent).toBe('Set a key for a new voice conversation in Global Settings → Keyboard shortcuts')
  expect(host.querySelector('[data-voice-start-hint] kbd')).toBeNull()
})

test('T-U-070 with a past conversation, the view reopens it instead of showing the hint', async () => {
  seedVoice([voiceChat('earlier', { title: 'Earlier' })], { watched: null })
  const host = await view()
  expect(host.querySelector('[data-voice-conversation="earlier"]')).not.toBeNull()
  expect(host.querySelector('[data-voice-start-hint]')).toBeNull()
})

test('T-U-070 a new conversation being recorded replaces the hint', async () => {
  const host = await view()
  expect(host.querySelector('[data-voice-start-hint]')).not.toBeNull()
  await act(async () => useVoiceModeStore.setState({ recording: { id: 't', sessionId: 's', wsId: WS, acts: 'new', mode: 'new', startedAt: 1, include: false, capture: null } as never }))
  expect(host.querySelector('[data-voice-start-hint]')).toBeNull()
  await act(async () => useVoiceModeStore.setState({ recording: null }))
  expect(host.querySelector('[data-voice-start-hint]')).not.toBeNull()
})

test('T-U-070 a setup state shows its own message, not the hint', async () => {
  api.agentListModels.mockResolvedValue([])
  const host = await view()
  expect(host.querySelector('[data-voice-setup]')).not.toBeNull()
  expect(host.querySelector('[data-voice-start-hint]')).toBeNull()
})

test('T-U-070 no header block before the conversation has a goal and a status', async () => {
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  const host = await view()
  // A new conversation: its agent has no overview yet.
  expect(host.querySelector('[data-voice-header], [data-agent-header]')).toBeNull()
  // A status with no goal is not enough, and no placeholder stands in for the goal.
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { goal: null, status: 'working' })] } })
  await settle(10)
  expect(host.querySelector('[data-voice-header], [data-agent-header]')).toBeNull()
  expect(host.innerHTML).not.toContain('No goal yet')
  useAgentOverviewStore.setState({ workspaces: { [WS]: [overviewFor('c1', { goal: 'Split Beta feedback triage', status: 'working' })] } })
  await settle(10)
  expect(host.querySelector('[data-voice-header] [data-agent-header]')!.getAttribute('data-agent-header')).toBe('working')
  expect(useChatsStore.getState().getChats(ROOT)).toHaveLength(1)
})

test('T-U-070 typing in the empty view starts a conversation with those words', async () => {
  const host = await view()
  const field = host.querySelector('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  const { act } = await import('react')
  act(() => { setter.call(field, 'Summarize the release notes.'); field.dispatchEvent(new Event('input', { bubbles: true })) })
  act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  await settle(30)
  const chats = useChatsStore.getState().getChats(ROOT)
  expect(chats).toHaveLength(1)
  expect(chats[0].voice).toMatchObject({ createdVia: 'plus', thinkingLevel: 'low' })
  expect(api.agentPrompt.mock.calls.map(call => call.slice(0, 2))).toEqual([[`cate-direct:${chats[0].id}`, 'Summarize the release notes.']])
})

test('T-U-069 "Microphone blocked" leaves by itself once the user allows the microphone — no key press, no focus change', async () => {
  const { MIC_RECHECK_MS } = await import('./voiceSetup')
  api.voiceMicAccess.mockResolvedValue('denied')
  const host = await view()
  expect(host.querySelector('[data-voice-setup]')!.getAttribute('data-voice-setup')).toBe('mic-blocked')
  // The user allows Cate in System Settings; Cate's window keeps focus throughout.
  api.voiceMicAccess.mockResolvedValue('granted')
  await settle(MIC_RECHECK_MS + 100)
  expect(host.querySelector('[data-voice-setup]')).toBeNull()
  expect(useVoiceSetupStore.getState().setup.state).toBe('ready')
  // Once ready, it stops looking.
  const calls = api.voiceMicAccess.mock.calls.length
  await settle(MIC_RECHECK_MS + 100)
  expect(api.voiceMicAccess).toHaveBeenCalledTimes(calls)
})
