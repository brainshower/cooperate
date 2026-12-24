import { create } from 'zustand'
import type { StoreApi } from 'zustand'
import type { Rect } from '../../shared/types'
import type { CanvasStore } from './canvasStore'
import { countStoreUpdates } from '../lib/perf/workCounts'

/**
 * REQ-022 c1: whether each canvas browser shows its live native page, and where
 * that page sits. Published by `BrowserPanel`'s layout sync, read by the Show
 * Related overlay (mask, label avoidance). Runtime only; never persisted (INV-08).
 *
 * The page rect is stored relative to its window's origin, in world units, so a
 * reader places it on the window's live rect (REQ-016 c6: during a drag the
 * overlay uses the ghost's rect; live pages are hidden during gestures anyway).
 */
export interface LivePageEntry {
  panelId: string
  nodeId: string
  canvas: StoreApi<CanvasStore>
  live: boolean
  /** The page's rect relative to the window's top-left, in world units. */
  offset: Rect
}

interface BrowserLivePageState {
  pages: Record<string, LivePageEntry>
  publish(entry: LivePageEntry): void
  withdraw(panelId: string): void
}

const sameRect = (a: Rect, b: Rect) =>
  a.origin.x === b.origin.x && a.origin.y === b.origin.y && a.size.width === b.size.width && a.size.height === b.size.height

export const useBrowserLivePageStore = create<BrowserLivePageState>((set, get) => ({
  pages: {},
  publish(entry) {
    const current = get().pages[entry.panelId]
    if (current && current.nodeId === entry.nodeId && current.canvas === entry.canvas &&
      current.live === entry.live && sameRect(current.offset, entry.offset)) return
    set(state => ({ pages: { ...state.pages, [entry.panelId]: entry } }))
  },
  withdraw(panelId) {
    if (!get().pages[panelId]) return
    set(state => {
      const { [panelId]: _gone, ...pages } = state.pages
      return { pages }
    })
  },
}))

/** A page's world rect on a given window rect. */
export function livePageRect(entry: Pick<LivePageEntry, 'offset'>, node: Rect): Rect {
  return { origin: { x: node.origin.x + entry.offset.origin.x, y: node.origin.y + entry.offset.origin.y }, size: entry.offset.size }
}

/** §7.5 `browserLivePages()`: one row per published canvas browser. */
export function browserLivePagesSnapshot(): Array<{ panelId: string; nodeId: string; live: boolean; rect: Rect | null }> {
  return Object.values(useBrowserLivePageStore.getState().pages).map(entry => {
    const node = entry.canvas.getState().nodes[entry.nodeId]
    return { panelId: entry.panelId, nodeId: entry.nodeId, live: entry.live, rect: node ? livePageRect(entry, node) : null }
  }).sort((a, b) => a.panelId.localeCompare(b.panelId))
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('browserLivePage', useBrowserLivePageStore)
