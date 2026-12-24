// =============================================================================
// Panel definitions — per-type data shared between main and renderer.
//
// This module holds everything that:
//   1. doesn't depend on React, Phosphor, or other renderer-only libraries, AND
//   2. is needed in more than one place (drag ghost in main, sizes everywhere,
//      labels/colors in many renderer files).
//
// Renderer-only fields (icon component, lazy component, factory) live in
// `src/renderer/panels/registry.ts`, which extends this with the renderer
// concerns and re-exports the unified definition.
//
// Adding a new panel type means adding one entry here + one entry in
// `registry.ts`. The PanelType union in `./types.ts` keeps everyone honest.
// =============================================================================

import type { PanelType, Size } from './types'
import type { AppKey } from './i18n'
import { TOOL_MANIFEST } from './toolManifest'

/** Shared CLI/agent target lookup. Displayed titles are aliases, never silent tie-breakers. */
export function matchingPanelIds<T extends { panelId: string; name?: string; title?: string; workerIdentity?: { displayName: string } }>(panels: T[], target: string): string[] {
  if (panels.some(panel => panel.panelId === target)) return [target]
  const named = panels.filter(panel => panel.name?.toLocaleLowerCase() === target.toLocaleLowerCase())
  if (named.length) return [...new Set(named.map(panel => panel.panelId))]
  const workers = panels.filter(panel => panel.workerIdentity?.displayName.toLocaleLowerCase() === target.toLocaleLowerCase())
  if (workers.length) return [...new Set(workers.map(panel => panel.panelId))]
  const titled = panels.filter(panel => panel.title?.toLocaleLowerCase() === target.toLocaleLowerCase())
  if (titled.length) return [...new Set(titled.map(panel => panel.panelId))]
  return panels.filter(panel => panel.panelId.startsWith(target)).map(panel => panel.panelId)
}

/** Exact public names only; panel find must not treat an ID prefix as a name. */
export function matchingNamedPanelIds<T extends { panelId: string; name?: string; workerIdentity?: { displayName: string } }>(panels: T[], name: string): string[] {
  return matchingPanelIds(panels.filter(panel => panel.name?.toLocaleLowerCase() === name.toLocaleLowerCase()
    || panel.workerIdentity?.displayName.toLocaleLowerCase() === name.toLocaleLowerCase()), name)
}

// -----------------------------------------------------------------------------
// Definition shape
// -----------------------------------------------------------------------------

export interface SharedPanelDefinition {
  type: PanelType
  /** Resource key of the human-readable label, e.g. "File Explorer". Used in
   *  tooltips, split menus, fallback titles. Resolve with `panelLabel(type)`. */
  labelKey: AppKey
  /** Resource key of the canvas menu's "New …" entry, for types that have one. */
  newLabelKey?: AppKey
  /** Brand color used in panel chrome and the drag ghost window. */
  brandColor: string
  /** Dim variant used in the minimap dot. */
  mutedColor: string
  /** Tailwind class for tab-bar tint when the tab is active. */
  tintClass: string
  defaultSize: Size
  minimumSize: Size
  /** Optional upper canvas-resize bound. Unset panel types remain unbounded. */
  maximumSize?: Size
  /** Inline SVG (12×12) used by the drag-ghost window rendered in the main
   *  process. Lives here so main and renderer agree on the same icon set. */
  ghostSvg: string
  /** Whether a panel of this type can be placed as a canvas node. Canvas
   *  panels themselves live only in dock zones. */
  canLiveOnCanvas: boolean
  /** Whether this panel participates in the git-worktree UI and can carry a
   *  `worktreeId`/working-directory binding. */
  worktreeBinding: boolean
  /** Whether this panel is exposed as a destination in the command palette. */
  navigable: boolean
  /** Display order in the dock's "Split with…" menu. Omitted when the panel
   *  cannot be created from that generic, argument-free surface. */
  splitMenuOrder?: number
  /** Generic argument-free canvas creation order. Folder-backed tools use their manifest. */
  canvasMenuOrder?: number
  /** When true, a canvas node hosting this panel is exempt from viewport
   *  culling — it stays mounted even when scrolled off-screen. Set for panels
   *  whose live state lives in an isolated `<webview>` guest process and cannot
   *  be reconstructed on remount (extensions hold session state in-page).
   *  Terminals/editors leave this false: their backing state is in the main
   *  process (PTY) or trivially rehydrated (Monaco), so culling them is safe. */
  keepMountedOffscreen: boolean
  /** When true, an inactive tab of this type stays mounted (hidden) in its dock
   *  stack instead of being unmounted, so its live `<webview>` guest process
   *  survives a tab switch. Without this, switching away from a browser/extension
   *  tab and back reloads the page and loses all in-page state (#459).
   *  Terminals/editors leave this false: unmounting an inactive terminal frees
   *  its xterm/WebGL context (the PTY keeps running in main), which is the
   *  cheaper trade-off. */
  keepMountedWhenTabHidden: boolean
}

// -----------------------------------------------------------------------------
// Ghost SVG helpers — keep stroke colors in one place so the brand color
// drives the ghost icon automatically.
// -----------------------------------------------------------------------------

function ghost(stroke: string, body: string): string {
  return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
}

// -----------------------------------------------------------------------------
// Definitions
// -----------------------------------------------------------------------------

export const PANEL_DEFINITIONS = {
  [TOOL_MANIFEST.board.panelType]: {
    type: TOOL_MANIFEST.board.panelType, labelKey: TOOL_MANIFEST.board.labelKey,
    brandColor: TOOL_MANIFEST.board.brandColor, mutedColor: TOOL_MANIFEST.board.mutedColor,
    tintClass: `text-[var(--${TOOL_MANIFEST.board.brandToken})]`,
    defaultSize: TOOL_MANIFEST.board.defaultSize, minimumSize: TOOL_MANIFEST.board.minimumSize,
    ghostSvg: ghost(TOOL_MANIFEST.board.brandColor, TOOL_MANIFEST.board.ghostBody),
    canLiveOnCanvas: true, worktreeBinding: false, navigable: true,
    keepMountedOffscreen: false, keepMountedWhenTabHidden: false,
  },
  [TOOL_MANIFEST.map.panelType]: {
    type: TOOL_MANIFEST.map.panelType, labelKey: TOOL_MANIFEST.map.labelKey,
    brandColor: TOOL_MANIFEST.map.brandColor, mutedColor: TOOL_MANIFEST.map.mutedColor,
    tintClass: `text-[var(--${TOOL_MANIFEST.map.brandToken})]`,
    defaultSize: TOOL_MANIFEST.map.defaultSize, minimumSize: TOOL_MANIFEST.map.minimumSize,
    ghostSvg: ghost(TOOL_MANIFEST.map.brandColor, TOOL_MANIFEST.map.ghostBody),
    canLiveOnCanvas: true, worktreeBinding: false, navigable: true,
    // Reading state and unsent drafts belong to this open panel instance.
    keepMountedOffscreen: true, keepMountedWhenTabHidden: true,
  },
  terminal: {
    type: 'terminal',
    labelKey: 'common:panels.terminal.label',
    newLabelKey: 'common:panels.terminal.new',
    brandColor: '#4DD964',
    mutedColor: '#4a9960',
    tintClass: 'text-emerald-400',
    defaultSize: { width: 640, height: 400 },
    minimumSize: { width: 320, height: 200 },
    ghostSvg: ghost('rgb(77,217,100)', '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: true,
    navigable: true,
    splitMenuOrder: 1, canvasMenuOrder: 0,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  browser: {
    type: 'browser',
    labelKey: 'common:panels.browser.label',
    newLabelKey: 'common:panels.browser.new',
    brandColor: '#4A9EFF',
    mutedColor: '#4a7ab0',
    tintClass: 'text-sky-400',
    defaultSize: { width: 1100, height: 750 },
    minimumSize: { width: 360, height: 300 },
    ghostSvg: ghost('rgb(74,158,255)', '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: true,
    splitMenuOrder: 2, canvasMenuOrder: 2,
    // Browser automation must remain usable when an API caller creates the
    // panel in the background without moving the user's camera.
    keepMountedOffscreen: true,
    keepMountedWhenTabHidden: true,
  },
  editor: {
    type: 'editor',
    labelKey: 'common:panels.editor.label',
    newLabelKey: 'common:panels.editor.new',
    brandColor: '#FF9F0A',
    mutedColor: '#b07440',
    tintClass: 'text-orange-400',
    defaultSize: { width: 600, height: 500 },
    minimumSize: { width: 300, height: 250 },
    ghostSvg: ghost('rgb(255,159,10)', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: true,
    splitMenuOrder: 0, canvasMenuOrder: 1,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  outline: {
    type: 'outline',
    labelKey: 'common:panels.outline.label',
    brandColor: '#4A9EFF',
    mutedColor: '#4a7ab0',
    tintClass: 'text-[var(--panel-outline)]',
    defaultSize: { width: 260, height: 500 },
    minimumSize: { width: 180, height: 200 },
    ghostSvg: ghost('rgb(74,158,255)', '<line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: false,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  cateAgent: {
    type: 'cateAgent',
    labelKey: 'common:panels.cateAgent.label',
    newLabelKey: 'common:panels.cateAgent.new',
    canvasMenuOrder: 3,
    brandColor: '#4A9EFF',
    mutedColor: '#3a7acc',
    tintClass: 'text-blue-400',
    defaultSize: { width: 760, height: 480 },
    minimumSize: { width: 360, height: 320 },
    ghostSvg: ghost('rgb(74,158,255)', '<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3z"/><path d="M19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14z"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: true,
    navigable: true,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  document: {
    type: 'document',
    labelKey: 'common:panels.document.label',
    brandColor: '#AF52DE',
    mutedColor: '#7a4a9a',
    tintClass: 'text-purple-400',
    defaultSize: { width: 700, height: 500 },
    minimumSize: { width: 300, height: 250 },
    ghostSvg: ghost('rgb(175,82,222)', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><circle cx="12" cy="15" r="3"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: true,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  search: {
    type: 'search',
    labelKey: 'common:panels.search.label',
    brandColor: '#b0568f',
    mutedColor: '#7b3c64',
    tintClass: 'text-[var(--panel-search)]',
    defaultSize: { width: 700, height: 500 },
    minimumSize: { width: 360, height: 360 },
    maximumSize: { width: 1200, height: 900 },
    ghostSvg: ghost('#b0568f', '<circle cx="11" cy="11" r="7"/><line x1="16" y1="16" x2="21" y2="21"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: true,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  canvas: {
    type: 'canvas',
    labelKey: 'common:panels.canvas.label',
    newLabelKey: 'common:panels.canvas.new',
    brandColor: '#BF5AF2',
    mutedColor: '#7a4a9a',
    tintClass: 'text-violet-400',
    defaultSize: { width: 800, height: 600 },
    minimumSize: { width: 400, height: 300 },
    ghostSvg: ghost('rgb(191,90,242)', '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>'),
    canLiveOnCanvas: false,
    worktreeBinding: false,
    navigable: false,
    splitMenuOrder: 3, canvasMenuOrder: 4,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  // Context Service (REQ-028): the pinned debug readout. Native chrome only —
  // icon, tinted title, close (Build Spec C-8; no pin, stripe, dot or grip).
  contextReadout: {
    type: 'contextReadout',
    labelKey: 'common:panels.contextReadout.label',
    brandColor: '#a8903e',
    mutedColor: '#7a6a2f',
    tintClass: 'text-[var(--panel-context)]',
    defaultSize: { width: 520, height: 560 },
    minimumSize: { width: 360, height: 240 },
    maximumSize: { width: 1200, height: 900 },
    ghostSvg: ghost('#a8903e', '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: false,
    keepMountedOffscreen: false,
    keepMountedWhenTabHidden: false,
  },
  extension: {
    type: 'extension',
    labelKey: 'common:panels.extension.label',
    brandColor: '#8E8E93',
    mutedColor: '#6a6a6e',
    tintClass: 'text-[var(--panel-extension)]',
    defaultSize: { width: 600, height: 400 },
    minimumSize: { width: 320, height: 200 },
    ghostSvg: ghost('rgb(142,142,147)', '<path d="M16 4h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2 2 2 0 0 0 0 4 2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2 2 2 0 0 0-4 0 2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2 2 2 0 0 0 0-4 2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2 2 2 0 0 0 4 0 2 2 0 0 1 2-2z"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: false,
    keepMountedOffscreen: true,
    keepMountedWhenTabHidden: true,
  },
  // Artifacts (stage 2): a core viewer for one agent-written artifact. Its
  // frame is an isolated <webview>, so it stays mounted like extensions do.
  artifact: {
    type: 'artifact',
    labelKey: 'common:panels.artifact.label',
    brandColor: '#8b5cf6',
    mutedColor: '#6d4ac4',
    tintClass: 'text-[var(--panel-artifact)]',
    defaultSize: { width: 720, height: 640 },
    minimumSize: { width: 360, height: 280 },
    ghostSvg: ghost('#8b5cf6', '<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M8 21l4-4 4 4"/><path d="M8 13v-2M12 13V9M16 13v-4"/>'),
    canLiveOnCanvas: true,
    worktreeBinding: false,
    navigable: true,
    keepMountedOffscreen: true,
    keepMountedWhenTabHidden: true,
  },
} satisfies Record<PanelType, SharedPanelDefinition>

export function isBrowserPanelSize(value: unknown): value is Size {
  if (!value || typeof value !== 'object') return false
  const { width, height } = value as Size
  const minimum = PANEL_DEFINITIONS.browser.minimumSize
  return Number.isSafeInteger(width) && width >= minimum.width &&
    Number.isSafeInteger(height) && height >= minimum.height
}

/** Lookup helper. Falls back to the editor definition (matches the previous
 *  drag-ghost behaviour). */
export function getSharedPanelDef(type: PanelType | string): SharedPanelDefinition {
  return PANEL_DEFINITIONS[type as PanelType] ?? PANEL_DEFINITIONS.editor
}

/** True when a canvas node hosting this panel type must stay mounted even when
 *  scrolled off-screen (its live `<webview>` state can't survive a remount).
 *
 *  Per-TYPE answer only; `renderer/panels/keepMountedPanels.ts` maps it over a
 *  workspace's panels to get the ids the cull exempts. */
export function keepsMountedOffscreen(type: PanelType | string | undefined): boolean {
  return !!type && getSharedPanelDef(type).keepMountedOffscreen
}

/** True when an inactive tab of this type must stay mounted (hidden) in its dock
 *  stack rather than being unmounted — its live `<webview>` state can't survive a
 *  remount, so unmounting on tab switch would reload the page (#459). */
export function keepsMountedWhenTabHidden(type: PanelType | string | undefined): boolean {
  return !!type && getSharedPanelDef(type).keepMountedWhenTabHidden
}

/** Panel types whose records carry a worktree/cwd binding, derived from the
 *  definitions so runtime policy and the narrow launch type cannot drift. */
export type WorktreePanelType = {
  [Type in PanelType]: (typeof PANEL_DEFINITIONS)[Type]['worktreeBinding'] extends true
    ? Type
    : never
}[PanelType]

export const WORKTREE_PANEL_TYPES = Object.values(PANEL_DEFINITIONS)
  .filter((definition) => definition.worktreeBinding)
  .map((definition) => definition.type) as WorktreePanelType[]

export function isWorktreePanelType(type: PanelType | string | undefined): type is WorktreePanelType {
  return !!type && !!PANEL_DEFINITIONS[type as PanelType]?.worktreeBinding
}

export function isNavigablePanelType(type: PanelType | string | undefined): type is PanelType {
  return !!type && !!PANEL_DEFINITIONS[type as PanelType]?.navigable
}

/** Generic panel types offered by the dock split menu, in display order. */
export const SPLIT_MENU_PANEL_TYPES: readonly PanelType[] = (
  (Object.values(PANEL_DEFINITIONS) as SharedPanelDefinition[])
    .filter((definition) => definition.splitMenuOrder != null)
    .sort((a, b) => a.splitMenuOrder! - b.splitMenuOrder!)
    .map((definition) => definition.type)
)

// -----------------------------------------------------------------------------
// Default panel size resolution
// -----------------------------------------------------------------------------

/** The fixed default size for a panel type. Panel size is no longer user-configurable. */
export function resolvePanelSize(type: PanelType, _settings?: unknown): Size {
  return PANEL_DEFINITIONS[type].defaultSize
}

/** Generic canvas creation entries; tool entries are supplied by TOOL_MANIFEST. */
export const CANVAS_PANEL_DEFINITIONS = (Object.values(PANEL_DEFINITIONS) as SharedPanelDefinition[])
  .filter(definition => definition.canvasMenuOrder != null)
  .sort((a, b) => a.canvasMenuOrder! - b.canvasMenuOrder!)
