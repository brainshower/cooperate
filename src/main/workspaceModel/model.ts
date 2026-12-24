// =============================================================================
// The workspace's canvas layout in the server app's main (Always-On Server
// REQ-019, REQ-022; Spec §7.3): every screen is a view of it. A screen (the
// server app's own window or a joined one) sends what it changed as intents
// (shared/layoutIntents.ts); they are applied here in order, numbered, saved to
// `workspace.json` by this app alone, and sent to every view with their number.
// The agent's changes with no window (windowless.ts) go through here too.
//
// A view that misses a number (it was away, or an event was lost) asks for the
// layout as it is now (`snapshot`) and goes on from its number.
//
// The layout file is the model's store: each change reads it, applies the
// intents and writes it, in the folder's save queue, so the number and the file
// always agree. What is per screen (zoom, view position, dock zone sizes) is
// never in an intent: the file keeps the server window's own.
//
// Plain node: the store (read, change, write in one queued step) is injected.
// =============================================================================

import { validRect } from '../../shared/canvasGeometry'
import { loadScene } from '../../shared/canvasSections'
import { acceptsGeometry, applyLayoutIntents, isLayoutIntent, diffLayouts, REPAIR_ORIGIN, type LayoutIntent } from '../../shared/layoutIntents'
import type { ProjectWorkspaceFile } from '../../shared/types'
import { folderKey } from './terminals'

/** One numbered change, as every view gets it. */
export interface LayoutChange {
  folder: string
  seq: number
  intents: LayoutIntent[]
  /** Who sent it: a view's id (`window:<id>`, `screen:<id>`) or `server` for main's own. */
  origin: string
}

/** The layout now and the number of the last change in it. */
export interface LayoutSnapshot {
  layout: ProjectWorkspaceFile | null
  seq: number
  /** This snapshot repaired overlapping windows (published as `REPAIR_ORIGIN`): the screen
   *  that asked says so, even if it was not yet listening for changes (REQ-016). */
  repaired?: true
}

export interface LayoutStore {
  /** Read `folder`'s layout, give it to `change`, write what it returns (null: leave it); one at a time per folder. */
  update(folder: string, change: (current: ProjectWorkspaceFile | null) => ProjectWorkspaceFile | null): Promise<unknown>
}

export interface LayoutModel {
  /** Apply a view's intents; resolves with the change's number (the last one when nothing changed).
   *  `onlyIfEmpty`: a screen giving the model its first layout; refused (null) once
   *  anything is saved, decided in the folder's queue step, so two first layouts never merge. */
  apply(folder: string, intents: readonly LayoutIntent[], origin: string, options?: { onlyIfEmpty?: boolean; baseSeq?: number }): Promise<number | null>
  /** Main's own change, as a new layout: the difference goes out as intents. Resolves with the layout now. */
  change(folder: string, next: (current: ProjectWorkspaceFile | null) => ProjectWorkspaceFile | null, origin?: string): Promise<ProjectWorkspaceFile | null>
  snapshot(folder: string): Promise<LayoutSnapshot>
  /** Every change of every folder, until the returned stop. */
  subscribe(listener: (change: LayoutChange) => void): () => void
}

const EMPTY: ProjectWorkspaceFile = { version: 1, name: '', color: '' }

/**
 * A saved layout, not just a workspace's name: a new workspace's file (Remote
 * Works Like Local REQ-010 AC2) holds its name and color and no layout yet, and
 * counts as nothing saved. Otherwise a joining screen would take that empty file
 * as the server's layout instead of waiting for the server window's, and its
 * dock would take the server window's canvas away (GAP-030).
 */
export function holdsLayout(ws: ProjectWorkspaceFile | null): ws is ProjectWorkspaceFile {
  return !!ws && (ws.dockState !== undefined || Object.keys(ws.panels ?? {}).length > 0 || Object.keys(ws.canvases ?? {}).length > 0)
}

export function createLayoutModel(store: LayoutStore, log?: { warn(message: string, ...args: unknown[]): void }): LayoutModel & {
  admitLegacyScreen(folder: string): Promise<(() => void) | null>
} {
  const legacy = new Map<string, Set<symbol>>()
  const incompatible = (folder: string, file: ProjectWorkspaceFile | null) =>
    !!legacy.get(folderKey(folder))?.size && Object.values(file?.canvases ?? {}).some(c => c.sections?.length)
  const seqs = new Map<string, number>()
  const listeners = new Set<(change: LayoutChange) => void>()
  const seqOf = (folder: string) => seqs.get(folderKey(folder)) ?? 0

  function publish(change: LayoutChange): void {
    for (const listener of listeners) {
      try { listener(change) } catch (error) { log?.warn('[layout] a view failed to take a change: %O', error) }
    }
  }

  /** Number a change inside the folder's queue step, so numbers follow the file's order. */
  function numbered(folder: string, intents: LayoutIntent[], origin: string): LayoutChange {
    const seq = seqOf(folder) + 1
    seqs.set(folderKey(folder), seq)
    return { folder, seq, intents, origin }
  }

  return {
    // Register inside the same folder queue as edits, so a concurrent first
    // section either wins and excludes this screen or is refused itself.
    async admitLegacyScreen(folder) {
      const key = folderKey(folder)
      const token = Symbol()
      let release: (() => void) | null = null
      await store.update(folder, current => {
        if (Object.values(current?.canvases ?? {}).some(c => c.sections?.length)) return null
        const screens = legacy.get(key) ?? new Set<symbol>()
        legacy.set(key, screens)
        screens.add(token)
        release = () => {
          if (screens.delete(token) && !screens.size) legacy.delete(key)
        }
        return null
      })
      return release
    },
    async apply(folder, intents, origin, options) {
      let done: LayoutChange | null = null
      let refused = false
      await store.update(folder, current => {
        if (options?.onlyIfEmpty && holdsLayout(current)) { refused = true; return null }
        if (intents.length === 0) return null
        const geometry = intents.some(i => 'canvasId' in i)
        if (!intents.every(isLayoutIntent) ||
            (geometry && options?.baseSeq !== undefined && options.baseSeq !== seqOf(folder))) {
          refused = true
          return null
        }
        const after = applyLayoutIntents(current ?? EMPTY, intents)
        if (incompatible(folder, after) || !acceptsGeometry(current, after, intents, options?.baseSeq !== undefined)) {
          refused = true
          return null
        }
        done = numbered(folder, [...intents], origin)
        return after
      })
      if (done) publish(done)
      return refused ? null : seqOf(folder)
    },
    async change(folder, next, origin = 'server') {
      let done: LayoutChange | null = null
      let result: ProjectWorkspaceFile | null = null
      await store.update(folder, current => {
        const after = next(current)
        result = after ?? current
        if (!after) return null
        const intents = diffLayouts(current, after).filter(intent => current || intent.op !== 'meta.set')
        if (incompatible(folder, after) || !acceptsGeometry(current, after, intents, true)) {
          result = current
          return null
        }
        if (intents.length > 0) done = numbered(folder, intents, origin)
        return after
      })
      if (done) publish(done)
      return result
    },
    async snapshot(folder) {
      let repair: LayoutChange | null = null
      let snap: LayoutSnapshot = { layout: null, seq: 0 }
      await store.update(folder, current => {
        snap = { layout: holdsLayout(current) ? current : null, seq: seqOf(folder) }
        if (!current?.canvases) return null
        const canvases = { ...current.canvases }
        let changed = false
        for (const [id, canvas] of Object.entries(canvases)) {
          const nodes = canvas.canvasNodes
          if (!nodes || !Object.values(nodes).every(n => n?.origin && n.size && validRect(n))) continue
          // The repair a load makes (Spec §7.3, REQ-006 AC1), the same function: damaged
          // section records never stop it. Saved only when a window moved; then the
          // sections saved are what a load shows. Otherwise the file is left as it is.
          const scene = loadScene(nodes, canvas.sections)
          if (!scene.moved) continue
          canvases[id] = { ...canvas, canvasNodes: scene.nodes, ...(canvas.sections !== undefined ? { sections: scene.sections } : {}) }
          changed = true
        }
        if (!changed) return null
        const layout = { ...current, canvases }
        repair = numbered(folder, diffLayouts(current, layout), REPAIR_ORIGIN)
        snap = { layout, seq: repair.seq, repaired: true }
        return layout
      })
      if (repair) publish(repair)
      return snap
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
