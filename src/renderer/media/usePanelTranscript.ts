// Video Support — the transcript a media panel shows captions from
// (REQ-008, REQ-009, REQ-015). It resolves once the player knows its duration
// (the coverage check needs it), and again whenever the file's transcript
// choice changes, here or from another panel or the agent.
import { useEffect, useState } from 'react'
import { useAppStore } from '../stores/appStore'
import { onTranscriptChange, resolveTranscript, type TranscriptResolution } from './transcriptResolve'

export type PanelTranscript =
  | { status: 'loading' }
  | { status: 'resolved'; resolution: TranscriptResolution }

/**
 * `duration` is null until the player's metadata loads; nothing resolves
 * before then, so a long recording isn't checked against an unknown length.
 */
export function usePanelTranscript(workspaceId: string, mediaPath: string | undefined, duration: number | null): PanelTranscript {
  const [state, setState] = useState<PanelTranscript>({ status: 'loading' })
  const [version, setVersion] = useState(0)
  const chosen = useAppStore(s => (mediaPath ? s.workspaces.find(w => w.id === workspaceId)?.mediaTranscripts?.[mediaPath] : undefined))

  useEffect(() => {
    if (!mediaPath) return
    return onTranscriptChange((changed) => { if (changed === mediaPath) setVersion(v => v + 1) })
  }, [mediaPath])

  useEffect(() => {
    if (!mediaPath || duration === null) return
    let live = true
    void resolveTranscript(workspaceId, mediaPath, duration)
      .then((resolution) => { if (live) setState({ status: 'resolved', resolution }) })
      .catch(() => { if (live) setState({ status: 'resolved', resolution: { ok: false, candidates: [] } }) })
    return () => { live = false }
  }, [workspaceId, mediaPath, duration, chosen, version])

  return state
}
