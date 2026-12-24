// =============================================================================
// Folder names from the brand registry (REQ-002..REQ-004). Every path that
// names the project folder, the agent subfolder or the per-user home folder
// builds on these, so a rename is one edit in resources/brand/brand.json.
// =============================================================================

import { BRAND } from './brand'

/** The per-project state folder: `<project>/<PROJECT_DIR>/`. */
export const PROJECT_DIR = BRAND.pinned.projectDirName

/** The agent's subfolder inside the project folder, the home folder and the
 *  app data folder. */
export const AGENT_DIR = BRAND.pinned.agentDirName

/** The per-user folder: `~/<HOME_DIR>/`, on this Mac and on SSH/WSL hosts. */
export const HOME_DIR = BRAND.pinned.homeDirName

/** `<PROJECT_DIR>/<AGENT_DIR>`, project-relative with `/` separators. */
export const PROJECT_AGENT_DIR = `${PROJECT_DIR}/${AGENT_DIR}`

/** A folder name made safe to embed in a RegExp source. */
export function regexpLiteral(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
