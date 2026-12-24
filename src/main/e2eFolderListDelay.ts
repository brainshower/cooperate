// =============================================================================
// E2E only (CATE_E2E=1): each server folder list waits this long first
// (RUNTIME_E2E_FAULT `slowFolders`), so the folder browser's Loading can be seen.
// =============================================================================

let folderListMs = 0

export function setFolderListDelay(ms: number): void {
  folderListMs = process.env.CATE_E2E === '1' && Number.isFinite(ms) && ms > 0 ? ms : 0
}

/** Resolves after the set delay (at once when none is set). */
export function folderListDelay(): Promise<void> {
  return folderListMs ? new Promise(resolve => setTimeout(resolve, folderListMs)) : Promise.resolve()
}
