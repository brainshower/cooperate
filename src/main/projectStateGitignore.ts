// =============================================================================
// One .gitignore for the whole .cooperate/ dir.
//
// Only workspace.json is meant to be shared/committed; everything else under
// .cooperate/ is machine-local — session.json, the *.tmp/*.bak atomic-write scratch
// files, the cate-agent dir (sessions + the auth.json copy), and worktrees. A
// single ignore-all-but-workspace rule covers all of it, so the subsystems that
// create .cooperate/ (project state, agent dir, worktrees) all funnel through here
// instead of dropping their own per-dir .gitignore.
// =============================================================================

import fsp from 'fs/promises'
import path from 'path'
import { BRAND } from '../shared/brand'
import { AGENT_DIR } from '../shared/brandFolders'

/** The single ignore-all-but-workspace rule for `.cooperate/.gitignore`. Exported so
 *  the remote project-state path can write the same file on the runtime. */
export const CATE_GITIGNORE_CONTENT = `# ${BRAND.name} project-local state. Only workspace.json is shared; everything else
# (session state, backups, the ${AGENT_DIR} dir, and worktrees) stays local.
*
!.gitignore
!workspace.json
`
const CONTENT = CATE_GITIGNORE_CONTENT

/** Ensure <cateDir>/.gitignore exists. Best-effort and write-once: an existing
 *  file (e.g. one the user customised) is left untouched. */
export async function ensureCateGitignore(cateDir: string): Promise<void> {
  try {
    await fsp.mkdir(cateDir, { recursive: true })
    await fsp.writeFile(path.join(cateDir, '.gitignore'), CONTENT, { flag: 'wx' })
  } catch {
    /* already exists, or dir not writable — nothing to do */
  }
}
