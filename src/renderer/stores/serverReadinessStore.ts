// =============================================================================
// serverReadinessStore — the sign-ins of the server apps this computer's
// workspaces are joined to (Always-On Server REQ-012). A joined workspace's
// chats run on the server with the server's sign-ins, so its composer, sign-in
// hold, provider check and model picker read these, never this computer's
// (providerReadinessStore.ts keeps those). Kept per workspace, refreshed when
// any sign-in changes (a join, a server's sign-in, this computer's).
// =============================================================================

import { create } from 'zustand'
import type { AuthProviderStatus, CateAgentModelRef, ProviderVerification } from '../../shared/types'
import log from '../lib/logger'
import { countStoreUpdates } from '../lib/perf/workCounts'

/** One computer's sign-ins. */
export interface ScopeReadiness {
  statuses: AuthProviderStatus[]
  verifications: Record<string, ProviderVerification>
  loaded: boolean
}

/** '' = this computer's sign-ins; a workspace id = those of the server that
 *  workspace is joined to; null = not known yet (readiness is then "loading"). */
export type ReadinessScope = string | null

export const EMPTY_SCOPE: ScopeReadiness = { statuses: [], verifications: {}, loaded: false }

interface ServerReadinessStore {
  /** The server's sign-ins, per workspace joined to a server app. */
  servers: Record<string, ScopeReadiness>
  /** Per connected remote workspace: joined to a server app (true) or keeping
   *  this computer's sign-ins (false). Absent until asked. Once joined, a
   *  workspace stays so while its join is down: its sign-ins are still the server's. */
  joined: Record<string, boolean>
  nonce: number
  ensureStarted(): void
  checkJoined(workspaceId: string): Promise<void>
  refreshServer(workspaceId: string): Promise<void>
  verifyServer(workspaceId: string, providerId: string): Promise<void>
}

let started = false
const pending = new Map<string, Promise<void>>()

function once(key: string, work: () => Promise<void>): Promise<void> {
  const running = pending.get(key)
  if (running) return running
  const request = work().finally(() => { if (pending.get(key) === request) pending.delete(key) })
  pending.set(key, request)
  return request
}

export const useServerReadinessStore = create<ServerReadinessStore>((set, get) => ({
  servers: {},
  joined: {},
  nonce: 0,

  ensureStarted() {
    if (started) return
    started = true
    if (typeof window === 'undefined' || !window.electronAPI?.onAuthChanged) return
    window.electronAPI.onAuthChanged(() => {
      // Checks made before the change are stale; each server is asked again.
      pending.clear()
      set((s) => ({
        nonce: s.nonce + 1,
        servers: Object.fromEntries(Object.entries(s.servers).map(([id, scope]) => [id, { ...scope, verifications: {} }])),
      }))
      for (const id of Object.keys(get().joined)) void get().checkJoined(id)
      for (const id of Object.keys(get().servers)) void get().refreshServer(id)
    })
  },

  checkJoined(workspaceId) {
    return once(`joined:${workspaceId}`, async () => {
      let joined = false
      try {
        // A window without the call (an older preload) is a computer with no joined server.
        joined = !!await Promise.resolve().then(() => window.electronAPI.serveJoinedServer(workspaceId))
      } catch (err) {
        log.warn('[serverReadiness] could not ask whether %s is joined', workspaceId, err)
      }
      const known = get().joined[workspaceId]
      if (known === true || known === joined) return
      set((s) => ({ joined: { ...s.joined, [workspaceId]: joined } }))
    })
  },

  refreshServer(workspaceId) {
    return once(`status:${workspaceId}`, async () => {
      try {
        const statuses = await window.electronAPI.authStatus(workspaceId)
        set((s) => ({ servers: { ...s.servers, [workspaceId]: { verifications: s.servers[workspaceId]?.verifications ?? {}, statuses, loaded: true } } }))
      } catch (err) {
        // The join isn't up: keep what was known, never this computer's sign-ins.
        log.warn('[serverReadiness] the server\'s sign-ins for %s could not be read', workspaceId, err)
      }
    })
  },

  verifyServer(workspaceId, providerId) {
    const nonce = get().nonce
    return once(`verify:${workspaceId}\u0000${providerId}`, async () => {
      try {
        const result = await window.electronAPI.authVerify(providerId, workspaceId)
        if (get().nonce !== nonce) return
        set((s) => {
          const scope = s.servers[workspaceId] ?? EMPTY_SCOPE
          return { servers: { ...s.servers, [workspaceId]: { ...scope, verifications: { ...scope.verifications, [providerId]: result } } } }
        })
      } catch (err) {
        log.warn('[serverReadiness] the server could not check %s', providerId, err)
      }
    })
  },
}))

/** Pure: whose sign-ins a workspace's chats use. `status` is its runtime status. */
export function readinessScopeOf(workspaceId: string | undefined, status: string, joined: boolean | undefined): ReadinessScope {
  if (!workspaceId || status === 'local') return ''
  if (joined === undefined) return null
  if (!joined) return ''
  return status === 'connected' ? workspaceId : null
}

/**
 * The model a joined workspace's composer asks the server to be signed in for
 * (C-12), or null when the shipped banner applies: not joined, nothing chosen, a
 * custom endpoint, or trouble other than a missing or expired sign-in. The method
 * comes from the model, else from the server's own provider list. Pure.
 */
export function serverSignInModel(
  joined: boolean,
  readiness: { kind: string },
  model: CateAgentModelRef | null | undefined,
  serverMethod: AuthProviderStatus['method'] | undefined,
): CateAgentModelRef | null {
  if (!joined || !model) return null
  if (readiness.kind !== 'noProvider' && readiness.kind !== 'noModel' && readiness.kind !== 'noKey' && readiness.kind !== 'needsReauth') return null
  const method = model.method ?? (serverMethod === 'oauth' || serverMethod === 'api_key' ? serverMethod : undefined)
  if (method !== 'oauth' && method !== 'api_key') return null
  return { ...model, method }
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('serverReadiness', useServerReadinessStore)
