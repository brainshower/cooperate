import { projectTerminalActors } from '../lib/agent/terminalActor'
import { useEffect } from 'react'
import { useAppStore } from './appStore'
import { useChatsStore } from './chatsStore'
import { nativeActorId } from '../../shared/nativeActorId'
import { create } from 'zustand'
import type { ToolCallEvent } from '../../shared/externalTools/types'
import type { AgentOverview } from '../../shared/agentOverview'
import { reconcileNativePanelNames } from '../../agent/renderer/nativeAgentNaming'
import { countStoreUpdates } from '../lib/perf/workCounts'
const EMPTY: AgentOverview[] = []
export const useAgentOverviewStore = create<{
  workspaces: Record<string, AgentOverview[]>
  toolsByWorkspace: Record<string, ToolCallEvent[]>
  putTools(workspaceId: string, events: ToolCallEvent[]): void
  put(workspaceId: string, overviews: AgentOverview[]): void
}>(set => ({ workspaces: {}, toolsByWorkspace: {},
  putTools: (workspaceId, events) => set(state => ({ toolsByWorkspace: { ...state.toolsByWorkspace, [workspaceId]: events } })),
  put: (workspaceId, overviews) => {
  projectTerminalActors(workspaceId, overviews)
  set(state => ({ workspaces: { ...state.workspaces, [workspaceId]: overviews } }))
  reconcileNativePanelNames(workspaceId, overviews.map(item => item.actor))
} }))

const subscriptions = new Map<string, { count: number; received: boolean }>()
let disconnect: (() => void) | undefined
/** One IPC subscription per renderer, and one initial read per mounted workspace. */
export function subscribeAgentOverviews(workspaceId: string): () => void {
  if (!workspaceId) return () => {}
  let entry = subscriptions.get(workspaceId)
  if (!entry) {
    entry = { count: 0, received: false }
    subscriptions.set(workspaceId, entry)
    if (!disconnect) disconnect = window.electronAPI.onAgentOverviewChanged?.(snapshot => {
      const current = subscriptions.get(snapshot.workspaceId)
      if (!current) return
      current.received = true
      const store = useAgentOverviewStore.getState()
      if (snapshot.toolEvents) store.putTools(snapshot.workspaceId, snapshot.toolEvents)
      store.put(snapshot.workspaceId, snapshot.overviews)
    })
    const initial = entry
    void window.electronAPI.agentOverviewToolsGet?.(workspaceId).then(events => {
      if (subscriptions.get(workspaceId) === initial && !initial.received) useAgentOverviewStore.getState().putTools(workspaceId, events)
    }).catch(() => {})
    void window.electronAPI.agentOverviewGet?.(workspaceId).then(overviews => {
      if (subscriptions.get(workspaceId) === initial && !initial.received) useAgentOverviewStore.getState().put(workspaceId, overviews)
    }).catch(() => {})
  }
  entry.count++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--entry.count === 0) subscriptions.delete(workspaceId)
    if (!subscriptions.size) { disconnect?.(); disconnect = undefined }
  }
}
export function useAgentOverviews(workspaceId: string) {
  const overviews = useAgentOverviewStore(state => state.workspaces[workspaceId] ?? EMPTY)
  const rootPath = useAppStore(state => state.workspaces.find(ws => ws.id === workspaceId)?.rootPath ?? '')
  const chats = useChatsStore(state => state.chatsByRoot[rootPath])
  useEffect(() => subscribeAgentOverviews(workspaceId), [workspaceId])
  useEffect(() => {
    if (!rootPath || !chats) return
    const changes: Record<string, { goal: string }> = {}
    for (const chat of chats) {
      const goal = overviews.find(item => item.actor.id === nativeActorId(workspaceId, chat))?.goal?.trim()
      if (goal && goal !== chat.goal) changes[chat.id] = { goal }
    }
    if (Object.keys(changes).length) useChatsStore.getState().patchChats(rootPath, changes)
  }, [workspaceId, rootPath, chats, overviews])
  return overviews
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('agentOverview', useAgentOverviewStore)
