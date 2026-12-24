import { sharedAuthPath } from '../../agent/main/codingDir'
import { readCodingConfigFile } from '../../agent/main/codingConfigLock'

/** Voice's Groq key: the one saved in Connections (shared with the Cate Agent), never exposed
 *  through IPC. An environment key doesn't count for Voice (Voice Models Plan §7, Decision 8);
 *  only a live test run (`CATE_E2E` and `CATE_LIVE_VOICE`) uses its test-only `GROQ_API_KEY`. */
export async function readGroqCredential(env: NodeJS.ProcessEnv = process.env): Promise<{
  key: string | null; source: 'stored' | 'env' | 'missing'
}> {
  const data = await readCodingConfigFile(sharedAuthPath())
  const entry = data?.groq as { type?: unknown; key?: unknown } | undefined
  if (entry?.type === 'api_key' && typeof entry.key === 'string' && entry.key.trim()) {
    return { key: entry.key, source: 'stored' }
  }
  const live = env.CATE_E2E === '1' && env.CATE_LIVE_VOICE === '1'
  const key = live ? env.GROQ_API_KEY?.trim() : undefined
  return key ? { key, source: 'env' } : { key: null, source: 'missing' }
}
