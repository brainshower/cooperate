// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConnectionsSettings } from '../ConnectionsSettings'
import { useSettingsStore } from '../../stores/settingsStore'
import type { AuthProviderStatus } from '../../../shared/types'
import type { SpeechKeyStatus } from '../../../shared/voice'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TITLE = 'Remove your Groq key?'
const CHATS = 'Groq models will also stop working in chats.'
const STOPS = 'Voice will stop working until you set up another speech service.'
const ONLY = `Groq is used as Primary in Voice, and is skipped there until you add a key again. ${STOPS} ${CHATS}`
const FALLBACK = `Groq is used as Fallback 1 in Voice, and is skipped there until you add a key again. ${CHATS}`
const DEFAULT_CHANGES = 'Your default model will change to the first available one.'

let host: HTMLDivElement
let root: Root
let statuses: AuthProviderStatus[]
let keys: SpeechKeyStatus
beforeEach(() => {
  statuses = [{ id: 'groq', method: 'api_key', connected: true, health: 'ok' }]
  keys = { deepgram: 'missing', groq: 'stored' }
  useSettingsStore.setState({
    agentDefaultModel: null,
    voiceSpeechChain: [{ service: 'groq' }],
  })
  Object.assign(window, {
    electronAPI: {
      agentListModels: vi.fn(async () => []),
      authListProviders: vi.fn(async () => [{ id: 'groq', name: 'Groq', kind: 'apiKey' }]),
      authStatus: vi.fn(async () => statuses),
      voiceKeyStatus: vi.fn(async () => keys),
      searchKeyStatus: vi.fn(async () => ({ stored: false })),
      skillsGetToken: vi.fn(async () => ({ hasToken: false })),
      keyHealthStatus: vi.fn(async () => ({})),
      agentCustomModelsGet: vi.fn(async () => []),
      onAuthChanged: () => () => {},
      onVoiceKeyStatusChanged: () => () => {},
      onAuthOAuthEvent: () => () => {},
      authDelete: vi.fn(async () => {}),
      voiceKeyClear: vi.fn(async () => {}),
      authRetry: vi.fn(async () => {}),
      keyCheckCancel: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => {}),
    },
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

// Each case mounts afresh, so the section reads the case's keys and statuses on load.
const render = async () => {
  act(() => root.unmount())
  root = createRoot(host)
  await act(async () => root.render(<ConnectionsSettings />))
}
const button = (scope: Element, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => candidate.textContent === text
  )
const frame = () =>
  act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

async function removeGroq() {
  await render()
  await act(async () => button(host.querySelector('[data-anchor="groq"]')!, 'Remove key')!.click())
  await frame()
}

async function expectDialog(body: string) {
  await removeGroq()
  const open = dialog()
  expect(open?.textContent).toContain(TITLE)
  expect(open?.querySelector('p')?.textContent).toBe(body)
  expect(document.activeElement?.textContent).toBe('Cancel')
  expect(window.electronAPI.authDelete).not.toHaveBeenCalled()
  await act(async () => button(open!, 'Cancel')!.click())
  await frame()
  expect(dialog()).toBeNull()
  expect(window.electronAPI.authDelete).not.toHaveBeenCalled()
}

it('phase17 T-I-143 T-I-010 removing a speech key asks only when the speech chain uses it, naming the slot', async () => {
  // Groq is the Primary and the only entry: voice stops.
  await expectDialog(ONLY)

  // A Deepgram key saved but not in the chain changes nothing: the slot is skipped, never replaced.
  keys = { deepgram: 'stored', groq: 'stored' }
  await expectDialog(ONLY)

  // Groq is Fallback 1 behind a usable Deepgram Primary.
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'deepgram' }, { service: 'groq' }] })
  await expectDialog(FALLBACK)

  // D-7 plus D-3: the default model uses Groq, so D-3's default-model sentence is added.
  useSettingsStore.setState({ agentDefaultModel: { provider: 'groq', model: 'test-model' } })
  await removeGroq()
  expect(dialog()?.querySelector('p')?.textContent).toBe(`${FALLBACK} ${DEFAULT_CHANGES}`)
  expect(document.activeElement?.textContent).toBe('Cancel')
  await act(async () => button(dialog()!, 'Remove key')!.click())
  await frame()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('groq')

  // Voice doesn't use Groq (Deepgram chosen, fallback off) and D-3 doesn't apply: no dialog.
  vi.mocked(window.electronAPI.authDelete).mockClear()
  useSettingsStore.setState({ agentDefaultModel: null, voiceSpeechChain: [{ service: 'deepgram' }] })
  await removeGroq()
  expect(dialog()).toBeNull()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('groq')

  // Removing Deepgram asks when the chain uses it, and says which slot.
  statuses = []
  keys = { deepgram: 'stored', groq: 'missing' }
  await render()
  const deepgram = () => host.querySelector('[data-anchor="deepgram"]')!
  await act(async () => button(deepgram(), 'Remove key')!.click())
  await frame()
  expect(dialog()?.textContent).toContain('Remove your Deepgram API key?')
  expect(dialog()?.querySelector('p')?.textContent).toBe(
    `Deepgram is used as Primary in Voice, and is skipped there until you add a key again. ${STOPS}`)
  expect(window.electronAPI.voiceKeyClear).not.toHaveBeenCalled()
  await act(async () => button(dialog()!, 'Remove key')!.click())
  await frame()
  expect(window.electronAPI.voiceKeyClear).toHaveBeenCalledWith({ service: 'deepgram' })

  // Not in the chain: removed without asking.
  vi.mocked(window.electronAPI.voiceKeyClear).mockClear()
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }] })
  await render()
  await act(async () => button(deepgram(), 'Remove key')!.click())
  await frame()
  expect(dialog()).toBeNull()
  expect(window.electronAPI.voiceKeyClear).toHaveBeenCalledWith({ service: 'deepgram' })
})

const SPEECH_BOX = { id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small', 'speech-model-large'], hasKey: false }

it('T-I-010 the Voice group has a Model servers row: one line per server with speech models, which scrolls to it', async () => {
  keys = { deepgram: 'stored', groq: 'stored', endpoints: [SPEECH_BOX, { id: 'custom-openai-chat-lab', name: 'Chat lab', speechModels: [], hasKey: true }] }
  await render()
  // A stand-in for the endpoint's row in AI models, which the line scrolls to.
  const target = document.createElement('div')
  target.setAttribute('data-endpoint-id', SPEECH_BOX.id)
  host.append(target)
  const voice = host.querySelector('[data-anchor="voice"]')!
  expect([...voice.querySelectorAll('.connection-row h5')].map((el) => el.textContent)).toStrictEqual(['Deepgram', 'Groq', 'Model servers'])
  expect(voice.querySelector(':scope > p')?.textContent).toBe(
    "Optional. Turns your speech into text so you can talk to the AI instead of typing. Set up any of these, then choose the order they're tried in Voice settings.")
  const row = host.querySelector('[data-anchor="speech-model-servers"]')!
  const lines = [...row.querySelectorAll<HTMLButtonElement>('.connection-groq-reference')]
  expect(lines.map((line) => line.textContent)).toStrictEqual(['Speech box: 2 speech models, from AI models ✓'])
  expect(row.querySelector('.connection-help')?.textContent).toBe(
    "Your own servers' speech-to-text models, for example Parakeet or Whisper. Add a server under AI models → Custom endpoint.")
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear()
  act(() => lines[0].click())
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toContain(target)
  expect(target.hasAttribute('data-settings-highlight')).toBe(true)
  // The summary names every speech service set up.
  const details = [...host.querySelectorAll('.connection-summary-detail')].map((el) => el.textContent)
  expect(details).toContain('Deepgram, Groq and Speech box')
  target.remove()
})

it('T-I-010 with no server offering speech models the row says so and the summary counts only keys', async () => {
  keys = { deepgram: 'missing', groq: 'missing', endpoints: [{ id: 'custom-openai-chat-lab', name: 'Chat lab', speechModels: [], hasKey: true }] }
  statuses = []
  await render()
  const row = host.querySelector('[data-anchor="speech-model-servers"]')!
  expect(row.querySelector('.connection-status-missing')?.textContent).toBe('No model server with speech models')
  expect(row.querySelector('.connection-groq-reference')).toBeNull()
  const details = [...host.querySelectorAll('.connection-summary-detail')].map((el) => el.textContent)
  expect(details).toContain('Optional')

  // A keyless server with speech models alone sets voice up.
  keys = { deepgram: 'missing', groq: 'missing', endpoints: [SPEECH_BOX] }
  await render()
  const after = [...host.querySelectorAll('.connection-summary-detail')].map((el) => el.textContent)
  expect(after).toContain('Speech box')
})

it('phase17 T-I-142 a Deepgram key rejected by a real request reads the Deepgram rejected text', async () => {
  keys = { deepgram: 'stored', groq: 'missing' }
  statuses = []
  vi.mocked(window.electronAPI.keyHealthStatus).mockResolvedValue({
    'deepgram:api_key': 'needsAttention',
  })
  await render()
  const deepgram = host.querySelector('[data-anchor="deepgram"]')!
  expect(deepgram.querySelector('.connection-status-attention')?.textContent).toBe(
    "Deepgram didn't accept your key."
  )
  expect(deepgram.textContent).not.toContain("This key wasn't accepted")
  expect(button(deepgram, 'Replace key')).toBeDefined()
  expect(button(deepgram, 'Remove key')).toBeDefined()

  // A healthy saved key shows its purpose line and no rejected text.
  vi.mocked(window.electronAPI.keyHealthStatus).mockResolvedValue({})
  await render()
  const healthy = host.querySelector('[data-anchor="deepgram"]')!
  expect(healthy.textContent).toContain('Transcribes live while you speak.')
  expect(healthy.textContent).not.toContain("didn't accept")
})

it('phase17 T-I-142 Deepgram row and key flow; the Groq reference row scrolls to, highlights or '
  + 'opens the AI models Groq row; one Groq input in the section', async () => {
  const fill = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  Object.assign(window.electronAPI, { voiceKeySet: vi.fn(async () => ({ result: 'saved' })) })
  // Deepgram with no key: its purpose, Not connected and Add key; Save sends the typed key.
  keys = { deepgram: 'missing', groq: 'stored' }
  await render()
  const deepgram = () => host.querySelector('[data-anchor="deepgram"]')!
  expect(deepgram().querySelector('h5')?.textContent).toBe('Deepgram')
  expect(deepgram().textContent).toContain('Transcribes live while you speak.')
  expect(deepgram().textContent).toContain('Not connected')
  act(() => button(deepgram(), 'Add key')!.click())
  const field = deepgram().querySelector('input')!
  expect(field.getAttribute('aria-label')).toBe('Deepgram API key')
  fill(field, 'made-up-deepgram')
  await act(async () => button(deepgram(), 'Save')!.click())
  expect(window.electronAPI.voiceKeySet).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'deepgram', key: 'made-up-deepgram' }))

  // Groq with a key: the reference line scrolls to and highlights the AI models row.
  const voice = () => host.querySelector('[data-anchor="voice"]')!
  const groqRow = () => host.querySelector<HTMLElement>('[data-anchor="groq"]')!
  const reference = voice().querySelector<HTMLButtonElement>('.connection-groq-reference')!
  expect(reference.textContent).toContain('Uses your Groq key from AI models')
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear()
  act(() => reference.click())
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toContain(groqRow())
  expect(groqRow().hasAttribute('data-settings-highlight')).toBe(true)
  expect(host.querySelectorAll('input[aria-label="Groq API key"]').length).toBeLessThanOrEqual(1)

  // Without a Groq key: [Add a Groq key] opens and focuses the AI models row's field.
  keys = { deepgram: 'missing', groq: 'missing' }
  statuses = []
  await render()
  act(() => button(voice(), 'Add a Groq key')!.click())
  await frame()
  const inputs = host.querySelectorAll<HTMLInputElement>('input[aria-label="Groq API key"]')
  expect(inputs).toHaveLength(1)
  expect(groqRow().contains(inputs[0])).toBe(true)
  expect(document.activeElement).toBe(inputs[0])
  expect(voice().querySelector('input')).toBeNull()
})

// Voice Models Plan §7, Decision 8: a Groq key only in the environment is the chat's, not Voice's.
it('T-I-025 a Groq key only in the environment: Voice says it needs a key saved here, and Add opens the Groq key field', async () => {
  statuses = [{ id: 'groq', method: 'env', connected: true, environmentVariable: 'GROQ_API_KEY' }]
  keys = { deepgram: 'missing', groq: 'missing' }
  await render()
  const voice = host.querySelector('[data-anchor="voice"]')!
  const groqRow = [...voice.querySelectorAll('.connection-row')].find((row) => row.querySelector('h5')?.textContent === 'Groq')!
  expect(groqRow.querySelector('.connection-status-missing')?.textContent).toBe(
    "Needs a key saved here. Voice doesn't use the one in your environment.")
  expect(groqRow.querySelector('.connection-groq-reference')).toBeNull()
  // The AI models row keeps the chat's environment key and says voice needs one saved.
  const aiGroq = host.querySelector('[data-anchor="groq"]')!
  expect(aiGroq.textContent).toContain('Using the key from your environment (GROQ_API_KEY)')
  expect(aiGroq.textContent).toContain('Also used for voice once a key is saved here.')
  expect(aiGroq.textContent).not.toContain('Also used for voice.')
  await act(async () => button(groqRow, 'Add a Groq key')!.click())
  expect(aiGroq.querySelector('input')).not.toBeNull()
  // With no key anywhere the plain words stay.
  statuses = []
  await render()
  const plain = [...host.querySelectorAll('[data-anchor="voice"] .connection-row')].find((row) => row.querySelector('h5')?.textContent === 'Groq')!
  expect(plain.querySelector('.connection-status-missing')?.textContent).toBe('No Groq key yet')
})

// Voice Models Plan §7, Decision 10: one phrase for an after-you-stop service, and the same-key
// sentence only when a key saved in AI models is what Voice would use.
it('T-I-025 the Groq row\'s help in its three states: saved, missing, and only in the environment', async () => {
  const groqHelp = () => [...host.querySelectorAll('[data-anchor="voice"] .connection-row')]
    .find((row) => row.querySelector('h5')?.textContent === 'Groq')!.querySelector('.connection-help')?.textContent
  await render()
  expect(groqHelp()).toBe('Text only after you stop.')
  keys = { deepgram: 'missing', groq: 'missing' }
  statuses = []
  await render()
  expect(groqHelp()).toBe('Text only after you stop. Uses the same key as Groq in AI models.')
  statuses = [{ id: 'groq', method: 'env', connected: true, environmentVariable: 'GROQ_API_KEY' }]
  await render()
  const row = [...host.querySelectorAll('[data-anchor="voice"] .connection-row')].find((candidate) => candidate.querySelector('h5')?.textContent === 'Groq')!
  expect(row.querySelector('.connection-status-missing')?.textContent).toBe("Needs a key saved here. Voice doesn't use the one in your environment.")
  expect(groqHelp()).toBe('Text only after you stop.')
  expect(host.querySelector('[data-anchor="voice"]')!.textContent).not.toContain('Transcribes when you finish speaking.')
})

it('T-I-025 removing a saved Groq key while GROQ_API_KEY is also set still asks: Voice loses Groq, chats keep the environment key', async () => {
  statuses = [{ id: 'groq', method: 'api_key', connected: true, health: 'ok', environmentVariable: 'GROQ_API_KEY' }]
  keys = { deepgram: 'missing', groq: 'stored' }
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'groq' }], agentDefaultModel: { provider: 'groq', model: 'test-model' } })
  await removeGroq()
  // No chats sentence and no default-model sentence: both keep working on the environment key.
  expect(dialog()?.querySelector('p')?.textContent).toBe(
    `Groq is used as Primary in Voice, and is skipped there until you add a key again. ${STOPS}`)
  await act(async () => button(dialog()!, 'Remove key')!.click())
  await frame()
  expect(window.electronAPI.authDelete).toHaveBeenCalledWith('groq')
})

// GAP-019: opening Connections reads the speech servers' lists fresh, once, like Voice does.
it('T-I-023 opening Connections asks the main process to refresh speech models once, not on each status change', async () => {
  let statusChanged: () => void = () => {}
  Object.assign(window.electronAPI, {
    voiceSpeechModelsRefresh: vi.fn(async () => {}),
    onVoiceKeyStatusChanged: (fn: () => void) => { statusChanged = fn; return () => {} },
  })
  await render()
  expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledTimes(1)
  expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledWith()
  keys = { deepgram: 'missing', groq: 'stored', endpoints: [SPEECH_BOX] }
  await act(async () => statusChanged())
  expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledTimes(1)
  expect(host.querySelector('[data-anchor="speech-model-servers"] .connection-groq-reference')?.textContent).toBe('Speech box: 2 speech models, from AI models ✓')
  // Opening it again is another opening.
  await render()
  expect(window.electronAPI.voiceSpeechModelsRefresh).toHaveBeenCalledTimes(2)
})

