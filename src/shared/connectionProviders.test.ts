import { describe, expect, it } from 'vitest'
import { BUILTIN_API_KEY_PROVIDERS } from './connectionProviders'

describe('built-in API key providers', () => {
  it('phase17 T-U-037 links every provider to a key page, not a bare home page', () => {
    for (const provider of BUILTIN_API_KEY_PROVIDERS) {
      const url = new URL(provider.helpUrl!)
      expect(url.protocol, provider.id).toBe('https:')
      expect(url.pathname, provider.id).not.toMatch(/^\/?$/)
    }
    expect(Object.fromEntries(BUILTIN_API_KEY_PROVIDERS.map(({ id, helpUrl }) => [id, helpUrl]))).toMatchObject({
      moonshotai: 'https://platform.moonshot.ai/console/api-keys',
      minimax: 'https://platform.minimax.io/user-center/basic-information/interface-key',
      cerebras: 'https://cloud.cerebras.ai/platform',
      'cloudflare-workers-ai': 'https://dash.cloudflare.com/profile/api-tokens',
      'vercel-ai-gateway': 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys',
    })
  })
})
