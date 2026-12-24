// =============================================================================
// The workspace's running terminals, held in the server app's main (Always-On
// Server REQ-008, Spec §7.3): a terminal belongs to the workspace, not to the
// window or screen that opened it.
//
// Every terminal on this app's own back end is entered here, whoever started it:
// the app's own windows and the agent (ipc/terminal.ts `spawnTerminal`), or a
// joined screen (serve/screenRuntime.ts). Each keeps its recent output
// (replayBuffer.ts) and is known by its workspace folder and panel id, the two
// things every screen agrees on (each app names the workspace with its own id).
//
// This is the only place a terminal's output fans out to more than its starter:
// the starter receives its own output as before; any other screen that shows
// the terminal (a window opened again, a screen joining or rejoining) attaches
// here and gets the replay, then live output. Detaching never stops a terminal.
// =============================================================================

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { TerminalOutput, type Attached, type OutputEndReason, type OutputSink, type ReplayLimits } from './replayBuffer'

export interface TerminalPlace {
  /** The workspace folder on this computer. */
  folder: string
  panelId: string
}

/** How to reach a terminal's shell, for whoever started it on the back end
 *  without this app's own terminal records (a joined screen). */
export interface TerminalIo {
  write(data: string): void
  kill(): void
}

export interface HeldTerminal {
  id: string
  place?: TerminalPlace
  output: TerminalOutput
  io?: TerminalIo
}

export interface AttachedTerminal extends Attached {
  id: string
}

/** One spelling per folder: symlinks followed (a temp folder is /private/var on a Mac). */
export function folderKey(folder: string): string {
  const resolved = path.resolve(folder)
  try { return realpathSync.native(resolved) } catch { return resolved }
}

const placeKey = (place: TerminalPlace) => `${folderKey(place.folder)}\0${place.panelId}`

export interface TerminalHub {
  /** Enter terminal `id` before it starts, so a follower attached now misses nothing. */
  open(id: string): HeldTerminal
  /** Output of terminal `id` (entered on first output if not yet known). */
  output(id: string, data: string): void
  /** Terminal `id` ended: every follower is told (with why, when it ended
   *  because its back end's connection closed), and it is forgotten. */
  exit(id: string, exitCode: number, reason?: OutputEndReason): void
  /** Says where terminal `id` is shown (its folder and panel). A later terminal
   *  for the same panel replaces an earlier one there. `io` reaches its shell
   *  when this app's own terminal records don't know it (a screen started it). */
  place(id: string, place: TerminalPlace, io?: TerminalIo): void
  /** Type into terminal `id` through its `io`; false when it has none. */
  write(id: string, data: string): boolean
  /** Told each time a terminal is placed in a panel (a screen showing that
   *  panel with no terminal can follow it: Always-On Server Fixes REQ-022). */
  onPlaced(listener: (id: string, place: TerminalPlace) => void): () => void
  /** Stop terminal `id` through its `io` (its followers are told); false when it has none. */
  kill(id: string): boolean
  /** The running terminal shown in this panel, or null. */
  find(place: TerminalPlace): HeldTerminal | null
  get(id: string): HeldTerminal | null
  /** Follow the terminal shown in this panel: its replay, then live output. */
  attach(place: TerminalPlace, sink: OutputSink): AttachedTerminal | null
  /** Follow terminal `id`. */
  attachId(id: string, sink: OutputSink): AttachedTerminal | null
  list(folder?: string): HeldTerminal[]
  clear(): void
}

export function createTerminalHub(limits: Partial<ReplayLimits> = {}): TerminalHub {
  const byId = new Map<string, HeldTerminal>()
  const byPlace = new Map<string, string>()
  const placedListeners = new Set<(id: string, place: TerminalPlace) => void>()

  const entry = (id: string): HeldTerminal => {
    let held = byId.get(id)
    if (!held) {
      held = { id, output: new TerminalOutput(limits) }
      byId.set(id, held)
    }
    return held
  }

  const attachHeld = (held: HeldTerminal | null | undefined, sink: OutputSink): AttachedTerminal | null => {
    if (!held || held.output.exited) return null
    return { id: held.id, ...held.output.attach(sink) }
  }

  return {
    open: entry,
    output(id, data) { entry(id).output.write(data) },
    exit(id, exitCode, reason) {
      const held = byId.get(id)
      if (!held) return
      if (held.output.exited) { byId.delete(id); return }
      byId.delete(id)
      if (held.place && byPlace.get(placeKey(held.place)) === id) byPlace.delete(placeKey(held.place))
      held.output.end(exitCode, reason)
    },
    place(id, place, io) {
      const held = entry(id)
      if (io) held.io = io
      if (held.place && byPlace.get(placeKey(held.place)) === id) byPlace.delete(placeKey(held.place))
      held.place = { folder: folderKey(place.folder), panelId: place.panelId }
      byPlace.set(placeKey(place), id)
      const placed = held.place
      for (const listener of [...placedListeners]) {
        try { listener(id, placed) } catch { /* one listener's failure is its own */ }
      }
    },
    onPlaced(listener) {
      placedListeners.add(listener)
      return () => { placedListeners.delete(listener) }
    },
    find(place) {
      const id = byPlace.get(placeKey(place))
      return id ? byId.get(id) ?? null : null
    },
    write(id, data) {
      const held = byId.get(id)
      if (!held?.io || held.output.exited) return false
      held.io.write(data)
      return true
    },
    kill(id) {
      const held = byId.get(id)
      if (!held?.io) return false
      held.io.kill()
      return true
    },
    get: id => byId.get(id) ?? null,
    attach(place, sink) {
      const id = byPlace.get(placeKey(place))
      return attachHeld(id ? byId.get(id) : null, sink)
    },
    attachId: (id, sink) => attachHeld(byId.get(id), sink),
    list(folder) {
      const all = [...byId.values()]
      if (folder === undefined) return all
      const key = folderKey(folder)
      return all.filter(held => held.place?.folder === key)
    },
    clear() {
      byId.clear()
      byPlace.clear()
      placedListeners.clear()
    },
  }
}

/** This app's one hub. */
export const terminalHub: TerminalHub = createTerminalHub()
