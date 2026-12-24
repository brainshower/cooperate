// =============================================================================
// The first day is over (Remote Works Like Local Spec §7.5): `first-day-done` in
// this computer's data folder, set once the history and the first session were
// made from `recent-projects.json` and the saved server workspaces. Its being
// there is the mark, never what it holds, so nothing in it can be unreadable:
// a history or sessions file set aside later starts empty and never reads the
// old lists again.
// =============================================================================

import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import log from './logger'

export const FIRST_DAY_MARK_FILE = 'first-day-done'

function markPath(): string {
  return path.join(app.getPath('userData'), FIRST_DAY_MARK_FILE)
}

/** The first day's seed ran on this computer. */
export function firstDayDone(): boolean {
  try {
    return fs.existsSync(markPath())
  } catch {
    return false
  }
}

/** Mark the first day over. Never throws; a mark that can't be written is tried again at the next start. */
export function markFirstDayDone(): void {
  try {
    fs.writeFileSync(markPath(), '')
  } catch (error) {
    log.warn('[history] could not mark the first day done: %O', error)
  }
}
