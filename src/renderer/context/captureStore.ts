// =============================================================================
// captureStore — per-window, in-memory capture state (INV-01: nothing here is
// persisted; it is what the floating readout, pinned readouts and the e2e
// harness read).
//
//   lastRecord — the most recent capture record SEEN by this window: assembled
//                here, or broadcast by main from any window (REQ-009 AC5)
//   floating   — the record the floating readout is showing, or null (closed)
// =============================================================================

import { create } from 'zustand'
import type { CaptureRecord } from '../../shared/contextCapture'
import type { Point } from './floatingDrag'

interface CaptureStore {
  lastRecord: CaptureRecord | null
  floating: CaptureRecord | null
  /** Where the user dragged the floating readout in this window, in viewport
   *  coordinates, or null while it still sits at its anchored position
   *  (Build Spec C-1). Outlives a close/reopen; never persisted (INV-01). */
  floatingPosition: Point | null
  /** Counts every record this window has seen, whichever window made it. A
   *  pinned readout compares against it to tell "captured since I was placed"
   *  from "the window's older last capture" (REQ-028 AC8, GAP-018). */
  generation: number
  seen: (record: CaptureRecord) => void
  openFloating: (record: CaptureRecord) => void
  closeFloating: () => void
  setFloatingPosition: (point: Point | null) => void
}

export const useCaptureStore = create<CaptureStore>((set) => ({
  lastRecord: null,
  floating: null,
  floatingPosition: null,
  generation: 0,
  seen: (record) => set((state) => ({ lastRecord: record, generation: state.generation + 1 })),
  openFloating: (record) => set((state) => ({ floating: record, lastRecord: record, generation: state.generation + 1 })),
  closeFloating: () => set({ floating: null }),
  setFloatingPosition: (point) => set({ floatingPosition: point }),
}))

// -----------------------------------------------------------------------------
// Pinned readouts (REQ-028 AC6/AC8, GAP-018, GAP-033). Memory only, never
// persisted (INV-01).
//
// A readout created by Pin is handed the record it was showing. Any other
// first appearance of a panel id in this window — a layout load in this
// session, a relaunch — shows "no capture yet" until a capture newer than
// that appearance arrives. Both are remembered here, per panel id, NOT in
// component state: a remount (a dock move, a workspace switch and back)
// keeps the panel's "shown since" generation, so a capture taken while the
// panel was unmounted is current when it next renders (AC6, GAP-033). A
// detach carries the shown record to the dock renderer (transfer snapshot).
// -----------------------------------------------------------------------------

const shownByPanel = new Map<string, CaptureRecord>()
/** The store generation at which each panel first appeared (or was adopted):
 *  only a record seen after it counts as "the next capture". */
const sinceByPanel = new Map<string, number>()

/** Pin (or a detach landing in a new window): the panel starts with the
 *  record it was showing. */
export function adoptPinnedRecord(panelId: string, record: CaptureRecord | null): void {
  sinceByPanel.set(panelId, useCaptureStore.getState().generation)
  if (record) shownByPanel.set(panelId, record)
}

/** The record a pinned panel should show right now, or null for "no capture
 *  yet". The first call for a panel id marks its appearance. */
export function pinnedRecordFor(panelId: string): CaptureRecord | null {
  const state = useCaptureStore.getState()
  if (!sinceByPanel.has(panelId)) sinceByPanel.set(panelId, state.generation)
  if (state.generation > sinceByPanel.get(panelId)! && state.lastRecord) {
    shownByPanel.set(panelId, state.lastRecord)
    return state.lastRecord
  }
  return shownByPanel.get(panelId) ?? null
}

/** The record a pinned panel last showed, for carrying it to another window. */
export function shownPinnedRecord(panelId: string): CaptureRecord | null {
  return shownByPanel.get(panelId) ?? null
}

/** The panel is gone: forget what it showed and when it appeared. */
export function forgetPinnedPanel(panelId: string): void {
  shownByPanel.delete(panelId)
  sinceByPanel.delete(panelId)
}

// -----------------------------------------------------------------------------
// Which pinned readouts are on screen in this window. A mounted pinned panel
// already shows every capture, so the readout key must not raise a floating
// readout over it (Matt, 2026-09-22). Mount state — not the panel records —
// is the right test: a panel in another workspace or a hidden dock tab is
// unmounted, and there the key should still open the floating readout.
// -----------------------------------------------------------------------------

const mountedPinned = new Set<string>()

/** Called by a pinned readout panel for as long as it is rendered. */
export function registerPinnedReadout(panelId: string): () => void {
  mountedPinned.add(panelId)
  return () => { mountedPinned.delete(panelId) }
}

/** True while at least one pinned readout is rendered in this window. */
export function hasPinnedReadout(): boolean {
  return mountedPinned.size > 0
}

/** Tests only. */
export function resetPinnedReadouts(): void {
  shownByPanel.clear()
  sinceByPanel.clear()
  mountedPinned.clear()
}

let broadcastInstalled = false

/** Subscribe this window to main's capture broadcasts (once per window). */
export function ensureCaptureBroadcastSubscribed(): void {
  if (broadcastInstalled) return
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined
  if (!api?.onContextCaptureBroadcast) return
  broadcastInstalled = true
  api.onContextCaptureBroadcast((record) => {
    const current = useCaptureStore.getState().lastRecord
    // Our own capture already landed locally; don't replay the echo over a
    // newer local record.
    if (current && current.windowId === record.windowId && current.seq >= record.seq) return
    useCaptureStore.getState().seen(record)
  })
}
