// =============================================================================
// Who is in control of a workspace (Always-On Server REQ-020, REQ-021; Spec
// §7.4). One screen per workspace: the server app's own windows showing it
// (together one screen, `server`) or a joined computer (its screen id). Only
// the screen in control changes the workspace; the others watch it live.
//
// Rules:
//   1. A screen that joins takes control.
//   2. Take control on any screen moves it there at once (nobody is asked).
//   3. The screen in control is gone (REQ-016) or its window closed: the server
//      app's window when one shows the workspace, else the most recently joined
//      screen still there with a window, else nobody. A joined screen whose
//      window closed (the app still running) is away until it shows the
//      workspace again, which takes control (as joining does).
//   4. Changes from a screen not in control are refused (the caller says so).
//   5. A screen whose control another took hands over, once, what it changed
//      while it held control and hadn't sent: a panel opened in control is never
//      lost because control moved (the handover is that screen's next message
//      after it learns it lost control, so no timing decides it).
// With only one screen (the server's window and nobody joined, or one joined
// screen) that screen is in control and nothing about control shows (AC5).
// The agent isn't a screen: its changes are never asked about here (AC4).
//
// Unsaved edits (Always-On Server Fixes REQ-017, GAP-039): each screen's
// windows report which editor panels hold unsaved edits there (never part of
// the shared layout, GAP-037). The screen in control asks before it closes one
// that another screen still has edits in. A screen's reports go when it leaves
// or is away; a window's when it closes or reports none.
//
// Plain node: whether a server window shows a folder is injected.
// =============================================================================

import { folderKey } from './terminals'

/** `server` for the server app's own windows, else a joined screen's id. */
export type ControlScreen = string
export const SERVER_SCREEN: ControlScreen = 'server'

/** What one screen shows about control. */
export interface ControlView {
  /** This screen's changes go through. */
  inControl: boolean
  /** The screen in control, by its computer's name; null when nobody else is (nothing shows). */
  holderName: string | null
  /** The holder is the server app's own window (a joined screen names it by the server's name). */
  holderIsServer?: boolean
  /** This screen had control and another screen took it (REQ-020 AC3). */
  lost: boolean
}

interface Joined { screenId: string; name: string; order: number }

interface FolderControl {
  holder: ControlScreen | null
  screens: Joined[]
  /** Screens whose control another took, until they hold it again. */
  lost: Set<ControlScreen>
  /** Joined screens whose window closed (still joined): never handed control. */
  away: Set<ControlScreen>
  /** Screens whose control another took (a take or a join) and that haven't handed over yet (rule 5). */
  owing: Set<ControlScreen>
}

export interface ControlDeps {
  /** A window of the server app shows the folder now. */
  serverShows(folder: string): boolean
  /** The server's computer name (named so on joined screens). */
  serverName(): string
}

export interface WorkspaceControl {
  /** Rule 1: `screenId` joined `folder` and takes control. */
  joined(folder: string, screenId: string, name: string): void
  /** Rule 3: the screen is gone (only a holder hands control on). */
  left(screenId: string): void
  /** Rule 3: the joined screen's window on `folder` closed, its app still running:
   *  it is away (a holder hands control on) until it takes control again. */
  away(folder: string, screenId: string): void
  /** Rule 2: take control of `folder` for `screen`. False when that screen isn't there. */
  take(folder: string, screen: ControlScreen): boolean
  /** The server app's windows changed (opened, closed, other folder): rule 3 for its side. */
  serverWindowsChanged(): void
  /** What `screen` shows for `folder`. */
  view(folder: string, screen: ControlScreen): ControlView
  /** Rule 4: whether `screen`'s changes to `folder` go through. */
  allows(folder: string, screen: ControlScreen): boolean
  /** Rule 5: whether `screen`'s handover goes through: once, after another took its control. */
  handOver(folder: string, screen: ControlScreen): boolean
  /** The folders whose control changed, until the returned stop. */
  subscribe(listener: (folder: string) => void): () => void
  /** The holder now (tests, logs). */
  holder(folder: string): ControlScreen | null
  /** `reporter` (one window of `screen`) has unsaved edits in exactly these editor panels of `folder`. */
  reportUnsaved(folder: string, screen: ControlScreen, reporter: string, panelIds: readonly string[]): void
  /** A window of `screen` closed: what it reported goes. */
  forgetUnsaved(screen: ControlScreen, reporter: string): void
  /** The screens other than `except` with unsaved edits in any of `panelIds`, named as `view` names them. */
  unsavedElsewhere(folder: string, panelIds: readonly string[], except: ControlScreen): UnsavedElsewhere[]
}

/** A screen with unsaved edits in some of the panels asked about. */
export interface UnsavedElsewhere {
  /** Its computer's name (the server's own windows: the server's name). */
  name: string
  /** The server app's own windows (a joined screen names them by the server's name). */
  isServer?: boolean
  /** Which of the panels asked about. */
  panelIds: string[]
}

/** The most panel ids one report keeps (a window never has this many unsaved editors). */
const MAX_REPORTED = 500

export function createWorkspaceControl(deps: ControlDeps): WorkspaceControl {
  const folders = new Map<string, FolderControl>()
  /** Per folder, per screen, per reporting window: its editor panels with unsaved edits. */
  const unsaved = new Map<string, Map<ControlScreen, Map<string, Set<string>>>>()
  const dropUnsaved = (folder: string, screen: ControlScreen) => {
    const key = folderKey(folder)
    unsaved.get(key)?.delete(screen)
    if (unsaved.get(key)?.size === 0) unsaved.delete(key)
  }
  const listeners = new Set<(folder: string) => void>()
  let order = 0

  const entry = (folder: string): FolderControl => {
    const key = folderKey(folder)
    let found = folders.get(key)
    if (!found) { found = { holder: null, screens: [], lost: new Set(), away: new Set(), owing: new Set() }; folders.set(key, found) }
    return found
  }
  const changed = (folder: string) => {
    for (const listener of listeners) {
      try { listener(folder) } catch { /* one view failing never stops the others */ }
    }
  }
  const setHolder = (state: FolderControl, next: ControlScreen | null) => {
    state.holder = next
    if (next) { state.lost.delete(next); state.away.delete(next); state.owing.delete(next) }
  }
  /** Rule 3: who gets control when its holder is gone. */
  const handOn = (folder: string, state: FolderControl) => {
    if (deps.serverShows(folder)) return setHolder(state, SERVER_SCREEN)
    const latest = state.screens.filter(s => !state.away.has(s.screenId)).sort((a, b) => b.order - a.order)[0]
    setHolder(state, latest ? latest.screenId : null)
  }
  const nameOf = (state: FolderControl, screen: ControlScreen | null): string | null => {
    if (!screen) return null
    if (screen === SERVER_SCREEN) return deps.serverName()
    return state.screens.find(s => s.screenId === screen)?.name ?? null
  }
  const present = (folder: string, state: FolderControl, screen: ControlScreen) =>
    screen === SERVER_SCREEN ? deps.serverShows(folder) : state.screens.some(s => s.screenId === screen)

  return {
    joined(folder, screenId, name) {
      const state = entry(folder)
      state.screens = state.screens.filter(s => s.screenId !== screenId)
      state.screens.push({ screenId, name, order: ++order })
      if (state.holder && state.holder !== screenId) state.owing.add(state.holder)
      setHolder(state, screenId)
      changed(folder)
    },
    left(screenId) {
      for (const [key, state] of folders) {
        if (!state.screens.some(s => s.screenId === screenId)) continue
        state.screens = state.screens.filter(s => s.screenId !== screenId)
        state.lost.delete(screenId)
        state.away.delete(screenId)
        state.owing.delete(screenId)
        if (state.holder === screenId) handOn(key, state)
        changed(key)
      }
      for (const key of [...unsaved.keys()]) dropUnsaved(key, screenId)
    },
    away(folder, screenId) {
      const state = folders.get(folderKey(folder))
      if (!state || !state.screens.some(s => s.screenId === screenId) || state.away.has(screenId)) return
      // Its window closed: the edits it held there are gone with it.
      dropUnsaved(folder, screenId)
      state.away.add(screenId)
      state.lost.delete(screenId)
      state.owing.delete(screenId)
      if (state.holder === screenId) handOn(folder, state)
      changed(folder)
    },
    take(folder, screen) {
      const state = entry(folder)
      if (!present(folder, state, screen)) return false
      if (state.holder === screen) return true
      if (state.holder) { state.lost.add(state.holder); state.owing.add(state.holder) }
      setHolder(state, screen)
      changed(folder)
      return true
    },
    serverWindowsChanged() {
      for (const [key, state] of folders) {
        const shows = deps.serverShows(key)
        if (!shows) state.owing.delete(SERVER_SCREEN)
        if (state.holder === SERVER_SCREEN && !shows) {
          state.lost.delete(SERVER_SCREEN)
          handOn(key, state)
          changed(key)
        } else if (state.holder === null && shows) {
          setHolder(state, SERVER_SCREEN)
          changed(key)
        } else if (!shows && state.lost.delete(SERVER_SCREEN)) {
          changed(key)
        }
      }
    },
    view(folder, screen) {
      const state = folders.get(folderKey(folder))
      // Only one screen (nobody joined): in control, nothing shows (AC5).
      if (!state || state.screens.length === 0 || !state.holder) return { inControl: true, holderName: null, lost: false }
      if (state.holder === screen) return { inControl: true, holderName: null, lost: false }
      return {
        inControl: false,
        holderName: nameOf(state, state.holder),
        ...(state.holder === SERVER_SCREEN ? { holderIsServer: true } : {}),
        lost: state.lost.has(screen),
      }
    },
    allows(folder, screen) {
      const state = folders.get(folderKey(folder))
      if (!state || state.screens.length === 0) return screen === SERVER_SCREEN || !state
      return state.holder === screen
    },
    handOver(folder, screen) {
      const state = folders.get(folderKey(folder))
      if (!state || !state.owing.has(screen) || state.holder === screen) return false
      state.owing.delete(screen)
      return true
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    holder(folder) {
      return folders.get(folderKey(folder))?.holder ?? null
    },
    reportUnsaved(folder, screen, reporter, panelIds) {
      const key = folderKey(folder)
      const ids = new Set(panelIds.filter(id => typeof id === 'string' && id.length > 0).slice(0, MAX_REPORTED))
      const byScreen = unsaved.get(key) ?? new Map<ControlScreen, Map<string, Set<string>>>()
      const byWindow = byScreen.get(screen) ?? new Map<string, Set<string>>()
      if (ids.size > 0) byWindow.set(reporter, ids)
      else byWindow.delete(reporter)
      if (byWindow.size > 0) byScreen.set(screen, byWindow)
      else byScreen.delete(screen)
      if (byScreen.size > 0) unsaved.set(key, byScreen)
      else unsaved.delete(key)
    },
    forgetUnsaved(screen, reporter) {
      for (const [key, byScreen] of [...unsaved]) {
        const byWindow = byScreen.get(screen)
        if (!byWindow?.delete(reporter)) continue
        if (byWindow.size === 0) dropUnsaved(key, screen)
      }
    },
    unsavedElsewhere(folder, panelIds, except) {
      const byScreen = unsaved.get(folderKey(folder))
      if (!byScreen) return []
      const state = folders.get(folderKey(folder))
      const asked = new Set(panelIds)
      const found: UnsavedElsewhere[] = []
      for (const [screen, byWindow] of byScreen) {
        if (screen === except) continue
        // A joined screen named only while it is there (it left: its reports went with it).
        const name = state ? nameOf(state, screen) : screen === SERVER_SCREEN ? deps.serverName() : null
        if (!name) continue
        const held = new Set<string>()
        for (const ids of byWindow.values()) for (const id of ids) if (asked.has(id)) held.add(id)
        if (held.size > 0) found.push({ name, ...(screen === SERVER_SCREEN ? { isServer: true } : {}), panelIds: [...held].sort() })
      }
      return found
    },
  }
}
