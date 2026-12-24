// =============================================================================
// SwitcherOverlay — the Ctrl+Tab switcher's display (Phase 13 REQ-021 – REQ-024,
// Build Spec C-1 – C-4, C-6). A scrim over the canvas area, a glass card
// centred in it holding the name list beside the canvas map (the existing
// Minimap in popover form, INV-09). Mounted as the last child of
// [data-canvas-area] in CanvasPanel, never in a portal, and only once the
// store says the overlay is shown (after the 150 ms delay) for THIS canvas —
// so a quick tap never mounts it, and its data-browser-occluder never
// snapshots a browser for nothing. It never takes DOM focus (REQ-022.9).
// =============================================================================

import React, { useCallback, useMemo, useState } from 'react'
import Minimap from '../Minimap'
import { useT } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { switcherRowData } from '../../lib/canvas/switcherRows'
import { rowContextFor } from '../../lib/canvas/switcherRowContext'
import { resolveClickBehind } from './clickBehind'
import { SwitcherRow } from './SwitcherRow'
import { SWITCHER_LIST_PADDING, SWITCHER_LIST_WIDTH, SWITCHER_MAP_WIDTH, SWITCHER_ROW_HEIGHT, switcherRowsFit } from './switcherScale'
import { armPointer, closeAndActivateNode, commitSwitcher, firstItemIndexForNode, setHighlight, useSwitcherStore } from './switcherStore'

/** The glass material: the toolbar map card's, at higher opacity (Build Spec B.2). */
/** Stacking in `[data-canvas-area]`: above the toolbar (z-50). */
export const SWITCHER_Z_INDEX = 60
export const SWITCHER_CARD_BACKGROUND = 'color-mix(in srgb, var(--surface-2) 70%, transparent)'
export const SWITCHER_CARD_BACKDROP = 'blur(24px) saturate(1.5)'
export const SWITCHER_CARD_SHADOW = (s: number) =>
  `0 ${8 * s}px ${24 * s}px ${-6 * s}px var(--shadow-node), 0 ${30 * s}px ${70 * s}px ${-20 * s}px var(--shadow-node)`

interface SwitcherOverlayProps {
  canvasPanelId: string
}

export const SwitcherOverlay: React.FC<SwitcherOverlayProps> = ({ canvasPanelId }) => {
  const shown = useSwitcherStore((s) => s.open && s.overlayShown && s.canvasPanelId === canvasPanelId)
  if (!shown) return null
  return <SwitcherCard />
}

const SwitcherCard: React.FC = () => {
  const t = useT()
  const items = useSwitcherStore((s) => s.items)
  const highlight = useSwitcherStore((s) => s.highlight)
  const scale = useSwitcherStore((s) => s.scale)
  const canvasSize = useSwitcherStore((s) => s.canvasSize)
  const workspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const panels = useAppStore((s) => s.workspaces.find((ws) => ws.id === workspaceId)?.panels)
  const [hoverNodeId, setHoverNodeId] = useState<string | null>(null)

  const rows = useMemo(() => {
    const ctx = rowContextFor(workspaceId)
    return items.map((item) => {
      const panel = panels?.[item.panelId]
      return panel ? switcherRowData(item, panel, ctx) : { icon: { kind: 'favicon' as const }, title: item.panelId, locator: '' }
    })
  }, [items, panels, workspaceId])

  const px = (n: number) => n * scale
  const rowsFit = switcherRowsFit(canvasSize.height, scale)
  const listHeight = px(Math.min(items.length, rowsFit) * SWITCHER_ROW_HEIGHT + 2 * SWITCHER_LIST_PADDING)
  const mapWidth = px(SWITCHER_MAP_WIDTH)
  const mapHeight = canvasSize.width > 0 ? Math.round(mapWidth * canvasSize.height / canvasSize.width) : Math.round(mapWidth * 0.633)
  const highlightNodeId = items[highlight]?.nodeId ?? null

  // A press on the scrim lands on the canvas behind the card (REQ-021.5–7).
  // Acted on at mouseup: while the hold modifier is Control, Chromium turns the
  // press into mousedown → contextmenu → mouseup with no click (on macOS a
  // native Ctrl+click is a right-button press), so `click` would never come.
  const onScrimClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const root = event.currentTarget.parentElement
    const under = document.elementsFromPoint(event.clientX, event.clientY).filter((el) => !root || !root.contains(el))
    const resolution = resolveClickBehind(under, useSwitcherStore.getState().items)
    if (resolution.kind === 'commit') commitSwitcher(resolution.index)
    else if (resolution.kind === 'activate') closeAndActivateNode(resolution.nodeId)
  }, [])

  const onMapHover = useCallback((nodeId: string | null) => {
    if (nodeId && !useSwitcherStore.getState().pointerArmed) return
    setHoverNodeId(nodeId)
    if (!nodeId) return
    const index = firstItemIndexForNode(nodeId)
    if (index >= 0) setHighlight(index)
  }, [])

  const onMapClick = useCallback((nodeId: string) => {
    const index = firstItemIndexForNode(nodeId)
    if (index >= 0) commitSwitcher(index)
    else closeAndActivateNode(nodeId)
  }, [])

  return (
    <div
      data-testid="window-switcher"
      data-browser-occluder
      className="absolute inset-0"
      style={{ zIndex: SWITCHER_Z_INDEX }}
      // Nothing in the overlay is focusable, and a press must not move focus
      // out of the window underneath (REQ-022.9). A Ctrl+press is a context
      // menu gesture to the OS; the overlay owns it while it is up.
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}
      onPointerMoveCapture={armPointer}
    >
      <div data-switcher-scrim className="absolute inset-0" style={{ background: 'var(--canvas-backdrop-scrim)' }} onMouseUp={onScrimClick} onClick={onScrimClick} />
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div
          data-switcher-card
          className="flex items-stretch pointer-events-auto border border-subtle"
          style={{
            background: SWITCHER_CARD_BACKGROUND,
            backdropFilter: SWITCHER_CARD_BACKDROP,
            WebkitBackdropFilter: SWITCHER_CARD_BACKDROP,
            borderRadius: px(18),
            boxShadow: SWITCHER_CARD_SHADOW(scale),
          }}
        >
          <div
            role="listbox"
            aria-label={t('canvas:switcher.listLabel')}
            data-switcher-list
            className="overflow-y-auto overflow-x-hidden"
            style={{ width: px(SWITCHER_LIST_WIDTH), padding: px(SWITCHER_LIST_PADDING), scrollPaddingBlock: px(SWITCHER_LIST_PADDING), height: listHeight, boxSizing: 'border-box' }}
          >
            {items.map((item, index) => (
              <SwitcherRow
                key={item.key}
                row={rows[index]}
                highlighted={index === highlight}
                scale={scale}
                onPointerMove={() => { if (useSwitcherStore.getState().pointerArmed) setHighlight(index) }}
                onClick={() => commitSwitcher(index)}
              />
            ))}
          </div>
          <div
            data-switcher-map
            className="flex items-center border-l border-subtle"
            style={{ padding: `${px(8)}px ${px(10)}px` }}
          >
            <div style={{ width: mapWidth, height: mapHeight }}>
              <Minimap
                mode="popover"
                size={{ width: mapWidth, height: mapHeight }}
                highlightNodeId={highlightNodeId}
                hoverNodeId={hoverNodeId}
                onNodeHover={onMapHover}
                onNodeClick={onMapClick}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
