// =============================================================================
// releaseKeyboardToCanvas — hand keyboard control back to the canvas without
// moving the camera (Phase 13 REQ-010, also the tail of Cmd+1 in REQ-011).
//
// Three things make "the keyboard is on the canvas" true at once: DOM focus
// leaves the window's content, the canonical active panel becomes the canvas
// panel itself (so computeTerminalHasFocus and the bare-key shortcuts stand
// up again), and the store demotes the active window to selected-not-active
// so the next Cmd+Arrow has a reference and Enter can re-enter it.
// =============================================================================

import type { CanvasStore } from '../../stores/canvasStore'
import { getActiveCanvasPanelId } from '../workspace/canvasAccess'
import { setActivePanel } from '../activePanel'

export function releaseKeyboardToCanvas(canvas: Pick<CanvasStore, 'unfocus'>, canvasId = getActiveCanvasPanelId()): void {
  if (typeof document !== 'undefined') (document.activeElement as HTMLElement | null)?.blur?.()
  setActivePanel(canvasId)
  canvas.unfocus()
  claimCanvasKeyboard()
}

/** Only call after an action has actually taken keyboard ownership. */
export function claimCanvasKeyboard(): void {
  if (typeof document === 'undefined') return
  const active = document.activeElement as HTMLElement | null
  if (active?.tagName === 'WEBVIEW') active.blur()
  window.electronAPI?.canvasClaimKeyboard?.()
}
