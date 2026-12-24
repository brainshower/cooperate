import { readCustomOpenAIProviders } from '../../agent/main/customModels'
import type { SpeechEndpointStatus } from '../../shared/voice'

/** An AI-models Custom endpoint as speech sees it. Read from this computer's own list, in the
 *  main process only: the key never crosses to a window. */
export interface SpeechEndpoint { id: string; name: string; baseUrl: string; key: string | null; speechModels: string[] }

/** The saved key, or null for a keyless server (saved as empty, or as pi's placeholder). */
export function endpointKey(apiKey: string): string | null {
  const key = apiKey.trim()
  return key && key !== 'none' ? key : null
}

export async function readSpeechEndpoints(): Promise<SpeechEndpoint[]> {
  return (await readCustomOpenAIProviders()).map(provider => ({ id: provider.id, name: provider.name,
    // The models the server lists, then the names typed and checked for it.
    baseUrl: provider.baseUrl, key: endpointKey(provider.apiKey),
    speechModels: [...new Set([...provider.speechModels ?? [], ...provider.typedSpeechModels ?? []])] }))
}

/** What a window may know of the endpoints: names and speech models, whether a key is saved. */
export function speechEndpointStatus(endpoints: readonly SpeechEndpoint[]): SpeechEndpointStatus[] {
  return endpoints.map(({ id, name, speechModels, key }) => ({ id, name, speechModels: [...speechModels], hasKey: !!key }))
}
