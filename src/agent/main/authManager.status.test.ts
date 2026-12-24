// Tests for AuthManager.status(): every entry names its method, and keys found
// in environment variables are reported with the variable they came from.
// pi-ai's real provider catalog and environment lookup run; auth.json is a
// real temp file. Every value here is made up.

import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const h = vi.hoisted(() => ({ authJsonPath: '' }))
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))
vi.mock('./codingDir', () => ({ sharedAuthPath: () => h.authJsonPath }))
vi.mock('./customModels', () => ({ readCustomOpenAIProviders: vi.fn(async () => []) }))

import { AuthManager, apiKeyProviders } from './authManager'
import { activeAnthropicConnection, connectionStatus } from '../../shared/connectionStatus'
import { readGroqCredential } from '../../main/voice/groqKey'
import { makeTestTemp } from '../../test/testTempFolder'

// The variable each key provider is read from, as shown in "Found in <VARIABLE>".
const ENV_VARIABLES: Record<string, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  google: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  xai: 'XAI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  moonshotai: 'MOONSHOT_API_KEY',
  zai: 'ZAI_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
  huggingface: 'HF_TOKEN',
  'cloudflare-workers-ai': 'CLOUDFLARE_API_KEY',
  'vercel-ai-gateway': 'AI_GATEWAY_API_KEY',
}
const signIn = {
  type: 'oauth', access: 'made-up-access', refresh: 'made-up-refresh', expires: 4102444800000,
}

function seedAuth(data: Record<string, unknown>): void {
  fs.writeFileSync(h.authJsonPath, JSON.stringify(data), 'utf-8')
}

beforeEach(() => {
  const dir = makeTestTemp('auth-status-')
  h.authJsonPath = path.join(dir, 'auth.json')
  seedAuth({})
  // The machine running the tests may have real keys set; hide all of them.
  const names = [...Object.values(ENV_VARIABLES), 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN']
  for (const name of names) {
    vi.stubEnv(name, '')
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(path.dirname(h.authJsonPath), { recursive: true, force: true })
})

test('phase17 T-U-034 a sign-in, a saved key and ANTHROPIC_API_KEY are three distinguishable entries',
  async () => {
    const manager = new AuthManager()
    seedAuth({ anthropic: signIn })
    const bySignIn = await manager.status()
    expect(bySignIn.map(status => status.method)).not.toContain(undefined)
    expect(activeAnthropicConnection(bySignIn))
      .toMatchObject({ id: 'anthropic', method: 'oauth', connected: true })
    expect(connectionStatus(bySignIn, 'anthropic', 'api_key')).toMatchObject({ connected: false })

    seedAuth({ anthropic: { type: 'api_key', key: 'sk-ant-made-up' } })
    const byKey = await manager.status()
    expect(activeAnthropicConnection(byKey))
      .toMatchObject({ method: 'api_key', source: 'config', connected: true })
    expect(connectionStatus(byKey, 'anthropic', 'oauth')).toMatchObject({ connected: false })

    seedAuth({})
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-made-up-env')
    const byEnv = await manager.status()
    expect(activeAnthropicConnection(byEnv)).toMatchObject({
      method: 'env', source: 'env', environmentVariable: 'ANTHROPIC_API_KEY', connected: true,
    })
    expect(connectionStatus(byEnv, 'anthropic', 'oauth')).toMatchObject({ connected: false })

    const active = [bySignIn, byKey, byEnv].map(statuses => activeAnthropicConnection(statuses)!.method)
    expect(new Set(active).size).toBe(3)
  })

test('phase17 T-U-038 each provider\'s environment variable gives method env; a saved key or sign-in wins',
  async () => {
    const manager = new AuthManager()
    const providers = apiKeyProviders().map(provider => provider.id)
    expect(providers.sort()).toStrictEqual(Object.keys(ENV_VARIABLES).sort())

    for (const id of providers) {
      vi.stubEnv(ENV_VARIABLES[id], `made-up-${id}-env-key`)
      const status = connectionStatus(await manager.status(), id, 'env')
      expect(status, id)
        .toMatchObject({ connected: true, source: 'env', environmentVariable: ENV_VARIABLES[id] })
      vi.stubEnv(ENV_VARIABLES[id], '')
      expect(connectionStatus(await manager.status(), id, 'env'), id).toBeUndefined()
    }

    // Chat reads GROQ_API_KEY; Voice doesn't (Voice Models Decision 8, changed 2026-12-16).
    vi.stubEnv('GROQ_API_KEY', 'made-up-groq-env-key')
    expect(connectionStatus(await manager.status(), 'groq', 'env')).toMatchObject({ connected: true })
    await expect(readGroqCredential()).resolves.toStrictEqual({ key: null, source: 'missing' })

    // A saved key takes priority over the environment key.
    for (const id of providers) vi.stubEnv(ENV_VARIABLES[id], `made-up-${id}-env-key`)
    const savedKeys = providers.map(id => [id, { type: 'api_key', key: `made-up-${id}-saved` }])
    seedAuth(Object.fromEntries(savedKeys))
    const saved = await manager.status()
    for (const id of providers) {
      expect(connectionStatus(saved, id, 'api_key'), id)
        .toMatchObject({ connected: true, source: 'config' })
      expect(connectionStatus(saved, id, 'env'), id).toBeUndefined()
    }
    await expect(readGroqCredential()).resolves.toStrictEqual({ key: 'made-up-groq-saved', source: 'stored' })

    // A saved sign-in takes priority over ANTHROPIC_API_KEY, and the variable is still named
    // for the row's priority note.
    seedAuth({ anthropic: signIn })
    const signedIn = await manager.status()
    expect(activeAnthropicConnection(signedIn)).toMatchObject({
      method: 'oauth', environmentVariable: 'ANTHROPIC_API_KEY',
    })
    expect(connectionStatus(signedIn, 'anthropic', 'env')).toMatchObject({ connected: false })
  })

test('phase17 T-I-116 Try again sends a key row\'s check request and a sign-in\'s model-list '
  + 'request, never only verify; the grey mark stays until one succeeds', async () => {
  const { keyHealth, setKeyHealth } = await import('../../main/keyHealth')
  const manager = new AuthManager()
  const verify = vi.spyOn(manager, 'verify')
  seedAuth({ groq: { type: 'api_key', key: 'made-up-groq-key' }, anthropic: signIn })
  const cases = [
    { id: 'groq', method: 'api_key', url: 'https://api.groq.com/openai/v1/models',
      authorization: 'Bearer made-up-groq-key' },
    { id: 'anthropic', method: 'oauth', url: 'https://api.anthropic.com/v1/models',
      authorization: 'Bearer made-up-access' },
  ] as const
  try {
    for (const { id, method, url, authorization } of cases) {
      setKeyHealth(id, 'unreachable', method)
      const fetcher = vi.fn(async () => new Response('', { status: 503 }))
      vi.stubGlobal('fetch', fetcher)
      await manager.retryConnection(id, 4)
      expect(fetcher, id).toHaveBeenCalledOnce()
      const [sentTo, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
      expect(sentTo, id).toBe(url)
      expect((init.headers as Record<string, string>).Authorization
        ?? (init.headers as Record<string, string>)['x-api-key'], id).toBe(authorization)
      expect(keyHealth(id, method), id).toBe('unreachable')

      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
      await manager.retryConnection(id, 4)
      expect(keyHealth(id, method), id).toBe('ok')
    }
    expect(verify).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    for (const { id, method } of cases) setKeyHealth(id, 'ok', method)
  }
})
