/** What the E2E harness's `terminalStartupState` reports for a terminal panel:
 *  `ready` once its shell is running. A shell that ended (its connection
 *  dropped, phase 23 REQ-011 AC7) keeps its pty id but isn't ready. */
export function terminalStartupState(
  panelId: string,
  entry: { ptyId: string; alive: boolean } | undefined,
  error: string | null,
): { ready: boolean; panelId: string; ptyId: string | null; error: string | null; hasEntry: boolean } {
  const ptyId = entry?.ptyId || null
  return {
    ready: ptyId !== null && entry?.alive === true,
    panelId,
    ptyId,
    error,
    hasEntry: entry !== undefined,
  }
}
