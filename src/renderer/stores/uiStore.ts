// =============================================================================
// UI Store — Zustand state for transient UI overlays and visibility toggles.
// =============================================================================

import { useAppStore } from './appStore'
import type { SettingsTarget } from '../settings/settingsSections'
import { useMemo } from 'react'
import { create } from 'zustand'
import type { SidebarView, SidebarLayout, Point, ShortcutAction } from '../../shared/types'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { useSettingsStore } from './settingsStore'
import { useNavigatorStore } from '../nav/navigatorStore'
import { useNavStore } from '../nav/navStore'
import type { PanelPlacement } from './appStore'
import type { ItemPlace } from '../extensions/openExtensionItem'
import { countStoreUpdates } from '../lib/perf/workCounts'

// -----------------------------------------------------------------------------
// Store interface
// -----------------------------------------------------------------------------

// SidebarView / SidebarLayout now live in shared/types (they're persisted in
// settings.json); re-exported here so existing `from '../stores/uiStore'`
// imports keep working.
export type { SidebarView, SidebarLayout }
export type SidebarSide = 'left' | 'right'

/** Active canvas interaction tool (Figma-style). */
export type CanvasTool = 'select' | 'hand'

/** One immutable overlay invocation. `width` and `height` are deliberately captured when
 *  the surface opens so a window resize cannot make the open card jump. */
export interface WorkspaceSearchInvocation {
  id: number
  query: string
  results?: WorkspaceSearchResult
  /** Search `query` as soon as the overlay opens. */
  run?: boolean
  width: number
  height: number
  /** Focus owner captured before the first invocation in a replacement chain. */
  restoreFocus?: HTMLElement | null
}

/** The rails are fixed (Navigation Consolidation): the left rail is gone, its
 *  views replaced by the left sidebar's sections, and the right rail holds only
 *  Voice. Any saved arrangement, custom or hand-edited, loads as this one. */
export function normalizeSidebarLayout(_raw?: Partial<SidebarLayout> | null): SidebarLayout {
  return { left: [], right: ['cateAgent'] }
}

// The sidebar layout lives SOLELY in settingsStore (persisted in settings.json).
// uiStore holds only the transient sidebar state (active views, drag). Read the
// layout via `getSidebarLayout()` (or the `useSidebarLayout` selector in
// components) so there is a single source of truth and no hand-sync.
export function getSidebarLayout(): SidebarLayout {
  return normalizeSidebarLayout(useSettingsStore.getState().sidebarLayout)
}

interface UIStoreState {
  shortcutMoves: Partial<Record<ShortcutAction,string>>
  shortcutRecording: boolean
  showCommandPalette: boolean
  showShortcutHelp: boolean
  toolCreation: { tool: 'map' | 'board'; workspaceId: string; placement?: PanelPlacement } | null
  toolCreationError: string | null
  boardManagement: { workspaceId: string; placement?: PanelPlacement; position?: Point } | null
  /** An extension's New <kind>… or Open… dialog, with where its menu was used. */
  extensionItemDialog:
    | { type: 'new'; workspaceId: string; extensionId: string; kind: string; place: ItemPlace }
    | { type: 'open'; workspaceId: string; extensionId: string; place: ItemPlace }
    | null
  showLayoutsDialog: boolean
  showSkillsDialog: boolean
  /** Bumped whenever a saved layout is created/deleted, so open surfaces
   *  (dialog, empty-canvas overlay) can re-list. */
  layoutsVersion: number
  /** Whether the minimap is currently expanded. */
  minimapOpen: boolean
  showSettings: boolean
  /** Optional initial settings tab to open when showSettings flips to true. */
  settingsTarget: SettingsTarget | null
  /** Active marquee selection rectangle in canvas-space coordinates, or null when idle. */
  marquee: { startX: number; startY: number; currentX: number; currentY: number } | null
  /** Active canvas tool. Sticky: toggled via the toolbar or the Space key. */
  activeTool: CanvasTool
  spacePanHeld: boolean
  /** Active view on the left sidebar, null = collapsed */
  activeLeftSidebarView: SidebarView | null
  /** Active view on the right sidebar, null = collapsed */
  activeRightSidebarView: SidebarView | null
  /** When true the left sidebar (activity rail + content) is fully hidden
   *  (width 0), reopened via the floating top-left toggle. Mirror of
   *  rightSidebarHidden; distinct from activeLeftSidebarView === null, which
   *  only collapses the content and keeps the rail visible. */
  leftSidebarHidden: boolean
  /** When true the right sidebar (activity rail + content) is fully hidden
   *  (width 0), reopened via the floating top-right toggle. Distinct from
   *  activeRightSidebarView === null, which only collapses the content and
   *  keeps the rail visible. */
  rightSidebarHidden: boolean
  /** Worktree being hovered (chip or sidebar row) — transiently highlights all
   *  its member nodes + sludge. Null when nothing is hovered. */
  hoveredWorktreeId: string | null
  /** Worktree the focus lens is locked onto — dims non-members, rings members,
   *  and (on entry) frames the camera. Null when the lens is off. */
  focusedWorktreeId: string | null
  /** Current summoned workspace-search overlay, or null when dismissed. */
  workspaceSearchInvocation: WorkspaceSearchInvocation | null
  /** A file the explorer should expand to, select and scroll into view; it clears this once done. */
  fileTreeReveal: { path: string } | null
}

interface UIStoreActions {
  setShowCommandPalette: (show: boolean) => void
  setShowShortcutHelp: (show: boolean) => void
  setToolCreation: (creation: UIStoreState['toolCreation']) => void
  setToolCreationError: (error: string | null) => void
  setBoardManagement: (invocation: UIStoreState['boardManagement']) => void
  setExtensionItemDialog: (dialog: UIStoreState['extensionItemDialog']) => void
  setShowLayoutsDialog: (show: boolean) => void
  setShowSkillsDialog: (show: boolean) => void
  bumpLayoutsVersion: () => void
  setMinimapOpen: (open: boolean) => void
  toggleMinimapOpen: () => void
  openSettings: (target?: SettingsTarget) => void
  closeSettings: () => void
  toggleSidebar: () => void
  setMarquee: (marquee: { startX: number; startY: number; currentX: number; currentY: number } | null) => void
  setActiveTool: (tool: CanvasTool) => void
  /** Show the file explorer and have it reveal `path` (null clears a served request). */
  revealInFileTree: (path: string | null) => void
  setActiveLeftSidebarView: (view: SidebarView | null) => void
  setActiveRightSidebarView: (view: SidebarView | null) => void
  /** Show/hide the entire left sidebar (rail + content). */
  setLeftSidebarHidden: (hidden: boolean) => void
  /** Flip the left sidebar between fully hidden and shown. */
  toggleLeftSidebar: () => void
  /** Show/hide the entire right sidebar (rail + content). */
  setRightSidebarHidden: (hidden: boolean) => void
  /** Flip the right sidebar between fully hidden and shown. */
  toggleRightSidebar: () => void
  /** Highlight (hover) a worktree's member nodes; pass null to clear. */
  setHoveredWorktree: (id: string | null) => void
  /** Lock the focus lens onto a worktree (caller frames the camera separately). */
  focusWorktree: (id: string | null) => void
  /** Clear both hover highlight and the focus lens. */
  clearWorktreeLens: () => void
  openWorkspaceSearch: (invocation: WorkspaceSearchInvocation) => void
  closeWorkspaceSearch: () => void
}

export type UIStore = UIStoreState & UIStoreActions

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------

export const useUIStore = create<UIStore>((set, get) => ({
  // --- State ---
  shortcutMoves: {},
  shortcutRecording: false,
  showCommandPalette: false,
  showShortcutHelp: false,
  toolCreation: null,
  toolCreationError: null,
  boardManagement: null,
  extensionItemDialog: null,
  showLayoutsDialog: false,
  showSkillsDialog: false,
  layoutsVersion: 0,
  minimapOpen: false,
  showSettings: false,
  settingsTarget: null,
  marquee: null,
  activeTool: 'select',
  spacePanHeld: false,
  activeLeftSidebarView: null,
  activeRightSidebarView: null,
  leftSidebarHidden: false,
  rightSidebarHidden: false,
  hoveredWorktreeId: null,
  focusedWorktreeId: null,
  workspaceSearchInvocation: null,
  fileTreeReveal: null,

  // --- Actions ---

  setShowCommandPalette(show) {
    set({ showCommandPalette: show })
  },
  setShowShortcutHelp(show) {
    set({ showShortcutHelp: show })
  },
  setToolCreation(creation) {
    set({ toolCreation: creation })
  },
  setToolCreationError(error) {
    set({ toolCreationError: error })
  },
  setBoardManagement(invocation) {
    set({ boardManagement: invocation })
  },
  setExtensionItemDialog(dialog) {
    set({ extensionItemDialog: dialog })
  },

  setShowLayoutsDialog(show) {
    set({ showLayoutsDialog: show })
  },

  setShowSkillsDialog(show) {
    if (show) {
      const workspace = useAppStore.getState().workspaces.find(w => w.id === useAppStore.getState().selectedWorkspaceId)
      get().openSettings(workspace?.rootPath ? { screen: 'workspace', workspaceId: workspace.id, section: 'skills' } : { screen: 'global', section: 'ai', anchor: 'global-skills' })
    }
    set({ showSkillsDialog: false })
  },

  bumpLayoutsVersion() {
    set((s) => ({ layoutsVersion: s.layoutsVersion + 1 }))
  },

  setMinimapOpen(open) {
    set({ minimapOpen: open })
  },

  toggleMinimapOpen() {
    set({ minimapOpen: !get().minimapOpen })
  },

  openSettings(target) {
    set({ showSettings: true, settingsTarget: target ?? { screen: 'global' } })
  },

  closeSettings() {
    set({ showSettings: false, settingsTarget: null, shortcutMoves: {} })
  },

  toggleSidebar() {
    // ⌘B / menu / command palette: show the left sidebar with Search focused,
    // or hide it. Popped out, it brings the Navigator forward with Search
    // focused instead (the docked sidebar isn't on screen to hide).
    if (useNavigatorStore.getState().status.poppedOut) {
      useNavStore.getState().requestSearchFocus()
      return
    }
    if (get().leftSidebarHidden) {
      set({ leftSidebarHidden: false })
      useNavStore.getState().requestSearchFocus()
    } else {
      set({ leftSidebarHidden: true })
    }
  },

  setMarquee(marquee) {
    set({ marquee })
  },

  setActiveTool(tool) {
    set({ activeTool: tool })
  },

  setActiveLeftSidebarView(view) {
    set({ activeLeftSidebarView: view })
  },

  setActiveRightSidebarView(view) {
    set({ activeRightSidebarView: view })
  },

  setLeftSidebarHidden(hidden) {
    set({ leftSidebarHidden: hidden })
  },

  toggleLeftSidebar() {
    set((s) => ({ leftSidebarHidden: !s.leftSidebarHidden }))
  },

  setRightSidebarHidden(hidden) {
    set({ rightSidebarHidden: hidden })
  },

  toggleRightSidebar() {
    set((s) => ({ rightSidebarHidden: !s.rightSidebarHidden }))
  },


  setHoveredWorktree(id) {
    if (get().hoveredWorktreeId === id) return
    set({ hoveredWorktreeId: id })
  },

  focusWorktree(id) {
    set({ focusedWorktreeId: id })
  },

  clearWorktreeLens() {
    const { hoveredWorktreeId, focusedWorktreeId } = get()
    if (hoveredWorktreeId === null && focusedWorktreeId === null) return
    set({ hoveredWorktreeId: null, focusedWorktreeId: null })
  },

  openWorkspaceSearch(invocation) {
    set({ workspaceSearchInvocation: invocation })
  },

  closeWorkspaceSearch() {
    set({ workspaceSearchInvocation: null })
  },

  revealInFileTree(path) {
    if (path === null) return set({ fileTreeReveal: null })
    // The sidebar shows Files (unhiding and opening it) when it sees the request.
    set({ fileTreeReveal: { path }, leftSidebarHidden: false })
  },

}))

export function isHandToolActive(state: UIStoreState): boolean {
  return state.spacePanHeld || state.activeTool === 'hand'
}

/**
 * Subscribe to the sidebar layout (its single home is settingsStore). Components
 * use this instead of reading a uiStore copy, so there's no hand-sync and no
 * stale path when the layout changes via UI, hand-edit, or another window.
 */
export function useSidebarLayout(): SidebarLayout {
  // Select the stable raw field and normalize in a memo: normalizeSidebarLayout
  // builds a fresh {left,right} every call, so selecting it directly would return
  // a new reference on every render and, under zustand v5's snapshot identity
  // check, spin useSyncExternalStore into "Maximum update depth exceeded".
  const raw = useSettingsStore((s) => s.sidebarLayout)
  return useMemo(() => normalizeSidebarLayout(raw), [raw])
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('ui', useUIStore)
