// The left sidebar's saved state (Navigation Consolidation). Sections can be
// collapsed and hidden; the other sections can also be resized. Section
// state is kept per workspace, keyed by root path, because workspace ids do
// not survive a restart. Artifacts (stage 2) is the one section with a sort.
import { EMPTY_FILE_TREES, isEmptyFileTrees, normalizeFileTrees, type FileTreesState } from './filePins'

export const NAV_SECTIONS = ['files', 'changes', 'windows', 'artifacts'] as const
export type NavSection = typeof NAV_SECTIONS[number]
export const NAV_VISIBILITY_SECTIONS = ['conversations', ...NAV_SECTIONS] as const
export type NavVisibilitySection = typeof NAV_VISIBILITY_SECTIONS[number]

export interface NavSectionState {
  open: boolean
  /** Height in px while open; absent means the default. */
  height?: number
}

export type NavSections = Record<NavSection, NavSectionState>

/** How the Artifacts section orders its rows (Artifacts REQ-026). */
export const ARTIFACT_SORT_KEYS = ['updated', 'created', 'name'] as const
export interface ArtifactSort { by: typeof ARTIFACT_SORT_KEYS[number]; dir: 'desc' | 'asc' }
export const DEFAULT_ARTIFACT_SORT: ArtifactSort = { by: 'updated', dir: 'desc' }
/** How the chat list is drawn: one list in time order, or grouped by kind
 *  (Voice, then Chats). */
export type ChatGrouping = 'mixed' | 'kind'

export const WINDOW_KINDS = ['documents', 'artifacts', 'terminal', 'browser', 'outline', 'canvas', 'cateAgent', 'search', 'contextReadout', 'extension', 'kanban', 'map'] as const
export type WindowKind = typeof WINDOW_KINDS[number]
/** One workspace's saved sections, plus what differs from the defaults: its
 *  Artifacts sort, Conversations collapsed, grouped chats, and mixed windows. */
export type NavRootState = Partial<NavSections> & {
  artifactSort?: ArtifactSort; conversationsOpen?: false; chatGrouping?: 'kind'; windowGrouping?: 'mixed'
  /** Pinned folders and the open folders of each tree in Files (Pinned Folders). */
  fileTrees?: FileTreesState
}
/** The parts of a workspace's state that are not sections. */
export function navRootExtras(root: NavRootState | undefined): Pick<NavRootState, 'artifactSort' | 'conversationsOpen' | 'chatGrouping' | 'windowGrouping' | 'fileTrees'> {
  return {
    ...(root?.fileTrees ? { fileTrees: root.fileTrees } : {}),
    ...(root?.artifactSort ? { artifactSort: root.artifactSort } : {}),
    ...(root?.conversationsOpen === false ? { conversationsOpen: false as const } : {}),
    ...(root?.chatGrouping === 'kind' ? { chatGrouping: 'kind' as const } : {}),
    ...(root?.windowGrouping === 'mixed' ? { windowGrouping: 'mixed' as const } : {}),
  }
}
/** Conversations is open unless saved closed. */
export function conversationsOpenForRoot(state: NavSidebarState, rootPath: string): boolean {
  return state.byRoot[rootPath]?.conversationsOpen !== false
}
export function chatGroupingForRoot(state: NavSidebarState, rootPath: string): ChatGrouping {
  return state.byRoot[rootPath]?.chatGrouping === 'kind' ? 'kind' : 'mixed'
}

export function windowGroupingForRoot(state: NavSidebarState, rootPath: string): ChatGrouping {
  return state.byRoot[rootPath]?.windowGrouping ?? 'kind'
}

/** A saved sort, or the default when it is missing or not one we know. */
export function normalizeArtifactSort(raw: unknown): ArtifactSort {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return ARTIFACT_SORT_KEYS.includes(o.by as ArtifactSort['by']) && (o.dir === 'asc' || o.dir === 'desc')
    ? { by: o.by as ArtifactSort['by'], dir: o.dir } : DEFAULT_ARTIFACT_SORT
}

export interface NavSidebarState {
  /** Shared order of Windows headings; missing kinds use their default order. */
  windowKindOrder?: WindowKind[]
  /** Docked width in px. */
  width: number
  /** Sections taken out of the sidebar (Sections menu, or Hide on a header). */
  hidden: NavVisibilitySection[]
  /** Open/collapsed and height per section, per workspace root path. */
  byRoot: Record<string, NavRootState>
  /** Divider sizes in the Navigator's wider layouts, as relative weights (px
   *  when last measured). One column uses the per-workspace heights above. */
  navigator: NavigatorSizes
}

/** A region in the Navigator's wider layouts: the chat list or a section. */
export type NavRegion = 'chats' | NavSection
export interface NavigatorSizes {
  /** Two columns: chats beside the stacked sections, and the stack's heights. */
  two: { columns?: [number, number]; stack: Partial<Record<NavSection, number>> }
  /** Side by side: each column's width. */
  side: Partial<Record<NavRegion, number>>
}
export const DEFAULT_NAVIGATOR_SIZES: NavigatorSizes = { two: { stack: {} }, side: {} }

export const NAV_WIDTH = { min: 220, max: 520, default: 280 } as const
export const NAV_SECTION_HEIGHT = { min: 72, default: 220 } as const
/** The chat list always keeps at least this much room. */
export const NAV_CHATS_MIN_HEIGHT = 120

export const DEFAULT_NAV_SECTIONS: NavSections = {
  files: { open: false },
  changes: { open: false },
  windows: { open: false },
  artifacts: { open: false },
}

/** Hidden until asked for: Files lists every artifact (in Unfiled or in its folder), so the
 *  Artifacts section is a second way in, turned on from the Sections menu. */
export const DEFAULT_HIDDEN_NAV_SECTIONS: readonly NavSection[] = ['artifacts']

export const DEFAULT_NAV_SIDEBAR: NavSidebarState = { width: NAV_WIDTH.default, hidden: [...DEFAULT_HIDDEN_NAV_SECTIONS], byRoot: {}, navigator: DEFAULT_NAVIGATOR_SIZES }

const isSection = (value: unknown): value is NavSection => NAV_SECTIONS.includes(value as NavSection)
const isVisibilitySection = (value: unknown): value is NavVisibilitySection => NAV_VISIBILITY_SECTIONS.includes(value as NavVisibilitySection)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function clampNavWidth(width: number): number {
  return Math.round(Math.min(NAV_WIDTH.max, Math.max(NAV_WIDTH.min, width)))
}

function normalizeSections(raw: unknown): NavRootState {
  const out: NavRootState = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const sort = (raw as Record<string, unknown>).artifactSort
  // Only a sort that differs from the default is kept, so an unknown value drops out.
  if (sort !== undefined) {
    const known = normalizeArtifactSort(sort)
    if (known.by !== DEFAULT_ARTIFACT_SORT.by || known.dir !== DEFAULT_ARTIFACT_SORT.dir) out.artifactSort = known
  }
  // Only what differs from the default is kept.
  if ((raw as Record<string, unknown>).conversationsOpen === false) out.conversationsOpen = false
  if ((raw as Record<string, unknown>).chatGrouping === 'kind') out.chatGrouping = 'kind'
  if ((raw as Record<string, unknown>).windowGrouping === 'mixed') out.windowGrouping = 'mixed'
  const fileTrees = normalizeFileTrees((raw as Record<string, unknown>).fileTrees)
  if (!isEmptyFileTrees(fileTrees)) out.fileTrees = fileTrees
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSection(key) || !value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    out[key] = {
      open: v.open === true,
      ...(finite(v.height) && v.height >= NAV_SECTION_HEIGHT.min ? { height: Math.round(v.height) } : {}),
    }
  }
  return out
}

function weights<K extends string>(raw: unknown, keys: readonly K[]): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const key of keys) {
    const value = (raw as Record<string, unknown>)[key]
    if (finite(value) && value > 0) out[key] = Math.round(value)
  }
  return out
}

function normalizeNavigatorSizes(raw: unknown): NavigatorSizes {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const two = o.two && typeof o.two === 'object' ? o.two as Record<string, unknown> : {}
  const columns = Array.isArray(two.columns) && two.columns.length === 2 && two.columns.every(v => finite(v) && v > 0)
    ? [Math.round(two.columns[0] as number), Math.round(two.columns[1] as number)] as [number, number]
    : undefined
  return {
    two: { ...(columns ? { columns } : {}), stack: weights(two.stack, NAV_SECTIONS) },
    side: weights(o.side, ['chats', ...NAV_SECTIONS] as const),
  }
}

/** Tolerates a missing, partial or hand-edited value: anything unusable falls
 *  back to the default. */
export function normalizeNavSidebar(raw: unknown): NavSidebarState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_NAV_SIDEBAR, hidden: [...DEFAULT_HIDDEN_NAV_SECTIONS], byRoot: {}, navigator: normalizeNavigatorSizes(undefined) }
  const o = raw as Record<string, unknown>
  const hidden = Array.isArray(o.hidden) ? [...new Set(o.hidden.filter(isVisibilitySection))] : [...DEFAULT_HIDDEN_NAV_SECTIONS]
  if (hidden.length === NAV_VISIBILITY_SECTIONS.length) hidden.splice(hidden.indexOf('conversations'), 1)
  const byRoot: NavSidebarState['byRoot'] = {}
  if (o.byRoot && typeof o.byRoot === 'object' && !Array.isArray(o.byRoot)) {
    for (const [root, sections] of Object.entries(o.byRoot as Record<string, unknown>)) {
      if (root) byRoot[root] = normalizeSections(sections)
    }
  }
  const windowKindOrder = Array.isArray(o.windowKindOrder)
    ? [...new Set(o.windowKindOrder.filter((kind): kind is WindowKind => WINDOW_KINDS.includes(kind as WindowKind)))]
    : []
  return { ...(windowKindOrder.length ? { windowKindOrder } : {}), width: finite(o.width) ? clampNavWidth(o.width) : NAV_WIDTH.default, hidden, byRoot, navigator: normalizeNavigatorSizes(o.navigator) }
}

/** One workspace's sections: saved state over the defaults. Files starts open
 *  for a workspace with nothing saved when "Show files on launch" is on. */
export function sectionsForRoot(state: NavSidebarState, rootPath: string, filesOpenByDefault = false): NavSections {
  const saved = state.byRoot[rootPath]
  // "Nothing saved" is about the sections: an entry that only holds the
  // Artifacts sort, Conversations collapsed or the chat grouping does not count.
  const untouched = !saved || !NAV_SECTIONS.some(section => saved[section])
  const base: NavSections = { ...DEFAULT_NAV_SECTIONS, files: { open: filesOpenByDefault && untouched } }
  return { files: { ...base.files, ...saved?.files }, changes: { ...base.changes, ...saved?.changes }, windows: { ...base.windows, ...saved?.windows },
    artifacts: { ...base.artifacts, ...saved?.artifacts } }
}

/** One workspace's Artifacts sort: Date updated, newest first, until the user picks another. */
export function artifactSortForRoot(state: NavSidebarState, rootPath: string): ArtifactSort {
  return state.byRoot[rootPath]?.artifactSort ?? DEFAULT_ARTIFACT_SORT
}

/** One workspace's pinned folders and Files trees (Pinned Folders). */
export function fileTreesForRoot(state: NavSidebarState, rootPath: string): FileTreesState {
  return state.byRoot[rootPath]?.fileTrees ?? EMPTY_FILE_TREES
}
