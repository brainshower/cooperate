import { englishT } from '../../shared/i18n'
// =============================================================================
// AuthManager — provider auth for the embedded pi coding agent.
//
// Two provider kinds, both persisted only to the desktop's shared auth.json:
//   - OAuth (anthropic, openai-codex, github-copilot) — { type: 'oauth', ... }
//   - API-key (openai, google, groq, etc.) — { type: 'api_key', key }
//
// Provider logins are not project-specific, so this file is global: one shared
// auth.json under cate's userData (see agentDir.sharedAuthPath). After any write
// we fire `onChange` so every window invalidates its cached provider status.
//
// NOTE: This module imports from pi-ai (pure ESM). electron-vite should handle
// this for us — if it can't, the import line below is the place to look.
// =============================================================================

import { checkKey } from '../../main/keyCheck'
import { listRemoteModels } from '../../main/remoteModels'
import { healthFromCheck, keyHealth, setKeyHealth } from '../../main/keyHealth'
import { shell, type WebContents } from 'electron'
import type {
  AuthEvent,
  AuthPrompt,
  OAuthCredential,
  OAuthCredentials,
  Provider,
  ProviderAuthInteraction,
} from '@earendil-works/pi-ai'
// findEnvKeys/getEnvApiKey are only exported via the compat entry in pi-ai
// 0.80; the new-style replacement is per-provider auth.resolve(), which needs
// a Models collection + CredentialStore — not worth it for presence checks.
import { findEnvKeys, getEnvApiKey } from '@earendil-works/pi-ai/compat'
import { getSupportedThinkingLevels, type Model, type Api } from '@earendil-works/pi-ai'
import { builtinProviders, getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all'
import { sharedAuthPath } from './codingDir'
import { readCodingConfigFile, updateCodingConfigFile } from './codingConfigLock'
import { readCustomOpenAIProviders } from './customModels'
import log from '../../main/logger'
import type {
  CodingModelDescriptor,
  AuthProviderDescriptor,
  AuthProviderStatus,
  OAuthFlowEvent,
  ProviderVerification,
} from '../../shared/types'
import { KeyedLock } from '../../main/keyedLock'
import type { BrokerCredential, CredentialBrokerRequest } from '../../shared/credentialBroker'
import { AUTH_OAUTH_EVENT } from '../../shared/ipc-channels'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { BUILTIN_API_KEY_PROVIDERS } from '../../shared/connectionProviders'

// Only the fields listAvailableModels reads off a builtin model row.
type BuiltinModelRow = {
  provider: string
  id: string
  name?: string
  contextWindow?: number
  reasoning?: boolean
}
// getBuiltinModels is a generic keyed on pi's KnownProvider union. That union
// can drift ahead of the generated model catalog (0.80.7 added providers with
// no catalog entry), which makes the generic reject a plain KnownProvider arg.
// The impl just indexes a static map and returns [] for unknown ids, so call it
// through a widened, catalog-independent signature.
const listBuiltinModels = getBuiltinModels as unknown as (provider: string) => BuiltinModelRow[]

// ---------------------------------------------------------------------------
// On-disk auth.json shape (mirrors pi's AuthStorageData)
// ---------------------------------------------------------------------------

type AuthCredentialOnDisk =
  | { type: 'api_key'; key: string }
  | ({ type: 'oauth' } & OAuthCredentials)

type AuthStorageData = Record<string, AuthCredentialOnDisk>

/** Capture redaction may inspect stored values locally without refreshing or
 * lending a credential to a runtime process. */
export async function storedProviderRedactionValues(): Promise<string[]> {
  const auth = await readAuthJson()
  const values = Object.values(auth).flatMap(credential => {
    if (credential?.type === 'api_key') return [credential.key]
    if (credential?.type === 'oauth') return [credential.access, credential.refresh]
    return []
  })
  for (const provider of apiKeyProviders()) values.push(getEnvApiKey(provider.id) ?? '')
  for (const custom of await readCustomOpenAIProviders()) if (custom.apiKey) values.push(custom.apiKey)
  return values.filter(value => typeof value === 'string' && value.length > 0)
}

/** Desktop-only canonical credentials; sessions use the private broker. */
function authJsonPath(): string {
  return sharedAuthPath()
}

async function readAuthJson(): Promise<AuthStorageData> {
  return ((await readCodingConfigFile(authJsonPath())) ?? {}) as AuthStorageData
}

// Fired after credential changes so all windows refresh provider readiness.
let onAuthChange: (() => void) | null = null
const authChangeListeners = new Set<() => void>()
function notifyAuthChanged(): void {
  try { onAuthChange?.() } catch (err) { log.warn('[authManager] onChange hook failed: %O', err) }
  for (const listener of authChangeListeners) listener()
}
export function subscribeAuthChanges(listener: () => void): () => void {
  authChangeListeners.add(listener)
  return () => { authChangeListeners.delete(listener) }
}

async function updateAuthJson(update: (current: AuthStorageData) => AuthStorageData): Promise<void> {
  await updateCodingConfigFile(authJsonPath(), (current) => update(current as AuthStorageData))
  notifyAuthChanged()
}

// ---------------------------------------------------------------------------
// Built-in provider catalog
// ---------------------------------------------------------------------------

/** Curated API-key providers, in UI order (OpenAI first). Each id must match
 *  pi-ai's provider catalog so credentials in auth.json are picked up by the
 *  spawned pi process. Deliberately an explicit allow-list rather than
 *  getProviders() wholesale: pi's full catalog also contains providers a bare
 *  API key cannot authenticate (azure-openai-responses, google-vertex,
 *  cloudflare-ai-gateway), OAuth-only providers already in the OAuth list
 *  (github-copilot), and regional/plan variants (moonshotai-cn,
 *  xiaomi-token-plan-*) that would clutter the picker. */

/** The curated list intersected with pi-ai's live catalog, so an id a pi
 *  upgrade drops disappears instead of offering a provider the runtime can't
 *  use. */
export function apiKeyProviders(): AuthProviderDescriptor[] {
  const known = new Set<string>(getBuiltinProviders())
  return BUILTIN_API_KEY_PROVIDERS
    .filter((p) => known.has(p.id))
    .map((p) => ({ ...p, kind: 'apiKey' as const }))
}

const OAUTH_PROVIDER_IDS = ['anthropic', 'openai-codex', 'github-copilot'] as const

function oauthProviders(): Provider[] {
  const byId = new Map(builtinProviders().map((provider) => [provider.id, provider]))
  return OAUTH_PROVIDER_IDS.flatMap((id) => {
    const provider = byId.get(id)
    return provider?.auth.oauth ? [provider] : []
  })
}

// ---------------------------------------------------------------------------
// AuthManager
// ---------------------------------------------------------------------------

interface PendingOAuthPrompt {
  resolve: (value: string) => void
  reject: (err: Error) => void
  removeAbortListener: () => void
  flow: AbortController
}

interface ActiveOAuthFlow {
  controller: AbortController
  done: Promise<void>
}

export class AuthManager {
  private readonly credentialLock = new KeyedLock()
  private readonly rejectedRefreshTokens = new Map<string, string>()
  private readonly credentialGeneration = new Map<string, number>()
  private pendingPrompts = new Map<string, PendingOAuthPrompt>()
  private activeFlows = new Map<string, ActiveOAuthFlow>()
  /** Per-providerId connectedAt timestamps (iso). */
  private connectedAt = new Map<string, string>()

  /** Notify all windows after a credential write or explicit rejection. */
  setOnChange(fn: () => void): void {
    onAuthChange = fn
  }

  /** Credential kind only: safe input to per-message cost accounting. */
  async connectionType(providerId: string): Promise<'api_key' | 'oauth' | undefined> {
    const credential = (await readAuthJson())[providerId]
    if (credential) return credential.type
    if (getEnvApiKey(providerId)) return 'api_key'
    const custom = (await readCustomOpenAIProviders()).find(provider => provider.id === providerId)
    return custom?.apiKey ? 'api_key' : undefined
  }

  async listProviders(): Promise<AuthProviderDescriptor[]> {
    const oauth: AuthProviderDescriptor[] = []
    for (const p of oauthProviders()) {
      oauth.push({
        id: p.id,
        name: p.auth.oauth!.name,
        kind: 'oauth',
      })
    }
    const apiKey = apiKeyProviders()
    return [...oauth, ...apiKey]
  }

  async status(): Promise<AuthProviderStatus[]> {
    const result: AuthProviderStatus[] = []
    const authData = await readAuthJson()

    // OAuth providers
    for (const p of oauthProviders()) {
      const cred = authData[p.id]
      const connected = cred?.type === 'oauth'
      result.push({
        id: p.id,
        method: 'oauth',
        environmentVariable: getEnvApiKey(p.id) ? findEnvKeys(p.id)?.find(name => name !== 'ANTHROPIC_AUTH_TOKEN') : undefined,
        health: cred?.type === 'oauth' && this.rejectedRefreshTokens.has(p.id) ? 'needsAttention' : keyHealth(p.id,'oauth'),
        connected,
        source: connected ? 'oauth' : undefined,
        connectedAt: connected ? this.connectedAt.get(p.id) : undefined,
      })
    }

    // Built-in API-key providers (auth.json + env vars)
    for (const p of apiKeyProviders()) {
      const hasAuthJson = authData[p.id]?.type === 'api_key'
      const hasEnv = !!getEnvApiKey(p.id)
      const connected = hasAuthJson || (hasEnv && authData[p.id]?.type !== 'oauth')
      result.push({
        id: p.id,
        method: hasAuthJson ? 'api_key' : hasEnv ? 'env' : 'api_key',
        health: keyHealth(p.id,hasAuthJson ? 'api_key' : hasEnv ? 'env' : 'api_key'),
        environmentVariable: hasEnv ? findEnvKeys(p.id)?.find(name => name !== 'ANTHROPIC_AUTH_TOKEN') : undefined,
        connected,
        source: hasAuthJson ? 'config' : hasEnv ? 'env' : undefined,
        connectedAt: connected ? this.connectedAt.get(p.id) : undefined,
      })
    }

    // Custom OpenAI-compatible endpoints live in models.json, not auth.json.
    // Keys are optional since local servers (Ollama, LM Studio, vLLM) ignore them.
    for (const custom of await readCustomOpenAIProviders()) {
      const connected = !!custom.baseUrl && custom.models.length > 0
      result.push({
        id: custom.id,
        method: 'custom',
        health: keyHealth(custom.id,'custom'),
        connected,
        source: connected ? 'config' : undefined,
        connectedAt: connected ? this.connectedAt.get(custom.id) : undefined,
      })
    }

    return result
  }

  /** The models the user can pick right now, derived purely from persisted
   *  state — connected providers in auth.json (or env keys) crossed with pi's
   *  static model catalog, plus the custom OpenAI endpoint's models from
   *  models.json. No running pi session required, so the same list backs the
   *  chat model picker and the Settings → Cate Agent default-model dropdown. */
  async listAvailableModels(): Promise<CodingModelDescriptor[]> {
    const statuses = await this.status()
    const connected = new Set(statuses.filter((s) => s.connected).map((s) => s.id))
    const customProviders = await readCustomOpenAIProviders()
    const customIds = new Set(customProviders.map((provider) => provider.id))

    const out: CodingModelDescriptor[] = []
    const seen = new Set<string>() // `${provider}:${id}` — OAuth + API-key share ids

    for (const providerId of connected) {
      if (customIds.has(providerId)) continue
      // getBuiltinModels indexes a static catalog and returns [] for unknown
      // ids, so calling it with any provider string is safe. pi's KnownProvider
      // union can drift ahead of that catalog (0.80.7 widened the union past the
      // generated model keys), so call through a widened, catalog-independent
      // signature instead of the exported generic.
      for (const m of listBuiltinModels(providerId)) {
        const key = `${m.provider}:${m.id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({
          provider: m.provider,
          id: m.id,
          label: m.name ?? m.id,
          method: statuses.find(status => status.id === providerId && status.connected)?.method,
          contextWindow: m.contextWindow ?? 0,
          reasoning: m.reasoning ?? false,
          thinkingLevels: getSupportedThinkingLevels(m as Model<Api>),
        })
      }
    }

    for (const custom of customProviders) {
      if (!connected.has(custom.id)) continue
      for (const id of custom.models) {
        const key = `${custom.id}:${id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ provider: custom.id, method: 'custom', endpointName: custom.name, id, label: id, contextWindow: 0, reasoning: false })
      }
    }

    return out
  }

  // -------------------------------------------------------------------------
  // Verification — is the credential usable right now?
  //
  // status() is presence-only. verify() adds the one check that presence can't
  // give: whether an OAuth token can still be minted, or whether the user must
  // re-authenticate. This lives in main because OAuth login/refresh already does
  // (it drives the browser + local callback) — it is NOT model inference.
  //
  // We deliberately do NOT make a live model request here: inference runs through
  // the runtime (pi, local or remote — see CodingManager), never the desktop
  // process. Whether an API key actually works is proven by the real session on
  // its first turn; here API-key / env / custom-openai credentials are reported
  // by presence.
  // -------------------------------------------------------------------------

  async verify(providerId: string): Promise<ProviderVerification> {
    const auth = await readAuthJson()
    const cred = auth[providerId]

    // OAuth: minting/refreshing the access token IS the reliable test — it proves
    // the refresh token is still valid. Only explicit rejection requires sign-in.
    // Anthropic offers both OAuth sign-in and an API key under one id; a stored
    // or env API key is checked by presence below, not as a missing OAuth token.
    const apiKey = cred?.type === 'api_key' || (!cred && !!findEnvKeys(providerId))
    const oauth = apiKey ? undefined : oauthProviders().find((provider) => provider.id === providerId)?.auth.oauth
    if (oauth) {
      if (cred?.type !== 'oauth') return { id: providerId, health: 'needsReauth' }
      try {
        const next = await this.resolveCredential(providerId)
        if (!next) return { id: providerId, health: 'needsReauth' }
        await oauth.toAuth(next as OAuthCredential)
        return { id: providerId, health: 'ok' }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        const health = isRejectedSignIn(error) ? 'needsReauth' : 'error'
        log.info('[authManager] verify provider=%s outcome=%s', providerId, health)
        return { id: providerId, health, error: safeAuthError(error) }
      }
    }

    // Cate-managed custom providers live in models.json, not auth.json —
    // verification is presence-only.
    if (providerId === 'custom-openai' || providerId.startsWith('custom-openai-')) {
      const custom = (await readCustomOpenAIProviders()).find((provider) => provider.id === providerId)
      const connected = !!custom && !!custom.baseUrl && custom.models.length > 0
      return { id: providerId, health: connected ? 'ok' : 'error' }
    }

    // API-key / env providers: presence only (the runtime session validates the
    // key for real on first use).
    const hasCredential = cred?.type === 'api_key' || !!findEnvKeys(providerId)
    return { id: providerId, health: hasCredential ? 'ok' : 'error' }
  }

  /** Explicit retry only; presence/readiness never sends these model-list requests. */
  async retryConnection(providerId: string, owner: number): Promise<void> {
    const status = (await this.status()).find(status => status.id === providerId && status.connected)
    if (!status) return
    let health: 'ok' | 'needsAttention' | 'unreachable' = 'unreachable'
    try {
      if (status.method === 'custom') {
        const provider = (await readCustomOpenAIProviders()).find(provider => provider.id === providerId)!
        const result = await listRemoteModels(provider.baseUrl,provider.apiKey)
        health = result.result === 'ok' || result.result === 'unlisted' ? 'ok' : result.result === 'rejected' || result.result === 'needs-key' ? 'needsAttention' : 'unreachable'
      } else {
        const credential = await this.resolveCredential(providerId)
        if (!credential) return
        if (credential.type === 'api_key') {
          const result = await checkKey(providerId,credential.key ?? '',crypto.randomUUID(),owner)
          health = healthFromCheck(result)
        } else {
          const oauth = oauthProviders().find(provider => provider.id === providerId)?.auth.oauth
          if (!oauth) return
          const auth = await oauth.toAuth(credential as OAuthCredential)
          const url = providerId === 'anthropic'
            ? 'https://api.anthropic.com/v1/models'
            : providerId === 'openai-codex'
              ? 'https://chatgpt.com/backend-api/codex/models'
              : `${auth.baseUrl?.replace(/\/$/,'') ?? 'https://api.githubcopilot.com'}/models`
          const result = await checkKey(providerId, auth.apiKey ?? '', crypto.randomUUID(), owner, false, {
            url,
            headers: {
              Authorization: `Bearer ${auth.apiKey}`,
              ...(providerId === 'anthropic'
                ? { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20' }
                : {}),
            },
          })
          health = healthFromCheck(result)
        }
      }
    } catch (error) { health = isRejectedSignIn(error instanceof Error ? error.message : '') ? 'needsAttention' : 'unreachable' }
    setKeyHealth(providerId,health,status.method)
  }

  /** The desktop is the sole refresh authority. Never return its refresh token. */
  async resolveCredential(providerId: string): Promise<BrokerCredential | undefined> {
    const generation = this.credentialGeneration.get(providerId) ?? 0
    return this.credentialLock.run(providerId, async () => {
      if ((this.credentialGeneration.get(providerId) ?? 0) !== generation) throw new Error(englishT('agent:credentialBroker.signInChanged'))
      const cred = (await readAuthJson())[providerId]
      if (!cred) {
        const key = getEnvApiKey(providerId)
        return key ? { type: 'api_key', key } : undefined
      }
      if (cred.type !== 'oauth') return cred
      const oauth = oauthProviders().find(provider => provider.id === providerId)?.auth.oauth
      if (!oauth) throw new Error(englishT('agent:credentialBroker.providerUnavailable'))
      let next = cred
      if (Date.now() + 5 * 60_000 >= cred.expires) {
        if (this.rejectedRefreshTokens.get(providerId) === cred.refresh) throw new Error(englishT('agent:credentialBroker.invalidGrant'))
        let renewedElsewhere = false
        try {
          next = await oauth.refresh(cred as OAuthCredential, AbortSignal.timeout(15_000))
        } catch (error) {
          // A newer login/logout owns the state even if the old request failed.
          if ((this.credentialGeneration.get(providerId) ?? 0) !== generation) {
            throw new Error(englishT('agent:credentialBroker.refreshSignInChanged'))
          }
          const rejected = isRejectedSignIn(error instanceof Error ? error.message : String(error))
          // Each renewal replaces the refresh token. Another app sharing this file
          // (a test copy of the app) may have renewed first: use its fresh token.
          const latest = rejected ? (await readAuthJson())[providerId] : undefined
          if (latest?.type === 'oauth' && latest.refresh !== cred.refresh && Date.now() + 5 * 60_000 < latest.expires) {
            next = latest
            renewedElsewhere = true
            log.info('[authManager] refresh provider=%s outcome=renewed-elsewhere', providerId)
          } else {
            if (rejected) {
              this.rejectedRefreshTokens.set(providerId, cred.refresh)
              notifyAuthChanged()
            }
            log.info('[authManager] refresh provider=%s outcome=%s', providerId, rejected ? 'rejected' : 'retryable')
            throw new Error(rejected ? englishT('agent:credentialBroker.invalidGrant') : englishT('agent:credentialBroker.refreshUnavailable'))
          }
        }
        if ((this.credentialGeneration.get(providerId) ?? 0) !== generation) {
          throw new Error(englishT('agent:credentialBroker.refreshSignInChanged'))
        }
        if (!renewedElsewhere) {
          await updateAuthJson(current => {
            if ((this.credentialGeneration.get(providerId) ?? 0) !== generation) throw new Error(englishT('agent:credentialBroker.refreshSignInChanged'))
            return { ...current, [providerId]: next }
          })
          log.info('[authManager] refresh provider=%s outcome=ok', providerId)
        }
        this.connectedAt.set(providerId, new Date().toISOString())
      }
      if ((this.credentialGeneration.get(providerId) ?? 0) !== generation) throw new Error(englishT('agent:credentialBroker.signInChanged'))
      const usable = { ...next }
      delete (usable as Partial<OAuthCredential>).refresh
      return { ...usable, refresh: 'desktop-broker', type: 'oauth' } as BrokerCredential
    })
  }

  async broker(request: CredentialBrokerRequest): Promise<unknown> {
    if (request.operation === 'list') {
      return Object.entries(await readAuthJson()).map(([providerId, credential]) => ({ providerId, type: credential.type }))
    }
    try {
      return await this.resolveCredential(request.providerId)
    } catch (error) {
      // A refused sign-in reads as no sign-in. Pi checks every provider at once,
      // so an error here would leave it with no models at all, not just this one.
      if (isRejectedSignIn(error instanceof Error ? error.message : String(error))) return undefined
      throw error
    }
  }

  private invalidateCredential(providerId: string): void {
    setKeyHealth(providerId,'ok','api_key'); setKeyHealth(providerId,'ok','oauth')
    this.rejectedRefreshTokens.delete(providerId)
    this.credentialGeneration.set(providerId, (this.credentialGeneration.get(providerId) ?? 0) + 1)
  }

  // -------------------------------------------------------------------------
  // OAuth flow
  // -------------------------------------------------------------------------

  /** Cancel any in-flight OAuth flow for this provider — rejects pending
   *  prompts so pi-ai's awaiter unblocks and the local callback server closes
   *  via the `finally` in startOAuth. */
  cancelOAuth(providerId: string): void {
    this.activeFlows.get(providerId)?.controller.abort(new MessageError({ key: 'agent:providers.oauth.cancelled' }))
  }

  /** Signs this computer in to `providerId`. `openHere: false` (a joined screen
   *  signing the server in, Always-On Server REQ-012 AC3): the sign-in page is
   *  not opened on this computer; `sender` gets its address to open on its own. */
  async startOAuth(providerId: string, sender: Pick<WebContents, 'isDestroyed' | 'send'>, options: { openHere?: boolean } = {}): Promise<void> {
    const openHere = options.openHere !== false
    const oauth = oauthProviders().find((provider) => provider.id === providerId)?.auth.oauth
    if (!oauth) throw new MessageError({ key: 'agent:providers.oauth.unknownProvider', params: { providerId } })
    const previous = this.activeFlows.get(providerId)
    const controller = new AbortController()
    let resolveDone!: () => void
    const flow: ActiveOAuthFlow = {
      controller,
      done: new Promise<void>((resolve) => { resolveDone = resolve }),
    }
    // Publish this replacement before waiting for its predecessor to clean up.
    // A still newer request can then cancel this queued flow and wait on its
    // completion, keeping every login serialized behind the previous one.
    this.activeFlows.set(providerId, flow)
    previous?.controller.abort(new MessageError({ key: 'agent:providers.oauth.replaced' }))

    const send = (event: OAuthFlowEvent): void => {
      try {
        if (!sender.isDestroyed()) sender.send(AUTH_OAUTH_EVENT, providerId, event)
      } catch (err) {
        log.warn('[authManager] failed to send oauth event: %O', err)
      }
    }

    const newPromptId = (): string => `oauth-${providerId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    const awaitPrompt = (promptId: string, signals: AbortSignal[]): Promise<string> => {
      return new Promise<string>((resolve, reject) => {
        let settled = false
        const finish = (fn: () => void): void => {
          if (settled) return
          settled = true
          for (const signal of signals) signal.removeEventListener('abort', onAbort)
          this.pendingPrompts.delete(promptId)
          fn()
        }
        const onAbort = (event: Event): void => {
          const signal = event.target as AbortSignal
          finish(() => reject(signal.reason instanceof Error ? signal.reason : new MessageError({ key: 'agent:providers.oauth.promptCancelled' })))
        }
        const aborted = signals.find((signal) => signal.aborted)
        if (aborted) {
          finish(() => reject(aborted.reason instanceof Error ? aborted.reason : new MessageError({ key: 'agent:providers.oauth.promptCancelled' })))
          return
        }
        for (const signal of signals) signal.addEventListener('abort', onAbort, { once: true })
        this.pendingPrompts.set(promptId, {
          resolve: (value) => finish(() => resolve(value)),
          reject: (err) => finish(() => reject(err)),
          removeAbortListener: () => {
            for (const signal of signals) signal.removeEventListener('abort', onAbort)
          },
          flow: controller,
        })
      })
    }

    const notify = (event: AuthEvent): void => {
      if (event.type === 'auth_url') {
        send({ type: 'auth', url: event.url, instructions: event.instructions })
        if (openHere) shell.openExternal(event.url).catch((err) => {
          log.warn('[authManager] shell.openExternal failed for %s: %O', providerId, err)
        })
      } else if (event.type === 'device_code') {
        send({ type: 'deviceCode', userCode: event.userCode, verificationUri: event.verificationUri,
          intervalSeconds: event.intervalSeconds, expiresInSeconds: event.expiresInSeconds })
        if (openHere) shell.openExternal(event.verificationUri).catch((err) => {
          log.warn('[authManager] shell.openExternal failed for %s: %O', providerId, err)
        })
      } else {
        send({ type: 'progress', message: event.message })
      }
    }

    const prompt = async (request: AuthPrompt): Promise<string> => {
      const promptId = newPromptId()
      const reply = awaitPrompt(promptId, request.signal
        ? [request.signal, controller.signal]
        : [controller.signal])
      if (request.type === 'text' || request.type === 'secret') {
        send({
          type: 'prompt',
          promptId,
          message: request.message,
          placeholder: request.placeholder,
        })
      } else if (request.type === 'select') {
        send({
          type: 'select',
          promptId,
          message: request.message,
          options: request.options.map((option) => ({ ...option })),
        })
      } else {
        send({ type: 'manualCode', promptId })
      }
      return await reply
    }

    const interaction: ProviderAuthInteraction = { signal: controller.signal, notify, prompt }

    try {
      await previous?.done
      if (controller.signal.aborted || this.activeFlows.get(providerId) !== flow) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new MessageError({ key: 'agent:providers.oauth.replaced' })
      }
      const credentials = await oauth.login(interaction)
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new MessageError({ key: 'agent:providers.oauth.cancelled' })
      }
      this.invalidateCredential(providerId)
      await this.credentialLock.run(providerId, () => {
        controller.signal.throwIfAborted()
        return updateAuthJson((current) => ({ ...current, [providerId]: credentials }))
      })
      this.connectedAt.set(providerId, new Date().toISOString())
      send({ type: 'done' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[authManager] OAuth flow failed for %s: %s', providerId, message)
      const messageRef = refOf(err)
      send({ type: 'error', message, ...(messageRef ? { messageRef } : {}) })
      throw err instanceof Error ? err : new Error(message)
    } finally {
      // Reject any unresolved prompts so awaiters don't hang.
      for (const p of this.pendingPrompts.values()) {
        if (p.flow === controller) {
          p.removeAbortListener()
          p.reject(new MessageError({ key: 'agent:providers.oauth.endedBeforeAnswer' }))
        }
      }
      if (this.activeFlows.get(providerId) === flow) this.activeFlows.delete(providerId)
      resolveDone()
    }
  }

  handlePromptReply(promptId: string, value: string | null): void {
    const pending = this.pendingPrompts.get(promptId)
    if (!pending) {
      log.warn('[authManager] no pending prompt for id %s', promptId)
      return
    }
    if (value == null) {
      pending.reject(new MessageError({ key: 'agent:providers.oauth.promptCancelledByUser' }))
    } else {
      pending.resolve(value)
    }
  }

  // -------------------------------------------------------------------------
  // API key management
  // -------------------------------------------------------------------------

  /** This computer's own API key for `providerId`, if it has one stored; never
   *  a sign-in (a subscription's session is never copied: Always-On Server
   *  REQ-012 AC4, AC6). */
  async apiKeyFor(providerId: string): Promise<string | undefined> {
    const stored = (await readAuthJson())[providerId] as { type?: unknown; key?: unknown } | undefined
    return stored?.type === 'api_key' && typeof stored.key === 'string' && stored.key ? stored.key : undefined
  }

  async saveApiKey(providerId: string, key: string): Promise<void> {
    this.cancelOAuth(providerId)
    this.invalidateCredential(providerId)
    await this.credentialLock.run(providerId, () => updateAuthJson((current) => ({
      ...current,
      [providerId]: { type: 'api_key', key },
    })))
    this.connectedAt.set(providerId, new Date().toISOString())
  }

  async deleteProvider(providerId: string): Promise<void> {
    this.cancelOAuth(providerId)
    this.invalidateCredential(providerId)
    await this.credentialLock.run(providerId, () => updateAuthJson((current) => {
      const remaining = { ...current }
      delete remaining[providerId]
      return remaining
    }))
    this.connectedAt.delete(providerId)
  }

  // -------------------------------------------------------------------------
}

function isRejectedSignIn(message: string): boolean {
  return /invalid_grant|refresh_token_reused|refresh.token.{0,30}(expired|revoked|invalid)|(?:invalid|revoked|expired).{0,20}refresh.token/i.test(message)
}

function safeAuthError(message: string): string {
  return isRejectedSignIn(message) ? 'Sign-in is no longer valid. Reconnect this provider.' : 'Provider connection unavailable. Please retry.'
}

// Single shared instance — main process is one per app.
export const authManager = new AuthManager()
