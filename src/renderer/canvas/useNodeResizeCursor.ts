// =============================================================================
// useNodeResizeCursor — node-body mousedown guard for CanvasNode.
//
// Resize is initiated entirely by the NodeResizeOverlay band that sits just
// OUTSIDE the panel border, so the panel interior is never a resize target and
// there is no edge-hover cursor to manage here anymore. This hook only keeps
// right-button mousedown from bubbling to the canvas for panels that handle
// their own right-button gestures.
// =============================================================================

import React, { useCallback } from 'react'
import { terminalBodyAtPress } from './terminalPointerTarget'

export function useNodeResizeCursor() {
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button === 2 && !terminalBodyAtPress(e.target as HTMLElement, e.clientX, e.clientY)) {
      e.stopPropagation()
    }
  }, [])

  return { handleMouseDown }
}
