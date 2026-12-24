import { useEffect, useState } from 'react'

/**
 * The server app `workspaceId` is joined to, by the label the person typed, or
 * null when this computer runs its chats (Always-On Server REQ-012, REQ-013).
 * Asked again when the sign-ins change, as a join or leave does.
 */
export function useJoinedServer(workspaceId: string | undefined): string | null {
  const [server, setServer] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const ask = () => {
      if (!workspaceId) { setServer(null); return }
      // A window without the call (an older preload) is a computer with no joined server.
      Promise.resolve().then(() => window.electronAPI.serveJoinedServer(workspaceId))
        .then(joined => { if (live) setServer(joined ? joined.server : null) })
        .catch(() => { if (live) setServer(null) })
    }
    ask()
    const stop = window.electronAPI.onAuthChanged?.(ask)
    return () => { live = false; stop?.() }
  }, [workspaceId])
  return server
}
