// =============================================================================
// MRU slice — the per-canvas most-recently-used list of switcher item keys
// (Phase 13 REQ-016, Requirements §7.2). Runtime state only: it is never part
// of the canvas snapshot, a workspace save or settings (INV-06) — the
// snapshot picks `nodes`, `zoomLevel` and `viewportOffset` by name.
// =============================================================================

import type { CanvasGet, CanvasSet, CanvasStoreActions } from './storeTypes'

type MruActions = Pick<CanvasStoreActions, 'touchItem' | 'removeItems' | 'pruneTo'>

export function createMruSlice(set: CanvasSet, get: CanvasGet): MruActions {
  return {
    touchItem(key) {
      const { mru } = get()
      if (mru[0] === key) return
      set({ mru: [key, ...mru.filter((k) => k !== key)] })
    },

    removeItems(keys) {
      if (keys.length === 0) return
      const drop = new Set(keys)
      const { mru } = get()
      if (!mru.some((k) => drop.has(k))) return
      set({ mru: mru.filter((k) => !drop.has(k)) })
    },

    pruneTo(existingKeys) {
      const keep = new Set(existingKeys)
      const { mru } = get()
      if (mru.every((k) => keep.has(k))) return
      set({ mru: mru.filter((k) => keep.has(k)) })
    },
  }
}
