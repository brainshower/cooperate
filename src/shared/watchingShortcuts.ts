// =============================================================================
// Which shortcuts work on a watching screen (Always-On Server Fixes REQ-014;
// Research §6 PQ-1). One declared list, by action, never by key: a rebinding
// keeps its side, and each platform's binding is the resolved one.
//
// "passes": the action changes nothing in the workspace (this screen's own view,
// its windows, Settings), so its key goes through to the shortcut handler or the
// menu, wherever keyboard focus is. "refused": it would change the workspace or
// type into a panel; it does nothing and the control strip flashes.
//
// The actions B0.2 couldn't sort plainly (Requirements §8.4), Matt's ruling,
// 2026-12-11: focusNext / focusPrevious, the navigate keys, showRelated and the
// context actions pass, because they only move this screen's own view or copy
// (selection, focus and stacking are this screen's; the context capture is this
// computer's). The voice actions, manageLayouts and reloadWorkspace
// stay refused, because they act on the server. Matt's ruling, 2026-12-11 (GAP-021):
// these keys and the palette's go-to-panel move this screen's ring only; no panel
// takes keyboard focus while watching (renderer/lib/editor/editorFocus.ts).
// =============================================================================

import type { MenuActionId, ShortcutAction, ShortcutPlatform, StoredShortcut } from './types'
import { storedShortcut } from './types'

export type WatchingRule = 'passes' | 'refused'

/** Every shortcut action, sorted. A `Record` so a new action can't be left out. */
export const WATCHING_SHORTCUTS: Record<ShortcutAction, WatchingRule> = {
  newTerminal: 'refused',
  newBrowser: 'refused',
  newEditor: 'refused',
  newAgent: 'refused',
  // Starts a chat on the server, as New agent does (Agent UI Redesign REQ-037 AC8).
  quickChat: 'refused',
  newCanvas: 'refused',
  markdownPreview: 'refused',
  toggleOutline: 'refused',
  workspaceConfiguration: 'passes',
  // The chooser opens over this screen's own window; what it opens joins this screen's windows (REQ-033).
  newWorkspace: 'passes',
  openWorkspace: 'passes',
  closePanel: 'refused',
  toggleSidebar: 'passes',
  toggleFileExplorer: 'passes',
  toggleSearch: 'passes',
  toggleMinimap: 'passes',
  commandPalette: 'passes',
  shortcutHelp: 'passes',
  closeWorkspace: 'passes',
  newWorkspaceWindow: 'passes',
  nextCanvas: 'passes',
  previousCanvas: 'passes',
  switchWorkspaceWindow: 'passes',
  zoomIn: 'passes',
  zoomOut: 'passes',
  interfaceBigger: 'passes',
  interfaceSmaller: 'passes',
  interfaceReset: 'passes',
  zoomReset: 'passes',
  focusNext: 'passes',
  focusPrevious: 'passes',
  releaseToCanvas: 'refused',
  showRelated: 'passes',
  nextTab: 'passes',
  previousTab: 'passes',
  saveFile: 'refused',
  zoomToFit: 'passes',
  zoomToSelection: 'passes',
  zoomToPointer: 'passes',
  fitToContents: 'passes',
  tidyUp:'refused',
  fitSection:'refused',
  autoLayout: 'refused',
  undo: 'refused',
  redo: 'refused',
  deleteNode: 'refused',
  toggleTool: 'passes',
  navigateUp: 'passes',
  navigateDown: 'passes',
  navigateLeft: 'passes',
  navigateRight: 'passes',
  panUp: 'passes',
  panDown: 'passes',
  panLeft: 'passes',
  panRight: 'passes',
  contextReadout: 'passes',
  contextCopy: 'passes',
  contextFlag: 'passes', // A flag annotates the journal without changing the workspace.
  voiceNew: 'refused',
  voiceContinue: 'refused',
  dictate: 'refused',
}

/** The menu's actions that have no shortcut of their own. */
export const WATCHING_MENU_ACTIONS: Record<Exclude<MenuActionId, ShortcutAction>, WatchingRule> = {
  reloadWorkspace: 'refused',
  manageLayouts: 'refused',
  newMap: 'refused',
  openMap: 'refused',
  newBoard: 'refused',
  openBoard: 'refused',
  buildExtension: 'refused',
  navSectionFiles: 'passes',
  navSectionChanges: 'passes',
  navSectionWindows: 'passes',
  navSectionArtifacts: 'passes',
  resetSidebarLayout: 'passes',
}

/** The menu's own items with a fixed key (not rebindable), each with its rule. */
export type FixedMenuKey = 'openSettings' | 'reloadWindow' | 'closeWindow' | 'goToFile' | 'showAllCommands'

export const FIXED_MENU_KEYS: Record<FixedMenuKey, { shortcut: StoredShortcut; rule: WatchingRule }> = {
  /** Settings: ⌘, on a Mac, Ctrl+, elsewhere. */
  openSettings: { shortcut: storedShortcut(',', { command: true }), rule: 'passes' },
  /** The window's reload (View › Force Reload): there is no plain ⌘R window reload. */
  reloadWindow: { shortcut: storedShortcut('r', { command: true, shift: true }), rule: 'passes' },
  closeWindow: { shortcut: storedShortcut('w', { command: true, shift: true }), rule: 'passes' },
  goToFile: { shortcut: storedShortcut('p', { command: true }), rule: 'passes' },
  showAllCommands: { shortcut: storedShortcut('p', { command: true, shift: true }), rule: 'passes' },
}

/** The command palette's rows that aren't commands, by kind. Switching to a
 *  workspace and a search pass. Going to a panel passes (Matt's ruling,
 *  2026-12-11): it moves this screen's ring only, as the focus keys do, and no
 *  panel takes keyboard focus while watching (REQ-011 AC2). Opening a file is
 *  refused: it can open a panel. */
export type PaletteRowKind = 'workspace' | 'search' | 'panel' | 'file'
export const WATCHING_PALETTE_ROWS: Record<PaletteRowKind, WatchingRule> = {
  workspace: 'passes',
  search: 'passes',
  panel: 'passes',
  file: 'refused',
}

/** The command palette's own commands (not shortcut or menu actions), by id.
 *  An extension's command is refused. */
export const WATCHING_PALETTE_COMMANDS: Record<string, WatchingRule> = {
  settings: 'passes',
  workspaceConfiguration: 'passes',
  skills: 'passes',
  showTutorial: 'passes',
  'nav-reset-layout': 'passes',
  'nav-switch-workspace': 'passes',
  smartOrganize: 'refused',
}

/** True when `action` (a shortcut, a menu action, a fixed menu key or a palette
 *  command) changes nothing in the workspace. Anything not listed is refused. */
export function passesWhileWatching(action: string): boolean {
  if (Object.hasOwn(WATCHING_SHORTCUTS, action)) return WATCHING_SHORTCUTS[action as ShortcutAction] === 'passes'
  if (Object.hasOwn(WATCHING_MENU_ACTIONS, action)) return WATCHING_MENU_ACTIONS[action as keyof typeof WATCHING_MENU_ACTIONS] === 'passes'
  if (Object.hasOwn(FIXED_MENU_KEYS, action)) return FIXED_MENU_KEYS[action as FixedMenuKey].rule === 'passes'
  if (Object.hasOwn(WATCHING_PALETTE_COMMANDS, action)) return WATCHING_PALETTE_COMMANDS[action] === 'passes'
  // The palette's sidebar-section rows (`nav-section-<name>`) show or hide a section of this screen's sidebar.
  return action.startsWith('nav-section-')
}

/** A pressed chord, as `matchShortcutEvent` compares it. */
export interface PressedChord {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Whether `pressed` is `stored` on `platform`: the command flag is ⌘ on a Mac and
 *  Ctrl elsewhere (the same rule as the shortcut matcher and the menu's accelerators). */
export function chordMatches(stored: StoredShortcut, pressed: PressedChord, platform: ShortcutPlatform): boolean {
  if (!stored.key || stored.key !== pressed.key) return false
  if (stored.shift !== pressed.shiftKey || stored.option !== pressed.altKey) return false
  return platform === 'darwin'
    ? stored.command === pressed.metaKey && stored.control === pressed.ctrlKey
    : !pressed.metaKey && (stored.command || stored.control) === pressed.ctrlKey
}

/** The fixed menu key `pressed` is, if any. */
export function fixedMenuKeyOf(pressed: PressedChord, platform: ShortcutPlatform): FixedMenuKey | null {
  for (const [name, entry] of Object.entries(FIXED_MENU_KEYS) as Array<[FixedMenuKey, (typeof FIXED_MENU_KEYS)[FixedMenuKey]]>) {
    if (chordMatches(entry.shortcut, pressed, platform)) return name
  }
  return null
}

/** Every chord that passes on `platform`, from the resolved shortcuts: what an
 *  extension page is told to let through while watching. */
export function passingChords(resolved: Record<ShortcutAction, StoredShortcut>): StoredShortcut[] {
  const chords = (Object.keys(WATCHING_SHORTCUTS) as ShortcutAction[])
    .filter(action => WATCHING_SHORTCUTS[action] === 'passes' && resolved[action]?.key)
    .map(action => resolved[action])
  for (const entry of Object.values(FIXED_MENU_KEYS)) if (entry.rule === 'passes') chords.push(entry.shortcut)
  return chords
}
