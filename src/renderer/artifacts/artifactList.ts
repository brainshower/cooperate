// =============================================================================
// Every artifact in a workspace, kept current for whatever lists or names
// them: the Navigator section, chat link cards, search results. One listener
// for all of them; each registry change refetches the workspace's list, so a
// rename, keep or delete shows everywhere within a moment (REQ-019.2, REQ-025.6).
// =============================================================================

import { useEffect } from 'react'
import { create } from 'zustand'
import type { ArtifactSummary } from '../../shared/artifacts'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'

interface ArtifactListState {
  lists: Record<string, ArtifactSummary[]>
  /** Workspaces whose list has arrived at least once. */
  loaded: Record<string, true>
  /** The last label each artifact was seen with, per workspace, so one deleted
   *  while the app runs can still be named (a chat card's "not found"). */
  labels: Record<string, Record<string, string>>
}
export const useArtifactListStore = create<ArtifactListState>(() => ({ lists: {}, loaded: {}, labels: {} }))

const NONE: ArtifactSummary[] = []
const generations = new Map<string, number>()
const watchers = new Map<string, number>()
let stopListening: (() => void) | null = null

export async function refreshArtifacts(workspaceId: string): Promise<void> {
  const mine = (generations.get(workspaceId) ?? 0) + 1
  generations.set(workspaceId, mine)
  await awaitWorkspaceSync()
  if (generations.get(workspaceId) !== mine) return
  let list: ArtifactSummary[]
  // A failed read keeps what was known: nothing turns "not found" over a hiccup.
  try { list = await window.electronAPI.artifactList(workspaceId) } catch { return }
  if (generations.get(workspaceId) !== mine) return
  useArtifactListStore.setState(state => ({
    lists: { ...state.lists, [workspaceId]: list }, loaded: { ...state.loaded, [workspaceId]: true },
    labels: { ...state.labels, [workspaceId]: { ...state.labels[workspaceId], ...Object.fromEntries(list.map(artifact => [artifact.id, artifact.label])) } },
  }))
}

function watch(workspaceId: string): () => void {
  if (!stopListening) {
    stopListening = window.electronAPI.onArtifactChanged(payload => { if (watchers.has(payload.workspaceId)) void refreshArtifacts(payload.workspaceId) })
  }
  const first = !watchers.has(workspaceId)
  watchers.set(workspaceId, (watchers.get(workspaceId) ?? 0) + 1)
  if (first) void refreshArtifacts(workspaceId)
  return () => {
    const left = (watchers.get(workspaceId) ?? 1) - 1
    if (left > 0) { watchers.set(workspaceId, left); return }
    watchers.delete(workspaceId)
    if (!watchers.size) { stopListening?.(); stopListening = null }
  }
}

/** The workspace's artifacts, and whether the list has arrived yet. */
export function useArtifacts(workspaceId: string): { artifacts: ArtifactSummary[]; loaded: boolean } {
  useEffect(() => workspaceId && typeof window.electronAPI?.artifactList === 'function' ? watch(workspaceId) : undefined, [workspaceId])
  const artifacts = useArtifactListStore(state => state.lists[workspaceId] ?? NONE)
  const loaded = useArtifactListStore(state => !!state.loaded[workspaceId])
  return { artifacts, loaded }
}

/** Tests start from nothing. */
export function resetArtifactLists(): void {
  stopListening?.(); stopListening = null
  watchers.clear(); generations.clear()
  useArtifactListStore.setState({ lists: {}, loaded: {}, labels: {} })
}
