// Test Plan: voice-interface §4.3.13
import { BRAND } from '../../../shared/brand'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
const tones = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock(import('../../../renderer/voice/tones'), () => ({ playTone: tones.play, observeVoiceSounds: vi.fn() }))
vi.mock('../../../renderer/stores/providerReadinessStore', async original => ({ ...await original<typeof import('../../../renderer/stores/providerReadinessStore')>(), useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import type { SpeechFailure, SpeechResult } from '../../../shared/voice'
import { useCodingStore } from '../codingStore'
import type { VoiceRecordingTurn } from '../../../renderer/voice/voiceRuntime'
import { FailureStrip, speechFailureText, stripText, type StripView } from './FailureStrip'
import { installVoiceConversations, plainAgentReason, registerVoiceChat, sendToConversation, voiceInternals } from './voiceConversations'
import { showStrip, useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { agentFailure, type AgentFailureCode } from '../../../shared/agentErrorMessage'
import { VoiceView } from './VoiceView'
import { useProviderReadinessStore } from '../../../renderer/stores/providerReadinessStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useUIStore } from '../../../renderer/stores/uiStore'
import { agentEvents, captureRecord, click, MODEL, panelOf, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Api, type Rendered } from './test-support/voiceFixtures'

let api: Api
let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { useProviderReadinessStore.setState({ verifications: {} }); api = stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations(); tones.play.mockClear() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = []; vi.useRealTimers() })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }
const strip = (view: StripView, handlers: Partial<Parameters<typeof FailureStrip>[0]> = {}) => show(<FailureStrip strip={view} {...handlers} />).querySelector<HTMLElement>('[data-voice-strip]')!
const buttons = (element: Element) => [...element.querySelectorAll('button')].map(button => button.textContent)
const failure = (kind: SpeechFailure['kind'], service: SpeechFailure['service'] = 'deepgram', reason = 'HTTP 401 {"err_code":"INVALID_AUTH"}'): SpeechFailure => ({ kind, service, reason })

const voiceTurn = (patch: Partial<VoiceTurn> = {}): VoiceTurn => ({ id: 'turn-1', sessionId: 'session-1', wsId: WS, rootPath: ROOT, mode: 'continue', acts: 'continue', chatId: 'c1', capture: captureRecord(), include: false, startedAt: Date.now() - 3000, ...patch })
function recorded(turn: VoiceTurn, settings: Record<string, unknown> = {}): VoiceRecordingTurn {
  return { mode: turn.mode, sessionId: turn.sessionId, startedAt: turn.startedAt, stoppedAt: Date.now(), target: { workspaceId: WS, target: null, voice: turn },
    recording: { sessionId: turn.sessionId, release: vi.fn(async () => {}), start: vi.fn(), finish: vi.fn(), cancel: vi.fn(),
      settings: { voiceSoundsEnabled: true, voiceFinishedChime: 'soft', voiceSendImmediately: true, voiceSpeechChain: [{ service: 'deepgram' }], ...settings } } as never }
}
const result = (transcript: string): SpeechResult => ({ transcript, service: 'deepgram', model: 'nova-3', audioMs: 2500, firstWordMs: 200, finalizeMs: 150 })

test('T-U-095 §7.10: each state has its words and its one action', () => {
  const speech = strip({ kind: 'speech', failure: failure('auth') })
  expect(speech.querySelector('[data-voice-strip-text]')!.textContent).toBe('Deepgram rejected the API key')
  expect(buttons(speech)).toEqual(['Retry', 'Voice settings'])
  expect(speech.getAttribute('data-variant')).toBe('error')

  const agent = strip({ kind: 'agent', reason: 'network' })
  expect(agent.querySelector('[data-voice-strip-text]')!.textContent).toBe("The voice agent didn't respond — couldn't reach the model's provider")
  expect(buttons(agent)).toEqual(['Retry'])
  expect(agent.getAttribute('data-variant')).toBe('error')

  const quit = strip({ kind: 'interrupted' })
  expect(quit.querySelector('[data-voice-strip-text]')!.textContent).toBe(`${BRAND.name} quit before this finished`)
  expect(buttons(quit)).toEqual(['Retry'])

  const empty = strip({ kind: 'empty' })
  expect(empty.querySelector('[data-voice-strip-text]')!.textContent).toBe("Didn't catch anything")
  expect(buttons(empty)).toEqual(['Mic settings'])
  expect(empty.getAttribute('data-variant')).toBe('quiet')

  const cancelled = strip({ kind: 'cancelled' })
  expect(cancelled.querySelector('[data-voice-strip-text]')!.textContent).toBe('Cancelled')
  expect(buttons(cancelled)).toEqual(['Restore'])
  expect(cancelled.getAttribute('data-variant')).toBe('cancelled')

  const stopped = strip({ kind: 'auto-stop' })
  expect(stopped.querySelector('[data-voice-strip-text]')!.textContent).toBe('Stopped after 2 min of silence')
  expect(buttons(stopped)).toEqual([])
  expect(stopped.getAttribute('data-variant')).toBe('quiet')
})

test('T-U-095 the actions do what they say, and none takes focus', () => {
  const handlers = { onRetry: vi.fn(), onRestore: vi.fn(), onVoiceSettings: vi.fn(), onMicSettings: vi.fn() }
  const input = document.createElement('input'); document.body.append(input); input.focus()
  click(strip({ kind: 'speech', failure: failure('network') }, handlers).querySelector('[data-voice-retry]'))
  click(strip({ kind: 'speech', failure: failure('network') }, handlers).querySelector('[data-voice-settings]'))
  click(strip({ kind: 'empty' }, handlers).querySelector('[data-voice-mic-settings]'))
  click(strip({ kind: 'cancelled' }, handlers).querySelector('[data-voice-restore]'))
  expect([handlers.onRetry, handlers.onVoiceSettings, handlers.onMicSettings, handlers.onRestore].map(spy => spy.mock.calls.length)).toEqual([1, 1, 1, 1])
  expect(document.activeElement).toBe(input)
  input.remove()
  // Retry is held while the kept audio is being transcribed again.
  expect(strip({ kind: 'speech', failure: failure('network'), retrying: true }).querySelector<HTMLButtonElement>('[data-voice-retry]')!.disabled).toBe(true)
})

test('T-U-095 no digits of a status code and no response body, whatever the service or the agent said', () => {
  const kinds: SpeechFailure['kind'][] = ['auth', 'rate-limit', 'network', 'timeout', 'service']
  for (const service of ['deepgram', 'groq'] as const) {
    for (const kind of kinds) {
      const text = speechFailureText(failure(kind, service, `HTTP 429 Too Many Requests {"error":{"code":429,"message":"quota"}}`))
      expect(text, `${service} ${kind}`).not.toMatch(/\d|\{|\}|HTTP|error":/)
      expect(text).toContain(service === 'deepgram' ? 'Deepgram' : 'Groq')
    }
  }
  expect(kinds.map(kind => speechFailureText(failure(kind, 'groq')))).toEqual([
    'Groq rejected the API key', 'Groq is limiting requests right now', "Couldn't reach Groq", "Groq didn't send a transcript", "Groq couldn't transcribe this",
  ])
  for (const raw of ['401 Unauthorized: {"error":{"message":"invalid x-api-key"}}', 'Error 429: rate_limit_exceeded {"retry_after":12}', 'fetch failed ECONNREFUSED 127.0.0.1:443',
    'Model google/gemini-3.6-flash is no longer available. Choose another model.', 'Agent process exited (code 1).\nTypeError: x is undefined at file.js:12:3', '500 Internal Server Error <html>', undefined]) {
    const reason = plainAgentReason(raw)
    expect(reason, String(raw)).not.toMatch(/\d|\{|\}|<|>|Error:|TypeError/)
    expect(stripText({ kind: 'agent', reason })).toMatch(/^The voice agent didn't respond — [a-z]/)
  }
  // The reason is a code; the strip words it.
  const said = (raw: string) => stripText({ kind: 'agent', reason: plainAgentReason(raw) })
  expect(said('401 Unauthorized')).toBe("The voice agent didn't respond — the model's provider rejected the sign-in")
  expect(said('Error 429: rate_limit_exceeded')).toBe("The voice agent didn't respond — the model's provider is limiting requests right now")
  expect(said('fetch failed ECONNREFUSED')).toBe("The voice agent didn't respond — couldn't reach the model's provider")
  expect(said('something odd')).toBe("The voice agent didn't respond — the model returned an error")
})

/** The stored agent strip holds a reason code; this is what the strip says. */
const shownAgentStrip = (): string | null => {
  const shown = useVoiceModeStore.getState().strip
  return shown?.kind === 'agent' ? stripText({ kind: 'agent', reason: shown.reason, provider: shown.provider }) : null
}

test('T-U-095 the tones: failed for a speech failure, an agent failure and nothing heard; cancel and stop are the recording\'s own', async () => {
  const turn = voiceTurn()
  useVoiceModeStore.setState({ transcribing: turn })
  await voiceInternals.bridge.failed(recorded(turn), failure('auth'))
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'speech', failure: { kind: 'auth' } })
  // voiceRuntime plays the failed tone for a recording's failure; the bridge adds none.
  expect(tones.play).not.toHaveBeenCalled()

  await voiceInternals.bridge.completed(recorded(voiceTurn({ id: 'turn-2', sessionId: 'session-2' })), result('   '), false)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'empty' })
  expect(tones.play.mock.calls.map(([name]) => name)).toEqual(['failed'])
  expect(api.agentPrompt).not.toHaveBeenCalled()

  tones.play.mockClear()
  await voiceInternals.bridge.cancelled(recorded(voiceTurn({ id: 'turn-3', sessionId: 'session-3' })))
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'cancelled' })
  await voiceInternals.bridge.completed(recorded(voiceTurn({ id: 'turn-4', sessionId: 'session-4' })), result('Add a bugs child'), true)
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'auto-stop' })
  // The cancel and stop tones are played by the recording itself (REQ-005), not here.
  expect(tones.play).not.toHaveBeenCalled()

  registerVoiceChat(voiceChat('c1'), WS, ROOT)
  await sendToConversation(voiceChat('c1'), WS, ROOT, 'Add a bugs child')
  agentEvents.working('c1'); agentEvents.reply('c1', '', 'error'); agentEvents.settled('c1', 'failed', '500 Internal Server Error {"trace":"abc123"}')
  await settle(80)
  expect(tones.play.mock.calls.map(([name]) => name)).toEqual(['failed'])
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', chatId: 'c1', reason: 'error', text: 'Add a bugs child' })
  expect(shownAgentStrip()).toBe("The voice agent didn't respond — the model returned an error")
})

test('T-U-095 one strip at a time: a new strip replaces the previous one', async () => {
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(10)
  expect(host.querySelectorAll('[data-voice-strip]')).toHaveLength(0)
  showStrip({ kind: 'empty', wsId: WS }); await settle()
  expect([...host.querySelectorAll('[data-voice-strip]')].map(item => item.getAttribute('data-voice-strip'))).toEqual(['empty'])
  showStrip({ kind: 'agent', wsId: WS, chatId: 'c1', reason: 'error', text: 'q' }); await settle()
  expect([...host.querySelectorAll('[data-voice-strip]')].map(item => item.getAttribute('data-voice-strip'))).toEqual(['agent'])
  showStrip({ kind: 'auto-stop', wsId: WS }); await settle()
  expect([...host.querySelectorAll('[data-voice-strip]')].map(item => item.getAttribute('data-voice-strip'))).toEqual(['auto-stop'])
  // It sits between the thread and the composer.
  const conversation = host.querySelector('[data-voice-conversation="c1"]')!
  const order = [...conversation.children].map(child => child.hasAttribute('data-voice-strip') ? 'strip' : child.hasAttribute('data-voice-composer') ? 'composer' : child.hasAttribute('data-voice-thread-empty') ? 'thread' : 'other')
  expect(order.filter(item => item !== 'other')).toEqual(['thread', 'strip', 'composer'])
  // Another workspace's strip is not shown here.
  showStrip({ kind: 'empty', wsId: 'other-workspace' }); await settle()
  expect(host.querySelectorAll('[data-voice-strip]')).toHaveLength(0)
})

test('T-U-095 a successful send clears the strip', async () => {
  showStrip({ kind: 'agent', wsId: WS, chatId: 'c1', reason: 'error', text: 'q' })
  registerVoiceChat(voiceChat('c1'), WS, ROOT)
  await expect(sendToConversation(voiceChat('c1'), WS, ROOT, 'Try again')).resolves.toBe('prompted')
  expect(useVoiceModeStore.getState().strip).toBeNull()
  // A send that throws leaves a strip, with the words kept for Retry.
  api.agentPrompt.mockRejectedValueOnce(new Error('fetch failed ECONNRESET'))
  await expect(sendToConversation(voiceChat('c1'), WS, ROOT, 'And again')).resolves.toBe('failed')
  expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', reason: 'network', text: 'And again' })
  expect(shownAgentStrip()).toBe("The voice agent didn't respond — couldn't reach the model's provider")
  expect(tones.play.mock.calls.map(([name]) => name)).toEqual(['failed'])
})

test('T-U-095 a tool failure with the agent up shows no strip: the reply explains it', async () => {
  registerVoiceChat(voiceChat('c1'), WS, ROOT)
  await sendToConversation(voiceChat('c1'), WS, ROOT, 'Add a bugs child')
  agentEvents.working('c1')
  agentEvents.tool('c1', 't1', 'map_apply', { map: 'missing' }, 'error')
  agentEvents.reply('c1', "I couldn't find that map, so nothing was added.")
  agentEvents.settled('c1')
  await settle(80)
  expect(useVoiceModeStore.getState().strip).toBeNull()
  expect(tones.play.mock.calls.map(([name]) => name)).toEqual(['finished'])
  expect(useCodingStore.getState().panels[panelOf('c1')].messages.some(message => message.type === 'tool' && message.status === 'error')).toBe(true)
})

test('a failure the agent host reports is told by its code, and its process output read like provider text', () => {
  const info = (code: AgentFailureCode, params?: Record<string, string | number>) => agentFailure(code, params)
  expect(plainAgentReason(undefined, info('modelGone', { provider: 'google', model: 'gemini' }))).toBe('model-gone')
  expect(plainAgentReason(undefined, info('processExited', { code: 1 }))).toBe('stopped')
  expect(plainAgentReason(undefined, info('processExited', { code: 1, detail: 'TypeError: x is undefined' }))).toBe('stopped')
  expect(plainAgentReason(undefined, info('processExited', { code: 1, detail: '401 Unauthorized' }))).toBe('sign-in')
  expect(plainAgentReason(undefined, info('piExited', { code: 9, detail: 'killed' }))).toBe('stopped')
  for (const code of ['processEnded', 'noSession', 'queuedSessionEnded', 'sessionEndedBeforeQueue', 'piExitedDuringStartup'] as const) expect(plainAgentReason(undefined, info(code)), code).toBe('stopped')
  expect(plainAgentReason(undefined, info('piTimeout', { command: 'prompt' }))).toBe('network')
  expect(plainAgentReason(undefined, info('rateLimited'))).toBe('rate-limit')
  for (const code of ['agentError', 'piStopped', 'piStartupCancelled', 'startFailedNewChat', 'authFailed', 'stopped'] as const) expect(plainAgentReason(undefined, info(code)), code).toBe('error')
  // The wording of a host failure selects nothing on its own.
  expect(plainAgentReason('Process ended')).toBe('error')
  expect(plainAgentReason('No agent session for panel p1')).toBe('error')
})

describe('a voice model whose provider sign-in has expired', () => {
  const expire = (health: 'needsReauth' | 'ok') => {
    const provider = 'anthropic'
    useSettingsStore.setState({ voiceModel: { provider, id: 'claude-sonnet-4-6' } } as never)
    useProviderReadinessStore.setState({ verifications: { [provider]: { id: provider, health } } })
    return provider
  }
  // Pi refuses a signed-out provider's model, and main calls that modelGone.
  const refused = () => Object.assign(new Error('Model is no longer available. Choose another model.'), { code: 'modelGone' })

  it('says the sign-in expired and offers Reconnect, not "model no longer available"', async () => {
    const provider = expire('needsReauth')
    registerVoiceChat(voiceChat('c1'), WS, ROOT)
    api.agentPrompt.mockRejectedValueOnce(refused())
    await expect(sendToConversation(voiceChat('c1'), WS, ROOT, 'Add a bugs child')).resolves.toBe('failed')
    expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', reason: 'sign-in', provider, text: 'Add a bugs child' })
    expect(shownAgentStrip()).toBe(`The voice agent didn't respond — your ${provider} sign-in has expired`)
    // Still listed by the app: only Pi refuses it.
    api.agentListModels.mockResolvedValue([{ ...MODEL, provider, id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }])
    const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
    await settle(20)
    const line = host.querySelector('[data-voice-strip="agent"]')!
    expect(buttons(line)).toEqual(['Reconnect', 'Retry'])
    useUIStore.setState({ showSettings: false, settingsTarget: null })
    click(line.querySelector('[data-voice-reconnect]'))
    expect(useUIStore.getState()).toMatchObject({ showSettings: true, settingsTarget: { screen: 'global', section: 'connections', anchor: 'ai-models' } })
  })

  it('reads the same when the turn settles as failed', async () => {
    const provider = expire('needsReauth')
    registerVoiceChat(voiceChat('c1'), WS, ROOT)
    await sendToConversation(voiceChat('c1'), WS, ROOT, 'Add a bugs child')
    agentEvents.working('c1'); agentEvents.settled('c1', 'failed', 'Model is no longer available. Choose another model.')
    await settle(80)
    expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', reason: 'sign-in', provider })
  })

  it('keeps "model no longer available" while the sign-in works', async () => {
    expire('ok')
    registerVoiceChat(voiceChat('c1'), WS, ROOT)
    api.agentPrompt.mockRejectedValueOnce(refused())
    await sendToConversation(voiceChat('c1'), WS, ROOT, 'Add a bugs child')
    expect(useVoiceModeStore.getState().strip).toMatchObject({ kind: 'agent', reason: 'model-gone' })
    expect(useVoiceModeStore.getState().strip).not.toHaveProperty('provider')
    expect(buttons(strip({ kind: 'agent', reason: 'model-gone' }))).toEqual(['Retry'])
  })

  it('a sign-in failure with no known provider keeps the general words and still offers Reconnect', () => {
    const line = strip({ kind: 'agent', reason: 'sign-in' })
    expect(line.querySelector('[data-voice-strip-text]')!.textContent).toBe("The voice agent didn't respond — the model's provider rejected the sign-in")
    expect(buttons(line)).toEqual(['Reconnect', 'Retry'])
  })
})
