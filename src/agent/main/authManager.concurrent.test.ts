import { beforeEach, describe, expect, it, vi, test } from 'vitest'

type JsonObject = Record<string, unknown>

const h = vi.hoisted(() => ({
  data: {} as JsonObject,
  tail: Promise.resolve() as Promise<void>,
}))

vi.mock('electron', () => ({ shell: { openExternal: vi.fn(async () => {}) } }))
vi.mock('./codingDir', () => ({ sharedAuthPath: () => '/virtual/auth.json' }))
vi.mock('./customModels', () => ({ readCustomOpenAIProviders: vi.fn(async () => []) }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  findEnvKeys: vi.fn(),
  getEnvApiKey: vi.fn(),
}))
vi.mock('@earendil-works/pi-ai/providers/all', () => ({
  builtinProviders: vi.fn(() => []),
  getBuiltinModels: vi.fn(() => []),
  getBuiltinProviders: vi.fn(() => []),
}))
vi.mock('./codingConfigLock', () => ({
  // Return a snapshot immediately. Code that reads outside updateCodingConfigFile
  // can therefore take the same stale snapshot in two concurrent mutations.
  readCodingConfigFile: vi.fn(async () => ({ ...h.data })),
  // Model the real per-file lock: updater callbacks execute serially and see
  // the latest committed contents.
  updateCodingConfigFile: vi.fn((_path: string, update: (current: JsonObject) => JsonObject) => {
    const run = h.tail.then(() => {
      h.data = update({ ...h.data })
    })
    h.tail = run.catch(() => {})
    return run
  }),
}))

const { AuthManager } = await import('./authManager')

beforeEach(() => {
  h.data = {}
  h.tail = Promise.resolve()
})

describe('AuthManager concurrent provider mutations', () => {
  it('preserves simultaneous API-key saves for different providers', async () => {
    const manager = new AuthManager()

    await Promise.all([
      manager.saveApiKey('openai', 'sk-openai'),
      manager.saveApiKey('anthropic', 'sk-anthropic'),
    ])

    expect(h.data).toStrictEqual({
      openai: { type: 'api_key', key: 'sk-openai' },
      anthropic: { type: 'api_key', key: 'sk-anthropic' },
    })
  })

  it('does not resurrect a deleted provider while another provider is saved', async () => {
    h.data = {
      anthropic: { type: 'api_key', key: 'old-anthropic' },
      google: { type: 'api_key', key: 'old-google' },
    }
    const manager = new AuthManager()

    await Promise.all([
      manager.deleteProvider('anthropic'),
      manager.saveApiKey('openai', 'sk-openai'),
    ])

    expect(h.data).toStrictEqual({
      google: { type: 'api_key', key: 'old-google' },
      openai: { type: 'api_key', key: 'sk-openai' },
    })
  })
})

test('ASSUMPTION-04 exposes API-key, OAuth and environment connection kinds without credential values', async () => {
  const { getEnvApiKey } = await import('@earendil-works/pi-ai/compat')
  h.data = { anthropic: { type: 'oauth', access: 'private' }, openai: { type: 'api_key', key: 'private' } }
  vi.mocked(getEnvApiKey).mockImplementation(provider => provider === 'google' ? 'environment-key' : undefined)
  const manager = new AuthManager()
  await expect(Promise.all(['anthropic', 'openai', 'google', 'unknown'].map(id => manager.connectionType(id)))).resolves.toStrictEqual(['oauth', 'api_key', 'api_key', undefined])
})
