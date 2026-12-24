import { SEARCH_PROVIDER_IDS } from '../shared/search/providers'
import { afterEach, expect, vi, test } from 'vitest'
const keys=vi.hoisted(()=>({speech:vi.fn(),search:vi.fn(),token:vi.fn()}))
vi.mock(import('./voice/speechKeyStore'),()=>({getSpeechKey:keys.speech}))
vi.mock(import('./search/searchKeyStore'),()=>({getSearchKey:keys.search}))
vi.mock(import('../skills/main/skillSources'),()=>({getToken:keys.token}))
import { retryFeatureConnection } from './featureConnectionRetry'
import { keyHealth, setKeyHealth } from './keyHealth'
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();for(const id of ['deepgram',...SEARCH_PROVIDER_IDS,'github'])setKeyHealth(id,'ok')})
test('phase17 T-I-116 feature retries read stored keys in main and keep unreachable health until the company accepts them',async()=>{
  const canary='private-feature-retry-canary'
  keys.speech.mockResolvedValue(canary);keys.search.mockResolvedValue(canary);keys.token.mockReturnValue(canary)
  for(const id of ['deepgram',...SEARCH_PROVIDER_IDS,'github']) {
    setKeyHealth(id,'unreachable')
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:503})))
    await expect(retryFeatureConnection(id,42)).resolves.toBe(true)
    expect(keyHealth(id)).toBe('unreachable')
    expect(JSON.stringify(await retryFeatureConnection(id,42))).not.toContain(canary)
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:200})))
    await expect(retryFeatureConnection(id,42)).resolves.toBe(true)
    expect(keyHealth(id)).toBe('ok')
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:401})))
    await retryFeatureConnection(id,42);expect(keyHealth(id)).toBe('needsAttention')
  }
  expect(keys.search).toHaveBeenCalledWith(SEARCH_PROVIDER_IDS[1])
  vi.stubGlobal('fetch',vi.fn())
  await expect(retryFeatureConnection('openai',42)).resolves.toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})
