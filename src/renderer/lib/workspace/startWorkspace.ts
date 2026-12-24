// =============================================================================
// A test copy's start workspace (Remote Works Like Local REQ-020 AC1): the folder
// it opens when it has nothing to reopen stands where the untitled workspace stood,
// so it goes as that one went — dropped when another workspace is chosen before it
// was given a folder of its own. Only a test copy ever has one; it is this
// window's alone and never saved.
// =============================================================================

let startWorkspaceId: string | null = null

export function markStartWorkspace(id: string): void {
  startWorkspaceId = id
}

/** True for the start workspace while it still has its start folder. */
export function isStartWorkspace(id: string | undefined | null): boolean {
  return !!id && id === startWorkspaceId
}

/** It was given a folder of its own (or closed): from now on a workspace like any other. */
export function releaseStartWorkspace(id: string): void {
  if (startWorkspaceId === id) startWorkspaceId = null
}
