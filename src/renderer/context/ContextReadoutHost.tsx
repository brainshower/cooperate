import { flagBoxOwnsEscape } from './flag/flagStore'
// =============================================================================
// ContextReadoutHost — the floating readout's host, mounted in both shells
// beside SearchOverlayHost (REQ-025). It is an overlay, never a panel
// (INV-06): it takes no focus, traps no focus, clears no selection, and
// changes no active panel. Escape closes it, consuming that one press — from
// a Cate surface through the window listener below, and from a focused browser
// or extension guest through main's guest hook, which asks whether the readout
// is open (CONTEXT_READOUT_STATE) and sends CONTEXT_READOUT_CLOSE (REQ-025 AC3).
//
// Pinning (REQ-028) places a `contextReadout` panel with the workspace-search
// pin placement; a dock window routes the pin to the main window.
// =============================================================================

import React, { useEffect, useRef } from 'react'
import type { CaptureRecord } from '../../shared/contextCapture'
import { createPortal } from 'react-dom'
import { IS_MAC } from '../lib/platform'
import { MAC_CHROME_HEIGHT } from '../shells/MacWindowChrome'
import { useAppStore } from '../stores/appStore'
import { searchPinPlacement } from '../workspaceSearch/pinnedPlacement'
import { ContextReadout } from './ContextReadout'
import { clampFloatingPosition } from './floatingDrag'
import { adoptPinnedRecord, ensureCaptureBroadcastSubscribed, useCaptureStore } from './captureStore'
import { voiceController } from '../voice/voiceRuntime'

interface ContextReadoutHostProps {
  workspaceId: string
  routePinsToMain?: boolean
}

/** Windows/Linux draw a 28px custom title strip; macOS a 36px chrome row. */
const TITLE_STRIP_HEIGHT = IS_MAC ? MAC_CHROME_HEIGHT : 28
const TOP_OFFSET = 18

export function createPinnedReadout(workspaceId: string, pinToWorkspaceCanvas: boolean, record: CaptureRecord | null = useCaptureStore.getState().lastRecord): string | null {
  // GAP-027 (Matt, 2026-09-22): pinning leaves the previously active panel
  // active, so the next press captures what the user was looking at rather
  // than "readout focused — nothing captured" (REQ-021). `focus: false` adds
  // the node without focusing it. It is still the user's own pin, so when it
  // has to land outside the view the view moves just enough to show it, at the
  // current zoom (Matt, 2026-12-15 and 2026-12-16, Sections and Arranging).
  const pinned = searchPinPlacement(workspaceId, pinToWorkspaceCanvas, 'contextReadout')
  const placement = pinned?.target === 'canvas' ? { ...pinned, focus: false as const, reveal: 'pan' as const } : pinned
  const store = useAppStore.getState()
  const panelId = placement ? store.createContextReadout(workspaceId, undefined, placement) : store.createContextReadout(workspaceId)
  // The pinned readout is handed the record it was pinned from (REQ-028 AC3);
  // a panel restored by a layout load is not (AC8, GAP-018).
  if (panelId) adoptPinnedRecord(panelId, record)
  return panelId
}

export function ContextReadoutHost({ workspaceId, routePinsToMain = false }: ContextReadoutHostProps): React.JSX.Element | null {
  const floating = useCaptureStore((state) => state.floating)
  const closeFloating = useCaptureStore((state) => state.closeFloating)
  // Dragging the shell by its header (Matt, 2026-09-22). The anchored position
  // in C-1 is where the readout opens; once dragged it holds the dragged
  // position for the rest of the session, including across close/reopen.
  const position = useCaptureStore((state) => state.floatingPosition)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  // The live drag's teardown, or null when no drag is in flight. A ref, not
  // state: grabbing the header must not re-render the readout.
  const releaseDrag = useRef<(() => void) | null>(null)

  /** The shell element, which the wrapper holds as its only child. */
  const shellOf = (): HTMLElement | null => (wrapperRef.current?.firstElementChild as HTMLElement | null) ?? null

  const place = (point: { x: number; y: number }, shell: HTMLElement): void => {
    const box = shell.getBoundingClientRect()
    useCaptureStore.getState().setFloatingPosition(clampFloatingPosition(
      point,
      { width: box.width, height: box.height },
      { width: window.innerWidth, height: window.innerHeight },
      TITLE_STRIP_HEIGHT,
    ))
  }

  // The header starts a drag; the move and release live on the window so the
  // pointer may leave the shell. Buttons keep their own click (Pin, Close).
  const onHeaderMouseDown = (event: React.MouseEvent): void => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('button')) return
    const shell = shellOf()
    if (!shell) return
    const box = shell.getBoundingClientRect()
    const dx = event.clientX - box.left
    const dy = event.clientY - box.top
    const move = (moved: MouseEvent): void => {
      const target = shellOf()
      if (target) place({ x: moved.clientX - dx, y: moved.clientY - dy }, target)
    }
    const up = (): void => releaseDrag.current?.()
    releaseDrag.current?.()
    releaseDrag.current = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      releaseDrag.current = null
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  useEffect(() => () => releaseDrag.current?.(), [])

  // A window resize must not strand a dragged readout off screen.
  useEffect(() => {
    if (!position) return
    const onResize = (): void => {
      const shell = shellOf()
      if (shell) place(position, shell)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [position])

  useEffect(() => { ensureCaptureBroadcastSubscribed() }, [])

  // A pin made in a dock window lands in the main window (routePinsToMain).
  useEffect(() => {
    if (routePinsToMain) return
    return window.electronAPI.onContextReadoutPinFromDock?.((request) => {
      if (request.record) useCaptureStore.getState().seen(request.record)
      createPinnedReadout(request.workspaceId, true, request.record ?? null)
    })
  }, [routePinsToMain])

  // Main needs the open state so a guest's Escape closes the readout rather
  // than reaching the page; with it closed, Escape reaches the page (GAP-002).
  useEffect(() => {
    const api = window.electronAPI
    api?.contextReadoutState?.(floating !== null)
    if (!floating) return
    const unsubscribe = api?.onContextReadoutClose?.(() => useCaptureStore.getState().closeFloating())
    return () => { unsubscribe?.() }
  }, [floating])

  // Escape closes the floating readout and is consumed by that one press.
  // Keep one capture-phase listener for the host lifetime: replacing it on
  // every new capture leaves a cleanup/setup gap where the global Escape
  // ladder can clear the underlying preview selection.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || flagBoxOwnsEscape(event.target) || event.repeat || !useCaptureStore.getState().floating) return
      // A live recording owns Escape first (Phase 11 REQ-011 c5): it cancels the
      // recording and does nothing else, so the readout stays open.
      if (voiceController.getSnapshot().kind === 'recording') return
      event.preventDefault()
      event.stopPropagation()
      const selection = window.getSelection()
      const ranges = selection
        ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
        : []
      useCaptureStore.getState().closeFloating()
      // React's synchronous external-store update can clear a DOM Range whose
      // focus lives outside the selected preview. The readout is explicitly a
      // non-focus overlay, so restore the still-connected range after unmount.
      const restoreSelection = (): void => {
        if (!selection || ranges.length === 0 || !ranges.every((range) => range.startContainer.isConnected && range.endContainer.isConnected)) return
        selection.removeAllRanges()
        for (const range of ranges) selection.addRange(range)
      }
      restoreSelection()
      // Chromium may apply its native Escape selection update after keydown
      // propagation even though the event was prevented. Reassert once after
      // that native turn; the cloned range still points at the preview DOM.
      requestAnimationFrame(restoreSelection)
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

  if (!floating) return null

  const pin = (): void => {
    const record = floating
    if (routePinsToMain) void window.electronAPI.contextReadoutPinInMain({ record })
    else createPinnedReadout(workspaceId, false, record)
    closeFloating()
  }

  return createPortal(
    <div data-testid="context-readout-host" style={{ position: 'fixed', top: TITLE_STRIP_HEIGHT + TOP_OFFSET, right: 0, zIndex: 50, pointerEvents: 'none' }}>
      {/* INV-06 / REQ-027 AC3: a mousedown anywhere in the floating readout —
          not only on its three controls — never moves focus or clears the
          selection in the surface beneath (GAP-009). Wheel and scrollbar
          scrolling of the JSON block are unaffected. */}
      <div ref={wrapperRef} style={{ pointerEvents: 'auto', position: 'relative', top: 0, right: 0 }} onMouseDown={(event) => event.preventDefault()}>
        <ContextReadout
          record={floating}
          lifetime="floating"
          onPin={pin}
          onClose={closeFloating}
          onHeaderMouseDown={onHeaderMouseDown}
          shellStyle={position ? { left: position.x, top: position.y, right: 'auto' } : undefined}
        />
      </div>
    </div>,
    document.body,
  )
}
