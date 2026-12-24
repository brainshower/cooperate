// =============================================================================
// The server's list of its workspaces (Remote Works Like Local REQ-008; Spec
// §7.5 `server-workspaces.json` in the server's data folder).
//
// Every workspace this CoOperate opens on a folder of its own (from its own
// window, a joined screen, or the agent) is kept: its folder, name, its
// canvases' names and when it was last opened. Any computer connected to the
// server reads the list, most recently opened first, and may remove an entry,
// before joining any workspace (joinServer.ts, the pre-join `join-ask`
// requests): neither is inside a workspace, so neither needs control of one
// (AC7). Removing an entry deletes nothing on the server's disk (AC4); a gone
// folder's entry stays (AC3). There is no cap (AC5).
//
// First day (AC6): when this version first runs, the list starts with the
// folders open here and those in `recent-projects.json`, once. A list file that
// can't be read starts again from what is open, quietly (logged).
//
// Plain node: the file, the clock and what is open are injected; the wiring
// (serverWorkspacesWiring.ts) gives the real ones.
// =============================================================================

import path from 'node:path'
import { englishT } from '../../shared/i18n'

export interface ServerWorkspaceEntry {
  /** The workspace's folder on the server, absolute. */
  folder: string
  name: string
  /** Its canvases' names, as its saved layout has them. */
  canvases: string[]
  /** When it was last opened here (ms since the epoch). */
  lastOpened: number
}

export interface ServerWorkspacesFile {
  /** The first-day seed ran (AC6). */
  seeded: boolean
  workspaces: ServerWorkspaceEntry[]
}

export const SERVER_WORKSPACES_FILE = 'server-workspaces.json'

export const EMPTY_SERVER_WORKSPACES: ServerWorkspacesFile = { seeded: false, workspaces: [] }

/** What a workspace's folder says about it: its name and canvases' names. */
export interface FolderDescription { name: string; canvases: string[] }

export interface ServerWorkspacesDeps {
  /** The list file (a JsonStateFile in the app). */
  store: { get(): ServerWorkspacesFile; set(next: ServerWorkspacesFile): void }
  /** The file was unreadable when loaded (then the seed takes only what is open). */
  wasCorrupt?(): boolean
  /** The workspaces open here now, on folders of this computer. */
  openFolders(): Array<FolderDescription & { folder: string }> | Promise<Array<FolderDescription & { folder: string }>>
  /** The folders in `recent-projects.json`. */
  recentFolders(): string[]
  /** A folder's saved name and canvases, or null when it has none readable. */
  describe(folder: string): Promise<FolderDescription | null>
  now(): number
  log?: { info(message: string, ...args: unknown[]): void; warn(message: string, ...args: unknown[]): void }
}

export interface ServerWorkspaces {
  /** Seed on the first day, or after an unreadable file. Idempotent. */
  start(): Promise<void>
  /** A workspace was opened here on `folder` (AC1). */
  opened(entry: { folder: string; name: string; canvases?: string[] }): void
  /** A listed workspace's file was saved: its name and canvases as the file has
   *  them now, keeping when it was opened (AC1). Nothing for a folder not listed. */
  described(folder: string, description: FolderDescription): void
  /** Every entry, most recently opened first (AC2). */
  list(): ServerWorkspaceEntry[]
  /** Take `folder`'s entry off the list (AC4). False when it wasn't there (a
   *  second remove is a no-op). */
  remove(folder: string): boolean
}

function isEntry(value: unknown): value is ServerWorkspaceEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<ServerWorkspaceEntry>
  return typeof entry.folder === 'string' && path.isAbsolute(entry.folder)
    && typeof entry.name === 'string'
    && Array.isArray(entry.canvases) && entry.canvases.every(name => typeof name === 'string')
    && typeof entry.lastOpened === 'number' && Number.isFinite(entry.lastOpened)
}

/** The list file's shape, checked; throws on a file that isn't one, so the
 *  store treats it as unreadable (quarantined, then started again). */
export function normalizeServerWorkspaces(parsed: unknown): ServerWorkspacesFile {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError(englishT('main:serve.workspaceListInvalid'))
  const raw = parsed as { seeded?: unknown; workspaces?: unknown }
  if (!Array.isArray(raw.workspaces)) throw new TypeError(englishT('main:serve.workspaceListInvalid'))
  const seen = new Set<string>()
  const workspaces: ServerWorkspaceEntry[] = []
  for (const entry of raw.workspaces) {
    if (!isEntry(entry) || seen.has(entry.folder)) continue
    seen.add(entry.folder)
    workspaces.push({ folder: entry.folder, name: entry.name, canvases: [...entry.canvases], lastOpened: entry.lastOpened })
  }
  return { seeded: raw.seeded === true, workspaces }
}

const byLastOpened = (a: ServerWorkspaceEntry, b: ServerWorkspaceEntry) => b.lastOpened - a.lastOpened

export function createServerWorkspaces(deps: ServerWorkspacesDeps): ServerWorkspaces {
  const quiet = { info: () => {}, warn: () => {} }
  const log = deps.log ?? quiet

  function put(entry: ServerWorkspaceEntry): void {
    const current = deps.store.get()
    const others = current.workspaces.filter(existing => existing.folder !== entry.folder)
    deps.store.set({ ...current, workspaces: [entry, ...others] })
  }

  return {
    async start() {
      const current = deps.store.get()
      const corrupt = deps.wasCorrupt?.() ?? false
      if (current.seeded && !corrupt) return
      if (corrupt) log.warn('[server workspaces] the list could not be read; starting again from the workspaces open now')
      const now = deps.now()
      const open = await deps.openFolders()
      const seed = new Map<string, ServerWorkspaceEntry>()
      for (const entry of current.workspaces) seed.set(entry.folder, entry)
      for (const workspace of open) {
        if (!path.isAbsolute(workspace.folder)) continue
        seed.set(workspace.folder, { folder: workspace.folder, name: workspace.name, canvases: [...workspace.canvases], lastOpened: now })
      }
      // The recent folders, in their order, just behind the open ones (never on top of them).
      const recent = corrupt ? [] : deps.recentFolders()
      let step = 0
      for (const folder of recent) {
        step += 1
        if (!path.isAbsolute(folder) || seed.has(folder)) continue
        const described = await deps.describe(folder).catch(() => null)
        seed.set(folder, { folder, name: described?.name || path.basename(folder) || folder, canvases: described?.canvases ?? [], lastOpened: now - step })
      }
      const latest = deps.store.get()
      // Opened while the seed read folders: those win.
      for (const entry of latest.workspaces) {
        const seeded = seed.get(entry.folder)
        if (!seeded || entry.lastOpened >= seeded.lastOpened) seed.set(entry.folder, entry)
      }
      deps.store.set({ seeded: true, workspaces: [...seed.values()].sort(byLastOpened) })
      log.info('[server workspaces] started the list with %d workspace(s)', seed.size)
    },
    opened(entry) {
      if (!path.isAbsolute(entry.folder)) return
      const previous = deps.store.get().workspaces.find(existing => existing.folder === entry.folder)
      put({
        folder: entry.folder,
        name: entry.name,
        canvases: entry.canvases ? [...entry.canvases] : previous?.canvases ?? [],
        lastOpened: Math.max(deps.now(), (previous?.lastOpened ?? 0) + 1),
      })
    },
    described(folder, description) {
      const current = deps.store.get()
      const entry = current.workspaces.find(existing => existing.folder === folder)
      if (!entry) return
      const name = description.name || entry.name
      if (name === entry.name && description.canvases.length === entry.canvases.length && description.canvases.every((canvas, index) => canvas === entry.canvases[index])) return
      deps.store.set({ ...current, workspaces: current.workspaces.map(existing => existing === entry ? { ...entry, name, canvases: [...description.canvases] } : existing) })
    },
    list() {
      return [...deps.store.get().workspaces].sort(byLastOpened).map(entry => ({ ...entry, canvases: [...entry.canvases] }))
    },
    remove(folder) {
      const current = deps.store.get()
      const remaining = current.workspaces.filter(entry => entry.folder !== folder)
      if (remaining.length === current.workspaces.length) return false
      deps.store.set({ ...current, workspaces: remaining })
      return true
    },
  }
}

/** A saved layout's name and canvases' names (`.cooperate/workspace.json`), or
 *  null when it isn't one. Canvases are the panels of type `canvas`, named by
 *  their title, in the file's order. */
export function describeWorkspaceFile(parsed: unknown): FolderDescription | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const file = parsed as { name?: unknown; panels?: unknown }
  if (typeof file.name !== 'string') return null
  const canvases: string[] = []
  if (file.panels && typeof file.panels === 'object' && !Array.isArray(file.panels)) {
    for (const ref of Object.values(file.panels as Record<string, unknown>)) {
      const panel = ref as { type?: unknown; title?: unknown } | null
      if (panel && panel.type === 'canvas' && typeof panel.title === 'string' && panel.title) canvases.push(panel.title)
    }
  }
  return { name: file.name, canvases }
}
