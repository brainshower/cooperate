// =============================================================================
// The latest copy of each coding-agent run a joined server sent this app
// (Always-On Server REQ-007 AC2, Phase A): the server sends every run of the
// workspace when the join starts and each change after, once. A window that
// loads later (a reload, a second window) asks for these, so it shows each run
// as it stands now, not only after the run's next change.
// =============================================================================

import type { CodingAgentRun, CodingAgentRunStatus } from '../../shared/codingAgentRuns'

/** Per joined server (runtime id): per run's panel, the run's last copy. */
const copies = new Map<string, Map<string, { run: CodingAgentRun; status?: CodingAgentRunStatus }>>()

/** Keep `run`'s copy as a joined server sent it. */
export function noteJoinedRun(runtimeId: string, run: CodingAgentRun, status?: CodingAgentRunStatus): void {
  if (!run || typeof run.panelId !== 'string') return
  const runs = copies.get(runtimeId) ?? new Map()
  runs.set(run.panelId, { run, ...(status !== undefined ? { status } : {}) })
  copies.set(runtimeId, runs)
}

/** A new join with that server sends every run again: drop what was kept. */
export function forgetJoinedRuns(runtimeId: string): void {
  copies.delete(runtimeId)
}

/** Every kept copy, in this app's workspace ids (`workspaceIdOf` gives the
 *  workspace a joined server's runtime id is; none: its runs aren't shown). */
export function joinedRunCopies(workspaceIdOf: (runtimeId: string) => string | undefined): Array<{ workspaceId: string; run: CodingAgentRun; status?: CodingAgentRunStatus }> {
  const out: Array<{ workspaceId: string; run: CodingAgentRun; status?: CodingAgentRunStatus }> = []
  for (const [runtimeId, runs] of copies) {
    const workspaceId = workspaceIdOf(runtimeId)
    if (!workspaceId) continue
    for (const copy of runs.values()) out.push({ workspaceId, ...copy })
  }
  return out
}
