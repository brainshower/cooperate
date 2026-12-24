// The left sidebar's state in the renderer: width, hidden sections and each
// workspace's open sections and heights. Saved to sidebar.json through main.
import { create } from 'zustand'
import {
  clampNavWidth, DEFAULT_NAV_SIDEBAR, NAV_VISIBILITY_SECTIONS, normalizeNavSidebar, sectionsForRoot,
  conversationsOpenForRoot, DEFAULT_ARTIFACT_SORT, navRootExtras, type ArtifactSort, type ChatGrouping, type NavigatorSizes, type NavSection, type NavVisibilitySection, type NavSections, type NavSidebarState, type WindowKind,
  fileTreesForRoot,
} from '../../shared/navSidebar'
import { isEmptyFileTrees, type FileTreesState } from '../../shared/filePins'
import { countStoreUpdates } from '../lib/perf/workCounts'

interface NavStore {
  nav: NavSidebarState
  loaded: boolean
  /** Bumped to ask the sidebar to focus Search (⌘B). */
  searchFocusRequest: number
  load: () => Promise<void>
  setWidth: (width: number) => void
  setSectionOpen: (rootPath: string, section: NavSection, open: boolean) => void
  toggleSection: (rootPath: string, section: NavSection) => void
  setSectionHeights: (rootPath: string, heights: Partial<Record<NavSection, number>>) => void
  setHidden: (section: NavVisibilitySection, hidden: boolean) => void
  /** How this workspace's Artifacts section is ordered (Artifacts REQ-026). */
  setArtifactSort: (rootPath: string, sort: ArtifactSort) => void
  /** Conversations open or collapsed, per workspace. */
  setConversationsOpen: (rootPath: string, open: boolean) => void
  toggleConversations: (rootPath: string) => void
  /** The chat list mixed or grouped by kind, per workspace. */
  setChatGrouping: (rootPath: string, grouping: ChatGrouping) => void
  setWindowGrouping: (rootPath: string, grouping: ChatGrouping) => void
  setWindowKindOrder: (order: WindowKind[]) => void
  /** Divider sizes in one of the Navigator's wider layouts. */
  setNavigatorSizes: (fn: (sizes: NavigatorSizes) => NavigatorSizes) => void
  /** Show every section, the default width, and this workspace's default sections. */
  resetLayout: (rootPath: string) => void
  requestSearchFocus: () => void
  /** A workspace that gets a folder keeps the sections it had without one. */
  carrySections: (fromRoot: string, toRoot: string) => void
  /** Pinned folders and each Files tree's open folders, per workspace (Pinned Folders). */
  updateFileTrees: (rootPath: string, fn: (state: FileTreesState) => FileTreesState) => void
}

const SAVE_DELAY_MS = 250
let saveTimer: ReturnType<typeof setTimeout> | null = null
function save(nav: NavSidebarState): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void window.electronAPI?.navSidebarSet?.(nav)?.catch?.(() => { /* the next change saves again */ })
  }, SAVE_DELAY_MS)
}

/** Save now (tests, and before a window closes). */
export function flushNavSave(): void {
  if (!saveTimer) return
  clearTimeout(saveTimer)
  saveTimer = null
  void window.electronAPI?.navSidebarSet?.(useNavStore.getState().nav)
}

/** Another window saved: take its state, so this window's next save keeps what
 *  it changed. A change of this window's own still waiting to be saved wins;
 *  the window's width stays its own. */
export function takeSavedNav(saved: unknown): void {
  if (saveTimer) return
  const { nav } = useNavStore.getState()
  useNavStore.setState({ nav: { ...normalizeNavSidebar(saved), width: nav.width } })
}

/** Once per window: save before it closes (or the app quits), and follow other windows' saves. */
let watched: Window | null = null
export function watchNavSaves(): void {
  if (typeof window === 'undefined' || watched === window) return
  watched = window
  window.addEventListener?.('beforeunload', flushNavSave)
  window.electronAPI?.onNavSidebarChanged?.(takeSavedNav)
}

function patchRoot(nav: NavSidebarState, rootPath: string, fn: (sections: NavSections) => NavSections): NavSidebarState {
  return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: { ...fn(sectionsForRoot(nav, rootPath)), ...navRootExtras(nav.byRoot[rootPath]) } } }
}

export const useNavStore = create<NavStore>((set, get) => {
  const update = (fn: (nav: NavSidebarState) => NavSidebarState) => {
    const nav = fn(get().nav)
    set({ nav })
    save(nav)
  }
  return {
    nav: normalizeNavSidebar(undefined),
    loaded: false,
    searchFocusRequest: 0,

    async load() {
      watchNavSaves()
      try {
        const raw = await window.electronAPI.navSidebarGet()
        set({ nav: normalizeNavSidebar(raw), loaded: true })
      } catch {
        set({ loaded: true })
      }
    },

    setWidth(width) {
      update(nav => ({ ...nav, width: clampNavWidth(width) }))
    },

    setSectionOpen(rootPath, section, open) {
      update(nav => patchRoot(nav, rootPath, sections => ({ ...sections, [section]: { ...sections[section], open } })))
    },

    toggleSection(rootPath, section) {
      const open = sectionsForRoot(get().nav, rootPath)[section].open
      get().setSectionOpen(rootPath, section, !open)
    },

    setSectionHeights(rootPath, heights) {
      update(nav => patchRoot(nav, rootPath, sections => {
        const next = { ...sections }
        for (const [section, height] of Object.entries(heights) as [NavSection, number][]) {
          next[section] = { ...next[section], height: Math.round(height) }
        }
        return next
      }))
    },

    setHidden(section, hidden) {
      update(nav => hidden && !nav.hidden.includes(section) && nav.hidden.length >= NAV_VISIBILITY_SECTIONS.length - 1 ? nav : ({
        ...nav,
        hidden: hidden ? [...new Set([...nav.hidden, section])] : nav.hidden.filter(item => item !== section),
      }))
    },

    setArtifactSort(rootPath, sort) {
      update(nav => {
        const { artifactSort: _previous, ...sections } = nav.byRoot[rootPath] ?? {}
        const isDefault = sort.by === DEFAULT_ARTIFACT_SORT.by && sort.dir === DEFAULT_ARTIFACT_SORT.dir
        return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: isDefault ? sections : { ...sections, artifactSort: sort } } }
      })
    },

    setConversationsOpen(rootPath, open) {
      update(nav => {
        const { conversationsOpen: _previous, ...rest } = nav.byRoot[rootPath] ?? {}
        return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: open ? rest : { ...rest, conversationsOpen: false } } }
      })
    },

    toggleConversations(rootPath) {
      get().setConversationsOpen(rootPath, !conversationsOpenForRoot(get().nav, rootPath))
    },

    setChatGrouping(rootPath, grouping) {
      update(nav => {
        const { chatGrouping: _previous, ...rest } = nav.byRoot[rootPath] ?? {}
        return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: grouping === 'kind' ? { ...rest, chatGrouping: 'kind' } : rest } }
      })
    },

    setWindowGrouping(rootPath, grouping) {
      update(nav => {
        const { windowGrouping: _previous, ...rest } = nav.byRoot[rootPath] ?? {}
        return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: grouping === 'mixed' ? { ...rest, windowGrouping: 'mixed' } : rest } }
      })
    },

    setWindowKindOrder(order) {
      update(nav => ({ ...nav, windowKindOrder: order }))
    },

    setNavigatorSizes(fn) {
      update(nav => ({ ...nav, navigator: fn(nav.navigator) }))
    },

    resetLayout(rootPath) {
      update(nav => {
        const byRoot = { ...nav.byRoot }
        // A layout reset puts sections back; it never throws away pinned folders.
        const fileTrees = byRoot[rootPath]?.fileTrees
        delete byRoot[rootPath]
        if (fileTrees) byRoot[rootPath] = { fileTrees }
        return { ...nav, windowKindOrder: undefined, width: DEFAULT_NAV_SIDEBAR.width, hidden: [...DEFAULT_NAV_SIDEBAR.hidden], byRoot, navigator: DEFAULT_NAV_SIDEBAR.navigator }
      })
    },

    carrySections(fromRoot, toRoot) {
      const nav = get().nav
      if (!toRoot || nav.byRoot[toRoot] || !nav.byRoot[fromRoot]) return
      update(current => ({ ...current, byRoot: { ...current.byRoot, [toRoot]: current.byRoot[fromRoot] } }))
    },

    requestSearchFocus() {
      set(state => ({ searchFocusRequest: state.searchFocusRequest + 1 }))
    },

    updateFileTrees(rootPath, fn) {
      if (!rootPath) return
      const current = fileTreesForRoot(get().nav, rootPath)
      const next = fn(current)
      if (next === current) return
      update(nav => {
        const { fileTrees: _previous, ...rest } = nav.byRoot[rootPath] ?? {}
        return { ...nav, byRoot: { ...nav.byRoot, [rootPath]: isEmptyFileTrees(next) ? rest : { ...rest, fileTrees: next } } }
      })
    },
  }
})

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('nav', useNavStore)
