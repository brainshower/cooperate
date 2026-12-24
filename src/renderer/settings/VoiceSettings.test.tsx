import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { useSettingsStore } from '../stores/settingsStore'
const run = vi.hoisted(() => ({ real: false,
  result: { transcript: 'hello voice', service: 'deepgram', model: 'nova-3', audioMs: 3000, firstWordMs: 12 as number | undefined, finalizeMs: 10 } }))
// `run.real` puts the shipped pipeline and recorder behind the Test button.
vi.mock('../voice/recordingPipeline', async (importActual) => {
  const actual = await importActual<typeof import('../voice/recordingPipeline')>()
  class Fake { start = async () => {}; finish = async () => run.result; cancel = async () => {}; release = async () => {} }
  return { SpeechRecording: function (settings: typeof DEFAULT_SETTINGS, mode: 'test') { return run.real ? new actual.SpeechRecording(settings, mode) : new Fake() } }
})
vi.mock('../voice/tones', () => ({ playTone: vi.fn() }))
const hostOs = vi.hoisted(() => ({ mac: false }))
vi.mock('../lib/platform', () => ({ get IS_MAC() { return hostOs.mac } }))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: vi.fn() }))
vi.mock('../voice/recorder', async (importActual) => {
  const actual = await importActual<typeof import('../voice/recorder')>()
  class Fake { start = async () => {}; stop = async () => {} }
  return { ...actual, VoiceRecorder: function () { return run.real ? new actual.VoiceRecorder() : new Fake() } }
})
import { VoiceSettings } from './VoiceSettings'
import { playTone } from '../voice/tones'
import { Blob as NodeBlob } from 'node:buffer'
import { fakeMedia, FakeAudioContext, FakeMediaRecorder } from '../voice/__tests__/fakeMedia'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement; let root: Root
let status = { deepgram: 'stored', groq: 'missing' }
let models = [{ provider: 'test', id: 'brain', label: 'Test brain', reasoning: false, contextWindow: 0 }]
let permission = 'granted'
let change: () => void
const apiAccesses: string[] = []
const save = vi.fn(async () => { status.groq = 'stored' })
const remove = vi.fn(async () => { status.groq = 'missing' })
const settingsSet = vi.fn(async () => {})
const voiceLogTurn = vi.fn(async () => {})
let devices = [{ kind: 'audioinput', deviceId: 'default', label: 'Test mic' }]
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useSettingsStore.setState({ ...DEFAULT_SETTINGS })
  status = { deepgram: 'stored', groq: 'missing' }; permission = 'granted'; run.real = false; hostOs.mac = false
  devices = [{ kind: 'audioinput', deviceId: 'default', label: 'Test mic' }]
  models = [{ provider: 'test', id: 'brain', label: 'Test brain', reasoning: false, contextWindow: 0 }]
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    voiceKeyStatus: async () => ({ ...status }), voiceMicAccess: async () => permission,
    voiceRequestMicAccess: async () => permission, agentListModels: async () => models,
    onVoiceKeyStatusChanged: (fn: () => void) => { change = fn; return () => {} }, onAuthChanged: () => () => {},
    authSaveApiKey: save, authDelete: remove, settingsSet, voiceLogTurn,
  } })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: async () => devices,
    addEventListener: () => {}, removeEventListener: () => {},
  } })
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  vi.clearAllMocks()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const render = async () => { await act(async () => root.render(<VoiceSettings />)) }
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.includes(text))!
test('T-U-029 T-U-030 renders ordered searchable rows and the active stack', async () => {
  await render()
  for (const text of ['Test mic', 'Deepgram Nova-3', 'Test brain', 'Text', '✓ Ready']) expect(host.textContent).toContain(text)
  for (const text of ['Microphone', 'Speech', 'Model', 'Replies', 'Troubleshooting', 'Shortcuts', 'Play "failed"', 'Play "needs you"']) expect(host.textContent).toContain(text)
  const rows = [...host.querySelectorAll('[data-srow]')].map((r) => r.textContent)
  const order = ['Using now', 'Speech services', 'Show words as you speak', 'Test', 'Voice model', 'Send immediately', 'Play sounds', 'Finished chime', 'Other tones', 'Input device', 'Voice mode', 'Dictation']
  expect(rows).toHaveLength(order.length)
  order.forEach((label, i) => expect(rows[i]).toMatch(new RegExp('^' + label.replace(/[()]/g, '\\$&'))))
})
test('T-U-031 reports the first missing prerequisite in the specified order', async () => {
  status.deepgram = 'missing'; models = []; permission = 'denied'
  await render(); expect(host.textContent).toContain('No Deepgram key — set it up in Connections')
  status.deepgram = 'stored'; await act(async () => change())
  expect(host.textContent).toContain('No model — connect a provider')
  models = [{ provider: 'test', id: 'brain', label: 'Test brain', reasoning: false, contextWindow: 0 }]
  await act(async () => change()); expect(host.textContent).toContain('Microphone blocked')
})
test('has no key fields: speech credentials are entered only in Connections', async () => {
  await render()
  expect(host.querySelector('input[type="password"]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
})

test('T-U-028 previews the chosen finished chime', async () => {
  await render(); await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Play')!.click())
  // The Play sounds toggle is a separate, unlabelled control; preview has explicit text.
  expect(playTone).toHaveBeenCalledWith('finished', { enabled: true, chime: 'soft' })
  const select = [...host.querySelectorAll('select')].find(s => s.querySelector('option[value="wood"]'))!
  expect([...select.options].map(o => o.value)).toStrictEqual(['soft', 'bright', 'wood'])
  await act(async () => { select.value = 'bright'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(playTone).toHaveBeenLastCalledWith('finished', { enabled: true, chime: 'bright' })
})
const runTest = async () => {
  await act(async () => button('Test speech to text').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
}
test('T-U-034 shows an empty test result and persists nothing: no settings write, no log row, gone after remount', async () => {
  vi.useFakeTimers(); run.result.transcript = ''
  try {
    await render(); await runTest()
    expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe("Didn't hear anything. Check your microphone and try again.")
    expect(host.querySelector('[data-voice-test-result]')!.className).toContain('text-status-failed')
    expect(settingsSet).not.toHaveBeenCalled(); expect(voiceLogTurn).not.toHaveBeenCalled()
    expect(JSON.stringify(useSettingsStore.getState())).not.toContain("Didn't hear anything. Check your microphone and try again.")
    act(() => root.unmount()); root = createRoot(host)
    await render()
    expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('')
  } finally { run.result.transcript = 'hello voice' }
})
test('T-U-034 labels the time by what was measured: first word when there is one, otherwise transcription', async () => {
  vi.useFakeTimers()
  try {
    await render(); await runTest()
    expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('Last test: "hello voice" · first word 12 ms · Deepgram')
    expect(host.querySelector('[data-voice-test-result]')!.className).toContain('text-secondary')
    run.result.firstWordMs = undefined
    await runTest()
    expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('Last test: "hello voice" · transcribed in 10 ms · Deepgram')
  } finally { run.result.firstWordMs = 12 }
})
test('T-U-035 a Test through the shipped pipeline calls only speech channels: no turn-log row, nothing to any agent', async () => {
  vi.useFakeTimers(); run.real = true
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { ...fakeMedia(), addEventListener: () => {}, removeEventListener: () => {} } })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder); vi.stubGlobal('AudioContext', FakeAudioContext); vi.stubGlobal('Blob', NodeBlob)
  const called: string[] = []
  const api = { ...window.electronAPI, voiceStart: async () => null, voiceAudio: async () => {}, voiceFinalize: async () => run.result,
    voiceRelease: async () => {}, voiceCancel: async () => ({ partial: '' }), voiceHalt: async () => {}, voiceRetry: async () => run.result,
    agentSendMessage: async () => {}, codingSend: async () => {} }
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: new Proxy(api, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      return typeof value !== 'function' ? value : (...args: unknown[]) => { called.push(String(key)); return value(...args) }
    },
  }) })
  await render(); await runTest()
  expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('Last test: "hello voice" · first word 12 ms · Deepgram')
  expect([...new Set(called)].sort()).toStrictEqual(['agentListModels', 'onAuthChanged', 'onVoiceKeyStatusChanged', 'voiceAudio', 'voiceFinalize',
    'voiceKeyStatus', 'voiceMicAccess', 'voiceRelease', 'voiceRequestMicAccess', 'voiceStart'])
  expect(voiceLogTurn).not.toHaveBeenCalled(); expect(settingsSet).not.toHaveBeenCalled()
})
test('phase17 Voice Using now line composes mic, service, model and thinking level, then Text', async () => {
  devices = [{ kind: 'audiooutput', deviceId: 'out', label: 'Studio speakers' }, { kind: 'audioinput', deviceId: 'default', label: 'Test mic' }]
  models = [{ provider: 'test', id: 'brain', label: 'Reasoning brain', reasoning: true, thinkingLevels: ['minimal', 'low', 'high'], contextWindow: 0 } as (typeof models)[number]]
  await render()
  const active = host.querySelector('.voice-active')!
  expect([...active.children].map((el) => el.textContent)).toStrictEqual(['Using now', 'MicrophoneTest mic', '→', 'SpeechDeepgram Nova-3', '→',
    'ModelReasoning brain · thinking minimal', '→', 'RepliesText', '✓ Ready'])
  expect(active.textContent).not.toContain('Studio speakers')
})

test('T-U-026 previews both attention tones without changing the finished variant', async () => {
  await render()
  await act(async () => button('Play "failed"').click())
  expect(playTone).toHaveBeenLastCalledWith('failed', { enabled: true, chime: 'soft' })
  await act(async () => button('Play "needs you"').click())
  expect(playTone).toHaveBeenLastCalledWith('needs-you', { enabled: true, chime: 'soft' })
  expect(useSettingsStore.getState().voiceFinishedChime).toBe('soft')
})

test.each([
  { name: 'existing file', result: { status: 'ok', isFile: true, isDirectory: false }, enabled: true },
  { name: 'missing file', result: { status: 'missing' }, enabled: false },
  { name: 'denied access', result: { status: 'denied' }, enabled: false },
  { name: 'directory', result: { status: 'ok', isFile: false, isDirectory: true }, enabled: false },
  { name: 'unexpected rejection', result: new Error('unexpected probe failure'), enabled: false },
])('T-U-029 probes the log within the selected workspace filesystem scope: $name', async ({ result, enabled }) => {
  const { useAppStore } = await import('../stores/appStore')
  const previous = useAppStore.getState()
  const fsStat = vi.fn()
  const fsProbe = vi.fn(async () => { if (result instanceof Error) throw result; return result })
  Object.assign(window.electronAPI, { fsStat, fsProbe })
  useAppStore.setState({ selectedWorkspaceId:'voice-log-workspace', workspaces:[{ id:'voice-log-workspace', rootPath:'/workspace' } as (typeof previous.workspaces)[number]] })
  try {
    const { WorkspaceSettings } = await import('./WorkspaceSettings')
    await act(async () => root.render(<WorkspaceSettings workspaceId="voice-log-workspace" section="voice" />))
    expect(fsProbe).toHaveBeenCalledWith('/workspace/.cooperate/voice/turns.jsonl', 'voice-log-workspace')
    expect(fsStat).not.toHaveBeenCalled()
    expect(button('Open log').disabled).toBe(!enabled)
  } finally { await act(async () => useAppStore.setState({ selectedWorkspaceId:previous.selectedWorkspaceId, workspaces:previous.workspaces })) }
})

test('T-U-046 Keys reflects rebound and disabled shortcuts immediately', async () => {
  const {storedShortcut,detectShortcutPlatform}=await import('../../shared/types')
  const platform=detectShortcutPlatform()
  await render()
  await act(async()=>useSettingsStore.setState({customShortcuts:{voiceNew:{...storedShortcut('q'),platform},voiceContinue:{...storedShortcut('w'),platform},dictate:{...storedShortcut(''),platform}}}))
  expect([...host.querySelectorAll('kbd')].map(el=>el.textContent)).toStrictEqual(['Q','W','Not set'])
})

test('provider diagnostic tests bypass fallback without changing the selected service', async () => {
  vi.useFakeTimers(); run.real = true; status.groq = 'stored'
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'deepgram' }, { service: 'groq' }] })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { ...fakeMedia(), addEventListener: () => {}, removeEventListener: () => {} } })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder); vi.stubGlobal('AudioContext', FakeAudioContext); vi.stubGlobal('Blob', NodeBlob)
  const start = vi.fn(async () => null)
  Object.assign(window.electronAPI, { voiceStart: start, voiceAudio: async () => {}, voiceFinalize: async () => ({ ...run.result, service: 'groq' }),
    voiceRelease: async () => {}, voiceCancel: async () => ({ partial: '' }), voiceDiagnostics: async () => ({ appVersion: 'test', attempts: [] }) })
  await render()
  await act(async () => { const details = host.querySelector('[data-voice-diagnostics]') as HTMLDetailsElement; details.open = true; details.dispatchEvent(new Event('toggle')) })
  await act(async () => button('Test Groq').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ chain: [{ service: 'groq' }], mode: 'test' }))
  expect(useSettingsStore.getState()).toMatchObject({ voiceSpeechChain: [{ service: 'deepgram' }, { service: 'groq' }] })
  expect(host.querySelector('[data-voice-test-result]')!.textContent).toContain('Groq')
})
test('diagnostics show request details and copy only sanitized report data', async () => {
  const attempt = { id: 'request-1', at: new Date().toISOString(), service: 'deepgram', stage: 'stream', durationMs: 30, outcome: 'failed', failure: 'network', networkCode: 'ENOTFOUND' }
  const read = vi.fn(async () => ({ appVersion: '1.6.1', attempts: [attempt] }))
  const copy = vi.fn(async (_text: string) => {})
  let changed!: () => void
  Object.assign(window.electronAPI, { voiceDiagnostics: read, terminalClipboardWrite: copy,
    onVoiceDiagnosticsChanged: (callback: () => void) => { changed = callback; return () => {} } })
  await render()
  await act(async () => { const details = host.querySelector('[data-voice-diagnostics]') as HTMLDetailsElement; details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(host.textContent).toContain('ENOTFOUND')
  expect(host.textContent).toContain('Check your connection, DNS, VPN, or proxy')
  await act(async () => changed())
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => button('Copy diagnostic report').click())
  expect(JSON.parse(copy.mock.calls[0][0] as string)).toMatchObject({ appVersion: '1.6.1', chain: [{ service: 'deepgram' }], credentials: status, attempts: [attempt] })
  expect(host.textContent).toContain('Copied diagnostic report')
})

const NOTHING_SET_UP = 'To use voice, set up a speech service: a Deepgram or Groq key, or a model server with speech models.'
const picker = (name: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!

test('phase17 T-I-036 T-I-011 keys and log controls stay out of Voice; nothing set up shows the notice and a disabled chain', async () => {
  const { useUIStore } = await import('../stores/uiStore')
  const openSettings = vi.fn()
  const previousOpen = useUIStore.getState().openSettings
  useUIStore.setState({ openSettings })
  try {
    status = { deepgram: 'missing', groq: 'missing' }
    await render()
    expect(host.querySelector('input[type="password"]')).toBeNull()
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim())
    expect(labels.filter((label) => label?.startsWith('Remove'))).toStrictEqual([])
    expect(host.textContent).not.toContain('Open log')
    expect(host.textContent).not.toContain('Keep a voice log')
    const notice = [...host.querySelectorAll<HTMLElement>('.settings-notice')]
      .find((el) => el.textContent?.includes(NOTHING_SET_UP))!
    expect(notice.getAttribute('role')).toBeNull()
    expect(notice.className).not.toMatch(/settings-notice-(warning|error)/)
    expect(notice.className).toContain('settings-notice-neutral')
    const disabledRows = host.querySelector('.voice-rows-disabled')!
    expect(disabledRows.querySelectorAll('[data-srow]')).toHaveLength(3)
    // The chain has nothing to choose: one disabled Primary, no fallbacks to add.
    expect(picker('Primary speech service').disabled).toBe(true)
    expect([...picker('Primary speech service').options].map((o) => o.text)).toStrictEqual(['No speech service set up'])
    expect(host.querySelectorAll('[data-speech-slot]')).toHaveLength(1)
    expect(button('Add fallback')).toBeUndefined()
    expect(button('Test speech to text').disabled).toBe(true)
    const setup = [...notice.querySelectorAll('button')]
      .find((b) => b.textContent === 'Set up in Connections')!
    act(() => setup.click())
    expect(openSettings).toHaveBeenCalledWith({
      screen: 'global',
      section: 'connections',
      anchor: 'voice',
    })

    // A keyless model server with speech models is enough to be set up.
    status = { deepgram: 'missing', groq: 'missing', endpoints: [{ id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small'], hasKey: false }] } as typeof status
    await act(async () => change())
    expect(host.textContent).not.toContain(NOTHING_SET_UP)
    expect(host.querySelector('.voice-rows-disabled')).toBeNull()
    expect(picker('Primary speech service').disabled).toBe(false)
  } finally {
    useUIStore.setState({ openSettings: previousOpen })
  }
})

test('T-I-011 Using now and Test follow the Primary: an endpoint\'s name and model, and its after-stop timing', async () => {
  vi.useFakeTimers()
  const original = run.result
  status = { deepgram: 'stored', groq: 'missing', endpoints: [{ id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small'], hasKey: false }] } as typeof status
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }, { service: 'deepgram' }] })
  try {
    await render()
    const active = host.querySelector('.voice-active')!
    expect(active.textContent).toContain('SpeechSpeech box · speech-model-small')
    expect(active.textContent).toContain('✓ Ready')
    expect(host.textContent).toContain('Records 3 seconds with the primary service and shows what it heard and how fast.')
    run.result = { ...original, service: 'speech-server', serviceLabel: 'Speech box', model: 'speech-model-small', firstWordMs: undefined, finalizeMs: 412 } as unknown as typeof original
    await runTest()
    expect(host.querySelector('[data-voice-test-result]')!.textContent)
      .toBe('Last test: "hello voice" · transcribed in 412 ms · Speech box')
  } finally { run.result = original }
})

test('T-I-011 an unusable Primary is not Ready and cannot be tested; a missing key names the service', async () => {
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'speech-server', endpointId: 'custom-openai-gone', model: 'speech-model-small' }, { service: 'deepgram' }] })
  await render()
  const active = host.querySelector('.voice-active')!
  expect(active.textContent).toContain('SpeechRemoved server · speech-model-small')
  expect(active.textContent).toContain('Primary speech service is skipped — choose another')
  expect(button('Test speech to text').disabled).toBe(true)
  await act(async () => useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }] }))
  expect(active.textContent).toContain('No Groq key — set it up in Connections')
  expect(button('Test speech to text').disabled).toBe(true)
})

test('phase17 T-I-037 Test: idle → recording with Cancel → result, and its failure texts', async () => {
  vi.useFakeTimers()
  const original = run.result
  try {
    await render()
    const resultText = () => host.querySelector<HTMLElement>('[data-voice-test-result]')!
    expect(button('Test speech to text')).toBeTruthy()
    expect(resultText().textContent).toBe('')
    await act(async () => button('Test speech to text').click())
    expect(resultText().textContent).toBe('Recording… 1')
    expect(button('Cancel')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    expect(resultText().textContent).toBe('Last test: "hello voice" · first word 12 ms · Deepgram')
    expect(button('Test speech to text')).toBeTruthy()

    const rejected = { kind: 'auth', service: 'deepgram', reason: 'rejected' }
    run.result = rejected as unknown as typeof original
    await runTest()
    expect(resultText().textContent)
      .toBe("Deepgram didn't accept your key. Replace it in Connections.")

    run.result = { ...original, transcript: '' }
    await runTest()
    expect(resultText().textContent)
      .toBe("Didn't hear anything. Check your microphone and try again.")
  } finally {
    run.result = original
  }
})

test('phase17 T-I-037 Cancel during a Test recording sends nothing for transcription', async () => {
  vi.useFakeTimers(); run.real = true
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    ...fakeMedia(), addEventListener: () => {}, removeEventListener: () => {},
  } })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder); vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('Blob', NodeBlob)
  const finalize = vi.fn(async () => run.result)
  const cancelSession = vi.fn(async () => ({ partial: '' }))
  Object.assign(window.electronAPI, { voiceStart: async () => null, voiceAudio: async () => {},
    voiceFinalize: finalize, voiceRelease: async () => {}, voiceCancel: cancelSession })
  await render()
  await act(async () => button('Test speech to text').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(host.querySelector('[data-voice-test-result]')!.textContent).toMatch(/^Recording…/)
  await act(async () => button('Cancel').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(cancelSession).toHaveBeenCalledOnce()
  expect(finalize).not.toHaveBeenCalled()
  expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('')
  expect(button('Test speech to text')).toBeTruthy()
})

/** Puts the shipped recorder behind Voice with a fake microphone stack. */
function realMicrophone() {
  run.real = true
  const media = fakeMedia()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    ...media, enumerateDevices: async () => devices,
    addEventListener: () => {}, removeEventListener: () => {},
  } })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder); vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('Blob', NodeBlob)
  return media
}

test('phase17 T-I-038 opening Voice asks for no mic access until Test; granted starts the meter', async () => {
  vi.useFakeTimers()
  const media = realMicrophone()
  permission = 'not-determined'
  const request = vi.fn(async () => { permission = 'granted'; return permission })
  Object.assign(window.electronAPI, { voiceRequestMicAccess: request, voiceStart: async () => null,
    voiceAudio: async () => {}, voiceFinalize: async () => run.result, voiceRelease: async () => {},
    voiceCancel: async () => ({ partial: '' }) })
  await render()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(request).not.toHaveBeenCalled()
  expect(media.getUserMedia).not.toHaveBeenCalled()
  expect(host.querySelector('[data-voice-meter]')!.getAttribute('data-voice-meter')).toBe('0')
  await act(async () => button('Test speech to text').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(request).toHaveBeenCalledOnce()
  expect(media.getUserMedia).toHaveBeenCalled()

  act(() => root.unmount()); root = createRoot(host)
  media.getUserMedia.mockClear(); request.mockClear()
  await render()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(request).not.toHaveBeenCalled()
  expect(media.getUserMedia).toHaveBeenCalledOnce()
  const meter = host.querySelector('[data-voice-meter]')!.getAttribute('data-voice-meter')
  expect(Number(meter)).toBeGreaterThan(0)
})

test('phase17 T-I-039 an unplugged chosen mic says so and the meter uses the default device', async () => {
  const media = realMicrophone()
  useSettingsStore.setState({ voiceInputDeviceId: 'unplugged-mic' })
  await render()
  await act(async () => { await Promise.resolve() })
  expect(host.textContent).toContain(
    "Your chosen microphone isn't connected, so the system default is used."
  )
  expect(media.getUserMedia).toHaveBeenCalledWith({ audio: true })
  const chosen = { audio: { deviceId: { exact: 'unplugged-mic' } } }
  expect(media.getUserMedia).not.toHaveBeenCalledWith(chosen)
})

test.each([
  { os: 'darwin', mac: true },
  { os: 'win32 or linux', mac: false },
])('phase17 T-I-039 a blocked mic offers Open System Settings only on macOS: $os', async ({ mac }) => {
  hostOs.mac = mac
  permission = 'denied'
  const openMic = vi.fn(async () => true)
  Object.assign(window.electronAPI, { voiceOpenMicSettings: openMic })
  await render()
  const open = [...host.querySelectorAll('button')]
    .find((b) => b.textContent === 'Open System Settings')
  if (!mac) {
    expect(open).toBeUndefined()
    return
  }
  await act(async () => open!.click())
  expect(openMic).toHaveBeenCalledOnce()
})

// Voice Models Plan §7 Decision 7a (GAP-011): Troubleshooting tests every speech service set up,
// in the chain or not, and marks the chain's slots.
test('T-I-020 Troubleshooting lists the chain with its slots, then every other service set up, each with a Test; the copied report lists both', async () => {
  status = { deepgram: 'stored', groq: 'stored', endpoints: [{ id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small', 'speech-model-large'], hasKey: false }] } as typeof status
  const large = { service: 'speech-server' as const, endpointId: 'custom-openai-speech-box', model: 'speech-model-large' }
  useSettingsStore.setState({ voiceSpeechChain: [large, { service: 'groq' }] })
  const copy = vi.fn(async (_text: string) => {})
  Object.assign(window.electronAPI, { voiceDiagnostics: async () => ({ appVersion: 'test', attempts: [] }), terminalClipboardWrite: copy })
  await render()
  await act(async () => { const details = host.querySelector('[data-voice-diagnostics]') as HTMLDetailsElement; details.open = true; details.dispatchEvent(new Event('toggle')) })
  const rows = [...host.querySelectorAll<HTMLElement>('[data-voice-diagnostics-service]')]
  expect(rows.map((row) => row.querySelector('span')!.textContent)).toStrictEqual([
    'Speech box · speech-model-largePrimary', 'GroqFallback 1', 'Deepgram', 'Speech box · speech-model-small'])
  expect(rows.map((row) => row.dataset.voiceDiagnosticsSlot)).toStrictEqual(['Primary', 'Fallback 1', undefined, undefined])
  // A service outside the chain can be tested too.
  expect(rows.map((row) => row.querySelector('button')!.getAttribute('aria-label'))).toStrictEqual([
    'Test Speech box · speech-model-large', 'Test Groq', 'Test Deepgram', 'Test Speech box · speech-model-small'])
  expect(rows.every((row) => row.querySelector('button')!.textContent === 'Test')).toBe(true)
  expect(rows.every((row) => !row.querySelector('button')!.disabled)).toBe(true)
  await act(async () => button('Copy diagnostic report').click())
  const report = JSON.parse(copy.mock.calls[0][0] as string)
  expect(report.chain).toStrictEqual([large, { service: 'groq' }])
  expect(report.services).toStrictEqual([
    { ...large, name: 'Speech box · speech-model-large', slot: 'Primary', usable: true },
    { service: 'groq', name: 'Groq', slot: 'Fallback 1', usable: true },
    { service: 'deepgram', name: 'Deepgram', slot: null, usable: true },
    { service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small', name: 'Speech box · speech-model-small', slot: null, usable: true },
  ])
})
test('T-I-020 a chain entry that can\'t be used stays listed with its slot and no Test; a service not set up is not listed', async () => {
  status = { deepgram: 'missing', groq: 'stored' }
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'deepgram' }] })
  Object.assign(window.electronAPI, { voiceDiagnostics: async () => ({ appVersion: 'test', attempts: [] }) })
  await render()
  await act(async () => { const details = host.querySelector('[data-voice-diagnostics]') as HTMLDetailsElement; details.open = true; details.dispatchEvent(new Event('toggle')) })
  const rows = [...host.querySelectorAll<HTMLElement>('[data-voice-diagnostics-service]')]
  expect(rows.map((row) => row.dataset.voiceDiagnosticsService)).toStrictEqual(['deepgram', 'groq'])
  expect(rows.map((row) => row.querySelector('button')!.disabled)).toStrictEqual([true, false])
})

// GAP-004: each opening of Voice settings reads the speech servers' models fresh, once.
test('T-I-023 Voice settings asks the main process to refresh speech models once per opening, not on each status change', async () => {
  const refreshModels = vi.fn(async () => {})
  Object.assign(window.electronAPI, { voiceSpeechModelsRefresh: refreshModels })
  await render()
  expect(refreshModels).toHaveBeenCalledTimes(1)
  expect(refreshModels).toHaveBeenCalledWith()
  await act(async () => change())
  expect(refreshModels).toHaveBeenCalledTimes(1)
  await act(async () => root.render(<VoiceSettings visible={false} />))
  await act(async () => root.render(<VoiceSettings visible />))
  expect(refreshModels).toHaveBeenCalledTimes(2)
})

const liveWords = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show words as you speak"]')!
test('T-I-012 Show words as you speak: on and off with a Primary that can, saved per computer', async () => {
  status = { deepgram: 'stored', groq: 'stored' }
  await render()
  expect(host.textContent).toContain('Dictation types where your cursor is while you talk, and corrects the text when you stop.')
  expect(liveWords().disabled).toBe(false)
  // Deepgram as Primary: no note, no reason.
  expect(host.querySelector('[data-live-words-note]')).toBeNull()
  expect(liveWords().getAttribute('aria-checked')).toBe('false')
  await act(async () => liveWords().click())
  expect(useSettingsStore.getState().voiceLiveWords).toBe(true)
  expect(settingsSet).toHaveBeenCalledWith('voiceLiveWords', true)
  expect(host.querySelector('[data-live-words-reason]')).toBeNull()
})
// Plan §7 Decision 14: available while any service in the chain can show words; unavailable,
// with the reason, only when none can.
test('T-I-012 with Groq the only service it is unavailable, says why, and keeps the saved choice', async () => {
  status = { deepgram: 'stored', groq: 'stored' }
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }], voiceLiveWords: true })
  await render()
  expect(liveWords().disabled).toBe(true)
  expect(liveWords().getAttribute('aria-checked')).toBe('true')
  expect(host.querySelector('[data-live-words-reason]')!.textContent)
    .toBe('Unavailable with Groq: it sends text after you stop. Add Deepgram or a model server to your speech services to use it.')
  expect(host.querySelector('[data-live-words-note]')).toBeNull()
  // The reason replaces the description's last sentence rather than repeating it (DGAP-015).
  const row = host.querySelector('[data-anchor="show-words-as-you-speak"]')!
  expect(row.textContent).toContain('Off: the text arrives once you stop.')
  expect(row.textContent).not.toContain('Needs a speech service that can show words as you speak.')
  expect(host.querySelector('[data-live-words-reason]')!.tagName).toBe('P')
  await act(async () => liveWords().click())
  expect(useSettingsStore.getState().voiceLiveWords).toBe(true)
  expect(settingsSet).not.toHaveBeenCalledWith('voiceLiveWords', expect.anything())
  // A service that can is added as a fallback: the kept choice applies again, with the note.
  await act(async () => useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }] }))
  expect(liveWords().disabled).toBe(false)
  expect(liveWords().getAttribute('aria-checked')).toBe('true')
  expect(host.querySelector('[data-live-words-reason]')).toBeNull()
})
test('T-I-012 with Groq as Primary and a fallback that can, it is available and says words show when that fallback is used', async () => {
  status = { deepgram: 'stored', groq: 'stored' }
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }, { service: 'deepgram' }], voiceLiveWords: false })
  await render()
  expect(liveWords().disabled).toBe(false)
  expect(host.querySelector('[data-live-words-reason]')).toBeNull()
  const note = host.querySelector('[data-live-words-note]')!
  expect(note.textContent).toBe('Groq, your primary, sends text after you stop; words show when a fallback that can is used.')
  expect(note.tagName).toBe('P')
  const row = host.querySelector('[data-anchor="show-words-as-you-speak"]')!
  expect(row.textContent).toContain('Needs a speech service that can show words as you speak.')
  await act(async () => liveWords().click())
  expect(useSettingsStore.getState().voiceLiveWords).toBe(true)
  expect(settingsSet).toHaveBeenCalledWith('voiceLiveWords', true)
  // A Primary that can: no note.
  await act(async () => useSettingsStore.setState({ voiceSpeechChain: [{ service: 'deepgram' }, { service: 'groq' }] }))
  expect(host.querySelector('[data-live-words-note]')).toBeNull()
  expect(host.querySelector('[data-live-words-reason]')).toBeNull()
})
test('T-I-012 a model server Primary can show words', async () => {
  status = { deepgram: 'missing', groq: 'missing', endpoints: [{ id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small'], hasKey: false }] } as typeof status
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }] })
  await render()
  expect(liveWords().disabled).toBe(false)
  expect(host.querySelector('[data-live-words-note]')).toBeNull()
  // As a fallback behind Groq, it makes the setting available too (Decision 14).
  await act(async () => useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }, { service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }] }))
  expect(liveWords().disabled).toBe(false)
  expect(host.querySelector('[data-live-words-note]')).not.toBeNull()
})

// Voice Models Plan §7 Decision 12, Build Spec C-05: Test speech to text shows the words while it
// records when Show words as you speak is on and the Primary can; then its usual result.
test.each([
  { case: 'on, Deepgram Primary', live: true, chain: [{ service: 'deepgram' as const }], shown: true },
  { case: 'off', live: false, chain: [{ service: 'deepgram' as const }], shown: false },
  { case: 'on, Groq Primary', live: true, chain: [{ service: 'groq' as const }, { service: 'deepgram' as const }], shown: false },
])('T-I-026 Test shows the words while it records: $case', async ({ live, chain, shown }) => {
  vi.useFakeTimers(); realMicrophone()
  status = { deepgram: 'stored', groq: 'stored' }
  useSettingsStore.setState({ voiceLiveWords: live, voiceSpeechChain: chain })
  let deliver: ((words: { sessionId: string; seq: number; settled: string; unsettled: string }) => void) | undefined
  const starts: { sessionId: string; liveWords?: boolean }[] = []
  Object.assign(window.electronAPI, {
    voiceStart: async (opts: { sessionId: string; liveWords?: boolean }) => { starts.push(opts); return null },
    voiceAudio: async () => {}, voiceFinalize: async () => run.result, voiceRelease: async () => {}, voiceCancel: async () => ({ partial: '' }),
    onVoiceWords: (fn: typeof deliver) => { deliver = fn; return () => { deliver = undefined } },
  })
  await render()
  await act(async () => button('Test speech to text').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(starts).toHaveLength(1)
  expect(starts[0].liveWords === true).toBe(shown)
  // What main would send while the person speaks, if the recording asked for it.
  await act(async () => deliver?.({ sessionId: starts[0].sessionId, seq: 1, settled: 'testing one', unsettled: 'two three' }))
  const words = host.querySelector('[data-voice-test-words]')
  if (shown) {
    expect(words!.textContent).toBe('testing one two three')
    expect(words!.querySelector('[data-voice-test-unsettled]')!.textContent).toBe('two three')
    expect(host.querySelector('[data-voice-test-result]')).toBeNull()
  } else {
    expect(words).toBeNull()
    expect(host.querySelector('[data-voice-test-result]')!.textContent).toMatch(/^Recording…/)
  }
  // When Test finishes, the usual result line replaces the words.
  await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
  expect(host.querySelector('[data-voice-test-words]')).toBeNull()
  expect(host.querySelector('[data-voice-test-result]')!.textContent).toBe('Last test: "hello voice" · first word 12 ms · Deepgram')
})
