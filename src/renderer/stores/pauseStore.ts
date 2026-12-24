import { useEffect } from 'react'
import { create } from 'zustand'
import type { PauseState } from '../../shared/teams'
import { countStoreUpdates } from '../lib/perf/workCounts'
export const EMPTY_PAUSE: PauseState = { workspace: false, teams: [], actors: [] }
export const usePauseStore = create<{ workspaces: Record<string, PauseState>; put(workspaceId: string, value: PauseState): void }>(set => ({ workspaces: {}, put: (workspaceId, value) => set(state => ({ workspaces: { ...state.workspaces, [workspaceId]: value } })) }))
export function usePause(workspaceId: string) {
  const state = usePauseStore(store => store.workspaces[workspaceId] ?? EMPTY_PAUSE)
  useEffect(() => {
    let disposed = false; let received = false
    const off = window.electronAPI.onPauseState?.(next => { if (next.workspaceId === workspaceId) { received = true; usePauseStore.getState().put(workspaceId, next) } })
    void window.electronAPI.pauseState?.(workspaceId).then(next => { if (!disposed && !received) usePauseStore.getState().put(workspaceId, next) }).catch(() => {})
    return () => { disposed = true; off?.() }
  }, [workspaceId])
  return state
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('pause', usePauseStore)
