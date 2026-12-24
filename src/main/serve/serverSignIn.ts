// =============================================================================
// Signing a joined server in, from the screen (Always-On Server REQ-012 AC2–AC4,
// AC6; Frontend Build Spec C-12). The joining app's side: the server's agent uses
// only the server's sign-ins, so a chat on a joined server that needs one asks
// the server, not this computer.
//
// - `state`: what the chat's row says: whether the server has a sign-in or key
//   for the provider, and whether this computer has an API key it could lend.
// - `signIn`: starts the server's own sign-in. The provider's page opens in this
//   computer's browser (joinedServer.ts opens it when the server sends it) and
//   the session it makes is stored on the server only.
// - `useKeyThere`: copies this computer's API key for the provider to the server,
//   when the person says so (never a subscription's session).
// - `saveKeyThere`: a key typed into the chat's "Add a key for the server…" field
//   (REQ-012 AC7): sent to the server, checked and saved there; never stored here.
// Workspaces not joined to a server app get null / false: their rows are the
// shipped ones.
// =============================================================================

import { ipcMain } from 'electron'
import type { AuthProviderStatus, KeySaveResult } from '../../shared/types'
import { SERVE_JOINED_SERVER, SERVE_SAVE_KEY_THERE, SERVE_SIGN_IN, SERVE_SIGN_IN_AGAIN, SERVE_SIGN_IN_STATE, SERVE_USE_KEY_THERE } from '../../shared/ipc-channels'
import { callServer, joinedServeFor, openSignInPageAgain } from './joinedServer'

export interface ServerSignInState {
  /** The server as the person typed it. */
  server: string
  /** The server has a sign-in or key for the provider. */
  serverHas: boolean
  /** This computer has an API key for the provider (offered to the server). */
  localKey: boolean
}

export interface ServerSignInDeps {
  /** This computer's own API key for a provider, never a sign-in (authManager.apiKeyFor). */
  localApiKey(providerId: string): Promise<string | undefined>
}

export function createServerSignIn(deps: ServerSignInDeps) {
  return {
    async state(workspaceId: string, providerId: string): Promise<ServerSignInState | null> {
      const joined = joinedServeFor(workspaceId)
      if (!joined) return null
      const status = await callServer(joined, 'auth', 'status', []) as AuthProviderStatus[]
      const serverHas = Array.isArray(status) && status.some(entry => entry.id === providerId && entry.connected)
      return { server: joined.label ?? '', serverHas, localKey: !!await deps.localApiKey(providerId) }
    },
    /** Resolves when the server is signed in; throws the server's failure. */
    async signIn(workspaceId: string, providerId: string): Promise<boolean> {
      const joined = joinedServeFor(workspaceId)
      if (!joined) return false
      await callServer(joined, 'auth', 'startOAuth', [providerId])
      return true
    },
    async useKeyThere(workspaceId: string, providerId: string): Promise<boolean> {
      const joined = joinedServeFor(workspaceId)
      if (!joined) return false
      const key = await deps.localApiKey(providerId)
      if (!key) return false
      await callServer(joined, 'auth', 'saveApiKey', [providerId, key])
      return true
    },
    async saveKeyThere(workspaceId: string, providerId: string, key: string, skipCheck = false): Promise<KeySaveResult> {
      const joined = joinedServeFor(workspaceId)
      if (!joined || !key.trim()) return { result: 'cancelled' }
      return await callServer(joined, 'auth', 'saveCheckedApiKey', [providerId, key.trim(), skipCheck]) as KeySaveResult
    },
  }
}

/** Once, at startup: the renderer's calls for joined workspaces (Connections, a chat's sign-in row). */
export function registerServerSignInHandlers(deps: ServerSignInDeps): void {
  const signIn = createServerSignIn(deps)
  ipcMain.handle(SERVE_JOINED_SERVER, (_event, workspaceId: string) => {
    const joined = joinedServeFor(workspaceId)
    return joined ? { server: joined.label ?? '' } : null
  })
  ipcMain.handle(SERVE_SIGN_IN_STATE, (_event, workspaceId: string, providerId: string) => signIn.state(workspaceId, providerId))
  ipcMain.handle(SERVE_SIGN_IN, (_event, workspaceId: string, providerId: string) => signIn.signIn(workspaceId, providerId))
  ipcMain.handle(SERVE_SIGN_IN_AGAIN, (_event, providerId: string) => openSignInPageAgain(providerId))
  ipcMain.handle(SERVE_USE_KEY_THERE, (_event, workspaceId: string, providerId: string) => signIn.useKeyThere(workspaceId, providerId))
  ipcMain.handle(SERVE_SAVE_KEY_THERE, (_event, workspaceId: string, providerId: string, key: string, skipCheck?: boolean) =>
    signIn.saveKeyThere(workspaceId, providerId, String(key ?? ''), skipCheck === true))
}
