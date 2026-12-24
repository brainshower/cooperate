import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '../stores/appStore'
import type { EditableBodyState } from '../shared/EditableBody'
import type { MapViewState } from './presentation'

// Renderer-only memory belongs to an open panel record, not a mounted subtree.
// It never enters workspace serialization and is intentionally not transferred
// between renderer windows. A removed record invalidates it even while hidden.
export interface StateCell<T> { value?: T }
const cell = <T>(): StateCell<T> => ({})
export function useMapMemoryState<T>(memory: StateCell<T> | undefined, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    const value = memory && 'value' in memory ? memory.value as T : typeof initial === 'function' ? (initial as () => T)() : initial
    if (memory) memory.value = value
    return value
  })
  const current = useRef(state)
  return [state, next => {
    const value = typeof next === 'function' ? (next as (previous: T) => T)(current.current) : next
    current.current = value
    if (memory) memory.value = value
    setState(value)
  }]
}
export function createPaneMemory() {
  return {
    width: cell<number>(), clock: cell<boolean>(), comment: cell<string>(),
    title: cell<{ base: string; value: string } | null>(),
    body: cell<EditableBodyState>(), picker: cell<boolean>(), query: cell<string>(),
    creating: cell<string | null>(), note: cell<string>(),
    notes: cell<Record<string, { base: string; value: string }>>()
  }
}
export type MapPaneMemory = ReturnType<typeof createPaneMemory>
function createMemory(mapId: string) {
  return {
    mapId, view: cell<MapViewState>(), stack: cell<MapViewState[]>(),
    archived: cell<boolean>(), searchOpen: cell<boolean>(), query: cell<string>(),
    detail: cell<{ id: string; unread: number | null } | null>(),
    composer: cell<{ parent: string | null; after?: string | null } | null>(), draft: cell<string>(),
    pane: createPaneMemory()
  }
}
export type MapPanelMemory = ReturnType<typeof createMemory>
const workspaces = new Map<string, Map<string, MapPanelMemory>>()
let watchingRecords = false
export function getMapPanelMemory(workspaceId: string, panelId: string, mapId: string): MapPanelMemory | undefined {
  const panel = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels[panelId]
  if (panel?.type !== 'map' || panel.mapId !== mapId) return undefined
  // Start once on first real panel use, then keep pruning through all unmounts.
  if (!watchingRecords) { useAppStore.subscribe(pruneRemovedPanels); watchingRecords = true }
  let panels = workspaces.get(workspaceId)
  if (!panels) { panels = new Map(); workspaces.set(workspaceId, panels) }
  let memory = panels.get(panelId)
  if (!memory || memory.mapId !== mapId) { memory = createMemory(mapId); panels.set(panelId, memory) }
  return memory
}
function pruneRemovedPanels(state: ReturnType<typeof useAppStore.getState>) {
  for (const [workspaceId, panels] of workspaces) {
    const workspace = state.workspaces.find(ws => ws.id === workspaceId)
    for (const [panelId, memory] of panels) {
      const panel = workspace?.panels[panelId]
      if (panel?.type !== 'map' || panel.mapId !== memory.mapId) panels.delete(panelId)
    }
    if (!panels.size) workspaces.delete(workspaceId)
  }
}
