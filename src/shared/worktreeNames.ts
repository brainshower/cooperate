// =============================================================================
// A new worktree's branch and folder, from the name a person or the agent gave
// it. One rule for the window (useWorktreeActions.ts) and for main with no
// window (workspaceModel/windowless.ts).
// =============================================================================

import { PROJECT_DIR } from './brandFolders'

/** Turn free-text ("fix the login bug") into a valid branch name
 *  ("fix-the-login-bug") while leaving deliberate branch paths ("feat/x") be. */
export function toBranchName(input: string): string {
  return input
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w./-]+/g, '')
    .replace(/^-+|-+$/g, '')
}

/** Worktrees live inside the project at <repo>/.cooperate/worktrees/<branch-slug>.
 *  The worktree-add handler drops a `*` .gitignore in that folder so the
 *  checkouts never show up as untracked noise in the parent repo. */
export function worktreePathFor(repoRoot: string, branch: string): string {
  const trimmed = repoRoot.replace(/[/\\]+$/, '')
  const slug = branch.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'wt'
  return `${trimmed}/${PROJECT_DIR}/worktrees/${slug}`
}
