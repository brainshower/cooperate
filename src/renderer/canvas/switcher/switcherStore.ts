// =============================================================================
// switcherStore — the Ctrl+Tab switcher's state machine (Phase 13 REQ-018,
// REQ-020, Requirements §7.3). One store per renderer window.
//
// Open (logically) on focusNext / focusPrevious from the keyboard; the overlay
// is drawn only after SWITCHER_SHOW_DELAY_MS so a quick tap never flashes it
// (and never mounts its browser occluder). Cycle with Tab / Shift+Tab / arrows
// / the pointer; commit when the hold modifiers are released, a row or map
// rect or window behind the card is clicked, or a quick tap ends; cancel on
// Escape or when the app loses OS focus.
// =============================================================================

import { create } from 'zustand'
import type { Size } from '../../../shared/types'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { buildSwitcherItems, panelItemKey } from '../../lib/canvas/switcherItems'
import { getActiveCanvasPanelId, getNodeDockLayout } from '../../lib/workspace/canvasAccess'
import { getActivePanelId } from '../../lib/activePanel'
import { useAppStore } from '../../stores/appStore'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { useUIStore } from '../../stores/uiStore'
import { getResolvedShortcuts } from '../../stores/shortcutStore'
import { switcherScale } from './switcherScale'
import { commitEnvFor, commitToItem, type CommitEnv } from './commit'

export const SWITCHER_SHOW_DELAY_MS = 150

/** The modifiers of the resolved focusNext binding, minus Shift (which steps
 *  back). Releasing all of them commits. */
export interface HoldModifiers { command: boolean; control: boolean; option: boolean }

export interface SwitcherState {
  open: boolean
  canvasPanelId: string | null
  items: SwitcherItem[]
  highlight: number
  holdModifiers: HoldModifiers
  overlayShown: boolean
  scale: number
  /** Canvas area size at open time; the overlay is laid out from it. */
  canvasSize: Size
  /** True once the pointer has MOVED over the drawn overlay; a pointer merely
   *  resting under it when it opens must not take the highlight (REQ-021.1). */
  pointerArmed: boolean
}

const CLOSED: SwitcherState = {
  open: false,
  canvasPanelId: null,
  items: [],
  highlight: 0,
  holdModifiers: { command: false, control: true, option: false },
  overlayShown: false,
  scale: 1,
  canvasSize: { width: 0, height: 0 },
  pointerArmed: false,
}

export const useSwitcherStore = create<SwitcherState>(() => ({ ...CLOSED }))

let showTimer: ReturnType<typeof setTimeout> | null = null

function clearShowTimer(): void {
  if (showTimer !== null) { clearTimeout(showTimer); showTimer = null }
}

function reportOpen(open: boolean): void {
  try { window.electronAPI?.canvasSwitcherState?.(open) } catch { /* no bridge (tests) */ }
}

/** Overridable seams for tests: how the controller reaches the canvas. */
export interface SwitcherEnv {
  canvasPanelId: () => string | null
  /** The canvas's snapshot: nodes, panels, mru, container size, live layout. */
  canvasInput: (canvasPanelId: string) => {
    nodes: Parameters<typeof buildSwitcherItems>[0]['nodes']
    liveLayout: Parameters<typeof buildSwitcherItems>[0]['liveLayout']
    panels: Parameters<typeof buildSwitcherItems>[0]['panels']
    mru: string[]
    containerSize: Size
    pruneTo: (keys: string[]) => void
  } | null
  /** The active panel's current item key on this canvas, or null. */
  currentItemKey: (canvasPanelId: string) => string | null
  holdModifiers: () => HoldModifiers
  /** A modal owns the keyboard: the palette or a dialog (REQ-018.1). */
  modalOpen: () => boolean
  commitEnv: (canvasPanelId: string) => CommitEnv | null
}

function workspacePanelsFor(canvasPanelId: string) {
  const ws = useAppStore.getState().workspaces.find((candidate) => candidate.panels[canvasPanelId]?.type === 'canvas')
  return ws?.panels ?? {}
}

export const defaultSwitcherEnv: SwitcherEnv = {
  canvasPanelId: () => getActiveCanvasPanelId(),
  canvasInput: (canvasPanelId) => {
    const store = peekCanvasStoreForPanel(canvasPanelId)
    if (!store) return null
    const state = store.getState()
    return {
      nodes: state.nodes,
      liveLayout: (nodeId) => getNodeDockLayout(canvasPanelId, nodeId),
      panels: workspacePanelsFor(canvasPanelId),
      mru: state.mru,
      containerSize: state.containerSize,
      pruneTo: (keys) => state.pruneTo(keys),
    }
  },
  currentItemKey: (canvasPanelId) => {
    const activeId = getActivePanelId()
    if (!activeId) return null
    const panels = workspacePanelsFor(canvasPanelId)
    const panel = panels[activeId]
    if (!panel || panel.type === 'contextReadout') return null
    if (panel.type === 'canvas') {
      if (panel.id !== canvasPanelId) return null
      const state = peekCanvasStoreForPanel(canvasPanelId)?.getState()
      if (!state || state.selection.length !== 1) return null
      const items = buildSwitcherItems({ nodes: state.nodes, panels, mru: state.mru,
        liveLayout: (id) => getNodeDockLayout(canvasPanelId, id) })
      return items.find((item) => item.nodeId === state.selection[0] && state.mru.includes(item.key))?.key ?? null
    }
    const target = panel.type === 'outline' ? (panel.sourceEditorPanelId ? panels[panel.sourceEditorPanelId] : undefined) : panel
    return target ? panelItemKey(target.id) : null
  },
  holdModifiers: () => {
    const binding = getResolvedShortcuts().focusNext
    return { command: binding.command, control: binding.control, option: binding.option }
  },
  modalOpen: () => {
    const ui = useUIStore.getState()
    if (ui.showCommandPalette || ui.showSettings || ui.showLayoutsDialog || ui.showSkillsDialog || ui.toolCreation) return true
    if (typeof document === 'undefined') return false
    return Array.from(document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]'))
      .some((element) => element.isConnected && element.getClientRects().length > 0)
  },
  commitEnv: (canvasPanelId) => commitEnvFor(canvasPanelId),
}

let env: SwitcherEnv = defaultSwitcherEnv

/** Tests only: swap the seams. Returns the restorer. */
export function setSwitcherEnvForTest(override: Partial<SwitcherEnv>): () => void {
  const previous = env
  env = { ...previous, ...override }
  return () => { env = previous }
}

function wrap(index: number, length: number): number {
  if (length === 0) return 0
  return ((index % length) + length) % length
}

/** Where the highlight starts: forward skips the current item at row 1;
 *  backward lands on the last VISITED item (the last leading item whose key
 *  is in the MRU), else the last item (REQ-018.1–2). */
export function initialHighlight(items: SwitcherItem[], mru: string[], currentKey: string | null, direction: 'next' | 'previous'): number {
  if (items.length === 0) return 0
  if (direction === 'next') return items[0].key === currentKey ? wrap(1, items.length) : 0
  const visited = new Set(mru)
  let visitedCount = 0
  while (visitedCount < items.length && visited.has(items[visitedCount].key)) visitedCount += 1
  if (visitedCount > 1) return visitedCount - 1
  return items.length - 1
}

function closeState(): void {
  clearShowTimer()
  useSwitcherStore.setState({ ...CLOSED })
  reportOpen(false)
}

/** Open the switcher (or step it if already open). `quickTap` commits at once
 *  with no overlay — the menu and palette path (REQ-020.4). Returns what
 *  happened, for callers and tests. */
export function openSwitcher(direction: 'next' | 'previous', options: { quickTap?: boolean } = {}): 'opened' | 'stepped' | 'committed' | 'ignored' {
  const state = useSwitcherStore.getState()
  if (state.open) {
    moveHighlight(direction === 'next' ? 1 : -1)
    return 'stepped'
  }
  if (env.modalOpen()) return 'ignored'
  const canvasPanelId = env.canvasPanelId()
  if (!canvasPanelId) return 'ignored'
  const input = env.canvasInput(canvasPanelId)
  if (!input) return 'ignored'
  const items = buildSwitcherItems({ nodes: input.nodes, liveLayout: input.liveLayout, panels: input.panels, mru: input.mru })
  input.pruneTo(items.map((item) => item.key))
  if (items.length === 0) return 'ignored'

  if (items.length === 1) {
    // One item: no overlay; its window is activated and framed (REQ-020.2).
    const commitEnv = env.commitEnv(canvasPanelId)
    if (commitEnv) commitToItem(items[0], commitEnv)
    return 'committed'
  }

  const highlight = initialHighlight(items, input.mru, env.currentItemKey(canvasPanelId), direction)
  useSwitcherStore.setState({
    open: true,
    canvasPanelId,
    items,
    highlight,
    holdModifiers: env.holdModifiers(),
    overlayShown: false,
    scale: switcherScale(input.containerSize),
    canvasSize: { ...input.containerSize },
    pointerArmed: false,
  })
  reportOpen(true)

  if (options.quickTap) {
    commitSwitcher()
    return 'committed'
  }
  clearShowTimer()
  showTimer = setTimeout(() => {
    showTimer = null
    if (useSwitcherStore.getState().open) useSwitcherStore.setState({ overlayShown: true })
  }, SWITCHER_SHOW_DELAY_MS)
  return 'opened'
}

export function moveHighlight(delta: number): void {
  const state = useSwitcherStore.getState()
  if (!state.open || state.items.length === 0) return
  useSwitcherStore.setState({ highlight: wrap(state.highlight + delta, state.items.length) })
}

export function setHighlight(index: number): void {
  const state = useSwitcherStore.getState()
  if (!state.open || index < 0 || index >= state.items.length) return
  if (state.highlight !== index) useSwitcherStore.setState({ highlight: index })
}

/** The pointer moved over the overlay: from now on it may take the highlight. */
export function armPointer(): void {
  if (useSwitcherStore.getState().open && !useSwitcherStore.getState().pointerArmed) useSwitcherStore.setState({ pointerArmed: true })
}

/** Escape, or the app losing OS focus: close with nothing changed. */
export function cancelSwitcher(): void {
  if (!useSwitcherStore.getState().open) return
  closeState()
}

/** Commit to the highlighted item, or to `index` (a row, map or window click). */
export function commitSwitcher(index?: number): void {
  const state = useSwitcherStore.getState()
  if (!state.open || !state.canvasPanelId) return
  const item = state.items[index ?? state.highlight]
  const canvasPanelId = state.canvasPanelId
  // The overlay is removed first (REQ-019.1), then the activation and the move.
  closeState()
  if (!item) return
  const commitEnv = env.commitEnv(canvasPanelId)
  if (commitEnv) commitToItem(item, commitEnv)
}

/** Close the switcher and activate a window that has no items (an outline-only
 *  or readout window clicked behind the card) without zooming (REQ-021.6). */
export function closeAndActivateNode(nodeId: string): void {
  const state = useSwitcherStore.getState()
  if (!state.open || !state.canvasPanelId) return
  const canvasPanelId = state.canvasPanelId
  closeState()
  const commitEnv = env.commitEnv(canvasPanelId)
  commitEnv?.canvas.focusNode(nodeId)
}

/** The first (most-recently-used) item of a window in the current list, or -1. */
export function firstItemIndexForNode(nodeId: string): number {
  return useSwitcherStore.getState().items.findIndex((item) => item.nodeId === nodeId)
}

/** Given the modifier flags of a key event, whether every hold modifier is
 *  now released — the commit condition for a key-up (REQ-009.1). */
export function holdReleased(mods: { meta: boolean; control: boolean; alt: boolean }, hold: HoldModifiers = useSwitcherStore.getState().holdModifiers): boolean {
  if (hold.command && mods.meta) return false
  if (hold.control && mods.control) return false
  if (hold.option && mods.alt) return false
  return true
}

/** Tests only. */
export function resetSwitcherForTest(): void {
  clearShowTimer()
  useSwitcherStore.setState({ ...CLOSED })
}
