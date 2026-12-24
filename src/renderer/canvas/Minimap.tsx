import { perfCount } from '../lib/perf/perfClient'
// =============================================================================
// Minimap — Bird's-eye overview of all panels on the canvas.
// =============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useCanvasStoreContext, useCanvasStoreApi, shallow } from '../stores/CanvasStoreContext'
import { useT } from '../i18n'
import { useWorkspacePanels, useAppStore } from '../stores/appStore'
import { useAgentInfoByPanel } from '../hooks/useAgentPanelInfo'
import { useUIStateStore } from '../stores/uiStateStore'
import { useWorktreeMembership } from './worktree/useWorktreeMembership'
import { activeDockPanelId } from '../../shared/collectPanelIds'
import { sectionRect } from '../../shared/canvasSections'
import type { Rect } from '../../shared/types'
import { panelIconFor } from '../panels/panelIcons'
import { boundsOf, frameTarget } from '../stores/canvas/focusFraming'
import { overlayBounds } from './minimapLayout'
import { MinimapTarget, MinimapWindow } from './MinimapTarget'
import { SELECTION_RING } from './useCanvasNodeStyle'

// Default minimap size lives in DEFAULT_UI_STATE (shared/types); the floating
// size is restored from ui-state.json.
const MINIMAP_MIN_WIDTH = 120
const MINIMAP_MIN_HEIGHT = 90
const MINIMAP_MAX_WIDTH = 600
const MINIMAP_MAX_HEIGHT = 500
const MINIMAP_PADDING = 10
const MINIMAP_GAP = 12

type Corner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'
// Minimap placement persists in ui-state.json via the UI-state store (loaded on
// launch, before the canvas mounts). These read the current store value.
const loadCorner = (): Corner => useUIStateStore.getState().minimapCorner
const loadSize = (): { w: number; h: number } => useUIStateStore.getState().minimapSize

// Map a panel type to a themed CSS variable so the minimap follows the active
// theme. Falls back to a generic surface accent for unknown types.
function themedPanelColor(panelType: string, toolbar = false): string {
  if (toolbar && panelType === 'cateAgent') return 'rgb(var(--agent-rgb))'
  switch (panelType) {
    case 'terminal':
    case 'browser':
    case 'editor':
    case 'canvas':
      return `var(--panel-${panelType})`
    default:
      return 'var(--text-muted)'
  }
}

/** The hover outline for a map rect under the pointer (Build Spec C-6). */
export const MINIMAP_HOVER_RING = '0 0 0 1.5px var(--text-secondary)'

interface MinimapProps {
  mode?: 'floating' | 'popover'
  toolbarCorner?: Corner
  // Phase 13 REQ-024 — inputs the switcher gives its map. All optional; absent,
  // the floating and toolbar uses are unchanged (click-to-centre, pan, 218×158).
  /** The window holding the highlighted item: drawn with the canvas selection ring. */
  highlightNodeId?: string | null
  /** The window under the pointer: drawn with a thin outline in the secondary text colour. */
  hoverNodeId?: string | null
  /** Pointer reporting; when given (either), rect mousedown and the background
   *  pan are replaced by these callbacks. */
  onNodeHover?: (nodeId: string | null) => void
  onNodeClick?: (nodeId: string) => void
  /** Overrides popover form's fixed 218×158, for layout and the world→map scale. */
  size?: { width: number; height: number }
}

const Minimap: React.FC<MinimapProps> = ({ mode = 'floating', toolbarCorner, highlightNodeId = null, hoverNodeId = null, onNodeHover, onNodeClick, size: sizeOverride }) => {
  const t = useT()
  const pointerDriven = onNodeHover !== undefined || onNodeClick !== undefined
  const sections = useCanvasStoreContext(s => toolbarCorner ? s.sections : undefined)
  const nodeList = useCanvasStoreContext((s) => { perfCount('minimapNodeValues'); return Object.values(s.nodes) }, shallow)
  // NOTE: viewportOffset is intentionally NOT subscribed via React here.
  // The viewport rect div is updated imperatively via canvasApi.subscribe
  // so panning never triggers a Minimap re-render.
  const zoomLevel = useCanvasStoreContext((s) => s.zoomLevel)
  const containerSize = useCanvasStoreContext(
    (s) => s.containerSize,
    (a, b) => a.width === b.width && a.height === b.height,
  )
  const panels = useWorkspacePanels()
  // Agent logos are keyed by panelId, scoped to the selected workspace — same
  // scope `useWorkspacePanels()` reads from, so they line up with the nodes.
  const workspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const agentInfoByPanel = useAgentInfoByPanel(workspaceId)
  // Worktree membership: which nodes belong to which parallel branch, and in
  // what color. Empty (no outlines drawn) unless the workspace has 2+ worktrees
  // — same gate the canvas terrace uses, so the minimap never disagrees.
  const { groups } = useWorktreeMembership()
  // nodeId → worktree color, so each node rect can carry its branch color.
  const nodeColorById = useMemo(() => {
    const map: Record<string, string> = {}
    for (const g of groups) for (const id of g.nodeIds) map[id] = g.color
    return map
  }, [groups])
  const canvasApi = useCanvasStoreApi()
  const minimapRef = useRef<HTMLDivElement>(null)
  // Ref to the viewport indicator div — updated imperatively on pan
  const viewportRectRef = useRef<HTMLDivElement>(null)
  // Stable ref for minimap layout params so the subscription callback always
  // reads fresh values without needing to re-subscribe.
  const layoutRef = useRef({
    worldMinX: 0, worldMinY: 0, scale: 1, insetX: MINIMAP_PADDING, insetY: MINIMAP_PADDING,
    zoomLevel: 1, containerWidth: 0, containerHeight: 0,
  })
  const [corner, setCorner] = useState<Corner>(loadCorner)
  const [size, setSize] = useState<{ w: number; h: number }>(loadSize)
  const MINIMAP_WIDTH = mode === 'popover' ? (sizeOverride?.width ?? 218) : size.w
  const MINIMAP_HEIGHT = mode === 'popover' ? (sizeOverride?.height ?? 158) : size.h

  const sizeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cornerDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const startW = size.w
    const startH = size.h
    // Resize handle sits on the corner pointing toward canvas center (opposite of `corner`).
    // Dragging that corner away from the minimap's anchored corner grows it.
    const signX = corner.endsWith('right') ? -1 : 1 // anchored right → grow when moving left
    const signY = corner.startsWith('bottom') ? -1 : 1 // anchored bottom → grow when moving up
    const handleMove = (ev: MouseEvent) => {
      const dx = (ev.clientX - startX) * signX
      const dy = (ev.clientY - startY) * signY
      const w = Math.max(MINIMAP_MIN_WIDTH, Math.min(MINIMAP_MAX_WIDTH, startW + dx))
      const h = Math.max(MINIMAP_MIN_HEIGHT, Math.min(MINIMAP_MAX_HEIGHT, startH + dy))
      setSize({ w, h })
      if (sizeDebounceRef.current) clearTimeout(sizeDebounceRef.current)
      sizeDebounceRef.current = setTimeout(() => {
        useUIStateStore.getState().setUIState('minimapSize', { w, h })
      }, 500)
    }
    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
  }, [size.w, size.h, corner])

  const handleDragHandleMouseDown = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const handleMove = (ev: MouseEvent) => {
      const cw = containerSize.width
      const ch = containerSize.height
      const right = ev.clientX > cw / 2
      const bottom = ev.clientY > ch / 2
      const next: Corner = `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}` as Corner
      setCorner((prev) => {
        if (prev === next) return prev
        if (cornerDebounceRef.current) clearTimeout(cornerDebounceRef.current)
        cornerDebounceRef.current = setTimeout(() => {
          useUIStateStore.getState().setUIState('minimapCorner', next)
        }, 500)
        return next
      })
    }
    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
  }, [containerSize.width, containerSize.height])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    // Inside the switcher the map reports; it never pans (REQ-021.4).
    if (pointerDriven) { e.preventDefault(); return }
    if (!minimapRef.current) return
    // Capture world bounds + scale ONCE at drag start so the mapping stays linear
    // for the whole drag — otherwise each mousemove re-derives bounds that include
    // the current viewport, which shifts the scale and makes motion accelerate.
    const { worldMinX, worldMinY, scale, insetX, insetY } = layoutRef.current
    const rect = minimapRef.current.getBoundingClientRect()

    const navigate = (clientX: number, clientY: number) => {
      const state = canvasApi.getState()
      const canvasX = (clientX - rect.left - insetX) / scale + worldMinX
      const canvasY = (clientY - rect.top - insetY) / scale + worldMinY
      state.setViewportOffset({
        x: state.containerSize.width / 2 - canvasX * state.zoomLevel,
        y: state.containerSize.height / 2 - canvasY * state.zoomLevel,
      })
    }

    navigate(e.clientX, e.clientY)
    const handleMove = (ev: MouseEvent) => navigate(ev.clientX, ev.clientY)
    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
  }, [canvasApi, pointerDriven])

  // Imperatively update the viewport rect on pan — no React re-render needed.
  useEffect(() => {
    const unsubscribe = canvasApi.subscribe((state, prev) => {
      if (state.viewportOffset === prev.viewportOffset) return
      const el = viewportRectRef.current
      if (!el) return
      const { worldMinX, worldMinY, scale, insetX, insetY, zoomLevel, containerWidth, containerHeight } = layoutRef.current
      const vpL = -state.viewportOffset.x / zoomLevel
      const vpT = -state.viewportOffset.y / zoomLevel
      el.style.left = `${insetX + (vpL - worldMinX) * scale}px`
      el.style.top = `${insetY + (vpT - worldMinY) * scale}px`
      el.style.width = `${(containerWidth / zoomLevel) * scale}px`
      el.style.height = `${(containerHeight / zoomLevel) * scale}px`
    })
    return unsubscribe
  }, [canvasApi])

  const contentBounds = useMemo(() => boundsOf(sections?.length
    ? [...nodeList, ...sections.map(sectionRect)] : nodeList), [nodeList, sections])

  // A single click can change the z order and camera. Keep targets under the
  // pointer for the second click, even when the old viewport extended past them.
  const toolbarView = useMemo(() => {
    const offset = canvasApi.getState().viewportOffset
    return { x: -offset.x / zoomLevel, y: -offset.y / zoomLevel,
      width: containerSize.width / zoomLevel, height: containerSize.height / zoomLevel }
  }, [canvasApi, zoomLevel, containerSize])
  if (!contentBounds) return null
  const { x: minX, y: minY } = contentBounds.origin
  const maxX = minX + contentBounds.size.width
  const maxY = minY + contentBounds.size.height
  const current = canvasApi.getState().viewportOffset
  const vpLeft0 = toolbarCorner ? toolbarView.x : -current.x / zoomLevel
  const vpTop0 = toolbarCorner ? toolbarView.y : -current.y / zoomLevel
  const vpRight0 = vpLeft0 + toolbarView.width
  const vpBottom0 = vpTop0 + toolbarView.height

  const worldMinX = Math.min(minX, vpLeft0) - 100
  const worldMinY = Math.min(minY, vpTop0) - 100
  const worldMaxX = Math.max(maxX, vpRight0) + 100
  const worldMaxY = Math.max(maxY, vpBottom0) + 100

  const worldW = worldMaxX - worldMinX
  const worldH = worldMaxY - worldMinY

  // Scale to fit minimap
  const innerW = MINIMAP_WIDTH - MINIMAP_PADDING * 2
  // Leave the pinned 44px toggle clear at either edge.
  const reserved = toolbarCorner ? 34 : 0
  const insetY = MINIMAP_PADDING + (toolbarCorner?.startsWith('top') ? reserved : 0)
  const innerH = MINIMAP_HEIGHT - MINIMAP_PADDING * 2 - reserved
  const scale = Math.min(innerW / worldW, innerH / worldH)

  const insetX = toolbarCorner ? (MINIMAP_WIDTH - worldW * scale) / 2 : MINIMAP_PADDING
  const toMiniX = (x: number) => insetX + (x - worldMinX) * scale
  const toMiniY = (y: number) => insetY + (y - worldMinY) * scale

  // Initial viewport rect position (for render)
  const vpRectLeft = toMiniX(-current.x / zoomLevel)
  const vpRectTop = toMiniY(-current.y / zoomLevel)
  const vpRectWidth = (containerSize.width / zoomLevel) * scale
  const vpRectHeight = (containerSize.height / zoomLevel) * scale

  // Keep layoutRef up to date so the imperative subscription always has fresh values
  layoutRef.current = {
    worldMinX,
    worldMinY,
    insetX,
    insetY,
    scale,
    zoomLevel,
    containerWidth: containerSize.width,
    containerHeight: containerSize.height,
  }

  function frame(rect: Rect, heading = false) {
    const state = canvasApi.getState()
    canvasApi.setState({ suppressAutoFocus: true })
    state.animateCameraTo(frameTarget(rect, state.containerSize, heading))
  }

  function center(rect: Rect) {
    const state = canvasApi.getState()
    state.setViewportOffset({
      x: state.containerSize.width / 2 - (rect.origin.x + rect.size.width / 2) * state.zoomLevel,
      y: state.containerSize.height / 2 - (rect.origin.y + rect.size.height / 2) * state.zoomLevel,
    })
  }

  const isPopover = mode === 'popover'

  return (
    <div
      ref={minimapRef}
      style={{
        ...(isPopover
          ? { position: 'relative' as const, width: '100%', height: '100%' }
          : {
              position: 'absolute' as const,
              ...(corner.startsWith('bottom') ? { bottom: MINIMAP_GAP } : { top: MINIMAP_GAP }),
              ...(corner.endsWith('right') ? { right: MINIMAP_GAP } : { left: MINIMAP_GAP }),
              opacity: 0.7,
              zIndex: 20,
              width: MINIMAP_WIDTH,
              height: MINIMAP_HEIGHT,
            }),
        backgroundColor: isPopover ? 'transparent' : 'var(--surface-2)',
        borderRadius: isPopover ? 6 : 8,
        border: isPopover ? 'none' : `1px solid var(--border-subtle)`,
        overflow: 'hidden',
        cursor: pointerDriven ? 'default' : 'crosshair',
      }}
      onMouseDown={handleMouseDown}
      onDoubleClick={sections?.length ? e => {
        e.stopPropagation()
        const box = e.currentTarget.getBoundingClientRect()
        const x = worldMinX + (e.clientX - box.left - insetX) / scale
        const y = worldMinY + (e.clientY - box.top - insetY) / scale
        const hit = sections.find(({ bounds: b }) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)
        if (hit) frame(sectionRect(hit), true)
      } : undefined}
      onMouseLeave={pointerDriven ? () => onNodeHover?.(null) : undefined}
    >
      {/* Resize handle — on the inner corner (pointing toward canvas center). Hidden in popover mode. */}
      {!isPopover && (
        <div
          onMouseDown={handleResizeMouseDown}
          title={t('canvas:minimap.resize')}
          style={{
            position: 'absolute',
            ...(corner.startsWith('bottom') ? { top: 0 } : { bottom: 0 }),
            ...(corner.endsWith('right') ? { left: 0 } : { right: 0 }),
            width: 14,
            height: 14,
            cursor: (corner === 'bottom-right' || corner === 'top-left') ? 'nwse-resize' : 'nesw-resize',
            zIndex: 3,
          }}
        />
      )}

      {/* Drag handle — on the outer corner (against the screen edge). Hidden in popover mode. */}
      {!isPopover && (
        <div
          onMouseDown={handleDragHandleMouseDown}
          title={t('canvas:minimap.move')}
          style={{
            position: 'absolute',
            ...(corner.startsWith('bottom') ? { bottom: 2 } : { top: 2 }),
            ...(corner.endsWith('right') ? { right: 2 } : { left: 2 }),
            width: 14,
            height: 14,
            borderRadius: 3,
            cursor: 'grab',
            zIndex: 2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            fontSize: 10,
            lineHeight: 1,
            userSelect: 'none',
          }}
        // eslint-disable-next-line i18next/no-literal-string -- grip glyph
        >⠿</div>
      )}

      {/* Node rectangles */}
      {nodeList.map((node) => {
        const panelId = activeDockPanelId(node.dockLayout)
        const panel = panelId ? panels?.[panelId] : undefined
        // eslint-disable-next-line i18next/no-literal-string -- panel type ID
        const type = panel?.type || 'terminal'
        const rectW = Math.max(node.size.width * scale, 2)
        const rectH = Math.max(node.size.height * scale, 2)
        // Show the agent logo when an agent is open in this panel's terminal.
        const agentLogo = panelId ? agentInfoByPanel[panelId]?.logo ?? null : null
        const iconSize = Math.min(rectW, rectH) - 2
        // Outline the rect in its worktree color (if any) so each panel reads
        // as belonging to a branch. In the switcher, the selection ring marks
        // the highlighted window (replacing a worktree ring while highlighted)
        // and a thin outline marks the hovered one; both on one rect → ring only.
        const worktreeColor = nodeColorById[node.id]
        const highlighted = highlightNodeId === node.id
        const hovered = hoverNodeId === node.id && !highlighted
        const ring = highlighted ? SELECTION_RING : hovered ? MINIMAP_HOVER_RING : worktreeColor ? `0 0 0 2px ${worktreeColor}` : undefined
        const style: React.CSSProperties = {
          left: toMiniX(node.origin.x),
          top: toMiniY(node.origin.y),
          width: rectW,
          height: rectH,
          backgroundColor: themedPanelColor(type, !!toolbarCorner),
          boxShadow: ring,
          borderRadius: 1,
        }
        const logo = agentLogo && iconSize >= 6 && (
          <img
            src={agentLogo}
            alt=""
            draggable={false}
            style={{
              width: Math.min(iconSize, 16),
              height: Math.min(iconSize, 16),
              objectFit: 'contain',
              pointerEvents: 'none',
            }}
          />
        )
        if (toolbarCorner && panel) {
          const Icon = panelIconFor(panel)
          const side = Math.min(16, Math.floor(iconSize) - 2)
          return (
            <MinimapWindow key={node.id} data-minimap-node={node.id} panel={panel} workspaceId={workspaceId ?? undefined}
              className="absolute box-border flex items-center justify-center overflow-hidden cursor-pointer hover:outline hover:outline-1 hover:outline-white focus-visible:z-[4]"
              style={{ ...style, color: 'var(--surface-0)', padding: 0 }}
              onClick={() => canvasApi.getState().focusAndCenter(node.id)}
              frame={() => frame(node)}>
              {logo || (Icon && side >= 10 && <Icon size={side} />)}
            </MinimapWindow>
          )
        }
        return (
          <div
            key={node.id}
            className="absolute box-border flex items-center justify-center overflow-hidden cursor-pointer"
            data-minimap-node={node.id}
            onMouseDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              // In the switcher the click is reported at mouseup: a Ctrl+press
              // yields no click event, and acting at mousedown would unmount
              // the overlay before the contextmenu it must swallow.
              if (pointerDriven) return
              canvasApi.getState().focusAndCenter(node.id)
            }}
            onMouseUp={pointerDriven ? (e) => { e.stopPropagation(); onNodeClick?.(node.id) } : undefined}
            onPointerMove={pointerDriven ? () => onNodeHover?.(node.id) : undefined}
            onMouseLeave={pointerDriven ? () => onNodeHover?.(null) : undefined}
            onMouseEnter={pointerDriven ? () => onNodeHover?.(node.id) : undefined}
            style={style}
          >
            {logo}
          </div>
        )
      })}

      {sections?.map(section => {
        const rect = sectionRect(section)
        const nodes = canvasApi.getState().nodes
        const box = overlayBounds(rect, section.memberNodeIds.map(id => nodes[id]).filter(Boolean))
        const x = toMiniX(box.origin.x + box.size.width / 2)
        const y = toMiniY(box.origin.y + box.size.height / 2)
        return (
          <MinimapTarget key={section.id} data-minimap-section={section.id}
            label={section.name} clippedOnly
            onClick={() => center(rect)} frame={() => frame(rect, true)}
            className="absolute z-[2] w-max cursor-pointer truncate rounded bg-[#070d19]/90 px-1 text-xs font-semibold leading-5 text-white hover:bg-slate-700 focus-visible:z-[4]"
            style={{
              left: x, top: y, transform: 'translate(-50%, -50%)',
              maxWidth: Math.max(20, box.size.width * scale - 8),
            }}>
            {section.name}
          </MinimapTarget>
        )
      })}

      {/* Viewport rectangle — position is updated imperatively by canvasApi.subscribe */}
      <div
        ref={viewportRectRef}
        style={{
          position: 'absolute',
          left: vpRectLeft,
          top: vpRectTop,
          width: vpRectWidth,
          height: vpRectHeight,
          border: `1.5px solid var(--border-strong)`,
          borderRadius: 2,
          pointerEvents: 'none',
        }}
      />
    </div>
  )
}

export default React.memo(Minimap)
