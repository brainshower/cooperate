// =============================================================================
// Every extension item in a workspace, kept current for whatever lists them:
// Files (Unfiled, and a kept item's entry in its folder) and Changes. One
// listener for all of them; an item event refetches the workspace's list, a
// burst of them (records edited as the user drags notes) only once.
// =============================================================================

import { useEffect } from 'react'
import { create } from 'zustand'
import type { ExtensionItemView } from '../../shared/extensionData'
import { awaitWorkspaceSync } from '../lib/workspace/workspaceSync'

interface ExtensionItemListState {
  lists: Record<string, ExtensionItemView[]>
  loaded: Record<string, true>
}
export const useExtensionItemListStore = create<ExtensionItemListState>(() => ({ lists: {}, loaded: {} }))

/** How long a burst of item events is gathered into one refetch. */
export const ITEM_REFRESH_DELAY_MS = 150

const NONE: ExtensionItemView[] = []
const generations = new Map<string, number>()
const watchers = new Map<string, number>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
let stopListening: (() => void) | null = null

export async function refreshExtensionItems(workspaceId: string): Promise<void> {
  const mine = (generations.get(workspaceId) ?? 0) + 1
  generations.set(workspaceId, mine)
  await awaitWorkspaceSync()
  if (generations.get(workspaceId) !== mine) return
  let list: ExtensionItemView[]
  // A failed read keeps what was known: nothing vanishes from Files over a hiccup.
  try { list = await window.electronAPI.extensionItems(workspaceId) } catch { return }
  if (generations.get(workspaceId) !== mine || !Array.isArray(list)) return
  useExtensionItemListStore.setState(state => ({ lists: { ...state.lists, [workspaceId]: list }, loaded: { ...state.loaded, [workspaceId]: true } }))
}

function scheduleRefresh(workspaceId: string): void {
  const pending = timers.get(workspaceId)
  if (pending) clearTimeout(pending)
  timers.set(workspaceId, setTimeout(() => { timers.delete(workspaceId); void refreshExtensionItems(workspaceId) }, ITEM_REFRESH_DELAY_MS))
}

function watch(workspaceId: string): () => void {
  if (!stopListening) {
    stopListening = window.electronAPI.onExtensionItemsChanged(payload => {
      // What the agent has not seen yet changes no name, place or state.
      if (payload.kind !== 'pending' && watchers.has(payload.workspaceId)) scheduleRefresh(payload.workspaceId)
    })
  }
  const first = !watchers.has(workspaceId)
  watchers.set(workspaceId, (watchers.get(workspaceId) ?? 0) + 1)
  if (first) void refreshExtensionItems(workspaceId)
  return () => {
    const left = (watchers.get(workspaceId) ?? 1) - 1
    if (left > 0) { watchers.set(workspaceId, left); return }
    watchers.delete(workspaceId)
    const pending = timers.get(workspaceId)
    if (pending) { clearTimeout(pending); timers.delete(workspaceId) }
    if (!watchers.size) { stopListening?.(); stopListening = null }
  }
}

/** The workspace's extension items, and whether the list has arrived yet. */
export function useExtensionItems(workspaceId: string): { items: ExtensionItemView[]; loaded: boolean } {
  useEffect(() => workspaceId && typeof window.electronAPI?.extensionItems === 'function' && typeof window.electronAPI?.onExtensionItemsChanged === 'function'
    ? watch(workspaceId) : undefined, [workspaceId])
  const items = useExtensionItemListStore(state => state.lists[workspaceId] ?? NONE)
  const loaded = useExtensionItemListStore(state => !!state.loaded[workspaceId])
  return { items, loaded }
}

/** Tests start from nothing. */
export function resetExtensionItemLists(): void {
  stopListening?.(); stopListening = null
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear(); watchers.clear(); generations.clear()
  useExtensionItemListStore.setState({ lists: {}, loaded: {} })
}
