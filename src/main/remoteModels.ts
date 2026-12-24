import { openAIApiBase } from '../shared/openAIAddress'

/** `models`: the chat models; `speechModels`: the speech-to-text models. A server that types its
 *  models (`model_type`, a hint some servers give) has its `audio_stt` models in `speechModels` only; a model
 *  with no type is offered as both. `typed` says whether the server typed any. */
export type RemoteModelsResult =
  | { result: 'ok'; models: string[]; speechModels: string[]; typed: boolean }
  | { result: 'unlisted' | 'unreachable' | 'rejected' | 'needs-key' }
export async function listRemoteModels(baseUrl: string, apiKey = ''): Promise<RemoteModelsResult> {
  const base = openAIApiBase(baseUrl)
  if (!base) return { result: 'unreachable' }
  try {
    const response = await fetch(new URL(`${base}/models`), { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(10_000), redirect: 'error' })
    if (response.status === 401 || response.status === 403) return { result: apiKey ? 'rejected' : 'needs-key' }
    if (response.status === 404 || response.status === 405) return { result: 'unlisted' }
    if (!response.ok) return { result: 'unreachable' }
    const value = await response.json() as { data?: Array<{ id?: unknown; model_type?: unknown }> }
    if (!Array.isArray(value.data)) return { result: 'unlisted' }
    return { result: 'ok', ...splitRemoteModels(value.data) }
  } catch { return { result: 'unreachable' } }
}

/** A model list split into chat and speech models (see RemoteModelsResult). */
export function splitRemoteModels(data: readonly unknown[]): { models: string[]; speechModels: string[]; typed: boolean } {
  const chat = new Set<string>(), speech = new Set<string>()
  let typed = false
  for (const entry of data) {
    const model = entry && typeof entry === 'object' ? entry as { id?: unknown; model_type?: unknown } : {}
    if (typeof model.id !== 'string' || !model.id) continue
    const type = typeof model.model_type === 'string' && model.model_type ? model.model_type : null
    if (type) typed = true
    if (type !== 'audio_stt') chat.add(model.id)
    if (!type || type === 'audio_stt') speech.add(model.id)
  }
  return { models: [...chat], speechModels: [...speech], typed }
}
