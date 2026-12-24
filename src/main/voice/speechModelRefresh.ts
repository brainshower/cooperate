import { readCustomOpenAIProviders, updateListedSpeechModels } from '../../agent/main/customModels'
import { listRemoteModels } from '../remoteModels'
import { adoptFirstSpeechService } from '../serviceChoice'
import log from '../logger'
import { endpointKey } from './speechEndpoints'

/** Reads each endpoint's model list fresh from its server (or only `providerId`'s), in the main
 *  process: the key stays here. A server that answers has its listed speech models replaced, even
 *  by none, so new ones show and gone ones are skipped; one that couldn't be reached or refused
 *  the key keeps what was saved. Typed names are never touched. Only a refresh that follows the
 *  person's own save (`adopt`) lets an endpoint that gets its first speech models count as a
 *  service set up (Voice Models Plan §7, Decisions 6 and 8); opening a window never does. */
export async function refreshSpeechModels(providerId?: string, options: { adopt?: boolean } = {}): Promise<void> {
  const providers = (await readCustomOpenAIProviders()).filter(provider => !providerId || provider.id === providerId)
  const firstModels: { endpointId: string }[] = []
  await Promise.all(providers.map(async provider => {
    const found = await listRemoteModels(provider.baseUrl, endpointKey(provider.apiKey) ?? '')
    if (found.result !== 'ok') return
    const hadNone = !provider.speechModels?.length && !provider.typedSpeechModels?.length
    if (await updateListedSpeechModels(provider.id, found.speechModels) && hadNone && found.speechModels.length)
      firstModels.push({ endpointId: provider.id })
  }))
  if (options.adopt && firstModels.length) await adoptFirstSpeechService(firstModels)
}

let running: Promise<void> | null = null
/** `refreshSpeechModels` for every endpoint, one at a time: a call made while one runs shares
 *  it, so two windows opening Voice together send each server one lookup. */
export function refreshAllSpeechModels(): Promise<void> {
  running ??= refreshSpeechModels().catch(error => log.warn('[voice] speech model refresh failed', error)).finally(() => { running = null })
  return running
}
