// =============================================================================
// extensionsStore — a thin renderer-side mirror of the main process's extension
// registry. The settings UI manages extensions through its own local fetches;
// this store exists so chrome that lives outside settings (the toolbar's
// extension buttons, the create menus, the palette) can react to the installed
// set without each mount opening its own IPC subscription.
//
// One module-level subscription (started lazily via ensureExtensionsStarted)
// keeps the list fresh on every EXTENSIONS_CHANGED broadcast.
//
// A workspace joined to a server app that serves its extensions (Always-On
// Server REQ-030, Build Spec C-19) has an overlay here: the server's list
// (`served`), read on first use and again whenever main says it may have
// changed (a join, a rejoin, a drop, a change on the server). Its names, icons,
// menus and frame states come from that list only, never from `installed`,
// which stays this computer's (Settings reads and edits it).
// =============================================================================

import { useEffect } from 'react'
import { create } from 'zustand'
import type { ExtensionListEntry } from '../../shared/extensions'
import type { ExtensionEdit, ExtensionEditResult, ExtensionView, ServedExtensions, ServedExtensionView, StoredApproval } from '../../shared/extensionData'
import { useAppStore } from './appStore'
import { isJoinedRecord } from '../lib/workspace/joinedRecord'
import { countStoreUpdates } from '../lib/perf/workCounts'

interface ExtensionsState {
  entries: ExtensionListEntry[]
  /** Every extension the app keeps: installed (ready or still being checked) and removed. */
  installed: ExtensionView[]
  /** Install and replace requests, pending and answered. */
  approvals: StoredApproval[]
  /** False until the installed list has loaded once. */
  installedLoaded: boolean
  refresh: () => Promise<void>
  /** Save the user's own name, icon and "when to use it" for an extension (Settings → Edit → Save).
   *  The saved view is in `installed` when this resolves; a refusal leaves the list as it was. */
  saveEdit: (extensionId: string, edit: ExtensionEdit) => Promise<ExtensionEditResult>
  /** A joined workspace's extensions, by workspace id, as its server lists them (REQ-030). Absent:
   *  not read yet. */
  served: Record<string, ServedExtensions>
  /** Goes up each time a joined workspace's join is dropped or made again: its panels open again. */
  servedEpochs: Record<string, number>
  /** The last list each joined workspace's server answered, kept through a drop (`reset`) and while
   *  the server can't be reached, for names and icons only (DGAP-027). Replaced by the next list. */
  lastServed: Record<string, ServedExtensionView[]>
  /** Read a workspace's extensions from main again. */
  refreshServed: (workspaceId: string) => Promise<void>
}

/** The newest read of each workspace's list: an older answer never replaces a newer one. */
const servedTurns = new Map<string, number>()

/** A list that couldn't be read is asked for again by itself: a busy link can fail one read while
 *  the server stays connected, and nothing else would ask (Remote Window Loading). */
const READ_AGAIN_MS = 2_000
const READ_AGAIN_LIMIT_MS = 30_000
const readAgain = new Map<string, { timer: ReturnType<typeof setTimeout>; wait: number }>()

export const useExtensionsStore = create<ExtensionsState>((set) => ({
  entries: [],
  installed: [],
  approvals: [],
  installedLoaded: false,
  refresh: async () => {
    try {
      const [entries, installed, approvals] = await Promise.all([
        window.electronAPI.extensionList(),
        window.electronAPI.extensionInstalled?.() ?? Promise.resolve([]),
        window.electronAPI.extensionApprovals?.() ?? Promise.resolve([]),
      ])
      set({ entries, installed, approvals, installedLoaded: true })
    } catch {
      /* ignore — the list just stays as-is */
    }
  },
  saveEdit: async (extensionId, edit) => {
    const result = await window.electronAPI.extensionEdit(extensionId, edit)
    if (result.ok) set((state) => ({ installed: state.installed.map((entry) => (entry.id === extensionId ? result.extension : entry)) }))
    return result
  },
  served: {},
  servedEpochs: {},
  lastServed: {},
  refreshServed: async (workspaceId) => {
    const turn = (servedTurns.get(workspaceId) ?? 0) + 1
    servedTurns.set(workspaceId, turn)
    clearTimeout(readAgain.get(workspaceId)?.timer)
    let answer: ServedExtensions
    try {
      answer = await window.electronAPI.extensionServedViews?.(workspaceId) ?? { kind: 'local' }
    } catch {
      // Not answered: as a server that can't be reached, never this computer's list in its place.
      answer = { kind: 'unreachable' }
    }
    if (servedTurns.get(workspaceId) !== turn) return
    set((state) => {
      // Kept for identity while the server is away; an older server's answer has no list to keep.
      const { [workspaceId]: _previous, ...others } = state.lastServed
      const lastServed = answer.kind === 'served' ? { ...others, [workspaceId]: answer.views }
        : answer.kind === 'local' ? others : state.lastServed
      return { served: { ...state.served, [workspaceId]: answer }, lastServed }
    })
    if (answer.kind !== 'unreachable') { readAgain.delete(workspaceId); return }
    const wait = Math.min((readAgain.get(workspaceId)?.wait ?? READ_AGAIN_MS / 2) * 2, READ_AGAIN_LIMIT_MS)
    const timer = setTimeout(() => {
      if (isJoinedRecord(useAppStore.getState().workspaces.find(candidate => candidate.id === workspaceId))) void useExtensionsStore.getState().refreshServed(workspaceId)
      else readAgain.delete(workspaceId)
    }, wait)
    readAgain.set(workspaceId, { timer, wait })
  },
}))

/** A server's view as the frame and menus read an extension. What the server keeps to itself (who
 *  built it, its access) is empty here. */
export function servedAsView(view: ServedExtensionView): ExtensionView {
  return {
    id: view.id, name: view.name, icon: view.icon, version: view.version, state: view.state, origin: view.origin ?? 'legacy',
    removed: view.removed, whenToUse: view.whenToUse, howTo: view.howTo ?? null, serverBacked: view.serverBacked, access: [], buildChat: null,
    buildWorkspace: null, declared: { name: view.name, icon: view.icon, whenToUse: view.whenToUse },
    itemKinds: view.itemKinds ?? [], recordKinds: view.recordKinds ?? [],
    ...(view.updatePendingVersion !== undefined ? { updatePendingVersion: view.updatePendingVersion } : {}),
    ...(view.updateError ? { updateError: view.updateError } : {}),
  }
}

/** Where a workspace's extensions come from now:
 *  - `local`: this computer's list (a local workspace, a back end of its own, an older server);
 *  - `waiting`: a joined workspace whose list isn't here yet, or whose server can't be reached;
 *    nothing is shown in its place (Build Spec C-19 rows 1, 8). `kept` is the server's last list,
 *    if one was read, for the names and icons of panels already open (DGAP-027), never for menus
 *    or the frame's state;
 *  - `served`: the server's list. */
export type WorkspaceExtensions =
  | { kind: 'local'; list: ExtensionView[] }
  | { kind: 'waiting'; list: ExtensionView[]; kept?: ExtensionView[] }
  | { kind: 'served'; list: ExtensionView[]; served: ServedExtensionView[] }

type ServedState = Pick<ExtensionsState, 'installed' | 'served'> & Partial<Pick<ExtensionsState, 'lastServed'>>

const servedLists = new WeakMap<ServedExtensionView[], { served: ServedExtensionView[]; list: ExtensionView[] }>()
const NONE: ExtensionView[] = []

/** One list per answer, so a selector reading it stays the same between renders. */
function servedList(views: ServedExtensionView[]): { served: ServedExtensionView[]; list: ExtensionView[] } {
  let made = servedLists.get(views)
  if (!made) { made = { served: views, list: views.map(servedAsView) }; servedLists.set(views, made) }
  return made
}

/** The extensions `workspaceId` offers and names (the workspace in front without one). */
export function extensionsFor(state: ServedState, workspaceId?: string | null): WorkspaceExtensions {
  const id = workspaceId ?? useAppStore.getState().selectedWorkspaceId
  const workspace = id ? useAppStore.getState().workspaces.find(candidate => candidate.id === id) : undefined
  if (!id || !isJoinedRecord(workspace)) return { kind: 'local', list: state.installed }
  const answer = state.served[id]
  if (!answer || answer.kind === 'unreachable') {
    const kept = state.lastServed?.[id]
    return kept ? { kind: 'waiting', list: NONE, kept: servedList(kept).list } : { kind: 'waiting', list: NONE }
  }
  if (answer.kind === 'local') return { kind: 'local', list: state.installed }
  const made = servedList(answer.views)
  return { kind: 'served', list: made.list, served: made.served }
}

/** Ask main for a joined workspace's list once, the first time something reads it. */
export function readServedOnce(workspaceId: string | null | undefined): void {
  const id = workspaceId ?? useAppStore.getState().selectedWorkspaceId
  if (!id || servedTurns.has(id) || !window.electronAPI?.extensionServedViews) return
  if (!isJoinedRecord(useAppStore.getState().workspaces.find(candidate => candidate.id === id))) return
  void useExtensionsStore.getState().refreshServed(id)
}

/** `extensionsFor` as a hook: follows the list and the workspace in front. */
export function useWorkspaceExtensions(workspaceId?: string | null): WorkspaceExtensions {
  const front = useAppStore(state => state.selectedWorkspaceId)
  const id = workspaceId ?? front
  const joined = useAppStore(state => isJoinedRecord(state.workspaces.find(candidate => candidate.id === id)))
  const installed = useExtensionsStore(state => state.installed)
  const answer = useExtensionsStore(state => (id ? state.served[id] : undefined))
  const kept = useExtensionsStore(state => (id ? state.lastServed[id] : undefined))
  useEffect(() => { if (joined) readServedOnce(id) }, [id, joined])
  return extensionsFor({ installed, served: id && answer ? { [id]: answer } : {}, lastServed: id && kept ? { [id]: kept } : {} }, id)
}

/** One extension the app keeps, by id (also a removed one). With `workspaceId`, as that workspace
 *  names it: a joined workspace's is its server's (REQ-030), none while that list isn't here. */
export function useExtensionView(extensionId: string | null | undefined, workspaceId?: string | null): ExtensionView | undefined {
  const own = useExtensionsStore((s) => s.installed.find((e) => e.id === extensionId))
  const where = useWorkspaceExtensions(workspaceId)
  if (workspaceId === undefined) return own
  return where.list.find((e) => e.id === extensionId)
}

/** The installed list as Settings and the menus see it: ready, not removed. */
export function readyExtensions(installed: ExtensionView[]): ExtensionView[] {
  return installed.filter((e) => !e.removed && e.state === 'ready')
}

let started = false

/** Load the extension list once and keep it in sync with main. Safe to call
 *  from every component that reads the store; only the first call wires up. */
export function ensureExtensionsStarted(): void {
  if (started) return
  started = true
  void useExtensionsStore.getState().refresh()
  window.electronAPI?.onExtensionsChanged?.(() => void useExtensionsStore.getState().refresh())
  // A joined server's list may have changed: each joined workspace read before (or the one named)
  // reads it again.
  // A join dropped or made again (`reset`): the list is forgotten first, so the workspace's panels
  // wait and then open again with the server's new routes. `lastServed` stays: their tabs and rows
  // keep the server's names and icons meanwhile (DGAP-027).
  window.electronAPI?.onExtensionServedViewsChanged?.(({ workspaceId, reset }) => {
    const ids = workspaceId ? [workspaceId] : [...servedTurns.keys()]
    for (const id of ids) {
      if (!isJoinedRecord(useAppStore.getState().workspaces.find(candidate => candidate.id === id))) continue
      if (reset) useExtensionsStore.setState(state => {
        const { [id]: _forgotten, ...rest } = state.served
        return { served: rest, servedEpochs: { ...state.servedEpochs, [id]: (state.servedEpochs[id] ?? 0) + 1 } }
      })
      void useExtensionsStore.getState().refreshServed(id)
    }
  })
}

/** Tests: forget the served lists read. */
export function resetServedExtensionsForTests(): void {
  servedTurns.clear()
  for (const { timer } of readAgain.values()) clearTimeout(timer)
  readAgain.clear()
  started = false
  useExtensionsStore.setState({ served: {}, servedEpochs: {}, lastServed: {} })
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('extensions', useExtensionsStore)
