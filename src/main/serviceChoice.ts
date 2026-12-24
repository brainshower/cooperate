import { speechEntryProblem, type SpeechChainEntry, type SpeechKeyStatus } from '../shared/voice'

/** The search choice follows the keys: a chosen provider without a key gives way to the
 *  other one when that has a key. The speech chain is never rewritten here: an entry whose
 *  key or endpoint was removed stays in its place and is skipped until it's fixed
 *  (`speechEntryProblem`, shared/voice.ts). */
export function connectionChoices(
  current: { searchProvider: string },
  // null: the key store couldn't be read right now, so the choice is left alone.
  keys: { firecrawl: boolean | null; brave: boolean | null },
) {
  const patch: Partial<typeof current> = {}
  const searchKnown = keys.firecrawl !== null && keys.brave !== null
  const chosen = current.searchProvider === 'brave' ? 'brave' : 'firecrawl'
  const otherSearch = chosen === 'brave' ? 'firecrawl' : 'brave'
  if (searchKnown && !keys[chosen] && keys[otherSearch]) patch.searchProvider = otherSearch
  return patch
}

export async function reconcileConnectionChoices(): Promise<void> {
  const [{ searchKeyState }, { getSettingSync, setSettingsFromMain }] = await Promise.all([
    import('./search/searchKeyStore'), import('./store'),
  ])
  const [firecrawl, brave] = await Promise.all([searchKeyState('firecrawl'), searchKeyState('brave')])
  const patch = connectionChoices({ searchProvider: getSettingSync('searchProvider') }, { firecrawl, brave })
  if (Object.keys(patch).length) await setSettingsFromMain(patch)
}

/** A speech service that has just been set up: Deepgram or Groq (its key saved), or an endpoint
 *  that has speech models (its first one is the entry). */
export type SpeechSetUp = 'deepgram' | 'groq' | { endpointId: string }

/** The chain an untouched default becomes when a service is set up (Voice Models Plan §7,
 *  Decision 6): while the person has never changed the chain and its Primary can't be used,
 *  the first of `setUp` that can be used becomes the only entry. Null: leave the chain alone,
 *  because the person chose it, its Primary already works, or nothing in `setUp` can be used.
 *  Only ever called when something is set up, never when a key or endpoint is removed: a
 *  removed service's slot stays and is skipped. */
export function firstServiceChain(
  chain: readonly SpeechChainEntry[], chosen: boolean, status: SpeechKeyStatus, setUp: readonly SpeechSetUp[],
): SpeechChainEntry[] | null {
  if (chosen || (chain[0] && speechEntryProblem(chain[0], status) === null)) return null
  for (const service of setUp) {
    const entry: SpeechChainEntry | undefined = typeof service === 'string' ? { service } : (() => {
      const model = status.endpoints?.find(endpoint => endpoint.id === service.endpointId)?.speechModels[0]
      return model ? { service: 'speech-server', endpointId: service.endpointId, model } : undefined
    })()
    if (entry && speechEntryProblem(entry, status) === null) return [entry]
  }
  return null
}

/** This computer's speech services, as the window sees them (no keys). */
export async function speechSetUpStatus(): Promise<SpeechKeyStatus> {
  const [{ speechKeyState }, { readGroqCredential }, { readSpeechEndpoints, speechEndpointStatus }] = await Promise.all([
    import('./voice/speechKeyStore'), import('./voice/groqKey'), import('./voice/speechEndpoints'),
  ])
  const [deepgram, groq, endpoints] = await Promise.all([
    speechKeyState(), readGroqCredential(), readSpeechEndpoints().then(speechEndpointStatus, () => []),
  ])
  return { deepgram: deepgram === true ? 'stored' : 'missing', groq: groq.source, endpoints }
}

/** Applies `firstServiceChain` after the person saved a key or a server (`setUp`: what that save
 *  set up). Never run at start or on a model-list refresh the person didn't trigger by saving
 *  (Decision 8): an untouched chain whose Primary was removed stays as it is, skipped. Written
 *  from the main process, so the chain stays untouched. */
export async function adoptFirstSpeechService(setUp: readonly SpeechSetUp[]): Promise<void> {
  const { getSettingSync, setSettingsFromMain } = await import('./store')
  if (getSettingSync('voiceSpeechChainChosen')) return
  const status = await speechSetUpStatus()
  const next = firstServiceChain(getSettingSync('voiceSpeechChain'), false, status, setUp)
  if (next) await setSettingsFromMain({ voiceSpeechChain: next })
}
