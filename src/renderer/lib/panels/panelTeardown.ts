// =============================================================================
// teardownPanelContent — THE single decision point for what happens to a
// panel's window-local content (PTY, xterm, an artifact's unsent changes) when the panel leaves
// this window:
//   'close'    → the panel is gone for good: kill the PTY, dispose the xterm.
//   'transfer' → the panel moves to another window: release the xterm but KEEP
//                the PTY running (ownership migrates via the main process).
//   'restore'  → a rebuild of the same layout shows the panel again at once:
//                release the xterm, keep the PTY for the panel to show again
//                (stopped later if it can't).
// The dispose-vs-release choice is the difference between "terminal survives
// the move" and "user's process is killed" — never pick it at a call site.
// =============================================================================

import type { PanelType } from '../../../shared/types'
import { terminalRegistry } from '../terminal/terminalRegistry'
import { releaseViewerChanges } from '../../artifacts/viewerChanges'

export type PanelRemovalReason = 'close' | 'transfer' | 'restore'

/** Tear down a panel's window-local content per `reason`. Safe for any panel
 *  type: the terminal registry calls are no-ops for non-terminal ids, so a
 *  missing/unknown `panelType` (stale record) still cleans up correctly. */
export function teardownPanelContent(
  panelId: string,
  panelType: PanelType | undefined,
  reason: PanelRemovalReason,
): void {
  if (reason === 'close') {
    terminalRegistry.dispose(panelId)
  } else if (reason === 'restore') {
    terminalRegistry.releaseForRestore(panelId)
  } else {
    terminalRegistry.release(panelId)
  }
  // An artifact viewer's unsent changes: asked about before a close, and
  // carried in the transfer snapshot on a move (Artifacts REQ-030). Either
  // way they are no longer this window's. A no-op for any other panel.
  releaseViewerChanges(panelId)
}
