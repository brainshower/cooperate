// =============================================================================
// The server's web search keys for a joined screen (Always-On Server REQ-026 AC1;
// configuration-ownership.md Q-3: the agent searches where it works, with the
// server's key): the `keys` service.
//
//   - `searchStatus()`: for each search service, whether the server has a key
//     (`{ providerId, stored }`): never the key.
//   - `setSearch(providerId, key, skipCheck)`: checks the key from the server, as
//     Connections does, and saves it there. The key travels screen → server once
//     and is never sent back: the answer is the check's result only.
//   - `clearSearch(providerId)`: removes the server's key.
//
// Any screen may change them, in control or not (Q-28, as the S settings).
// Plain node: the store is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { SEARCH_PROVIDERS } from '../../shared/search/providers'
import type { KeySaveResult } from '../../shared/types'
import type { SearchKeyStatus } from '../../shared/search/types'

export interface ServedKeys {
  searchStored(providerId: string): Promise<boolean>
  /** Check (unless `skipCheck`) and save; the result only, never the key. */
  saveSearch(providerId: string, key: string, skipCheck: boolean): Promise<KeySaveResult>
  clearSearch(providerId: string): Promise<void>
  /** Told after any search key here changes (from a screen or this app's own window). */
  subscribe?(listener: () => void): () => void
}

export class KeysRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const SEARCH_IDS: ReadonlySet<string> = new Set(SEARCH_PROVIDERS.map(provider => provider.id))

function providerOf(value: unknown, method: string): string {
  if (typeof value !== 'string' || !SEARCH_IDS.has(value)) throw new KeysRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: `keys.${method}` }))
  return value
}

/** The keys service of one screen. */
export function createKeysService(keys: ServedKeys) {
  return {
    subscribe: (listener: () => void) => keys.subscribe?.(listener) ?? (() => {}),
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'searchStatus') {
        return Promise.all(SEARCH_PROVIDERS.map(async ({ id }): Promise<SearchKeyStatus> => ({ providerId: id, stored: await keys.searchStored(id) })))
      }
      if (method === 'setSearch') {
        const providerId = providerOf(args[0], method)
        const key = typeof args[1] === 'string' ? args[1].trim() : ''
        if (!key) return { result: 'cancelled' } satisfies KeySaveResult
        const answer = await keys.saveSearch(providerId, key, args[2] === true)
        // Only the result: whatever the store answered, never anything carrying the key.
        return 'result' in answer ? { result: answer.result } : { ok: false, code: answer.code, messageRef: answer.messageRef }
      }
      if (method === 'clearSearch') {
        await keys.clearSearch(providerOf(args[0], method))
        return true
      }
      throw new KeysRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `keys.${method}` }))
    },
  }
}
