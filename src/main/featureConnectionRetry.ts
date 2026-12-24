import { randomUUID } from 'node:crypto'
import { checkKey } from './keyCheck'
import { healthFromCheck, setKeyHealth } from './keyHealth'
import { getSpeechKey } from './voice/speechKeyStore'
import { getSearchKey } from './search/searchKeyStore'
import { getToken } from '../skills/main/skillSources'
import { searchProviderById } from '../shared/search/providers'

/** Feature keys stay in their stores; retry checks them without returning them. */
export async function retryFeatureConnection(id: string, owner: number): Promise<boolean> {
  const key = id === 'deepgram' ? await getSpeechKey() : id === 'github' ? getToken() : searchProviderById(id) ? await getSearchKey(id) : undefined
  if (key === undefined && id !== 'github') return false
  if (!key) return true
  const result = await checkKey(id, key, randomUUID(), owner)
  if (result.result !== 'cancelled') setKeyHealth(id, healthFromCheck(result))
  return true
}
