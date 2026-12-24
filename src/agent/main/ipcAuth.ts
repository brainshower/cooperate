// =============================================================================
// IPC handlers for AUTH_* channels — thin wrappers around AuthManager.
// =============================================================================

import { allKeyHealth, setKeyHealth, subscribeKeyHealth } from '../../main/keyHealth'
import { broadcastToAll } from '../../main/windowRegistry'
import { AUTH_RETRY, KEY_HEALTH_STATUS, AUTH_CHANGED } from '../../shared/ipc-channels'
import { adoptFirstSpeechService, reconcileConnectionChoices } from '../../main/serviceChoice'
import { checkKey, cancelKeyCheck } from '../../main/keyCheck'
import type { KeySaveRequest } from '../../shared/types'
import { AUTH_OAUTH_CANCEL, KEY_CHECK_CANCEL } from '../../shared/ipc-channels'
import { ipcMain } from 'electron'
import {
  AUTH_LIST_PROVIDERS,
  AUTH_STATUS,
  AUTH_VERIFY,
  AUTH_OAUTH_START,
  AUTH_OAUTH_PROMPT_REPLY,
  AUTH_SAVE_API_KEY,
  AUTH_DELETE,
} from '../../shared/ipc-channels'
import log from '../../main/logger'
import { refOf } from '../../shared/i18n/messageError'
import type { AuthManager } from './authManager'
import type { AuthProviderStatus, ProviderVerification } from '../../shared/types'
import { callServer, joinedServeFor } from '../../main/serve/joinedServer'
import { MessageError } from '../../shared/i18n/messageError'

/** The joined server a workspace's chats run on, for a call that names one. Never
 *  this computer's answer in its place: a workspace that isn't joined (or whose
 *  join isn't up) is refused, so the screen keeps waiting (Always-On Server REQ-012). */
function joinedFor(workspaceId: string) {
  const joined = joinedServeFor(workspaceId)
  if (!joined) throw new MessageError({ key: 'main:serve.joinFailed' }, 'not-joined')
  return joined
}

export function registerAuthHandlers(authManager: AuthManager): void {
  subscribeKeyHealth(() => broadcastToAll(AUTH_CHANGED))
  ipcMain.handle(AUTH_RETRY, async (event, id: string) => {
    const { retryFeatureConnection } = await import('../../main/featureConnectionRetry')
    if (!await retryFeatureConnection(id, event.sender.id)) {
      await authManager.retryConnection(id, event.sender.id)
    }
  })
  ipcMain.handle(KEY_HEALTH_STATUS, () => allKeyHealth())
  ipcMain.handle(AUTH_OAUTH_CANCEL, (_event, id: string) => authManager.cancelOAuth(id))
  ipcMain.handle(AUTH_LIST_PROVIDERS, async () => {
    return authManager.listProviders()
  })

  // With a workspace named, the sign-ins of the server it is joined to (REQ-012):
  // a joined chat's composer, its sign-in hold and its provider check read them.
  ipcMain.handle(AUTH_STATUS, async (_event, workspaceId?: string) => {
    if (typeof workspaceId === 'string' && workspaceId) {
      return await callServer(joinedFor(workspaceId), 'auth', 'status', []) as AuthProviderStatus[]
    }
    return authManager.status()
  })

  ipcMain.handle(AUTH_VERIFY, async (_event, providerId: string, workspaceId?: string) => {
    if (typeof workspaceId === 'string' && workspaceId) {
      return await callServer(joinedFor(workspaceId), 'auth', 'verify', [providerId]) as ProviderVerification
    }
    return authManager.verify(providerId)
  })

  ipcMain.handle(AUTH_OAUTH_START, async (event, providerId: string) => {
    try {
      await authManager.startOAuth(providerId, event.sender)
      return { ok: true }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[ipc.auth] oauth start failed for %s: %s', providerId, message)
      const messageRef = refOf(err)
      return { ok: false, error: message, ...(messageRef ? { messageRef } : {}) }
    }
  })

  ipcMain.handle(
    AUTH_OAUTH_PROMPT_REPLY,
    async (_event, promptId: string, value: string | null) => {
      authManager.handlePromptReply(promptId, value)
    },
  )

  ipcMain.handle(KEY_CHECK_CANCEL, (event, { requestId }: { requestId: string }) => cancelKeyCheck(event.sender.id, requestId))
  ipcMain.handle(AUTH_SAVE_API_KEY, async (event, { id: providerId, key: value, ...options }: KeySaveRequest) => {
    const apiKey = value ?? ''
    const checked = await checkKey(providerId, apiKey, options.requestId ?? crypto.randomUUID(), event.sender.id, options.skipCheck)
    if (checked.result === 'saved') {
      try { await authManager.saveApiKey(providerId, apiKey.trim()) } catch {
        return { ok: false as const, code: 'write-failed' as const, messageRef: { key: 'settings:connections.key.saveFailed' as const } }
      }
      setKeyHealth(providerId,'ok'); await reconcileConnectionChoices()
      // Groq's key is also a speech service's: an untouched speech chain may take it as Primary.
      if (providerId === 'groq') await adoptFirstSpeechService(['groq']).catch(error => log.warn('[voice] first speech service failed', error))
    }
    return checked
  })

  ipcMain.handle(AUTH_DELETE, async (_event, providerId: string) => {
    await authManager.deleteProvider(providerId)
    const { getSettingSync, setSettingsFromMain } = await import('../../main/store')
    if (
      getSettingSync('agentDefaultModel')?.provider === providerId
      && !(await authManager.status()).some(status => status.id === providerId && status.connected)
    ) {
      await setSettingsFromMain({ agentDefaultModel: null })
    }
    await reconcileConnectionChoices()
  })
}
