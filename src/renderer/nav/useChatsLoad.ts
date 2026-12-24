import { useEffect, useRef } from 'react'
import { useChatsStore } from '../stores/chatsStore'
import type { WorkspaceState } from '../../shared/types'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'

/** How long a failed chat-list load waits before it is asked for again. */
export const CHATS_RETRY_MS = 2000

/** Keep a workspace's chat list loaded (REQ-001). A remote workspace is asked
 *  only once its runtime is connected, and asked again each time it reaches
 *  connected; a load that fails is retried until it works. */
export function useChatsLoad(rootPath: string, workspace: WorkspaceState | undefined): void {
  const status = workspaceRuntime(workspace).status
  const ready = status === 'local' || status === 'connected'
  const failures = useChatsStore(s => s.loadFailures[rootPath] ?? 0)
  // The root this hook last saw ready: reaching connected again after a drop
  // re-reads the list, so chats another computer added meanwhile show (REQ-001 AC4).
  const wasReady = useRef<string | null>(null)
  useEffect(() => {
    if (!rootPath) return
    if (!ready) return
    const reconnected = wasReady.current === `${rootPath}\0dropped`
    wasReady.current = rootPath
    void useChatsStore.getState().loadChats(rootPath, reconnected)
  }, [rootPath, ready])
  useEffect(() => {
    if (!ready && wasReady.current === rootPath) wasReady.current = `${rootPath}\0dropped`
  }, [rootPath, ready])
  useEffect(() => {
    if (!rootPath || !ready || failures === 0) return
    const timer = setTimeout(() => { void useChatsStore.getState().loadChats(rootPath, true) }, CHATS_RETRY_MS)
    return () => clearTimeout(timer)
  }, [rootPath, ready, failures])
}
