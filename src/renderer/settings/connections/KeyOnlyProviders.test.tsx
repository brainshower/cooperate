// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConnectionsSettings } from '../ConnectionsSettings'
import { useSettingsStore } from '../../stores/settingsStore'
import { BUILTIN_API_KEY_PROVIDERS } from '../../../shared/connectionProviders'
import type { AuthProviderStatus } from '../../../shared/types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The six providers the short list always starts with, in their fixed order.
const FIRST_SIX = ['groq', 'google', 'openrouter', 'xai', 'mistral', 'deepseek']
// The renderer receives the main catalog, which is `apiKeyProviders()`: the curated list.
const CATALOG = BUILTIN_API_KEY_PROVIDERS.map((provider) => ({
  ...provider,
  kind: 'apiKey' as const,
}))
// Anthropic and OpenAI have their own rows; every other key provider is key-only.
const KEY_ONLY = CATALOG.filter((provider) => !['anthropic', 'openai'].includes(provider.id))

let host: HTMLDivElement
let root: Root
let statuses: AuthProviderStatus[]
beforeEach(() => {
  statuses = []
  useSettingsStore.setState({
    agentDefaultModel: null,
    voiceSpeechChain: [{ service: 'deepgram' }],
  })
  Object.assign(window, {
    electronAPI: {
      agentListModels: vi.fn(async () => []),
      authListProviders: vi.fn(async () => CATALOG),
      authStatus: vi.fn(async () => statuses),
      voiceKeyStatus: vi.fn(async () => ({ deepgram: 'missing', groq: 'missing' })),
      searchKeyStatus: vi.fn(async () => ({ stored: false })),
      skillsGetToken: vi.fn(async () => ({ hasToken: false })),
      keyHealthStatus: vi.fn(async () => ({})),
      agentCustomModelsGet: vi.fn(async () => []),
      onAuthChanged: () => () => {},
      onVoiceKeyStatusChanged: () => () => {},
      onAuthOAuthEvent: () => () => {},
      authRetry: vi.fn(async () => {}),
      authDelete: vi.fn(async () => {}),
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

const render = () => act(async () => root.render(<ConnectionsSettings />))
const button = (scope: Element, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => candidate.textContent === text
  )
const keyOnlyRows = () =>
  [...host.querySelectorAll<HTMLElement>('[data-anchor="ai-models"] [data-anchor]')].filter(
    (row) => KEY_ONLY.some((provider) => provider.id === row.dataset.anchor)
  )
const row = (id: string) => host.querySelector(`[data-anchor="${id}"]`)!
const help = (id: string) => row(id).querySelector('.connection-help')?.textContent

it('phase17 T-I-126 key-only providers: six first, Show all (N more), saved keys kept, help', async () => {
  // A saved key and an environment key on providers outside the first six.
  statuses = [
    { id: 'together', method: 'api_key', connected: true, health: 'ok' },
    {
      id: 'cerebras',
      method: 'env',
      connected: true,
      health: 'ok',
      environmentVariable: 'CEREBRAS_API_KEY',
    },
  ]
  await render()
  const short = keyOnlyRows().map((element) => element.dataset.anchor)
  expect(short.slice(0, 6)).toStrictEqual(FIRST_SIX)
  expect(short.slice(6).sort()).toStrictEqual(['cerebras', 'together'])
  const hidden = KEY_ONLY.filter(
    (provider) => !FIRST_SIX.includes(provider.id) && !short.includes(provider.id)
  )
  expect(hidden.length).toBeGreaterThan(0)
  const more = button(host, `Show all providers (${hidden.length} more)`)
  expect(more).toBeDefined()

  await act(async () => more!.click())
  expect(button(host, `Show all providers (${hidden.length} more)`)).toBeUndefined()
  const all = keyOnlyRows()
  // The rest expand in place, below the short list, in alphabetical order of their names.
  expect(all.slice(0, short.length).map((element) => element.dataset.anchor)).toStrictEqual(short)
  const restNames = all
    .slice(short.length)
    .map((element) => element.querySelector('.connection-name')!.textContent!)
  expect(restNames).toStrictEqual([...restNames].sort((a, b) => a.localeCompare(b)))
  expect(restNames).toHaveLength(hidden.length)

  expect(help('groq')).toBe('Pay per use with an API key. Also used for voice.')
  expect(help('openrouter')).toBe(
    'Pay per use with an API key. One key reaches models from many companies.'
  )
  for (const id of ['google', 'xai', 'mistral', 'deepseek', 'fireworks'])
    expect(help(id)).toBe('Pay per use with an API key.')
})

it('phase17 T-I-128 a rejected saved key and an unreachable company show their texts', async () => {
  statuses = [
    { id: 'mistral', method: 'api_key', connected: true, health: 'needsAttention' },
    { id: 'deepseek', method: 'api_key', connected: true, health: 'unreachable' },
  ]
  await render()
  const rejected = row('mistral')
  expect(rejected.querySelector('.connection-status-attention')?.textContent).toBe(
    "This key wasn't accepted"
  )
  expect(button(rejected, 'Replace key')).toBeDefined()
  expect(button(rejected, 'Remove key')).toBeDefined()
  expect(help('mistral')).toBe(
    'Mistral rejected the saved key. Check that it was copied in full and is still active, ' +
      'or get a new key.'
  )

  const unreachable = row('deepseek')
  expect(unreachable.querySelector('.connection-status-unreachable')?.textContent).toBe(
    "Can't reach DeepSeek right now"
  )
  expect(help('deepseek')).toBe(
    'Your key is still saved. This is usually a network or service problem.'
  )
  const retry = button(unreachable, 'Try again')
  expect(retry).toBeDefined()
  await act(async () => retry!.click())
  expect(window.electronAPI.authRetry).toHaveBeenCalledWith('deepseek')
  // A healthy saved key shows neither problem text.
  expect(row('groq').textContent).not.toContain('rejected the saved key')
  expect(row('groq').textContent).not.toContain("Can't reach")
})
