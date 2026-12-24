import { CanvasSections } from './CanvasSections'
import { SectionNameDialog } from './SectionNameDialog'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { canvasMenuItems } from './canvasContextMenu'
import { RelationOverlay } from './relations/RelationOverlay'
import { RequestPointerOverlay } from './relations/RequestPointerOverlay'
import { VoicePulseLayer } from './relations/VoicePulseLayer'
import { canCreate, dispatchArrangement, frame, fitSection } from './sectionCommands'
import { sectionAt, sectionRect } from '../../shared/canvasSections'
import { ArrangeDialog } from './ArrangeDialog'
// =============================================================================
// Canvas — the main infinite canvas component.
// Ported from CanvasView.swift.
// =============================================================================

import React, { useRef, useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useToolCreation } from './ToolCreation'
import { useCanvasStoreContext, useCanvasStoreApi } from '../stores/CanvasStoreContext'
import { useAppStore, type PanelPlacement } from '../stores/appStore'
import { useCanvasInteraction } from '../hooks/useCanvasInteraction'
import { useAutoFocusLargestVisible } from '../hooks/useAutoFocusLargestVisible'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useTerritoryPolicy } from './worktree/territoryPolicy'
import { installHoverZoomTarget } from '../lib/canvas/hoverZoomTarget'
import { viewToCanvas } from '../lib/canvas/coordinates'
import { LockedWindowNotice } from './LockedWindowNotice'
import CanvasGrid from './CanvasGrid'
import CanvasBackgroundImage from './CanvasBackgroundImage'
import SnapGuides from './SnapGuides'
import GhostPlacementLayer from './GhostPlacementLayer'
import PlacementVizOverlay from './placementViz/PlacementVizOverlay'
import { WorktreeTerritoryGate } from './worktree'
import { createWorldTransformDriver, injectCanvasInteractingStyle } from './worldTransform'
import { CANVAS_WHEEL_EVENT } from './webviewWheel'

import type { Point, PanelType } from '../../shared/types'
import { CANVAS_PANEL_DEFINITIONS, isWorktreePanelType, type WorktreePanelType } from '../../shared/panels'
import { recordContextMenu } from '../lib/contextMenuDiagnostics'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { isPresentationFile, openPresentationFile } from '../lib/fs/presentationFiles'
import { setPendingReveal } from '../lib/editor/editorReveal'
import { CHAT_DRAG_MIME, readChatDrag, readThingDrag } from '../drag/fileDragPayload'
import { openThingAt } from '../nav/openThing'
import { createSeededChatPanel } from '../drag/openChatDrop'
import { endChatDrag } from '../drag/chatDragState'
import { seedAgentPanelWithWorktreeChat } from '../../agent/renderer/seedWorktreeChat'
import { t } from '../../shared/i18n'
import { Trans } from 'react-i18next'
import { TerminalContextMenu } from './TerminalContextMenu'

// A small instruction pill for the placement picker, centred over the visible
// canvas (the strip between the absolute-overlay sidebars). Body-portalled so it
// floats above app chrome. No dimming/blocking — the app stays interactive.
const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd style={{
    display: 'inline-block', minWidth: 18, padding: '1px 5px', margin: '0 1px',
    borderRadius: 5, background: 'var(--surface-4)', color: 'var(--text-primary)',
    border: '1px solid var(--border-strong)', borderBottomWidth: 2,
    fontSize: 11, fontWeight: 600, textAlign: 'center', lineHeight: '16px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  }}>{children}</kbd>
)

// Faint mid-dot separating the clauses of the subtle placement hint.
const Dot: React.FC = () => (
  <span style={{ margin: '0 6px', color: 'var(--text-muted)' }}>·</span>
)

const PlacementHint: React.FC<{ canvasRef: React.RefObject<HTMLDivElement> }> = ({ canvasRef }) => {
  const pending = useCanvasStoreContext((s) => s.pendingPlacement)
  if (!pending) return null
  const r = canvasRef.current?.getBoundingClientRect()
  if (!r) return null
  // The sidebars now push the canvas rather than overlaying it, so the canvas
  // rect itself is the visible region.
  const visLeft = r.left
  const visRight = r.right
  const count = pending.candidates.length
  const armed = pending.freeArmed

  return createPortal(
    <>
      {/* Subtle inline hint floating just above the bottom toolbar — no blocking
          chrome, so the canvas stays interactive. Sits bottom-centre over the
          visible canvas so it lines up with the toolbar underneath it. */}
      <div style={{
        position: 'fixed', left: (visLeft + visRight) / 2, top: r.bottom - 100,
        transform: 'translate(-50%, -100%)', zIndex: 2147483000,
        display: 'flex', alignItems: 'center',
        padding: '5px 12px', borderRadius: 999,
        // Faint translucent chip matching the toolbar drop-ups — legible over
        // panel content without reading as a heavy banner.
        background: 'color-mix(in srgb, var(--surface-0) 78%, transparent)',
        backdropFilter: 'blur(24px) saturate(1.5)',
        border: 'var(--hairline) solid var(--border-subtle)',
        color: 'var(--text-secondary)',
        fontSize: 12, fontWeight: 500, fontFamily: 'var(--font-sans)',
        animation: 'ghostHintIn 200ms ease both', userSelect: 'none', whiteSpace: 'nowrap',
      }}>
        <span data-testid="canvas-placement-instructions">
          {armed ? (
            <Trans ns="canvas" i18nKey="placementHint.armed" components={{ dot: <Dot />, kbd: <Kbd>{null}</Kbd> }} />
          ) : (
            count > 1
              ? <Trans ns="canvas" i18nKey="placementHint.pickRange" values={{ last: count }} components={{ dot: <Dot />, kbd: <Kbd>{null}</Kbd> }} />
              : <Trans ns="canvas" i18nKey="placementHint.pickSingle" components={{ dot: <Dot />, kbd: <Kbd>{null}</Kbd> }} />
          )}
        </span>
      </div>
    </>,
    document.body,
  )
}

interface CanvasProps {
  workspaceId: string
  children?: React.ReactNode
  /** Called when the user right-clicks empty canvas and picks a panel type. */
  onCreateAtPoint?: (type: PanelType, canvasPoint: Point) => void
  /** Stamped onto the container so resolveDrop can map back to a CanvasStore. */
  panelId?: string
}

const Canvas: React.FC<CanvasProps> = ({ children, onCreateAtPoint, panelId, workspaceId }) => {
  const toolCreation = useToolCreation()
  const canvasRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  // Debounce handle for de-promoting the world layer after pan/zoom settles.
  const canvasApi = useCanvasStoreApi()
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    if (!canvasRef.current || !panelId) return
    return installHoverZoomTarget(canvasRef.current, canvasApi, panelId)
  }, [canvasApi, panelId])

  // Pin positioned creates (drops, right-click "new here") to THIS canvas so the
  // node lands where the user aimed rather than on the workspace's primary
  // canvas. Undefined for a context-less canvas → falls back to primary routing.
  const here = useCallback(
    (): PanelPlacement | undefined => (panelId ? { target: 'canvas', canvasPanelId: panelId } : undefined),
    [panelId],
  )

  const marquee = useUIStore((s) => s.marquee)
  const handToolActive = useUIStore(isHandToolActive)
  // REQ-033: the terrace setting, resolved against WebGL2 availability (auto-off by default without it).
  const { enabled: showWorktreeTerritory } = useTerritoryPolicy()

  // While the Hand tool is active, neutralize interactive panel content so a
  // left-press anywhere pans the canvas (see the .canvas-tool-hand CSS rules).
  useEffect(() => {
    document.body.classList.toggle('canvas-tool-hand', handToolActive)
    return () => document.body.classList.remove('canvas-tool-hand')
  }, [handToolActive])


  const {
    handleWheel,
    handleMouseDown,
    handleMouseDownCapture,
    handleClickCapture,
    handleMouseMove,
    handleMouseUp,
    handleMouseUpCapture,
    handleContextMenuCapture,
    handleContextMenu,
    canvasContextMenu,
    closeCanvasContextMenu,
    terminalContextMenu,
    closeTerminalContextMenu,
  } = useCanvasInteraction(canvasRef, canvasApi)

  // Inject the canvas-interacting style once at module level (not per mount)
  useEffect(injectCanvasInteractingStyle, [])

  // Imperatively update the world div transform on zoom/offset changes so
  // Canvas itself never re-renders during pan/zoom — only the world div moves.
  // The driver owns the 150ms settle (will-change de-promotion).
  useEffect(() => {
    const driver = createWorldTransformDriver(() => worldRef.current)

    // Apply current state immediately on mount
    const { zoomLevel, viewportOffset } = canvasApi.getState()
    driver.apply(zoomLevel, viewportOffset)

    // Subscribe to future changes
    const unsubscribe = canvasApi.subscribe((state, prev) => {
      if (state.zoomLevel !== prev.zoomLevel || state.viewportOffset !== prev.viewportOffset) {
        driver.apply(state.zoomLevel, state.viewportOffset)
      }
    })
    return () => {
      unsubscribe()
      driver.dispose()
    }
  }, [canvasApi])

  // Auto-focus the node that occupies the most visible viewport area (opt-in).
  useAutoFocusLargestVisible(canvasApi)

  // NOTE: the canvas is intentionally NOT registered in the dock drop-zone
  // registry. `resolveDrop` handles canvas drops via `data-canvas-container`
  // attribute hit-testing (creating a new canvas node at the cursor);
  // registering it here would mis-route drops to the center dock zone.

  // Register wheel listener with { passive: false } so preventDefault works
  // React's onWheel is passive by default, which silently ignores preventDefault
  const handleWheelRef = useRef(handleWheel)
  handleWheelRef.current = handleWheel

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return

    const onWheel = (e: WheelEvent) => {
      const floating = (e.target as Element).closest?.('[data-quick-floating]')
      if (floating && floating.closest('[data-canvas-area]') !== el.closest('[data-canvas-area]')) return
      handleWheelRef.current(e as unknown as React.WheelEvent<HTMLDivElement>)
    }

    // Floating quick chats are siblings of the canvas, outside the zoomed world.
    const area = el.closest<HTMLElement>('[data-canvas-area]')
    const onFloatingWheel = (e: WheelEvent) => {
      const floating = (e.target as Element).closest?.('[data-quick-floating]')
      if (floating && !el.contains(floating)) onWheel(e)
    }
    area?.addEventListener('wheel', onFloatingWheel, { capture: true, passive: false })
    el.addEventListener('wheel', onWheel, { capture: true, passive: false })
    const onGuestWheel: EventListener = (e) => onWheel(e as WheelEvent)
    el.addEventListener(CANVAS_WHEEL_EVENT, onGuestWheel)
    return () => {
      area?.removeEventListener('wheel', onFloatingWheel, { capture: true })
      el.removeEventListener('wheel', onWheel, { capture: true })
      el.removeEventListener(CANVAS_WHEEL_EVENT, onGuestWheel)
    }
  }, []) // mount-only — no dependency on handleWheel

  // Track the canvas-space pointer so ghost-placement recommendations can be
  // anchored to where the mouse is hovering. rAF-throttled; the store setter is
  // non-reactive so this never triggers a re-render.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    let pending: { clientX: number; clientY: number } | null = null
    let rafId = 0
    const flush = () => {
      rafId = 0
      if (!pending) return
      const rect = el.getBoundingClientRect()
      const { zoomLevel, viewportOffset } = canvasApi.getState()
      const canvasPt = viewToCanvas(
        { x: pending.clientX - rect.left, y: pending.clientY - rect.top },
        zoomLevel,
        viewportOffset,
      )
      canvasApi.getState().setPlacementPointer(canvasPt)
    }
    const onMove = (e: MouseEvent) => {
      pending = { clientX: e.clientX, clientY: e.clientY }
      if (!rafId) rafId = requestAnimationFrame(flush)
    }
    el.addEventListener('mousemove', onMove)
    return () => {
      el.removeEventListener('mousemove', onMove)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [canvasApi])

  // Track container size for grid visibility, and keep canvas content anchored
  // to whichever container edge stayed put when the OTHER edge moves — so a
  // sidebar (or dock split) opening pushes content by its full width instead of
  // letting it slide under the newly covered edge.
  //
  // One symmetric rule, no knowledge of sidebars: the world transform is
  // anchored to the container's top-left, so a moving LEFT edge already drags
  // content along; we only need to add the RIGHT edge's movement when the left
  // edge held still (the right sidebar / a split divider). A window resize moves
  // the right edge too but should NOT chase content, so we gate on the window
  // width being unchanged. Pure translations don't change size and never fire.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return

    let prevRect = el.getBoundingClientRect()
    let prevWindowWidth = window.innerWidth

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const size = {
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        }
        setContainerSize(size)
        canvasApi.getState().setContainerSize(size)
      }
      const rect = el.getBoundingClientRect()
      const windowResized = window.innerWidth !== prevWindowWidth
      const dLeft = rect.left - prevRect.left
      const dRight = rect.right - prevRect.right
      prevRect = rect
      prevWindowWidth = window.innerWidth
      // The sidebar push (animated) and divider drags this compensation is for
      // nudge the edge incrementally — a small delta per callback. Creating or
      // removing a split instead jumps this pane by a large chunk in a single
      // callback; that's not an external push to chase, and chasing it yanks the
      // content sideways (the intermittent glitch seen on split). Skip such
      // structural jumps: only compensate when the right edge moved by less than
      // a quarter of the pane width.
      const structuralJump = Math.abs(dRight) > rect.width * 0.25
      if (!windowResized && !structuralJump && Math.abs(dLeft) < 0.5 && Math.abs(dRight) > 0.5) {
        const { viewportOffset } = canvasApi.getState()
        canvasApi.setState({ viewportOffset: { x: viewportOffset.x + dRight, y: viewportOffset.y } })
      }
    })

    observer.observe(el)
    const initialSize = {
      width: el.clientWidth,
      height: el.clientHeight,
    }
    setContainerSize(initialSize)
    canvasApi.getState().setContainerSize(initialSize)

    return () => observer.disconnect()
  }, [canvasApi])

  // Click on the canvas background (world div) to unfocus
  const handleWorldClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement
      // During a pending placement: clicking a ghost commits (handled by the ghost
      // itself), clicking another panel re-targets the recommendations to it (the
      // node's focus change drives refreshPlacement), and a click on genuinely
      // empty canvas — neither ghost nor node — cancels.
      if (canvasApi.getState().pendingPlacement) {
        if (!target.closest('[data-ghost-candidate]') && !target.closest('[data-node-id]')) {
          canvasApi.getState().cancelPlacement()
        }
        return
      }
      // Only unfocus if clicking directly on the world div, not on a child node
      if (!target.closest('[data-node-id]')) {
        canvasApi.setState({activeSectionId:target.closest<HTMLElement>('[data-section-id]')?.dataset.sectionId??null})
        canvasApi.getState().unfocus()
        // A click on empty canvas also dismisses the worktree focus lens.
        useUIStore.getState().clearWorktreeLens()
      }
    },
    [canvasApi],
  )

  const handleFileDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    // Accept internal drag (file explorer) and OS-level file/folder drops.
    if (
      e.dataTransfer.types.includes('application/cate-file') ||
      e.dataTransfer.types.includes('application/cate-spawn') ||
      e.dataTransfer.types.includes(CHAT_DRAG_MIME) ||
      e.dataTransfer.types.includes('Files')
    ) {
      e.preventDefault()
      e.dataTransfer.dropEffect = e.dataTransfer.types.includes(CHAT_DRAG_MIME) ? 'move' : 'copy'
    }
  }, [])

  const handleFileDrop = useCallback(async (e: React.DragEvent<HTMLDivElement>) => {
    // Spawn drop from the Parallel Work tab — drop a terminal/agent for a
    // worktree at the exact cursor position, tagged with the worktree id.
    const spawnData = e.dataTransfer.getData('application/cate-spawn')
    if (spawnData) {
      e.preventDefault()
      let spec: { panelType?: WorktreePanelType; cwd?: string; worktreeId?: string } = {}
      try { spec = JSON.parse(spawnData) } catch { return }
      if (!isWorktreePanelType(spec.panelType)) return
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return
      const viewPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      const { zoomLevel, viewportOffset } = canvasApi.getState()
      const pos = viewToCanvas(viewPoint, zoomLevel, viewportOffset)
      const wsId = useAppStore.getState().selectedWorkspaceId
      const store = useAppStore.getState()
      const panelId =
        spec.panelType === 'terminal'
          ? store.createTerminal(wsId, undefined, pos, here(), spec.cwd)
          : store.createCateAgent(wsId, pos, here())
      if (panelId && spec.worktreeId) {
        if (spec.panelType === 'terminal') {
          store.setPanelWorktreeId(wsId, panelId, spec.worktreeId)
        } else {
          const rootPath = store.getWorkspace(wsId)?.rootPath
          if (rootPath) {
            await seedAgentPanelWithWorktreeChat(wsId, rootPath, panelId, spec.worktreeId)
          }
        }
      }
      return
    }

    // Chat drop from the sidebar tab strip / a panel's recents — move the chat
    // into a newly-created Agent panel node at the cursor.
    const chatDrag = readChatDrag(e.dataTransfer)
    if (chatDrag) {
      e.preventDefault()
      e.stopPropagation()
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return
      const viewPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      const { zoomLevel, viewportOffset } = canvasApi.getState()
      const pos = viewToCanvas(viewPoint, zoomLevel, viewportOffset)
      createSeededChatPanel(useAppStore.getState().selectedWorkspaceId, chatDrag, pos, here())
      endChatDrag()
      return
    }

    // An artifact or an extension item from Files opens itself here, not its folder.
    const thingDrag = readThingDrag(e.dataTransfer)
    if (thingDrag) {
      e.preventDefault()
      e.stopPropagation()
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return
      const viewPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      const { zoomLevel, viewportOffset } = canvasApi.getState()
      const pos = viewToCanvas(viewPoint, zoomLevel, viewportOffset)
      void openThingAt(useAppStore.getState().selectedWorkspaceId, thingDrag, { position: pos, placement: here() })
      return
    }

    // Support internal multi-file drops…
    const multiData = e.dataTransfer.getData('application/cate-files')
    const singlePath = e.dataTransfer.getData('application/cate-file')
    // Optional open-at-line payload (dragging a specific search-result line).
    let lineReveal: { path: string; line: number; column?: number } | null = null
    const lineRaw = e.dataTransfer.getData('application/cate-file-line')
    if (lineRaw) {
      try { lineReveal = JSON.parse(lineRaw) } catch { /* ignore */ }
    }
    let filePaths: string[] = []
    if (multiData) {
      try { filePaths = JSON.parse(multiData) } catch { /* ignore */ }
    }
    if (filePaths.length === 0 && singlePath) {
      filePaths = [singlePath]
    }
    // …and OS-level drops from Finder / Explorer (Electron exposes `path`).
    if (filePaths.length === 0 && e.dataTransfer.files.length > 0) {
      for (const f of Array.from(e.dataTransfer.files)) {
        const p = (f as any).path as string | undefined
        if (p) filePaths.push(p)
      }
    }
    if (filePaths.length === 0) return

    e.preventDefault()
    e.stopPropagation()
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return
    const viewPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    const { zoomLevel, viewportOffset } = canvasApi.getState()
    const canvasPoint = viewToCanvas(viewPoint, zoomLevel, viewportOffset)
    const wsId = useAppStore.getState().selectedWorkspaceId

    let offsetX = 0
    for (const filePath of filePaths) {
      let isDir = false
      try {
        const stat = await window.electronAPI.fsStat(filePath, wsId)
        isDir = !!stat?.isDirectory
      } catch { /* fall through; treat as file */ }
      const pos = { x: canvasPoint.x + offsetX, y: canvasPoint.y }
      if (isDir) {
        // Drop of a folder → spawn a terminal scoped to that path.
        useAppStore.getState().createTerminal(wsId, undefined, pos, here(), filePath)
      } else {
        // PPTX Presentations REQ-013: a dropped deck opens in the default app.
        if (isPresentationFile(filePath)) { void openPresentationFile(filePath, wsId); offsetX += 40; continue }
        // A bare path in a drop is this computer's file (the file tree's drags carry locators).
        const panelId = openFileAsPanel(wsId, filePath, pos, here(), undefined, { thisComputer: true })
        if (panelId && lineReveal && lineReveal.path === filePath) {
          setPendingReveal(panelId, { line: lineReveal.line, column: lineReveal.column })
        }
      }
      offsetX += 40
    }
  }, [canvasApi, canvasRef, here])

  // Memoize marquee rect to avoid recalculation in render
  const marqueeRect = useMemo(() => {
    if (!marquee) return null
    return {
      x: Math.min(marquee.startX, marquee.currentX),
      y: Math.min(marquee.startY, marquee.currentY),
      w: Math.abs(marquee.currentX - marquee.startX),
      h: Math.abs(marquee.currentY - marquee.startY),
    }
  }, [marquee])

  // A click on a selected group needs no asynchronous creation menus.
  useEffect(() => {
    if (!canvasContextMenu || !window.electronAPI) return
    let cancelled = false
    const { selectionOnly, selection } = canvasContextMenu
    const point = { ...canvasContextMenu.canvasPoint, fromCanvasMenu: true }
    const stillSelected = () => {
      const { selection: now, nodes } = canvasApi.getState()
      return now.length === selection.length && selection.every((id, i) => now[i] === id && nodes[id])
    }
    const buildAndShow = async () => {
      const panels: NativeContextMenuItem[] = []
      if (!selectionOnly && onCreateAtPoint) {
        panels.push(...CANVAS_PANEL_DEFINITIONS.map(definition => ({
          id: `new-${definition.type}`,
          label: t(definition.newLabelKey!),
        })))
      }
      let tools: NativeContextMenuItem[] = []
      if (!selectionOnly) {
        try { tools = await toolCreation.menus() } catch { /* Board service unavailable. */ }
      }
      if (cancelled) return
      if (!stillSelected()) return closeCanvasContextMenu()
      const current = canvasApi.getState()
      const pointed = selectionOnly ? undefined : sectionAt(current.sections, point)
      const context = { pointer: pointed?.id ?? null }
      const items = canvasMenuItems(current, selectionOnly, context.pointer, panels, tools)
      recordContextMenu(items)
      const id = await window.electronAPI.showContextMenu(items)
      if (cancelled) return
      closeCanvasContextMenu()
      if (!id || !stillSelected()) return
      if (dispatchArrangement(canvasApi, id, context, panelId)) return
      if (id === 'create-section') {
        if (canCreate(canvasApi.getState())) canvasApi.setState({ sectionPrompt: { ids: selection } })
        return
      }
      if (id === 'zoom-selection') return canvasApi.getState().zoomToSelection()
      if (selectionOnly) return
      if (await toolCreation.act(id, point)) return
      const definition = CANVAS_PANEL_DEFINITIONS.find(entry => id === `new-${entry.type}`)
      if (definition) { onCreateAtPoint?.(definition.type, point); return }
      switch (id) {
        case 'fit-section':
          fitSection(canvasApi)
          break
        case 'zoom-section':
          if (pointed) frame(canvasApi, sectionRect(pointed), true)
          break
        case 'zoom-to-fit':
          canvasApi.getState().zoomToFit(true)
          break
      }
    }
    void buildAndShow()
    return () => { cancelled = true }
  }, [canvasContextMenu, onCreateAtPoint, canvasApi, closeCanvasContextMenu, toolCreation, panelId])

  return (
    <div
      ref={canvasRef}
      data-canvas-container
      data-testid="canvas-container"
      data-canvas-panel-id={panelId}
      data-filedrop="canvas"
      data-filedrop-id={panelId}
      // overflow-clip, not overflow-hidden: the canvas pans via the world
      // transform and must never become a scroll container. `hidden` clips
      // visually but still allows *programmatic* scrolling — when a panel's
      // content overflows the viewport (e.g. an xterm helper-textarea/cursor at
      // the far right when typing to the end of a line), the browser auto-scrolls
      // it into view, shifting the grid + wallpaper left and exposing a blank
      // bg-canvas-bg strip on the right. `clip` is not a scroll container, so
      // focus/scrollIntoView can't move it.
      className={`relative w-full h-full overflow-clip bg-canvas-bg ${handToolActive ? 'cursor-grab' : 'cursor-default'}`}
      onMouseDownCapture={handleMouseDownCapture}
      onClickCapture={handleClickCapture}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUpCapture={handleMouseUpCapture}
      onContextMenuCapture={handleContextMenuCapture}
      onMouseUp={handleMouseUp}
      onContextMenu={handleContextMenu}
      onDragOver={handleFileDragOver}
      onDrop={handleFileDrop}
    >
      {/* Optional wallpaper, behind the grid and panels. Rendered before the
          grid so the grid (same z-index) paints on top of it. */}
      <CanvasBackgroundImage workspaceId={workspaceId} />

      {/* Grid renders in screen-space (outside the world transform) so lines
          land on whole device pixels at every zoom level. */}
      <CanvasGrid
        workspaceId={workspaceId}
        containerWidth={containerSize.width}
        containerHeight={containerSize.height}
      />

      {/* Worktree territory — colours the grid dots per worktree. Screen-space
          (outside the world transform), above the grid, behind all panels.
          Opt-out via Settings → Canvas → Worktree territories. The gate mounts
          the layer (and its WebGL context) only with 2+ live worktrees and a
          tagged node — REQ-018. */}
      {showWorktreeTerritory && (
        <WorktreeTerritoryGate containerWidth={containerSize.width} containerHeight={containerSize.height} />
      )}

      {/* World div: transformed to implement pan/zoom */}
      <div
        ref={worldRef}
        data-canvas-world
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: 1,
          height: 1,
          transformOrigin: '0 0',
          // will-change is toggled imperatively during pan/zoom (see applyTransform)
          // so the layer de-promotes at rest and re-rasters icons crisply.
        }}
        onClick={handleWorldClick}
      >
        <CanvasSections workspaceId={workspaceId} canvasId={panelId} />
        <SnapGuides />
        {marqueeRect && (
          <div
            style={{
              position: 'absolute',
              left: marqueeRect.x,
              top: marqueeRect.y,
              width: marqueeRect.w,
              height: marqueeRect.h,
              backgroundColor: '#47e4c61c',
              border: '1px solid var(--border-focus)',
              borderRadius: 2,
              pointerEvents: 'none',
              zIndex: 99999,
            }}
          />
        )}
        {children}
        {panelId && <RelationOverlay canvasPanelId={panelId} />}
        {panelId && <RequestPointerOverlay canvasPanelId={panelId} />}
        <GhostPlacementLayer />
        {(import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV && <PlacementVizOverlay />}
      </div>

      <ArrangeDialog />
      <SectionNameDialog canvasRef={canvasRef} />
      <LockedWindowNotice />
      <PlacementHint canvasRef={canvasRef} />
      {terminalContextMenu && (
        <TerminalContextMenu menu={terminalContextMenu} onClose={closeTerminalContextMenu} />
      )}
      {panelId && <VoicePulseLayer canvasPanelId={panelId} container={canvasRef} />}
    </div>
  )
}

export default Canvas
