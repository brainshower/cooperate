// Pinned folders in the Files section, and the open folders of each tree there
// (Pinned Folders REQ-002, REQ-006, REQ-010, REQ-020). Saved per workspace with
// the rest of the sidebar's state. Every path is relative to the workspace
// folder, '/'-separated, so the state follows the workspace if its folder moves.

export interface FilePin {
  /** The pinned folder, relative to the workspace folder. */
  path: string
  /** Listed on screen (true), or kept in the pin list only (false). */
  shown: boolean
  /** The pin's tree is open. */
  open: boolean
  /** Folders open inside this pin's tree. */
  expanded: string[]
}

export interface FileTreesState {
  /** In pin order. */
  pins: FilePin[]
  /** The whole-workspace tree: open unless saved closed. */
  workspace: { open: boolean; expanded: string[] }
}

export const EMPTY_FILE_TREES: FileTreesState = { pins: [], workspace: { open: true, expanded: [] } }

/** Which tree a row belongs to: the workspace tree, or a pin (by its relative path). */
export type FileTreeId = { kind: 'workspace' } | { kind: 'pin'; path: string }

/** A saved relative path we accept: no absolute paths, no '..', no empty segments. */
export function normalizeRelativePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const path = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null
  const parts = path.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null
  return path
}

function normalizeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map(normalizeRelativePath).filter((path): path is string => path !== null))]
}

/** Tolerates a missing, partial or hand-edited value: anything unusable drops out. */
export function normalizeFileTrees(raw: unknown): FileTreesState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_FILE_TREES
  const o = raw as Record<string, unknown>
  const pins: FilePin[] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(o.pins) ? o.pins : []) {
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    const path = normalizeRelativePath(p.path)
    if (!path || seen.has(path)) continue
    seen.add(path)
    pins.push({ path, shown: p.shown !== false, open: p.open !== false, expanded: normalizeList(p.expanded) })
  }
  const ws = o.workspace && typeof o.workspace === 'object' ? o.workspace as Record<string, unknown> : {}
  return { pins, workspace: { open: ws.open !== false, expanded: normalizeList(ws.expanded) } }
}

/** Nothing worth saving: no pins, the workspace tree open with nothing inside it open. */
export function isEmptyFileTrees(state: FileTreesState): boolean {
  return state.pins.length === 0 && state.workspace.open && state.workspace.expanded.length === 0
}

/** Pin a folder: it goes to the end, shown and open. The first pin closes the
 *  workspace tree. Pinning a pinned folder changes nothing. */
export function pinFolder(state: FileTreesState, path: string): FileTreesState {
  if (state.pins.some((pin) => pin.path === path)) return state
  const pin: FilePin = { path, shown: true, open: true, expanded: [] }
  return {
    pins: [...state.pins, pin],
    workspace: state.pins.length === 0 ? { ...state.workspace, open: false } : state.workspace,
  }
}

export function unpinFolder(state: FileTreesState, path: string): FileTreesState {
  return state.pins.some((pin) => pin.path === path) ? { ...state, pins: state.pins.filter((pin) => pin.path !== path) } : state
}

function patchPin(state: FileTreesState, path: string, patch: Partial<FilePin>): FileTreesState {
  let changed = false
  const pins = state.pins.map((pin) => {
    if (pin.path !== path) return pin
    const next = { ...pin, ...patch }
    if (next.shown === pin.shown && next.open === pin.open && next.expanded === pin.expanded) return pin
    changed = true
    return next
  })
  return changed ? { ...state, pins } : state
}

export function setPinShown(state: FileTreesState, path: string, shown: boolean): FileTreesState {
  return patchPin(state, path, { shown })
}

export function setPinOpen(state: FileTreesState, path: string, open: boolean): FileTreesState {
  return patchPin(state, path, { open })
}

export function setWorkspaceTreeOpen(state: FileTreesState, open: boolean): FileTreesState {
  return state.workspace.open === open ? state : { ...state, workspace: { ...state.workspace, open } }
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i])

/** The folders open inside one tree. */
export function setTreeExpanded(state: FileTreesState, tree: FileTreeId, expanded: string[]): FileTreesState {
  const list = normalizeList(expanded).sort()
  if (tree.kind === 'workspace') {
    return sameList(state.workspace.expanded, list) ? state : { ...state, workspace: { ...state.workspace, expanded: list } }
  }
  const pin = state.pins.find((item) => item.path === tree.path)
  return !pin || sameList(pin.expanded, list) ? state : patchPin(state, tree.path, { expanded: list })
}

/** The pins on screen, in order. */
export function shownPins(state: FileTreesState): FilePin[] {
  return state.pins.filter((pin) => pin.shown)
}

// --- Paths -------------------------------------------------------------------

const trimRoot = (rootPath: string) => rootPath.replace(/[\\/]+$/, '')

/** A path inside the workspace folder, relative to it; null for the folder itself or anything outside it. */
export function relativeToRoot(rootPath: string, absolutePath: string): string | null {
  const root = trimRoot(rootPath)
  if (!absolutePath.startsWith(root + '/')) return null
  return normalizeRelativePath(absolutePath.slice(root.length + 1))
}

export function absoluteInRoot(rootPath: string, relativePath: string): string {
  return `${trimRoot(rootPath)}/${relativePath}`
}

/** A pin's name: its folder's name. */
export function pinName(relativePath: string): string {
  return relativePath.slice(relativePath.lastIndexOf('/') + 1)
}

/** Where a pin lives, for telling apart two pins with the same name: its parent folder, relative. */
export function pinParent(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/')
  return slash < 0 ? '' : relativePath.slice(0, slash)
}
