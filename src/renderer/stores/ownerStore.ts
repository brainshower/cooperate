import { useEffect } from 'react'
import { EMPTY_TEAM, observeTeam, useTeamStore } from './teamStore'

// One push subscription and initial workspace read, regardless of panel count.
const observers = new Map<string, { count: number; off: () => void }>()
export function observeOwners(workspaceId: string): () => void {
  let entry = observers.get(workspaceId)
  if (!entry) {
    entry = { count: 0, off: observeTeam(workspaceId) }
    observers.set(workspaceId, entry)
  }
  entry.count++
  let closed = false
  return () => {
    if (closed) return
    closed = true
    if (--entry.count === 0) {
      entry.off(); observers.delete(workspaceId)
      useTeamStore.setState(state => {
        const workspaces = { ...state.workspaces }
        delete workspaces[workspaceId]
        return { workspaces }
      })
    }
  }
}
export function useOwnerStore(workspaceId: string) {
  useEffect(() => observeOwners(workspaceId), [workspaceId])
  return useTeamStore(state => state.workspaces[workspaceId] ?? EMPTY_TEAM)
}
