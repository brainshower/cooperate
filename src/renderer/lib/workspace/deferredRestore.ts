// =============================================================================
// Deferred workspace restore — neutral injection point that breaks the
// appStore <-> session circular import.
//
// appStore needs to (a) check whether a workspace has a pending snapshot and
// (b) trigger its restore on first switch; session owns the real restore logic
// and writes the snapshots. Previously appStore imported both the Map and the
// restore function directly from session, while session imported appStore — a
// cycle. This module owns the snapshot Map and a registration slot for the
// restore function instead, importing NOTHING from appStore or session. session
// registers its real handler at module load; appStore imports only from here.
// =============================================================================

import type { DetachedDockWindowSnapshot, SessionSnapshot } from '../../../shared/types'

// Deferred snapshots for inactive workspaces — restored on first switch.
export const deferredSnapshots = new Map<string, SessionSnapshot>()
export const deferredDockWindows = new Map<string, DetachedDockWindowSnapshot[]>()

/** Restores running now, by workspace: the startup (deferred) restore and any
 *  other restoreSession. */
export const restoresRunning = new Map<string, number>()

/** This window lists the workspace but hasn't put its panels in the stores yet:
 *  it waits for its first select (or its server), or a restore is filling it. */
export function workspacePanelsNotLoaded(workspaceId: string): boolean {
  return deferredSnapshots.has(workspaceId) || (restoresRunning.get(workspaceId) ?? 0) > 0
}

let restoreHandler: ((workspaceId: string) => Promise<void>) | null = null

/** Register the real deferred-restore implementation (called by session.ts). */
export function setDeferredRestoreHandler(fn: (workspaceId: string) => Promise<void>): void {
  restoreHandler = fn
}

/**
 * Restore a deferred workspace by delegating to the registered handler. No-ops
 * if no handler has been registered yet (handler is wired up at session module
 * load, which happens during app bootstrap before any workspace switch).
 */
export async function restoreDeferredWorkspace(workspaceId: string): Promise<void> {
  if (!restoreHandler) return
  await restoreHandler(workspaceId)
}

/** How many workspace restores are filling the stores now: what those hold meanwhile isn't a layout yet. */
export const layoutRestores = { running: 0 }

/** Which workspaces the restores running now fill (`'all'`: one of them named none). */
export type RestoredWorkspaces = ReadonlySet<string> | 'all'

const settledListeners = new Set<(restored: RestoredWorkspaces) => void>()
const restoring = new Set<string>()
let restoringUnnamed = false

/** A restore begins filling this workspace's stores (none named: it may fill any). */
export function noteRestoring(workspaceId?: string): void {
  if (workspaceId) restoring.add(workspaceId)
  else restoringUnnamed = true
}

/** Told each time the last running restore ends, with the workspaces those restores
 *  filled (the live layout asks then: Always-On Server REQ-019, GAP-055). */
export function onRestoresSettled(listener: (restored: RestoredWorkspaces) => void): () => void {
  settledListeners.add(listener)
  return () => { settledListeners.delete(listener) }
}

/** The last running restore ended. */
export function restoresSettled(): void {
  const restored: RestoredWorkspaces = restoringUnnamed ? 'all' : new Set(restoring)
  restoring.clear()
  restoringUnnamed = false
  for (const listener of settledListeners) {
    try { listener(restored) } catch { /* one listener's failure doesn't stop the others */ }
  }
}

/** The windows a workspace's canvases had when last they had any, in which folder, and whether the user has
 *  since closed or moved every one of them. Forgotten with the workspace: one opened again is filled anew. */
export const lastCanvasWindows = new Map<string, { rootPath: string; panelIds: readonly string[]; emptied: boolean }>()
