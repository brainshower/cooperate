// =============================================================================
// This computer's last three sessions (Remote Works Like Local REQ-025, Spec
// §7.5): which workspaces were open in which windows, each window's selected
// workspace and its place. A session is saved when CoOperate quits or its last
// main window closes, whichever comes first (AC1): a second save in the same
// ending replaces the first instead of adding one, and an empty session (no
// workspace open) is never saved. On the first day, what was open becomes the
// first previous session (AC5).
//
// The rules are pure: the store and the capture are workspaceSessionsWiring.ts.
// =============================================================================

import { englishT } from '../shared/i18n'
import { MAX_SESSIONS, type SavedSession, type SessionWindow } from '../shared/workspaceChooser'

export const WORKSPACE_SESSIONS_FILE = 'sessions.json'

export interface WorkspaceSessionsFile {
  /** The first-day session was made (AC5). */
  seeded: boolean
  /** Newest first, at most MAX_SESSIONS. */
  sessions: SavedSession[]
}

export const EMPTY_WORKSPACE_SESSIONS: WorkspaceSessionsFile = { seeded: false, sessions: [] }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function asBounds(value: unknown): SessionWindow['bounds'] | undefined {
  if (!isRecord(value)) return undefined
  const { x, y, width, height } = value
  if (![x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n))) return undefined
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}

function asWindow(value: unknown): SessionWindow | null {
  if (!isRecord(value) || !Array.isArray(value.workspaces)) return null
  const workspaces = [...new Set(value.workspaces.filter((root): root is string => typeof root === 'string' && !!root))]
  if (!workspaces.length) return null
  const selected = typeof value.selected === 'string' && workspaces.includes(value.selected) ? value.selected : undefined
  const bounds = asBounds(value.bounds)
  return { workspaces, ...(typeof value.front === 'string' ? { front: value.front } : {}), ...(selected ? { selected } : {}), ...(bounds ? { bounds } : {}) }
}

/** The file's shape, checked; throws on a file that isn't one (the store quarantines it). */
export function normalizeWorkspaceSessions(parsed: unknown): WorkspaceSessionsFile {
  if (!isRecord(parsed) || !Array.isArray(parsed.sessions)) throw new TypeError(englishT('main:errors.sessionsInvalid'))
  const sessions: SavedSession[] = []
  for (const raw of parsed.sessions) {
    if (!isRecord(raw) || typeof raw.savedAt !== 'number' || !Array.isArray(raw.windows)) continue
    const windows = raw.windows.map(asWindow).filter((window): window is SessionWindow => !!window)
    if (windows.length) sessions.push({ savedAt: raw.savedAt, windows })
  }
  return { seeded: parsed.seeded === true, sessions: sessions.slice(0, MAX_SESSIONS) }
}

/** The windows that hold a workspace, deduplicating legacy groups while retaining explicit views. */
function cleanWindows(windows: SessionWindow[]): SessionWindow[] {
  const seen = new Set<string>()
  const kept: SessionWindow[] = []
  for (const window of windows) {
    const workspaces = window.workspaces.filter(root => !!root && (window.front !== undefined || !seen.has(root)))
    for (const root of workspaces) seen.add(root)
    if (!workspaces.length) continue
    const selected = window.selected && workspaces.includes(window.selected) ? window.selected : undefined
    kept.push({ workspaces, ...(window.front ? { front: window.front } : {}), ...(selected ? { selected } : {}), ...(window.bounds ? { bounds: window.bounds } : {}) })
  }
  return kept
}

/**
 * Keep a session (AC1). Empty: nothing is saved. `sameEnding` (a save already made
 * since the last workspace was opened, e.g. the last window closed and then the
 * quit): the first save of that ending wins, and nothing is added.
 */
export function keepSession(file: WorkspaceSessionsFile, session: SavedSession, sameEnding: boolean): WorkspaceSessionsFile {
  const windows = cleanWindows(session.windows)
  if (sameEnding || !windows.length) return file
  return { ...file, sessions: [{ savedAt: session.savedAt, windows }, ...file.sessions].slice(0, MAX_SESSIONS) }
}

/** Workspaces that are gone (a forgotten server's, REQ-018 AC2) leave every
 *  session; a window or session left with none goes too. */
export function sessionsWithout(file: WorkspaceSessionsFile, gone: (rootPath: string) => boolean): WorkspaceSessionsFile {
  let changed = false
  const sessions: SavedSession[] = []
  for (const session of file.sessions) {
    const windows = cleanWindows(session.windows.map(window => {
      const workspaces = window.workspaces.filter(root => !gone(root))
      if (workspaces.length !== window.workspaces.length) changed = true
      return { ...window, workspaces }
    }))
    if (windows.length) sessions.push({ ...session, windows })
  }
  return changed ? { ...file, sessions } : file
}

/** The first day (AC5): what was open becomes the first previous session.
 *  Idempotent: a seeded file is returned unchanged. */
export function seedSessions(file: WorkspaceSessionsFile, firstDay: SavedSession | null): WorkspaceSessionsFile {
  if (file.seeded) return file
  const seeded = { ...file, seeded: true }
  return firstDay ? keepSession(seeded, firstDay, false) : seeded
}
