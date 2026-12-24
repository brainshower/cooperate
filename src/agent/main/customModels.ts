// =============================================================================
// customModels — Cate-managed OpenAI-compatible providers, persisted to pi's
// models.json.
//
// Like auth.json, the source of truth is one shared file in cate's userData
// that we mirror into each workspace's .cooperate/agent dir, because the embedded
// pi resolves its config from PI_CODING_AGENT_DIR (per-workspace), not the
// user's global ~/.pi/agent. A running pi answers its model list from what it
// read at start and does not reread models.json on a fetch; after a save,
// codingManager.syncCustomModelsToOpenSessions mirrors the file and asks each
// running pi to read it again (refreshCredentials), so a saved endpoint shows up
// without restarting a session.
//
// We own the legacy `custom-openai` provider key and the `custom-openai-*`
// namespace. Any other providers a user hand-authored in models.json are
// preserved on write.
// =============================================================================

import { servedByJoinedApp } from '../../main/serve/joinedRuntimes'
import path from 'path'
import { app } from 'electron'
import log from '../../main/logger'
import { hostCodingDir, hostJoin, CODING_AGENT_DIR } from './codingDir'
import type { Runtime } from '../../main/runtime/types'
import type { CustomOpenAIProvider } from '../../shared/types'
import { readCodingConfigFile, updateCodingConfigFile } from './codingConfigLock'
import { t } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import { openAIApiBase } from '../../shared/openAIAddress'
import { isSpeechModelName } from '../../shared/voice'

const LEGACY_PROVIDER_ID = 'custom-openai'
const PROVIDER_ID_PATTERN = /^custom-openai(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/

type ModelEntry = { id?: unknown } & Record<string, unknown>
type ProviderEntry = Record<string, unknown> & { models?: unknown }

function isManagedProviderId(id: string): boolean {
  return PROVIDER_ID_PATTERN.test(id)
}

function requireManagedProviderId(id: string): void {
  if (!isManagedProviderId(id)) {
    throw new MessageError({ key: 'agent:providers.custom.errors.idInvalid' })
  }
}

/** The shared models.json — source of truth, mirrored into each workspace. */
export function sharedModelsPath(): string {
  return path.join(app.getPath('userData'), CODING_AGENT_DIR, 'models.json')
}

/** Read all Cate-managed providers. The original `custom-openai` entry remains
 * addressable under the same id so persisted model references keep working. */
export async function readCustomOpenAIProviders(): Promise<CustomOpenAIProvider[]> {
  const data = await readCodingConfigFile(sharedModelsPath())
  const providers = data?.providers
  if (!providers || typeof providers !== 'object') return []

  const result: CustomOpenAIProvider[] = []
  for (const [id, value] of Object.entries(providers)) {
    if (!isManagedProviderId(id) || !value || typeof value !== 'object') continue
    const entry = value as ProviderEntry
    result.push({
      id,
      name: typeof entry.name === 'string'
        ? entry.name
        : id === LEGACY_PROVIDER_ID ? t('agent:providers.custom.legacyName') : id,
      baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl : '',
      apiKey: typeof entry.apiKey === 'string' ? entry.apiKey : '',
      models: Array.isArray(entry.models)
        ? entry.models
          .map((model) => (
            model && typeof model === 'object' && typeof (model as ModelEntry).id === 'string'
              ? (model as ModelEntry).id as string
              : ''
          ))
          .filter(Boolean)
        : [],
      speechModels: modelIds(entry.speechModels),
      ...(modelIds(entry.typedSpeechModels).length ? { typedSpeechModels: modelIds(entry.typedSpeechModels) } : {}),
    })
  }
  return result
}

/** Model ids from a saved list: names a server can know (`isSpeechModelName`), trimmed, each once. */
function modelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.flatMap(id => isSpeechModelName(id) ? [id.trim()] : []))]
}

const changeListeners = new Set<() => void>()
/** Called after an endpoint is saved or removed (the speech chain's endpoints follow them). */
export function onCustomProvidersChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}
function providersChanged(): void {
  for (const listener of changeListeners) {
    try { listener() } catch (err) { log.warn('[customModels] change listener failed: %O', err) }
  }
}

/** Add or update one managed provider. Unknown provider fields and advanced
 * model fields are retained when the corresponding model id remains present. */
export async function saveCustomOpenAIProvider(cfg: CustomOpenAIProvider): Promise<void> {
  requireManagedProviderId(cfg.id)
  const name = cfg.name.trim()
  // With or without `/v1` and a trailing slash: the agent and speech use the same API base.
  const baseUrl = openAIApiBase(cfg.baseUrl)
  const models = cfg.models.map((id) => id.trim()).filter(Boolean)
  if (!name) throw new MessageError({ key: 'agent:providers.custom.errors.nameRequired' })
  if (!baseUrl) throw new MessageError({ key: 'settings:connections.endpoint.addressInvalid' })
  const nameTaken = (await readCustomOpenAIProviders()).some(provider =>
    provider.id !== cfg.id && provider.name.toLocaleLowerCase() === name.toLocaleLowerCase())
  if (nameTaken) {
    throw new MessageError({ key: 'settings:connections.endpoint.duplicate', params: { name } })
  }
  // No chat models is allowed: a server used only for speech (Voice Models §7.1).

  await updateCodingConfigFile(sharedModelsPath(), (data) => {
    if (!data.providers || typeof data.providers !== 'object') data.providers = {}
    const existing = data.providers[cfg.id]
    const existingEntry = existing && typeof existing === 'object'
      ? existing as ProviderEntry
      : {}
    const existingModels = new Map<string, ModelEntry>()
    if (Array.isArray(existingEntry.models)) {
      for (const model of existingEntry.models) {
        if (model && typeof model === 'object' && typeof (model as ModelEntry).id === 'string') {
          existingModels.set((model as ModelEntry).id as string, model as ModelEntry)
        }
      }
    }

    // Names typed in the form and checked against the server, for one that lists no models.
    const typed = cfg.typedSpeechModels ? modelIds(cfg.typedSpeechModels) : modelIds(existingEntry.typedSpeechModels)
    const { typedSpeechModels: _typed, ...rest } = existingEntry
    data.providers[cfg.id] = {
      ...rest,
      name,
      baseUrl,
      api: 'openai-completions',
      // pi requires a non-empty apiKey when models are defined; local servers
      // (Ollama, LM Studio, vLLM) ignore the value, so default to a placeholder.
      apiKey: cfg.apiKey.trim() || 'none',
      models: models.map((id) => existingModels.get(id) ?? { id }),
      // Kept beside `models`, which stay chat-only: pi ignores this field.
      speechModels: cfg.speechModels ? modelIds(cfg.speechModels) : modelIds(existingEntry.speechModels),
      ...(typed.length ? { typedSpeechModels: typed } : {}),
    }
    return data
  })
  providersChanged()
}

/** Replaces the speech models a server listed (a fresh lookup), leaving everything else of the
 *  endpoint as it is, typed names included. True when the list changed. */
export async function updateListedSpeechModels(providerId: string, listed: readonly string[]): Promise<boolean> {
  requireManagedProviderId(providerId)
  const next = modelIds(listed)
  const same = (current: readonly string[]) => current.length === next.length && current.every((id, index) => id === next[index])
  // Most refreshes find nothing new: leave the file alone then.
  const saved = (await readCustomOpenAIProviders()).find(provider => provider.id === providerId)
  if (!saved || same(saved.speechModels ?? [])) return false
  let changed = false
  await updateCodingConfigFile(sharedModelsPath(), (data) => {
    const entry = data.providers && typeof data.providers === 'object' ? data.providers[providerId] : undefined
    if (!entry || typeof entry !== 'object') return data
    if (same(modelIds((entry as ProviderEntry).speechModels))) return data
    ;(entry as ProviderEntry).speechModels = next
    changed = true
    return data
  })
  if (changed) providersChanged()
  return changed
}

/** Delete one Cate-managed provider without touching siblings or hand-authored
 * providers outside Cate's reserved id namespace. */
export async function deleteCustomOpenAIProvider(providerId: string): Promise<void> {
  requireManagedProviderId(providerId)
  await updateCodingConfigFile(sharedModelsPath(), (data) => {
    if (data.providers && typeof data.providers === 'object') {
      delete data.providers[providerId]
    }
    return data
  })
  providersChanged()
}

/** Mirror the shared models.json into the host's cate-agent dir via the runtime
 *  (works local + remote). No-op when the shared file doesn't exist. */
export async function mirrorModelsToWorkspace(runtime: Runtime, hostCwd: string): Promise<void> {
  // A joined server app keeps its own list; this computer's is never copied
  // there (Always-On Server REQ-013 AC4).
  if (servedByJoinedApp(runtime.id)) return
  const data = await readCodingConfigFile(sharedModelsPath())
  if (data == null) return
  const dir = hostCodingDir(runtime.id, hostCwd)
  const dest = hostJoin(runtime.id, dir, 'models.json')
  try {
    await runtime.file.mkdir(dir)
    await runtime.file.writeFile(dest, JSON.stringify(data, null, 2) + '\n')
  } catch (err) {
    log.warn('[customModels] mirror to %s failed: %O', dest, err)
  }
}
