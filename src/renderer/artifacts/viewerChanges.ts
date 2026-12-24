// =============================================================================
// Each viewer's changes (REQ-028, REQ-030), kept by panel id outside the viewer
// component. A viewer is unmounted without being closed when its window shows
// another workspace or its canvas tab is hidden; its unsent changes stay here,
// are still asked about at close and quit, and come back into the frame when
// the viewer mounts again on the same ready version. A new ready version
// replaces them, as it does in a mounted viewer (REQ-030.3), also while the
// viewer is away; so does deleting the artifact. They travel with a panel that moves to another window, and
// are released when the panel closes.
// =============================================================================

import { create } from 'zustand'
import { hasChanges, type ChangeState } from '../../shared/artifactDelta'
import { setUnsentViewer } from './unsentChanges'

export interface ViewerChanges {
  /** The ready version these changes were made on. */
  hash: string | null
  state: ChangeState | null
  /** Set when the viewer went away with unsent changes: the next frame for
   *  this version starts from them instead of the file's data block. */
  restore?: true
  /** Which artifact a held entry belongs to, so a version that replaces it
   *  while the viewer is away can drop it (REQ-030.3). */
  artifact?: { workspaceId: string; id: string }
}

/** Unsent changes on their way to another window with their panel. */
export interface TransferredChanges { artifactId: string; hash: string | null; state: ChangeState }

export const useViewerChanges = create<{ panels: Record<string, ViewerChanges> }>(() => ({ panels: {} }))

export function viewerChanges(panelId: string): ViewerChanges | undefined {
  return useViewerChanges.getState().panels[panelId]
}

export function setViewerChanges(panelId: string, entry: ViewerChanges | null): void {
  const { panels } = useViewerChanges.getState()
  if (!entry && !panels[panelId]) return
  const next = { ...panels }
  if (entry) next[panelId] = entry
  else delete next[panelId]
  useViewerChanges.setState({ panels: next })
}

/** Changes the state of the version these changes belong to; with `hash`, only
 *  while that is still the version (a Send that returns after the agent showed
 *  a new one must not move the new one's baseline). */
export function updateViewerChanges(panelId: string, update: (state: ChangeState | null) => ChangeState | null, hash?: string | null): void {
  const entry = viewerChanges(panelId)
  if (hash !== undefined && entry?.hash !== hash) return
  setViewerChanges(panelId, { ...entry, hash: entry?.hash ?? null, state: update(entry?.state ?? null) })
}

/** The viewer is going away. Changes that were not sent are kept for when it
 *  comes back; anything else is forgotten. True when changes were kept. */
export function holdViewerChanges(panelId: string, artifact?: { workspaceId: string; id: string }): boolean {
  const entry = viewerChanges(panelId)
  if (!entry || !hasChanges(entry.state)) { setViewerChanges(panelId, null); return false }
  setViewerChanges(panelId, { ...entry, restore: true, ...(artifact ? { artifact } : {}) })
  return true
}

/** The panel left this window for good (closed, or moved to another window):
 *  its changes are no longer this window's to keep or to ask about. */
export function releaseViewerChanges(panelId: string): void {
  setViewerChanges(panelId, null)
  setUnsentViewer(panelId, null)
}

/** A panel's unsent changes, to go with it to another window. */
export function changesToTransfer(panelId: string, artifactId: string | undefined): TransferredChanges | undefined {
  const entry = viewerChanges(panelId)
  return artifactId && entry && hasChanges(entry.state) ? { artifactId, hash: entry.hash, state: entry.state } : undefined
}

/** The panel arrived from another window with unsent changes: its viewer here
 *  starts from them, as one that comes back does. */
export function receiveViewerChanges(panelId: string, workspaceId: string, changes: TransferredChanges): void {
  if (!hasChanges(changes.state)) return
  setViewerChanges(panelId, { hash: changes.hash, state: changes.state, restore: true, artifact: { workspaceId, id: changes.artifactId } })
}

const GONE = { ok: false } as const

/** An artifact changed while viewers of it may be away. Held changes made on a
 *  version that is no longer the ready one go, without asking, as they do in a
 *  viewer that is showing (REQ-030.3); so do those of an artifact that was
 *  deleted. An empty id means every artifact of the workspace. */
export async function dropReplacedHeldChanges(payload: { workspaceId: string; id: string; removed?: boolean }): Promise<void> {
  const held = () => Object.entries(useViewerChanges.getState().panels).filter(([, entry]) => entry.restore && entry.artifact
    && entry.artifact.workspaceId === payload.workspaceId && (payload.id === '' || entry.artifact.id === payload.id))
  for (const artifactId of new Set(held().map(([, entry]) => entry.artifact!.id))) {
    const view = payload.removed && payload.id === artifactId ? GONE
      : await window.electronAPI.artifactView({ workspaceId: payload.workspaceId, artifactId }).catch(() => null)
    // A new ready version replaces changes and a deleted artifact has none to
    // send; an artifact that cannot be read just now keeps them.
    if (!view || (view.ok && !view.artifact.ready)) continue
    const readyHash = view.ok ? view.artifact.ready!.hash : undefined
    for (const [panelId, entry] of held()) {
      if (entry.artifact!.id === artifactId && (!view.ok || entry.hash !== readyHash)) releaseViewerChanges(panelId)
    }
  }
}
