// =============================================================================
// Web search keys for a joined workspace, the joining app's side (Always-On
// Server REQ-026 AC1; configuration-ownership.md Q-3): with a workspace joined to
// a server app, Settings shows whether the server has each key and sets or clears
// it there, through the join channel's `keys` service. The key typed here goes to
// the server once and is never kept, checked or logged on this computer; nothing
// but "set / not set" comes back. While the server can't be reached the keys read
// as unreachable and can't be changed (never this computer's in their place).
// A local workspace, a back end of its own, WSL or an older server app: null,
// this computer's own keys as today.
// =============================================================================

import type { KeySaveResult } from '../../shared/types'
import type { SearchKeyStatus } from '../../shared/search/types'
import { SERVE_KEYS_FEATURE } from '../runtime/runtimeContract'
import { callServer } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import log from '../logger'

const NOT_REACHED: KeySaveResult = { ok: false, code: 'write-failed', messageRef: { key: 'settings:connections.key.saveFailed' } }

/** The server's status for `providerId`, or null when this computer's own keys apply. */
export async function servedSearchKeyStatus(workspaceId: string, providerId: string): Promise<SearchKeyStatus | null> {
  const joined = servedFeatureFor(workspaceId, SERVE_KEYS_FEATURE)
  if (!joined) return null
  if (joined === 'unreachable') return { providerId, stored: false, unreachable: true, served: true }
  try {
    const all = await withinTime(callServer(joined, 'keys', 'searchStatus', []))
    const own = Array.isArray(all) ? (all as SearchKeyStatus[]).find(entry => entry?.providerId === providerId) : undefined
    return { providerId, stored: own?.stored === true, served: true }
  } catch (error) {
    log.warn('[joined keys] could not read the server\'s search keys: %O', error)
    return { providerId, stored: false, unreachable: true, served: true }
  }
}

/** Checks and saves the key on the server; null when this computer's own keys apply. */
export async function setServedSearchKey(workspaceId: string, providerId: string, key: string, skipCheck: boolean): Promise<KeySaveResult | null> {
  const joined = servedFeatureFor(workspaceId, SERVE_KEYS_FEATURE)
  if (!joined) return null
  if (joined === 'unreachable') return NOT_REACHED
  if (!key.trim()) return { result: 'cancelled' }
  try {
    // The server checks the key (up to 10 s) before it saves it: no `withinTime` here.
    return await callServer(joined, 'keys', 'setSearch', [providerId, key.trim(), skipCheck]) as KeySaveResult
  } catch (error) {
    // The error is the server's message; the key is never in it or logged.
    log.warn('[joined keys] the server did not save the search key for %s: %s', providerId, error instanceof Error ? error.message : 'failed')
    return NOT_REACHED
  }
}

/** Clears the server's key; false when this computer's own keys apply. Throws when the server can't be reached. */
export async function clearServedSearchKey(workspaceId: string, providerId: string): Promise<boolean> {
  const joined = servedFeatureFor(workspaceId, SERVE_KEYS_FEATURE)
  if (!joined) return false
  if (joined === 'unreachable') throw new Error('not-reachable')
  await withinTime(callServer(joined, 'keys', 'clearSearch', [providerId]))
  return true
}
