// Voice Models Test Plan T-U-010, T-U-013, T-U-014, T-U-018: which chain entries can be used, and which show words.
import { describe, expect, it } from 'vitest'
import {
  isSpeechChain, speechChainReady, speechEntryProblem, speechEntryShowsWords, speechFailureEnglish, speechRecoveryNotice, speechServiceName, speechWordsText,
  type SpeechChainEntry, type SpeechKeyStatus,
} from './voice'

const box = { id: 'custom-openai-speech-box', name: 'Speech box', speechModels: ['speech-model-small', 'speech-model-large'], hasKey: true }
const keyless = { id: 'custom-openai-desk-server', name: 'Desk server', speechModels: ['speech-model-small'], hasKey: false }
const all: SpeechKeyStatus = { deepgram: 'stored', groq: 'env', endpoints: [box, keyless] }
const small: SpeechChainEntry = { service: 'speech-server', endpointId: box.id, model: 'speech-model-small' }

describe('chain resolution', () => {
  it('T-U-010 every entry is usable while its key, endpoint and model are there', () => {
    for (const entry of [{ service: 'deepgram' }, { service: 'groq' }, small, { ...small, model: 'speech-model-large' }] as SpeechChainEntry[]) {
      expect(speechEntryProblem(entry, all)).toBeNull()
    }
  })
  it('T-U-010 each unusable entry says why: key missing, endpoint removed, model gone', () => {
    const status: SpeechKeyStatus = { deepgram: 'missing', groq: 'missing', endpoints: [box] }
    expect(speechEntryProblem({ service: 'deepgram' }, status)).toBe('key-missing')
    expect(speechEntryProblem({ service: 'groq' }, status)).toBe('key-missing')
    expect(speechEntryProblem({ ...small, endpointId: keyless.id }, status)).toBe('endpoint-removed')
    expect(speechEntryProblem({ ...small, model: 'speech-model-retired' }, status)).toBe('model-gone')
    // An older window's status without the endpoint list: the endpoint isn't known to be there.
    expect(speechEntryProblem(small, { deepgram: 'stored', groq: 'stored' })).toBe('endpoint-removed')
  })
  it('T-U-013 a keyless endpoint counts as set up; Deepgram and Groq still need keys', () => {
    const status: SpeechKeyStatus = { deepgram: 'missing', groq: 'missing', endpoints: [keyless] }
    const entry: SpeechChainEntry = { service: 'speech-server', endpointId: keyless.id, model: 'speech-model-small' }
    expect(speechEntryProblem(entry, status)).toBeNull()
    expect(speechChainReady([entry], status)).toBe(true)
    expect(speechChainReady([{ service: 'deepgram' }, { service: 'groq' }], status)).toBe(false)
    expect(speechChainReady([{ service: 'deepgram' }], { ...status, deepgram: 'stored' })).toBe(true)
    expect(speechChainReady([{ service: 'groq' }], { ...status, groq: 'env' })).toBe(true)
  })
  it('T-U-014 a removed key or endpoint leaves the chain as it is: its entries become unusable and the rest still serve', () => {
    const chain: SpeechChainEntry[] = [small, { service: 'groq' }]
    const before = JSON.stringify(chain)
    const afterRemoval: SpeechKeyStatus = { deepgram: 'stored', groq: 'stored', endpoints: [] }
    expect(chain.map(entry => speechEntryProblem(entry, afterRemoval))).toStrictEqual(['endpoint-removed', null])
    expect(speechChainReady(chain, afterRemoval)).toBe(true)
    expect(JSON.stringify(chain)).toBe(before)
    expect(isSpeechChain(chain)).toBe(true)
  })
})

describe('naming an endpoint in what the user reads', () => {
  it('T-U-003 failures and the recovery notice use the endpoint name', () => {
    expect(speechServiceName('speech-server', 'Speech box')).toBe('Speech box')
    expect(speechServiceName('speech-server')).toBeUndefined()
    expect(speechFailureEnglish({ kind: 'network', service: 'speech-server', serviceLabel: 'Speech box' })).toBe("Couldn't reach Speech box")
    // Without a name the words stay general rather than naming the wrong thing.
    expect(speechFailureEnglish({ kind: 'network', service: 'speech-server' })).toBe("Couldn't reach the speech service")
    expect(speechFailureEnglish({ kind: 'timeout', service: 'groq', primary: { kind: 'auth', service: 'speech-server', serviceLabel: 'Speech box' } }))
      .toBe("Speech box rejected the API key; Groq didn't send a transcript")
    const at = new Date(0).toISOString()
    const attempt = (service: 'speech-server', serviceLabel: string, model: string, outcome: 'failed' | 'success') =>
      ({ id: '00000000-0000-0000-0000-000000000000', at, service, serviceLabel, model, stage: 'transcription' as const, durationMs: 1, outcome })
    expect(speechRecoveryNotice({ transcript: 'words', service: 'speech-server', serviceLabel: 'Desk server', model: 'speech-model-small', audioMs: 1, finalizeMs: 1,
      attempts: [attempt('speech-server', 'Speech box', 'speech-model-small', 'failed'), attempt('speech-server', 'Desk server', 'speech-model-small', 'success')] }))
      .toBe('Used Desk server after Speech box failed')
  })
})

describe('T-U-018 which entries can show words as you speak', () => {
  it('Deepgram can, Groq can\'t, every model on the person\'s own server can', () => {
    expect(speechEntryShowsWords({ service: 'deepgram' })).toBe(true)
    expect(speechEntryShowsWords({ service: 'groq' })).toBe(false)
    for (const model of ['speech-model-small', 'any-name-the-server-knows'])
      expect(speechEntryShowsWords({ service: 'speech-server', endpointId: 'custom-openai-speech-box', model })).toBe(true)
  })
  it('the words read as one line: settled words, then the tail', () => {
    expect(speechWordsText({ settled: ' first words ', unsettled: 'tail ' })).toBe('first words tail')
    expect(speechWordsText({ settled: '', unsettled: 'only a tail' })).toBe('only a tail')
    expect(speechWordsText({ settled: '', unsettled: '' })).toBe('')
  })
})
