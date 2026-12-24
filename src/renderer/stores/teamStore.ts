import { create } from 'zustand'
import type { TeamState } from '../../shared/types'
import { countStoreUpdates } from '../lib/perf/workCounts'

export const EMPTY_TEAM: TeamState = { roots: [] }
export const useTeamStore = create<{ workspaces: Record<string, TeamState>; setState: (workspaceId: string, state: TeamState) => void }>((set) => ({
  workspaces: {},
  setState: (workspaceId, state) => set(current => ({ workspaces: { ...current.workspaces, [workspaceId]: state } })),
}))

/** Subscribe before loading so a late initial response cannot overwrite a broadcast. */
export function observeTeam(workspaceId: string): () => void {
  let disposed = false
  let received = false
  const off = window.electronAPI.onTeamState?.(state => {
    if (state.workspaceId !== workspaceId) return
    received = true
    useTeamStore.getState().setState(workspaceId, state)
  })
  void window.electronAPI.teamState?.(workspaceId).then(state => {
    if (!disposed && !received) useTeamStore.getState().setState(workspaceId, state)
  }).catch(() => {})
  return () => { disposed = true; off?.() }
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('team', useTeamStore)
