// Tests for AuthManager.verify — the "is this credential usable?" check.
// OAuth is actively refreshed (that's legitimately main's job); API-key / env /
// custom providers are reported by presence (no model inference runs in main).
// pi-ai and the auth.json path are mocked; a real temp file backs auth.json so
// OAuth token write-back is exercised.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'path'
import fs from 'fs'
import type { WebContents } from 'electron'

const h = vi.hoisted(() => ({
  authJsonPath: '',
  userData: '',
  refresh: vi.fn(),
  toAuth: vi.fn(),
  login: vi.fn(),
  getModels: vi.fn(),
  getProviders: vi.fn(),
  findEnvKeys: vi.fn(),
  readCustomOpenAIProviders: vi.fn(),
}))

vi.mock('electron', () => ({ app: { getPath: () => h.userData }, shell: {} }))
vi.mock('./codingDir', () => ({ sharedAuthPath: () => h.authJsonPath }))
vi.mock('./customModels', () => ({
  readCustomOpenAIProviders: () => h.readCustomOpenAIProviders(),
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  findEnvKeys: (...args: unknown[]) => h.findEnvKeys(...args),
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai/providers/all', () => ({
  builtinProviders: () => [
    { id: 'openrouter', auth: { oauth: { name: 'OpenRouter OAuth' } } },
    { id: 'github-copilot', auth: { oauth: { name: 'GitHub Copilot', login: h.login, refresh: h.refresh, toAuth: h.toAuth } } },
    { id: 'anthropic', auth: { oauth: { name: 'Anthropic Pro/Max', login: h.login, refresh: h.refresh, toAuth: h.toAuth } } },
    { id: 'xai', auth: { oauth: { name: 'xAI OAuth' } } },
    { id: 'openai-codex', auth: { oauth: { name: 'ChatGPT', login: h.login, refresh: h.refresh, toAuth: h.toAuth } } },
  ],
  getBuiltinModels: (...args: unknown[]) => h.getModels(...args),
  getBuiltinProviders: () => h.getProviders(),
}))

import { authManager } from './authManager'
import { makeTestTemp } from '../../test/testTempFolder'

function seedAuth(data: Record<string, unknown>): void {
  fs.writeFileSync(h.authJsonPath, JSON.stringify(data), 'utf-8')
}
function readAuth(): Record<string, { type: string; access?: string; expires?: number; key?: string }> {
  return JSON.parse(fs.readFileSync(h.authJsonPath, 'utf-8'))
}

beforeEach(() => {
  h.userData = makeTestTemp('auth-')
  h.authJsonPath = path.join(h.userData, 'auth.json')
  seedAuth({})
  h.refresh.mockReset()
  h.toAuth.mockReset().mockResolvedValue({ apiKey: 'resolved' })
  h.login.mockReset()
  h.getModels.mockReset()
  // pi's live catalog: curated ids plus entries the picker must NOT offer
  // (non-API-key auth, OAuth-only, regional variants).
  h.getProviders.mockReset().mockReturnValue([
    'amazon-bedrock', 'anthropic', 'azure-openai-responses', 'cerebras',
    'cloudflare-ai-gateway', 'cloudflare-workers-ai', 'deepseek', 'fireworks',
    'github-copilot', 'google', 'google-vertex', 'groq', 'huggingface',
    'kimi-coding', 'minimax', 'minimax-cn', 'mistral', 'moonshotai',
    'moonshotai-cn', 'openai', 'openai-codex', 'opencode', 'opencode-go',
    'openrouter', 'together', 'vercel-ai-gateway', 'xai', 'xiaomi',
    'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'zai',
  ])
  h.findEnvKeys.mockReset().mockReturnValue(undefined)
  h.readCustomOpenAIProviders.mockReset().mockResolvedValue([])
})

afterEach(() => {
  fs.rmSync(h.userData, { recursive: true, force: true })
})

describe('AuthManager.verify — OAuth', () => {
  it('T-U-3b.1.17 returns ok and persists a refreshed token', async () => {
    seedAuth({ anthropic: { type: 'oauth', access: 'old', refresh: 'r', expires: 1 } })
    h.refresh.mockResolvedValue({ type: 'oauth', access: 'new', refresh: 'r', expires: 9999 })

    const startedAt = Date.now()
    const res = await authManager.verify('anthropic')

    expect(res).toStrictEqual({ id: 'anthropic', health: 'ok' })
    const status = (await authManager.status()).find((provider) => provider.id === 'anthropic')
    expect(Date.parse(status!.connectedAt!)).toBeGreaterThanOrEqual(startedAt)
    // The refreshed credential was written back to auth.json.
    expect(readAuth().anthropic).toMatchObject({ type: 'oauth', access: 'new', expires: 9999 })
    expect(h.refresh).toHaveBeenCalledWith(expect.objectContaining({ access: 'old' }), expect.any(AbortSignal))
    expect(h.toAuth).toHaveBeenCalledWith(expect.objectContaining({ access: 'new' }))
  })

  it('T-U-3b.1.16 resolves but does not refresh an unexpired credential', async () => {
    seedAuth({ anthropic: { type: 'oauth', access: 'same', refresh: 'r', expires: 4102444800000 } })

    const res = await authManager.verify('anthropic')
    expect(res.health).toBe('ok')
    expect(h.refresh).not.toHaveBeenCalled()
    expect(h.toAuth).toHaveBeenCalledWith(expect.objectContaining({ access: 'same' }))
    expect(readAuth().anthropic).toMatchObject({ access: 'same', expires: 4102444800000 })
  })

  it('T-U-3b.1.18 returns needsReauth when refresh throws', async () => {
    seedAuth({ anthropic: { type: 'oauth', access: 'old', refresh: 'r', expires: 1 } })
    h.refresh.mockRejectedValue(new Error('refresh_token expired'))

    const res = await authManager.verify('anthropic')
    expect(res).toMatchObject({ id: 'anthropic', health: 'needsReauth', error: 'Sign-in is no longer valid. Reconnect this provider.' })
  })

  it('returns needsReauth when there is no oauth credential', async () => {
    const res = await authManager.verify('anthropic')
    expect(res).toStrictEqual({ id: 'anthropic', health: 'needsReauth' })
  })

  it('T-U-3b.1.19 loads legacy auth fixtures without rewriting and refreshes only the expired provider', async () => {
    const fixture = fs.readFileSync(path.resolve('src/test/piHarness/fixtures/auth-0.80.6.json'), 'utf8')
    fs.writeFileSync(h.authJsonPath, fixture, 'utf8')
    h.refresh.mockResolvedValue({ type: 'oauth', access: 'renewed', refresh: 'fixture-openai-codex-refresh', expires: 4102444800000 })

    const statuses = await authManager.status()
    expect(statuses.slice(0, 3)).toStrictEqual([
        expect.objectContaining({ id: 'anthropic', connected: true }),
        expect.objectContaining({ id: 'openai-codex', connected: true }),
        expect.objectContaining({ id: 'github-copilot', connected: true }),
      ])
    expect(fs.readFileSync(h.authJsonPath, 'utf8')).toBe(fixture)

    await expect(authManager.verify('openai-codex')).resolves.toStrictEqual({ id: 'openai-codex', health: 'ok' })
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(readAuth()['openai-codex']).toMatchObject({ access: 'renewed' })
  })
})

describe('AuthManager.verify — API key (presence only, no inference in main)', () => {
  it('is ok when a stored api key is present', async () => {
    seedAuth({ openai: { type: 'api_key', key: 'sk-test' } })
    const res = await authManager.verify('openai')
    expect(res).toStrictEqual({ id: 'openai', health: 'ok' })
  })

  it('is ok when the credential comes from an env var', async () => {
    h.findEnvKeys.mockReturnValue(['OPENAI_API_KEY'])
    const res = await authManager.verify('openai')
    expect(res).toStrictEqual({ id: 'openai', health: 'ok' })
  })

  it('is ok for an API key stored under a provider that also offers OAuth sign-in', async () => {
    seedAuth({ anthropic: { type: 'api_key', key: 'sk-ant-test' } })
    await expect(authManager.verify('anthropic')).resolves.toStrictEqual({ id: 'anthropic', health: 'ok' })
    expect(h.refresh).not.toHaveBeenCalled()
  })

  it('is ok for an env key when a provider that also offers OAuth has no stored credential', async () => {
    h.findEnvKeys.mockReturnValue(['ANTHROPIC_API_KEY'])
    await expect(authManager.verify('anthropic')).resolves.toStrictEqual({ id: 'anthropic', health: 'ok' })
  })

  it('is error when there is no credential at all', async () => {
    const res = await authManager.verify('openai')
    expect(res).toMatchObject({ id: 'openai', health: 'error' })
  })
})

describe('AuthManager.listProviders — curated API-key catalog', () => {
  it('T-U-3b.1.08 / T-U-3b.1.09 offers OAuth providers plus the curated allow-list in order, OpenAI first', async () => {
    const providers = await authManager.listProviders()
    const apiKeyIds = providers.filter((p) => p.kind === 'apiKey').map((p) => p.id)

    expect(providers.slice(0, 3)).toStrictEqual([
      { id: 'anthropic', name: 'Anthropic Pro/Max', kind: 'oauth' },
      { id: 'openai-codex', name: 'ChatGPT', kind: 'oauth' },
      { id: 'github-copilot', name: 'GitHub Copilot', kind: 'oauth' },
    ])
    expect(providers.some((provider) => provider.kind === 'oauth' && ['openrouter', 'xai'].includes(provider.id))).toBe(false)
    expect(apiKeyIds).toStrictEqual([
      'openai', 'anthropic', 'openrouter', 'google', 'groq', 'xai', 'mistral',
      'deepseek', 'moonshotai', 'zai', 'minimax', 'cerebras', 'together',
      'fireworks', 'huggingface', 'cloudflare-workers-ai', 'vercel-ai-gateway',
    ])
    // Not offered: bare API keys can't authenticate these / OAuth-only /
    // regional variants — even though pi's catalog contains them.
    for (const id of ['azure-openai-responses', 'google-vertex', 'cloudflare-ai-gateway', 'github-copilot', 'amazon-bedrock', 'openai-codex', 'moonshotai-cn', 'xiaomi-token-plan-cn']) {
      expect(apiKeyIds).not.toContain(id)
    }
  })

  it('drops curated ids pi no longer knows (intersection with getProviders)', async () => {
    h.getProviders.mockReturnValue(['openai', 'groq'])
    const providers = await authManager.listProviders()
    const apiKeyIds = providers.filter((p) => p.kind === 'apiKey').map((p) => p.id)
    expect(apiKeyIds).toStrictEqual(['openai', 'groq'])
  })
})

describe('AuthManager — custom OpenAI providers', () => {
  it('reports status and selectable models for every configured provider', async () => {
    h.readCustomOpenAIProviders.mockResolvedValue([
      {
        id: 'custom-openai',
        name: 'Legacy',
        baseUrl: 'http://legacy/v1',
        apiKey: '',
        models: ['legacy-model'],
      },
      {
        id: 'custom-openai-team',
        name: 'Team Proxy',
        baseUrl: 'https://team.example/v1',
        apiKey: 'secret',
        models: ['team-a', 'team-b'],
      },
    ])

    expect(await authManager.status()).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'custom-openai', connected: true }),
      expect.objectContaining({ id: 'custom-openai-team', connected: true }),
    ]))
    expect(await authManager.listAvailableModels()).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'custom-openai', id: 'legacy-model' }),
      expect.objectContaining({ provider: 'custom-openai-team', id: 'team-a' }),
      expect.objectContaining({ provider: 'custom-openai-team', id: 'team-b' }),
    ]))
  })

  it('verifies each managed provider independently', async () => {
    h.readCustomOpenAIProviders.mockResolvedValue([
      {
        id: 'custom-openai-team',
        name: 'Team Proxy',
        baseUrl: 'https://team.example/v1',
        apiKey: 'secret',
        models: ['team-model'],
      },
    ])

    expect(await authManager.verify('custom-openai-team')).toStrictEqual({
      id: 'custom-openai-team',
      health: 'ok',
    })
    expect(await authManager.verify('custom-openai-missing')).toStrictEqual({
      id: 'custom-openai-missing',
      health: 'error',
    })
  })

  it('reports an incomplete provider as disconnected', async () => {
    h.readCustomOpenAIProviders.mockResolvedValue([{
      id: 'custom-openai',
      name: 'Legacy',
      baseUrl: '',
      apiKey: '',
      models: [],
    }])

    expect(await authManager.verify('custom-openai')).toStrictEqual({
      id: 'custom-openai',
      health: 'error',
    })
  })
})

describe('desktop credential authority', () => {
  const old = { type: 'oauth', access: 'old-access', refresh: 'private-refresh', expires: 1 }
  const renewed = { ...old, access: 'renewed', refresh: 'rotated-secret', expires: 4102444800000 }

  it('shares one refresh among simultaneous workspaces, remote workers, and verification', async () => {
    seedAuth({ anthropic: old, openai: { type: 'api_key', key: 'other-key' } })
    h.refresh.mockResolvedValue(renewed)
    const [workspace, remote, worker, verified] = await Promise.all([
      authManager.broker({ operation: 'read', providerId: 'anthropic' }),
      authManager.broker({ operation: 'read', providerId: 'anthropic' }),
      authManager.broker({ operation: 'read', providerId: 'anthropic' }),
      authManager.verify('anthropic'),
    ])
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(workspace).toStrictEqual(remote)
    expect(worker).toStrictEqual(workspace)
    expect(workspace).toMatchObject({ type: 'oauth', access: 'renewed', refresh: 'desktop-broker' })
    expect(JSON.stringify(workspace)).not.toContain('rotated-secret')
    expect(verified.health).toBe('ok')
    expect(readAuth()).toMatchObject({ anthropic: renewed, openai: { key: 'other-key' } })
  })

  it.each(['delete', 'replace', 'login'] as const)('cannot restore obsolete credentials after %s during refresh', async action => {
    seedAuth({ anthropic: old })
    let complete!: (value: typeof renewed) => void
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    h.refresh.mockImplementation(() => { entered(); return new Promise(resolve => { complete = resolve }) })
    const resolving = authManager.resolveCredential('anthropic')
    const rejected = expect(resolving).rejects.toThrow(/changed/)
    await started
    const loginCredential = { ...renewed, access: 'new-login', refresh: 'new-login-refresh' }
    h.login.mockResolvedValue(loginCredential)
    const changing = action === 'delete' ? authManager.deleteProvider('anthropic')
      : action === 'replace' ? authManager.saveApiKey('anthropic', 'new-login')
        : authManager.startOAuth('anthropic', { isDestroyed: () => false, send: vi.fn() } as unknown as WebContents)
    if (action === 'login') await vi.waitFor(() => expect(h.login).toHaveBeenCalledTimes(1))
    complete(renewed)
    await rejected
    await changing
    expect(readAuth().anthropic).toStrictEqual(action === 'delete' ? undefined : action === 'replace' ? { type: 'api_key', key: 'new-login' } : loginCredential)
  })

  it.each(['fetch failed', 'HTTP 429', 'HTTP 500', 'TimeoutError'])('preserves the sign-in and reports a retryable %s', async message => {
    seedAuth({ anthropic: old })
    h.refresh.mockRejectedValue(new Error(message))
    expect(await authManager.verify('anthropic')).toMatchObject({ health: 'error', error: expect.stringMatching(/retry/i) })
    expect(readAuth().anthropic).toStrictEqual(old)
    h.refresh.mockResolvedValue(renewed)
    expect(await authManager.verify('anthropic')).toMatchObject({ health: 'ok' })
  })

  describe('Pi reading a sign-in the provider refused', () => {
    // Pi checks every provider at once; an error for one left it with no models.
    it('reads as no sign-in, while Settings still asks to reconnect', async () => {
      seedAuth({ anthropic: { ...old, refresh: 'refused-for-pi' }, openai: { type: 'api_key', key: 'other-key' } })
      h.refresh.mockRejectedValue(new Error('HTTP 400 invalid_grant'))
      expect(await authManager.broker({ operation: 'read', providerId: 'anthropic' })).toBeUndefined()
      expect(await authManager.broker({ operation: 'read', providerId: 'openai' })).toStrictEqual({ type: 'api_key', key: 'other-key' })
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'needsReauth' })
      // The refused token is not sent to the provider again.
      expect(await authManager.broker({ operation: 'read', providerId: 'anthropic' })).toBeUndefined()
      expect(h.refresh).toHaveBeenCalledTimes(1)
      expect(readAuth().anthropic).toMatchObject({ refresh: 'refused-for-pi' })
    })

    it('still reports a renewal that failed for another reason, so Pi retries it', async () => {
      seedAuth({ anthropic: { ...old, refresh: 'retry-for-pi' } })
      h.refresh.mockRejectedValue(new Error('fetch failed'))
      await expect(authManager.broker({ operation: 'read', providerId: 'anthropic' })).rejects.toThrow(/retry/i)
    })
  })

  describe('another app sharing the sign-in file', () => {
    // A test copy of the app reads and writes the same auth.json. Each renewal
    // replaces the refresh token, so whichever app renews second is refused.
    it('uses the token the other app saved when its own renewal is refused', async () => {
      seedAuth({ anthropic: old })
      h.refresh.mockImplementation(async () => {
        seedAuth({ anthropic: renewed })
        throw new Error('HTTP 400 invalid_grant')
      })
      const credential = await authManager.broker({ operation: 'read', providerId: 'anthropic' })
      expect(credential).toMatchObject({ type: 'oauth', access: 'renewed', refresh: 'desktop-broker' })
      expect(readAuth().anthropic).toStrictEqual(renewed)
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'ok' })
      expect(h.refresh).toHaveBeenCalledTimes(1)
    })

    it('does not renew again once the other app has saved a fresh token', async () => {
      seedAuth({ anthropic: old })
      h.refresh.mockResolvedValueOnce(renewed)
      await authManager.broker({ operation: 'read', providerId: 'anthropic' })
      // The other app renews next and saves its own token.
      const elsewhere = { ...renewed, access: 'from-copy', refresh: 'copy-rotated' }
      seedAuth({ anthropic: elsewhere })
      expect(await authManager.broker({ operation: 'read', providerId: 'anthropic' })).toMatchObject({ access: 'from-copy' })
      expect(h.refresh).toHaveBeenCalledTimes(1)
    })

    it('still asks to sign in again when the file holds the same refused token', async () => {
      seedAuth({ anthropic: old })
      h.refresh.mockRejectedValue(new Error('HTTP 400 invalid_grant'))
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'needsReauth' })
      expect(readAuth().anthropic).toStrictEqual(old)
    })

    it('still asks to sign in again when the other app saved a token that has also expired', async () => {
      seedAuth({ anthropic: old })
      h.refresh.mockImplementation(async () => {
        seedAuth({ anthropic: { ...old, refresh: 'other-but-expired' } })
        throw new Error('HTTP 400 invalid_grant')
      })
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'needsReauth' })
    })

    it('does not take a token from the file after a retryable failure', async () => {
      // Its own refresh token: the manager remembers tokens refused in earlier tests.
      seedAuth({ anthropic: { ...old, refresh: 'retryable-refresh' } })
      h.refresh.mockImplementation(async () => {
        seedAuth({ anthropic: renewed })
        throw new Error('HTTP 500')
      })
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'error' })
      // The next request reads the file and finds the fresh token without renewing.
      expect(await authManager.verify('anthropic')).toMatchObject({ health: 'ok' })
      expect(h.refresh).toHaveBeenCalledTimes(1)
    })
  })

  it('recognizes explicit revocation without returning the provider response body', async () => {
    seedAuth({ anthropic: old })
    h.refresh.mockRejectedValue(new Error('HTTP 400 invalid_grant secret-provider-body'))
    expect(await authManager.verify('anthropic')).toStrictEqual({ id: 'anthropic', health: 'needsReauth', error: 'Sign-in is no longer valid. Reconnect this provider.' })
    expect(readAuth().anthropic).toStrictEqual(old)
  })

  it('retains OAuth account metadata and global API keys, while listing no secrets', async () => {
    seedAuth({ 'openai-codex': { ...renewed, accountId: 'account-1' }, openai: { type: 'api_key', key: 'api-secret' } })
    expect(await authManager.broker({ operation: 'read', providerId: 'openai-codex' })).toMatchObject({ accountId: 'account-1', refresh: 'desktop-broker' })
    expect(await authManager.broker({ operation: 'read', providerId: 'openai' })).toStrictEqual({ type: 'api_key', key: 'api-secret' })
    expect(await authManager.broker({ operation: 'list' })).toStrictEqual([{ providerId: 'openai-codex', type: 'oauth' }, { providerId: 'openai', type: 'api_key' }])
  })
})

it('serves the same authority to real local and remote Pi sessions without workspace auth files', async () => {
  const { startPi, requireHarnessNode } = await import('../../test/piHarness/harness')
  if (requireHarnessNode()) return
  seedAuth({ anthropic: { type: 'oauth', access: 'old', refresh: 'rotate-once', expires: 1 } })
  h.refresh.mockResolvedValue({ type: 'oauth', access: 'shared-access', refresh: 'desktop-only-refresh', expires: 4102444800000 })
  const sessions = await Promise.all([false, false, true].map(remoteTransport => startPi(
    [{ type: 'message', text: 'shared sign-in works' }],
    { remoteTransport, broker: request => authManager.broker(request) },
  )))
  try {
    await Promise.all(sessions.map(session => session.client.getState()))
    expect(h.refresh).toHaveBeenCalledTimes(1)
    await Promise.all(sessions.map(async session => {
      await session.client.prompt('respond')
      await session.waitFor('agent_settled')
      expect(session.events.some(event => event.type === 'cate_credentials')).toBe(false)
      expect(fs.existsSync(path.join(session.agentDir, 'auth.json'))).toBe(false)
      expect(JSON.stringify(session.wire)).not.toContain('desktop-only-refresh')
    }))
    // A new desktop manager reads the persisted rotation, never the workspace.
    const { AuthManager } = await import('./authManager')
    expect(await new AuthManager().resolveCredential('anthropic')).toMatchObject({ access: 'shared-access', refresh: 'desktop-broker' })
    expect(h.refresh).toHaveBeenCalledTimes(1)
  } finally {
    await Promise.all(sessions.map(session => session.stop()))
  }
}, 20_000)

it('updates an already running Pi model picker after provider login and logout', async () => {
  const { startPi, requireHarnessNode } = await import('../../test/piHarness/harness')
  if (requireHarnessNode()) return
  seedAuth({})
  const session = await startPi([], {
    broker: request => authManager.broker(request),
    env: { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_OAUTH_TOKEN: '' },
  })
  try {
    await session.client.getState()
    expect((await session.client.getAvailableModels()).some(model => model.provider === 'anthropic')).toBe(false)
    seedAuth({ anthropic: { type: 'oauth', access: 'new-login', refresh: 'desktop-secret', expires: 4102444800000 } })
    await session.client.refreshCredentials()
    expect((await session.client.getAvailableModels()).some(model => model.provider === 'anthropic')).toBe(true)
    await authManager.deleteProvider('anthropic')
    await session.client.refreshCredentials()
    expect((await session.client.getAvailableModels()).some(model => model.provider === 'anthropic')).toBe(false)
    expect(session.events.some(event => event.type === 'cate_credentials_changed')).toBe(false)
  } finally { await session.stop() }
}, 20_000)
