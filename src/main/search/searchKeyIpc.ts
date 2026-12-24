// =============================================================================
// Settings ⇄ key store IPC. The renderer may set, clear, and ask ABOUT a search
// API key; it can never read one back (REQ-012, REQ-013).
//
// With a workspace joined to a server app (Always-On Server REQ-026 AC1, Q-3) the
// renderer names it, and the key is the server's: status, set and clear go to its
// `keys` service (joinedKeys.ts), never this computer's store. A local workspace or
// an older server app: this computer's own, as before.
// =============================================================================

import { AUTH_CHANGED } from '../../shared/ipc-channels'
import { broadcastToAll } from '../windowRegistry'
import { setKeyHealth } from '../keyHealth'
import { checkKey } from '../keyCheck'
import { reconcileConnectionChoices } from '../serviceChoice'
import type { KeySaveRequest } from '../../shared/types'
import { ipcMain } from 'electron'
import log from '../logger'
import {
  SEARCH_KEY_CLEAR,
  SEARCH_KEY_SET,
  SEARCH_KEY_STATUS,
} from '../../shared/ipc-channels'
import type { SearchKeyStatus } from '../../shared/search/types'
import { deleteSearchKey, hasSearchKey, saveSearchKey } from './searchKeyStore'
import { clearServedSearchKey, servedSearchKeyStatus, setServedSearchKey } from '../serve/joinedKeys'

const changeListeners = new Set<() => void>()

/** Told after this computer's search keys change (a joined screen's `keys` service follows them). */
export function subscribeSearchKeyChanges(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}

async function searchKeysChanged(providerId: string): Promise<void> {
  setKeyHealth(providerId, 'ok')
  broadcastToAll(AUTH_CHANGED)
  for (const listener of changeListeners) {
    try { listener() } catch (error) { log.warn('[search] a key change listener failed: %O', error) }
  }
  await reconcileConnectionChoices()
}

/** Saves this computer's key for `providerId` (already checked) and tells everyone. Throws when it can't. */
export async function storeSearchKey(providerId: string, key: string): Promise<void> {
  await saveSearchKey(providerId, key)
  await searchKeysChanged(providerId)
}

/** Removes this computer's key for `providerId` and tells everyone. */
export async function removeSearchKey(providerId: string): Promise<void> {
  await deleteSearchKey(providerId)
  await searchKeysChanged(providerId)
}

export function registerSearchKeyHandlers(): void {
  // Returns the failure rather than throwing so the settings UI can show
  // it — REQ-012 requires an unavailable safeStorage to be surfaced to the user,
  // not silently downgraded to plaintext.
  ipcMain.handle(SEARCH_KEY_SET, async (event, { id: providerId, key: value, workspaceId, ...options }: KeySaveRequest & { workspaceId?: string }) => {
    const key = value ?? ''
    // A joined workspace's key is the server's: checked and saved there, never here.
    const served = typeof workspaceId === 'string' ? await setServedSearchKey(workspaceId, providerId, key, options.skipCheck === true) : null
    if (served) return served
    const checked = await checkKey(providerId, key, options.requestId ?? crypto.randomUUID(), event.sender.id, options.skipCheck)
    if (checked.result !== 'saved') return checked
    try {
      await storeSearchKey(providerId, key)
      return checked
    } catch (err) {
      // The provider id is safe to log. The key is not, and is not logged.
      log.warn('[search] failed to store the API key for %s: %O', providerId, err)
      return { ok: false as const, code: 'write-failed' as const, messageRef: { key: 'settings:connections.key.saveFailed' as const } }
    }
  })

  ipcMain.handle(SEARCH_KEY_CLEAR, async (_e, providerId: string, workspaceId?: unknown): Promise<void> => {
    if (typeof workspaceId === 'string' && await clearServedSearchKey(workspaceId, providerId)) return
    await removeSearchKey(providerId)
  })

  ipcMain.handle(SEARCH_KEY_STATUS, async (_e, providerId: string, workspaceId?: unknown): Promise<SearchKeyStatus> => {
    const served = typeof workspaceId === 'string' ? await servedSearchKeyStatus(workspaceId, providerId) : null
    return served ?? { providerId, stored: await hasSearchKey(providerId) }
  })
}
