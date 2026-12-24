import { describe, expect, it, vi } from 'vitest'
import { connectionChoices, firstServiceChain } from './serviceChoice'
import type { SpeechChainEntry, SpeechKeyStatus } from '../shared/voice'

type Keys = Parameters<typeof connectionChoices>[1]
const noKeys: Keys = { brave: false, firecrawl: false }

describe('phase17 T-U-045 the chosen search provider follows the keys', () => {
  it.each<[string, string, Partial<Keys>, Record<string, string>]>([
    ['chosen without a key, other with one: switches', 'brave', { firecrawl: true },
      { searchProvider: 'firecrawl' }],
    ['chosen key removed, other saved: switches', 'firecrawl', { brave: true },
      { searchProvider: 'brave' }],
    ['key added back after a switch: no change', 'firecrawl', { brave: true, firecrawl: true },
      {}],
    ['chosen key saved, other missing: no change', 'brave', { brave: true }, {}],
    ['neither key: no change', 'brave', {}, {}],
    ['chosen key unreadable right now: no change', 'brave', { brave: null, firecrawl: true }, {}],
  ])('phase17 T-U-045 search: %s', (_case, searchProvider, keys, expected) => {
    expect(connectionChoices({ searchProvider }, { ...noKeys, ...keys })).toStrictEqual(expected)
  })
})

describe('the speech chain is never rewritten when keys or endpoints go', () => {
  it('T-U-014 reconciling after a removed key or endpoint changes the search choice only', async () => {
    vi.resetModules()
    const set = vi.fn(async () => {})
    const settings: Record<string, unknown> = {
      searchProvider: 'brave',
      voiceSpeechChain: [{ service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }, { service: 'groq' }],
    }
    vi.doMock('./search/searchKeyStore', () => ({ searchKeyState: async (id: string) => id === 'firecrawl' }))
    vi.doMock('./store', () => ({ getSettingSync: (key: string) => settings[key], setSettingsFromMain: set }))
    // Nothing about voice keys or endpoints is even read.
    vi.doMock('./voice/speechKeyStore', () => { throw new Error('read the Deepgram key store') })
    vi.doMock('./voice/groqKey', () => { throw new Error('read the Groq key') })
    const { reconcileConnectionChoices } = await import('./serviceChoice')
    await reconcileConnectionChoices()
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith({ searchProvider: 'firecrawl' })
    vi.doUnmock('./search/searchKeyStore'); vi.doUnmock('./store'); vi.doUnmock('./voice/speechKeyStore'); vi.doUnmock('./voice/groqKey')
  })
})

// Voice Models Plan §7, Decision 6: the starting chain is [Deepgram]; while the person has never
// changed it, the first service set up becomes the Primary.
describe('T-U-020 an untouched speech chain takes the first service set up as its Primary', () => {
  const box = { id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small', 'speech-model-large'], hasKey: false }
  const other = { id: 'custom-openai-other-box', name: 'Other box', speechModels: ['speech-model-other'], hasKey: true }
  const status = (patch: Partial<SpeechKeyStatus> = {}): SpeechKeyStatus => ({ deepgram: 'missing', groq: 'missing', endpoints: [], ...patch })
  const start: SpeechChainEntry[] = [{ service: 'deepgram' }]
  const boxSmall: SpeechChainEntry = { service: 'speech-server', endpointId: box.id, model: 'speech-model-small' }

  it('T-U-020 Groq set up first: the chain becomes [Groq]', () => {
    expect(firstServiceChain(start, false, status({ groq: 'stored' }), ['groq'])).toStrictEqual([{ service: 'groq' }])
  })
  it('T-U-020 a model server set up first: its first speech model becomes the Primary', () => {
    expect(firstServiceChain(start, false, status({ endpoints: [box] }), [{ endpointId: box.id }])).toStrictEqual([boxSmall])
  })
  it('T-U-020 Deepgram set up first: the chain stays [Deepgram] (nothing to rewrite)', () => {
    expect(firstServiceChain(start, false, status({ deepgram: 'stored' }), ['deepgram'])).toBeNull()
  })
  it('T-U-020 a second service set up later leaves the working Primary alone', () => {
    expect(firstServiceChain([{ service: 'groq' }], false, status({ groq: 'stored', deepgram: 'stored' }), ['deepgram'])).toBeNull()
    expect(firstServiceChain([boxSmall], false, status({ endpoints: [box], groq: 'stored' }), ['groq'])).toBeNull()
  })
  it('T-U-020 a chain the person changed (or carried over) is never rewritten', () => {
    expect(firstServiceChain(start, true, status({ groq: 'stored' }), ['groq'])).toBeNull()
    expect(firstServiceChain([{ service: 'groq' }, { service: 'deepgram' }], true, status({ endpoints: [box] }), [{ endpointId: box.id }])).toBeNull()
  })
  it('T-U-020 a save that sets up several at once: the first usable in the order given', () => {
    const all = status({ endpoints: [{ ...box, speechModels: [] }, other] })
    expect(firstServiceChain(start, false, all, [{ endpointId: box.id }, { endpointId: other.id }]))
      .toStrictEqual([{ service: 'speech-server', endpointId: other.id, model: 'speech-model-other' }])
  })
  it('T-U-020 a service that is not actually usable (no key, no speech models, endpoint gone) is passed over', () => {
    expect(firstServiceChain(start, false, status(), ['groq'])).toBeNull()
    expect(firstServiceChain(start, false, status({ endpoints: [{ ...box, speechModels: [] }] }), [{ endpointId: box.id }])).toBeNull()
    expect(firstServiceChain(start, false, status(), [{ endpointId: box.id }])).toBeNull()
  })
  it('T-U-020 a key removed again: its slot stays (removal never rewrites); the next service set up takes over', () => {
    // [Groq] was adopted; Groq's key goes. Removal calls nothing, so the chain is [Groq], skipped.
    const afterRemoval = status({ endpoints: [] })
    // Then Deepgram's key is saved: the untouched chain's Primary can't be used, so Deepgram takes it.
    expect(firstServiceChain([{ service: 'groq' }], false, { ...afterRemoval, deepgram: 'stored' }, ['deepgram'])).toStrictEqual([{ service: 'deepgram' }])
  })

  it('T-U-020 adoptFirstSpeechService writes from main, reads no chain the person chose, and never marks the chain chosen', async () => {
    vi.resetModules()
    const settings: Record<string, unknown> = { voiceSpeechChain: start, voiceSpeechChainChosen: false }
    const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(settings, patch) })
    vi.doMock('./store', () => ({ getSettingSync: (key: string) => settings[key], setSettingsFromMain: set }))
    vi.doMock('./voice/speechKeyStore', () => ({ speechKeyState: async () => false }))
    vi.doMock('./voice/groqKey', () => ({ readGroqCredential: async () => ({ key: 'fake-groq-key', source: 'stored' }) }))
    vi.doMock('./voice/speechEndpoints', () => ({ readSpeechEndpoints: async () => [], speechEndpointStatus: () => [] }))
    const { adoptFirstSpeechService } = await import('./serviceChoice')
    await adoptFirstSpeechService(['groq'])
    expect(set).toHaveBeenCalledWith({ voiceSpeechChain: [{ service: 'groq' }] })
    expect(settings.voiceSpeechChainChosen).toBe(false)
    // A later save while the Primary works changes nothing.
    await adoptFirstSpeechService(['groq'])
    expect(set).toHaveBeenCalledTimes(1)
    // Once the person has chosen the chain, nothing about the services is even read.
    settings.voiceSpeechChain = start; settings.voiceSpeechChainChosen = true
    await adoptFirstSpeechService(['groq'])
    expect(set).toHaveBeenCalledTimes(1)
    vi.doUnmock('./store'); vi.doUnmock('./voice/speechKeyStore'); vi.doUnmock('./voice/groqKey'); vi.doUnmock('./voice/speechEndpoints')
  })
})

// Voice Models Plan §7, Decision 8: the rule runs only on a save, never at start.
describe('T-U-025 the first-service rule runs only when the person saves a key or server', () => {
  const removed: SpeechChainEntry[] = [{ service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }]
  it('T-U-025 after a restart an untouched chain whose Primary was removed is left alone; the next save still adopts while untouched', async () => {
    vi.resetModules()
    const settings: Record<string, unknown> = { voiceSpeechChain: removed, voiceSpeechChainChosen: false }
    const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(settings, patch) })
    vi.doMock('./store', () => ({ getSettingSync: (key: string) => settings[key], setSettingsFromMain: set }))
    vi.doMock('./voice/speechKeyStore', () => ({ speechKeyState: async () => false }))
    vi.doMock('./voice/groqKey', () => ({ readGroqCredential: async () => ({ key: 'fake-groq-key', source: 'stored' }) }))
    // Another server with speech models is already set up; the removed one is gone.
    vi.doMock('./voice/speechEndpoints', () => ({ readSpeechEndpoints: async () => [],
      speechEndpointStatus: () => [{ id: 'custom-openai-quiet-box', name: 'Quiet box', speechModels: ['speech-model-small'], hasKey: false }] }))
    const serviceChoice = await import('./serviceChoice')
    // Nothing at start can call it without saying what was saved.
    expect(serviceChoice.adoptFirstSpeechService).toHaveLength(1)
    expect('everySpeechSetUp' in serviceChoice).toBe(false)
    expect(settings.voiceSpeechChain).toStrictEqual(removed)
    expect(set).not.toHaveBeenCalled()
    // The person then saves the Groq key: the untouched chain takes it.
    await serviceChoice.adoptFirstSpeechService(['groq'])
    expect(settings.voiceSpeechChain).toStrictEqual([{ service: 'groq' }])
    expect(settings.voiceSpeechChainChosen).toBe(false)
    vi.doUnmock('./store'); vi.doUnmock('./voice/speechKeyStore'); vi.doUnmock('./voice/groqKey'); vi.doUnmock('./voice/speechEndpoints')
  })
})
