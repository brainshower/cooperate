// Which sign-ins a workspace's chats use (Always-On Server REQ-012): this
// computer's, or those of the server app the workspace is joined to; and the
// hooks that read them for a chat (its sign-in hold, its empty state, C-12).

import { useEffect } from 'react'
import type { AuthProviderStatus, ProviderVerification } from '../../shared/types'
import { useAppStore } from './appStore'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { useProviderReadinessStore } from './providerReadinessStore'
import { EMPTY_SCOPE, readinessScopeOf, useServerReadinessStore, type ReadinessScope } from './serverReadinessStore'

/** The sign-ins a workspace's chats use, asked as the workspace connects. */
export function useReadinessScope(workspaceId: string | undefined): ReadinessScope {
  const ensureStarted = useServerReadinessStore((s) => s.ensureStarted)
  const status = useAppStore((s) => workspaceId ? workspaceRuntime(s.workspaces.find((ws) => ws.id === workspaceId)).status : 'local')
  const joined = useServerReadinessStore((s) => workspaceId ? s.joined[workspaceId] : false)
  const checkJoined = useServerReadinessStore((s) => s.checkJoined)
  const scope = readinessScopeOf(workspaceId, status, joined)
  const serverLoaded = useServerReadinessStore((s) => !!scope && !!s.servers[scope]?.loaded)
  const refreshServer = useServerReadinessStore((s) => s.refreshServer)
  useEffect(() => { ensureStarted() }, [ensureStarted])
  useEffect(() => {
    if (workspaceId && status === 'connected') void checkJoined(workspaceId)
  }, [workspaceId, status, checkJoined])
  useEffect(() => {
    if (scope && !serverLoaded) void refreshServer(scope)
  }, [scope, serverLoaded, refreshServer])
  return scope
}

/** The sign-ins `scope` uses: loaded, any connected, the provider connected, its check. */
export function useScopedProviders(scope: ReadinessScope, providerId?: string): { loaded: boolean; anyConnected: boolean; providerConnected: boolean; verification: ProviderVerification | undefined } {
  const local = useProviderReadinessStore((s) => s)
  const ensureLocal = local.ensureStarted
  useEffect(() => { ensureLocal?.() }, [ensureLocal])
  const server = useServerReadinessStore((s) => (scope ? s.servers[scope] : undefined) ?? EMPTY_SCOPE)
  const source = scope === '' ? local : server
  const loaded = scope === null ? false : source.loaded
  return {
    loaded,
    anyConnected: source.statuses.some((p) => p.connected),
    providerConnected: !!providerId && source.statuses.some((p) => p.id === providerId && p.connected),
    verification: providerId ? source.verifications[providerId] : undefined,
  }
}

/** How the joined server signs in to `providerId` (its own provider list), if known. */
export function useServerProviderMethod(workspaceId: string | undefined, providerId: string | undefined): AuthProviderStatus['method'] | undefined {
  return useServerReadinessStore((s) => workspaceId && providerId ? s.servers[workspaceId]?.statuses.find((p) => p.id === providerId)?.method : undefined)
}

/** Whether a joined workspace's server has a sign-in or key for `providerId`;
 *  undefined until its list is known, or for a workspace not joined to a server. */
export function useServerProviderConnected(workspaceId: string | undefined, providerId: string | undefined): boolean | undefined {
  return useServerReadinessStore((s) => {
    const server = workspaceId && providerId ? s.servers[workspaceId] : undefined
    if (!server?.loaded) return undefined
    return server.statuses.some((p) => p.id === providerId && p.connected)
  })
}

/** Checks a provider's sign-in for a workspace's chats, wherever they run. */
export function verifyForWorkspace(workspaceId: string | undefined, providerId: string): Promise<void> {
  if (workspaceId && useServerReadinessStore.getState().joined[workspaceId]) return useServerReadinessStore.getState().verifyServer(workspaceId, providerId)
  return useProviderReadinessStore.getState().verify(providerId)
}
