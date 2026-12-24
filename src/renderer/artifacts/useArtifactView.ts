import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactViewState } from '../../shared/artifacts'
import { interactingResourcePanel } from '../shared/PanelUpdateNotice'

export type ArtifactViewStatus =
  | { status: 'loading' }
  /** `label` and `creatorChat` are known when only the folder is gone (REQ-006.4). */
  | { status: 'not-found'; label?: string; creatorChat?: string | null }
  | { status: 'ok'; artifact: ArtifactViewState }

/** The artifact a viewer shows, kept current as its registry entry or ready
 *  version changes (REQ-005, REQ-019 label updates). `reread` asks again now. */
function replacesFrame(current: ArtifactViewStatus, next: ArtifactViewStatus): boolean {
  return current.status === 'ok' && !!current.artifact.ready &&
    (next.status !== 'ok' || current.artifact.ready.hash !== next.artifact.ready?.hash)
}

export function useArtifactView(workspaceId: string, artifactId: string | undefined, panelId: string) {
  const [{ view, pending }, setState] = useState<{ view: ArtifactViewStatus; pending?: ArtifactViewStatus }>(
    { view: { status: artifactId ? 'loading' : 'not-found' } },
  )
  const readNow = useRef<() => void>()
  const reread = useCallback(() => readNow.current?.(), [])
  const applyPending = useCallback(() => {
    setState(current => current.pending ? { view: current.pending } : current)
  }, [])
  useEffect(() => {
    readNow.current = undefined
    setState({ view: { status: artifactId ? 'loading' : 'not-found' } })
    if (!artifactId) return
    let live = true
    let generation = 0
    const load = (background = false) => {
      const mine = ++generation
      const inUse = background && interactingResourcePanel() === panelId
      const receive = (next: ArtifactViewStatus) => {
        if (!live || mine !== generation) return
        const protect = background && (inUse || interactingResourcePanel() === panelId)
        setState(current => (protect || current.pending) && replacesFrame(current.view, next)
          ? { view: current.view, pending: next }
          : { view: next })
      }
      window.electronAPI.artifactView({ workspaceId, artifactId })
        .then(result => receive(result.ok ? { status: 'ok', artifact: result.artifact }
          : { status: 'not-found', ...(result.label ? { label: result.label } : {}), ...(result.creatorChat ? { creatorChat: result.creatorChat } : {}) }))
        .catch(() => { if (!background) receive({ status: 'not-found' }) })
    }
    readNow.current = load
    load()
    const off = window.electronAPI.onArtifactChanged(payload => {
      if (payload.workspaceId === workspaceId && (payload.id === artifactId || payload.id === '')) load(true)
    })
    return () => { live = false; off() }
  }, [workspaceId, artifactId, panelId])
  return { view, reread, hasPendingUpdate: !!pending, applyPending }
}
