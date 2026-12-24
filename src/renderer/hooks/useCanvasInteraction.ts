// =============================================================================
// useCanvasInteraction — custom hook for canvas pan/zoom interaction.
// Ported from CanvasView.swift scroll/zoom/right-click-drag handlers.
// =============================================================================

import { useCallback, useRef, useState, useEffect } from 'react'
import type { StoreApi } from 'zustand'
import { canvasCameraMoveEpoch, isCanvasCameraAnimating, type CanvasStore } from '../stores/canvasStore'
import { useSettingsStore } from '../stores/settingsStore'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useDragStore } from '../drag'
import { viewToCanvas } from '../lib/canvas/coordinates'
import { rectsOverlap } from '../canvas/layoutEngine'
import { terminalBodyAtPress } from '../canvas/terminalPointerTarget'
import { focusedNodeId as focusedNodeIdOf, isGroupDragMember } from '../stores/canvas/selectionModel'
import { isMouseWheel, type WheelLike } from '../lib/wheelIntent'
import { IS_MAC } from '../lib/platform'
import { acquireBodyClass, releaseBodyClass } from '../lib/dom/bodyClassRefcount'
import { ZOOM_MIN, ZOOM_MAX } from '../../shared/types'
import { zoomEaseForElapsed } from '../lib/canvas/zoomAnimation'
import { followZoomPointer, registerPointerZoom } from '../lib/canvas/zoomToPointer'
import { clearHoverZoomTarget } from '../lib/canvas/hoverZoomTarget'
import { EDITOR_WHEEL_SURFACE, editorSurfaceOverflows } from '../lib/editor/editorWheelSurface'
import type { Point } from '../../shared/types'
import { sectionAt } from '../../shared/canvasSections'

// How many pixels the mouse must move before a right-click becomes a drag
const RIGHT_CLICK_DRAG_THRESHOLD = 4

// Fraction of the current zoom that one physical mouse-wheel notch changes it
// by (before the zoom-speed multiplier). Proportional so a notch feels the same
// at any zoom level; a discrete notch can't use the delta-proportional path the
// trackpad pinch uses.
const MOUSE_WHEEL_ZOOM_FACTOR = 0.15
const POINTER_ZOOM_MULTIPLIER = 1.33
const FRAME_MS_60HZ = 1000 / 60

interface PointerZoomTarget {
  point: Point
  zoom: number
  epoch: number | null
  finished: boolean
  follower: ReturnType<typeof followZoomPointer> | undefined
}

// xterm may handle wheel input on a sibling of its scroll viewport.
// Normal DOM scroll regions must be on the target's ancestor path.
function canScrollPanel(target: HTMLElement, boundary: HTMLElement, dx: number, dy: number): boolean {
  const canScroll = (el: HTMLElement, custom = false) => {
    const style = getComputedStyle(el)
    const axis = (delta: number, pos: number, extent: number, size: number, overflow: string) =>
      delta !== 0 && (custom || overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay')
      && (delta < 0 ? pos > 1 : pos < extent - size - 1)
    return axis(dx, el.scrollLeft, el.scrollWidth, el.clientWidth, style.overflowX)
      || axis(dy, el.scrollTop, el.scrollHeight, el.clientHeight, style.overflowY)
  }
  let el: HTMLElement | null = target
  while (el && boundary.contains(el)) {
    if (canScroll(el)) return true
    if (el === boundary) break
    el = el.parentElement
  }
  const widget = target.closest<HTMLElement>('.xterm')
  if (widget && boundary.contains(widget)) {
    // Full-screen terminal applications may consume wheel input as mouse events.
    if (widget.classList.contains('enable-mouse-events')) return true
    return Array.from(widget.querySelectorAll<HTMLElement>('.xterm-viewport'))
      .some(viewport => canScroll(viewport, true))
  }
  return false
}

function isHandToolOverEditor(e: React.MouseEvent<HTMLDivElement>): boolean {
  const target = e.target as HTMLElement
  return isHandToolActive(useUIStore.getState())
    && !!target.closest(EDITOR_WHEEL_SURFACE)
    && target.closest('[data-canvas-container]') === e.currentTarget
}

export interface CanvasContextMenuState {
  selectionOnly: boolean
  selection: string[]
  x: number       // screen X for the menu
  y: number       // screen Y for the menu
  canvasPoint: Point  // canvas-space coords where new panels should be created
}

export interface TerminalContextMenuState extends Point {
  body: HTMLElement
  panelId: string
}

interface CanvasInteractionHandlers {
  handleWheel: (e: React.WheelEvent<HTMLDivElement>) => void
  handleClickCapture: (e: React.MouseEvent<HTMLDivElement>) => void
  handleMouseDown: (e: React.MouseEvent<HTMLDivElement>) => void
  handleMouseDownCapture: (e: React.MouseEvent<HTMLDivElement>) => void
  handleMouseMove: (e: React.MouseEvent<HTMLDivElement>) => void
  handleMouseUp: (e: React.MouseEvent<HTMLDivElement>) => void
  handleMouseUpCapture: (e: React.MouseEvent<HTMLDivElement>) => void
  handleContextMenuCapture: (e: React.MouseEvent<HTMLDivElement>) => void
  handleContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void
  canvasContextMenu: CanvasContextMenuState | null
  closeCanvasContextMenu: () => void
  terminalContextMenu: TerminalContextMenuState | null
  closeTerminalContextMenu: () => void
}

export function useCanvasInteraction(
  canvasRef: React.RefObject<HTMLDivElement | null>,
  canvasStoreApi: StoreApi<CanvasStore>,
): CanvasInteractionHandlers {
  const isPanning = useRef(false)
  const lastPanPos = useRef<{ x: number; y: number } | null>(null)
  const panButton = useRef<number | null>(null)
  const suppressHandPanClick = useRef(false)

  // Right-click drag detection
  const rightClickStart = useRef<(Point & { button: number; terminalBody: HTMLElement | null; group?: string[] }) | null>(null)
  const rightClickDidDrag = useRef(false)
  const [terminalContextMenu, setTerminalContextMenu] = useState<TerminalContextMenuState | null>(null)
  const closeTerminalContextMenu = useCallback(() => setTerminalContextMenu(null), [])

  // Momentum/inertia panning — circular buffer avoids shift() on every mousemove
  const velocityBuffer = useRef<Array<{ dx: number; dy: number; time: number }>>(new Array(5))
  const velocityIndex = useRef(0)
  const velocityCount = useRef(0)
  const cancelInertia = useRef<(() => void) | null>(null)

  // Smooth zoom refs
  const targetZoom = useRef<number | null>(null)
  const zoomRafId = useRef<number>(0)
  const zoomCameraEpoch = useRef(0)
  const lastZoomFrameAt = useRef<number | null>(null)
  const zoomInteractionActive = useRef(false)
  const cursorViewPoint = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const pointerZoomTarget = useRef<PointerZoomTarget | null>(null)

  // Wheel-pan throttle refs
  const panRafId = useRef<number>(0)
  const pendingPanDelta = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  // Wheel-pan canvas-interacting class management
  // We add the class when a wheel pan starts and remove it after the wheel goes quiet.
  const wheelPanActive = useRef(false)
  const wheelPanEndTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wheelDestination = useRef<'panel' | 'canvas' | null>(null)
  const wheelDestinationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelMarqueeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => cancelMarqueeRef.current?.()
  }, [])

  const [canvasContextMenu, setCanvasContextMenu] =
    useState<CanvasContextMenuState | null>(null)

  const closeCanvasContextMenu = useCallback(() => {
    setCanvasContextMenu(null)
  }, [])

  const stopSmoothZoom = useCallback(() => {
    if (zoomRafId.current) {
      cancelAnimationFrame(zoomRafId.current)
      zoomRafId.current = 0
    }
    targetZoom.current = null
    lastZoomFrameAt.current = null
    if (zoomInteractionActive.current) {
      releaseBodyClass('canvas-zooming')
      zoomInteractionActive.current = false
    }
  }, [])

  const stopFollowingPointer = useCallback(() => {
    pointerZoomTarget.current?.follower?.stop()
  }, [])

  // Stop local gesture animations and the store's camera tweens.
  const cancelAllAnimations = useCallback(() => {
    if (cancelInertia.current) {
      cancelInertia.current()
      cancelInertia.current = null
    }
    stopFollowingPointer()
    stopSmoothZoom()
    if (panRafId.current) {
      cancelAnimationFrame(panRafId.current)
      panRafId.current = 0
    }
    pendingPanDelta.current = { x: 0, y: 0 }
    if (wheelDestinationTimer.current) clearTimeout(wheelDestinationTimer.current)
    wheelDestinationTimer.current = null
    wheelDestination.current = null
    if (wheelPanEndTimer.current) {
      clearTimeout(wheelPanEndTimer.current)
      wheelPanEndTimer.current = null
    }
    if (wheelPanActive.current) {
      releaseBodyClass('canvas-interacting')
      wheelPanActive.current = false
    }
    canvasStoreApi.getState().cancelZoomAnimation()
  }, [canvasStoreApi, stopFollowingPointer, stopSmoothZoom])

  // Cancel animations on unmount to avoid memory leaks
  useEffect(() => {
    return cancelAllAnimations
  }, [cancelAllAnimations])

  // When a dock-aware drag begins, immediately stop any zoom/pan momentum so
  // the canvas isn't simultaneously moving + the user is dragging a tab.
  // Subscribed on the store so the rAF/timer state is killed at the moment
  // `isDragging` transitions to true, not on a re-render.
  useEffect(() => {
    let prev = useDragStore.getState().isDragging
    return useDragStore.subscribe((s) => {
      if (s.isDragging && !prev) cancelAllAnimations()
      prev = s.isDragging
    })
  }, [cancelAllAnimations])

  // ---------------------------------------------------------------------------
  // Smooth zoom animation — interpolates zoomLevel toward targetZoom each frame
  // ---------------------------------------------------------------------------

  const smoothZoomTick = useCallback((now: number) => {
    if (targetZoom.current === null) return
    if (zoomCameraEpoch.current !== canvasCameraMoveEpoch(canvasStoreApi)) {
      stopSmoothZoom()
      return
    }

    const state = canvasStoreApi.getState()
    const current = state.zoomLevel
    const target = targetZoom.current

    const diff = target - current
    if (Math.abs(diff) < 0.001) {
      // Close enough — snap to target
      const canvasPoint = viewToCanvas(cursorViewPoint.current, current, state.viewportOffset)
      canvasStoreApi.getState().setZoomAndOffset(target, {
        x: cursorViewPoint.current.x - canvasPoint.x * target,
        y: cursorViewPoint.current.y - canvasPoint.y * target,
      })
      stopSmoothZoom()
      return
    }

    // Preserve the 60 Hz feel while advancing by elapsed time. A busy browser
    // guest can make Chromium skip compositor frames; a fixed per-frame lerp
    // would then make the zoom itself take longer and feel sticky.
    const previousAt = lastZoomFrameAt.current ?? now - FRAME_MS_60HZ
    const elapsedMs = Math.max(0, now - previousAt)
    lastZoomFrameAt.current = now
    const ease = zoomEaseForElapsed(elapsedMs)
    const newZoom = current + diff * ease
    const canvasPoint = viewToCanvas(cursorViewPoint.current, current, state.viewportOffset)
    canvasStoreApi.getState().setZoomAndOffset(newZoom, {
      x: cursorViewPoint.current.x - canvasPoint.x * newZoom,
      y: cursorViewPoint.current.y - canvasPoint.y * newZoom,
    })

    zoomRafId.current = requestAnimationFrame(smoothZoomTick)
  }, [canvasStoreApi, stopSmoothZoom])

  const queueZoom = useCallback((anchor: Point, changeZoom: (base: number) => number) => {
    const epoch = canvasCameraMoveEpoch(canvasStoreApi)
    if (zoomCameraEpoch.current !== epoch) stopSmoothZoom()
    const canvas = canvasStoreApi.getState()
    const base = targetZoom.current ?? canvas.zoomLevel
    const next = Math.min(Math.max(changeZoom(base), ZOOM_MIN), ZOOM_MAX)
    if (targetZoom.current === null && next === canvas.zoomLevel) return

    stopFollowingPointer()
    if (cancelInertia.current) {
      cancelInertia.current()
      cancelInertia.current = null
    }
    canvas.cancelZoomAnimation()
    cursorViewPoint.current = anchor
    zoomCameraEpoch.current = epoch
    targetZoom.current = next

    if (!zoomRafId.current) {
      acquireBodyClass('canvas-zooming', 'canvas-wheel-zoom')
      zoomInteractionActive.current = true
      lastZoomFrameAt.current = performance.now()
      zoomRafId.current = requestAnimationFrame(smoothZoomTick)
    }
  }, [canvasStoreApi, smoothZoomTick, stopFollowingPointer, stopSmoothZoom])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const unregister = registerPointerZoom(canvas, (point) => {
      if (useDragStore.getState().isDragging || useUIStore.getState().marquee || rightClickStart.current) return
      const rect = canvas.getBoundingClientRect()
      const state = canvasStoreApi.getState()
      const { width, height } = state.containerSize
      if (!rect.width || !rect.height || !width || !height) return
      clearHoverZoomTarget(canvasStoreApi)
      const pending = pointerZoomTarget.current
      const moving = isCanvasCameraAnimating(canvasStoreApi)
      const sameCamera = pending?.epoch === canvasCameraMoveEpoch(canvasStoreApi)
      const continuing = !!pending && sameCamera && (moving || pending.finished) && pending.follower?.matches(point)
      const base = sameCamera && moving && pending ? pending.zoom : state.zoomLevel
      const zoom = Math.min(base * POINTER_ZOOM_MULTIPLIER, ZOOM_MAX)
      // The outer canvas can scale a nested canvas's bounding rectangle.
      const targetPoint = continuing ? pending.point : state.viewToCanvas({
        x: (point.x - rect.left) * width / rect.width,
        y: (point.y - rect.top) * height / rect.height,
      })
      const move = window.electronAPI.windowMoveZoomPointer
      const follower = continuing ? pending.follower : IS_MAC && move ? followZoomPointer(point, move) : undefined
      if (!continuing) cancelAllAnimations()

      const animation: PointerZoomTarget = { point: targetPoint, zoom, epoch: null, finished: false, follower }
      pointerZoomTarget.current = animation
      state.animateCameraTo({
        zoom,
        offset: { x: width / 2 - targetPoint.x * zoom, y: height / 2 - targetPoint.y * zoom },
      }, (finished) => {
        animation.epoch ??= canvasCameraMoveEpoch(canvasStoreApi)
        animation.finished = finished
        if (!follower) return
        const view = canvasStoreApi.getState().canvasToView(targetPoint)
        follower.update({
          x: rect.left + view.x * rect.width / width,
          y: rect.top + view.y * rect.height / height,
        }, () => pointerZoomTarget.current === animation && animation.epoch === canvasCameraMoveEpoch(canvasStoreApi)
          && (animation.finished || isCanvasCameraAnimating(canvasStoreApi)))
      })
      animation.epoch ??= canvasCameraMoveEpoch(canvasStoreApi)
    })
    window.addEventListener('blur', stopFollowingPointer)
    return () => {
      unregister()
      window.removeEventListener('blur', stopFollowingPointer)
    }
  }, [canvasRef, canvasStoreApi, cancelAllAnimations, stopFollowingPointer])

  // ---------------------------------------------------------------------------
  // Wheel zoom — anchored at the cursor. Called for explicit zoom intent
  // (Cmd/Ctrl+scroll, trackpad pinch) and for plain physical mouse-wheel notches
  // over empty canvas / unfocused panels.
  // ---------------------------------------------------------------------------

  const applyWheelZoom = useCallback(
    (e: React.WheelEvent<HTMLDivElement>, mouse: boolean) => {
      e.preventDefault()
      e.stopPropagation()

      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) return

      const { zoomSpeed } = useSettingsStore.getState()
      queueZoom({ x: e.clientX - rect.left, y: e.clientY - rect.top }, (base) => mouse
        ? base * (1 + Math.sign(-e.deltaY) * MOUSE_WHEEL_ZOOM_FACTOR * zoomSpeed)
        : base - e.deltaY * 0.01 * zoomSpeed)
    },
    [canvasRef, queueZoom],
  )

  // ---------------------------------------------------------------------------
  // Wheel: zoom (Cmd/Ctrl, pinch, or mouse-wheel) vs pan (trackpad two-finger).
  // ---------------------------------------------------------------------------

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement
      const editorSurface = target.closest?.<HTMLElement>(EDITOR_WHEEL_SURFACE)
      if (editorSurface && editorSurface.closest('[data-canvas-container]') !== canvasRef.current) return

      // When a dock-drag is active, swallow wheel input. Trackpad gestures
      // commonly fire alongside a mouse drag and would otherwise zoom/pan the
      // canvas mid-drag, causing the ghost to misalign and the drop to land
      // far from the cursor.
      if (useDragStore.getState().isDragging) {
        e.preventDefault()
        return
      }
      // While a marquee selection is in progress, swallow wheel input. The
      // marquee is anchored in canvas-space; letting the wheel pan/zoom the
      // world mid-drag would shift the box off the cursor.
      if (useUIStore.getState().marquee) {
        e.preventDefault()
        return
      }
      // `handleWheel` is wired via a native `wheel` listener in Canvas.tsx (cast
      // to React's type), so `e` carries Chromium's `wheelDeltaY` at runtime.
      const mouse = isMouseWheel(e as unknown as WheelLike)

      // --- Explicit zoom intent: trackpad pinch (ctrlKey) or Cmd+scroll ---
      // Handled FIRST so it zooms the canvas no matter what's under the cursor —
      // a focused editor, terminal, or browser panel included. macOS delivers a
      // trackpad pinch as a wheel event with ctrlKey set, so this one rule covers
      // both the pinch gesture and the explicit Cmd/Ctrl+scroll.
      if (e.metaKey || e.ctrlKey) {
        applyWheelZoom(e, mouse)
        return
      }

      // Question slideouts are portaled beside the node, outside panel-content.
      // Let their own scroll regions handle the whole gesture, including edges.
      if (target.closest?.('[data-question-slideout], [data-quick-floating]')) return

      // Choose once per gesture, including its momentum. A panel reaching its
      // edge mid-gesture must not suddenly send the remaining input to canvas.
      if (!wheelDestination.current) {
        const panelContent = target.closest?.('[data-panel-content]') as HTMLElement | null
        const nodeId = panelContent?.closest('[data-node-id]')?.getAttribute('data-node-id')
        // A watching screen focuses no panel (Fixes REQ-011), so the panel under the
        // pointer counts as focused for the wheel, whatever was selected (REQ-013 AC1).
        const watching = !!nodeId && !!target.closest?.('[data-watching]')
        const focused = !!nodeId && (watching || nodeId === focusedNodeIdOf(canvasStoreApi.getState()))
        // A webview owns its input in another process; its scroll state is not
        // visible in this DOM. Preserve its existing native routing.
        const webview = target.tagName === 'WEBVIEW' && focused
        // A joined workspace's browser picture: the page on the server scrolls (REQ-024 AC2).
        const picture = focused && !!target.closest?.('[data-browser-picture-box]')
        const scrollable = focused && ((editorSurface && editorSurfaceOverflows(editorSurface))
          || (panelContent && canScrollPanel(target, panelContent, e.deltaX, e.deltaY)))
        wheelDestination.current = focused && (webview || picture || scrollable)
          ? 'panel' : 'canvas'
      }
      if (wheelDestinationTimer.current) clearTimeout(wheelDestinationTimer.current)
      wheelDestinationTimer.current = setTimeout(() => {
        wheelDestination.current = null
        wheelDestinationTimer.current = null
      }, 150)
      if (wheelDestination.current === 'panel') return

      // --- Scroll over empty canvas / unfocused panel: tool decides ---
      // Select (click) tool: a physical mouse wheel zooms (Miro-style), while a
      // trackpad two-finger scroll pans — matching the wheelIntent contract and
      // restoring the v1.1.1 trackpad feel. A trackpad pinch still zooms via the
      // ctrlKey path handled above. Hand (drag) tool always pans (falls through).
      if (!isHandToolActive(useUIStore.getState()) && mouse) {
        applyWheelZoom(e, mouse)
        return
      }

      // --- Scroll pans the canvas (hand tool, or select-tool trackpad scroll) ---
      // preventDefault stops the panel under the cursor from also scrolling
      // natively: in the hand tool every panel is pointer-events:none so it never
      // mattered, but the select-tool trackpad-pan path leaves panels live, and a
      // competing native scroll makes the wheel target flap between panel and
      // canvas — the pan stutters over a panel while it's smooth over empty
      // canvas. (passive:false on the listener makes preventDefault honored.)
      // Apply canvas-interacting so iframes/webviews/monaco/xterm don't eat
      // hit-testing while panning; remove it ~150ms after the wheel goes quiet.
      e.preventDefault()
      e.stopPropagation()
      if (!wheelPanActive.current) {
        wheelPanActive.current = true
        acquireBodyClass('canvas-interacting', 'canvas-wheel-pan')
      }
      if (wheelPanEndTimer.current) clearTimeout(wheelPanEndTimer.current)
      wheelPanEndTimer.current = setTimeout(() => {
        wheelPanEndTimer.current = null
        wheelPanActive.current = false
        releaseBodyClass('canvas-interacting')
      }, 150)

      pendingPanDelta.current.x += e.deltaX
      pendingPanDelta.current.y += e.deltaY
      if (!panRafId.current) {
        panRafId.current = requestAnimationFrame(() => {
          panRafId.current = 0
          const dx = pendingPanDelta.current.x
          const dy = pendingPanDelta.current.y
          pendingPanDelta.current.x = 0
          pendingPanDelta.current.y = 0
          const { viewportOffset: vo, setViewportOffset: setVO } = canvasStoreApi.getState()
          setVO({ x: vo.x - dx, y: vo.y - dy })
        })
      }
    },
    [canvasRef, canvasStoreApi, applyWheelZoom],
  )

  // ---------------------------------------------------------------------------
  // Mouse: right-click drag for panning, left-click on background to unfocus
  // ---------------------------------------------------------------------------

  // Shared prologue for every pan-drag origin (right/middle button, hand-tool
  // left button). Cancels inertia and arms the panning refs/cursor; the caller
  // owns any button-specific bookkeeping (context menu, velocity) and the
  // preventDefault/return flow.
  const startPanDrag = useCallback(
    (button: number, clientX: number, clientY: number) => {
      if (cancelInertia.current) {
        cancelInertia.current()
        cancelInertia.current = null
      }
      // A second pan press while one is already running (right button then
      // middle, or a nested canvas whose mousedown also bubbles to its parent
      // canvas) must not take a SECOND reference: endPanDrag is idempotent and
      // releases exactly once, so the extra reference would strand the lock for
      // the rest of the session. Re-aim the existing pan instead.
      if (isPanning.current) {
        panButton.current = button
        lastPanPos.current = { x: clientX, y: clientY }
        return
      }
      isPanning.current = true
      panButton.current = button
      lastPanPos.current = { x: clientX, y: clientY }
      if (canvasRef.current) {
        canvasRef.current.style.cursor = 'grabbing'
      }
      acquireBodyClass('canvas-interacting', 'canvas-pan-drag')
    },
    [canvasRef],
  )

  // Tear down an in-flight pan: clear the panning refs, the grabbing cursor, and
  // the refcounted body class. Idempotent — safe to call when no pan is active
  // (so the window-level mouseup/blur cleanup below can fire unconditionally).
  const endPanDrag = useCallback(() => {
    if (!isPanning.current) return
    isPanning.current = false
    panButton.current = null
    lastPanPos.current = null
    rightClickStart.current = null
    if (canvasRef.current) {
        canvasRef.current.style.cursor = ''
    }
    releaseBodyClass('canvas-interacting')
  }, [canvasRef])

  // A pan can begin inside the canvas div but the mouse can be released OUTSIDE
  // it (over a panel, the sidebar, or off-window). The element-scoped
  // handleMouseUp never fires there, so without a window-level fallback the pan
  // sticks: isPanning stays true, the grabbing cursor and body class linger, and
  // the next click pans instead of selecting. A window blur (Cmd+Tab) has the
  // same hazard. Both clear the pan via the idempotent endPanDrag.
  useEffect(() => {
    const onWindowMouseUp = () => endPanDrag()
    const onWindowBlur = () => endPanDrag()
    window.addEventListener('mouseup', onWindowMouseUp)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('mouseup', onWindowMouseUp)
      window.removeEventListener('blur', onWindowBlur)
      endPanDrag()
    }
  }, [endPanDrag])

  const beginRightClick = useCallback((e: React.MouseEvent<HTMLDivElement>, terminalBody: HTMLElement | null, group?: string[]) => {
    if (terminalBody) {
      if (terminalBody.closest('[data-canvas-container]') !== e.currentTarget) return
      e.stopPropagation()
    }
    startPanDrag(2, e.clientX, e.clientY)
    rightClickStart.current = { x: e.clientX, y: e.clientY, button: e.button, terminalBody, group }
    rightClickDidDrag.current = false
    velocityIndex.current = 0
    velocityCount.current = 0
    e.preventDefault()
  }, [startPanDrag])

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button === 2 || (IS_MAC && e.button === 0 && e.ctrlKey && !(e.target as Element).closest('[data-node-id]'))) {
        // Hit-test before pan styling disables pointer events on xterm.
        beginRightClick(e, terminalBodyAtPress(e.target as HTMLElement, e.clientX, e.clientY))
      } else if (e.button === 1) {
        startPanDrag(e.button, e.clientX, e.clientY)
        e.preventDefault()
      } else if (e.button === 0) {
        // During deferred ghost placement: a left-click that misses every ghost
        // cancels placement (same as Esc), as long as free mode isn't armed —
        // armed mode owns its own full-canvas surface and commits on click.
        // Handled here on mousedown because empty canvas background never reaches
        // the 1x1 world div that hosts the click-to-cancel fallback.
        const placement = canvasStoreApi.getState().pendingPlacement
        if (placement && !placement.freeArmed) {
          const t = e.target as HTMLElement
          if (!t.closest('[data-ghost-candidate]') && !t.closest('[data-placement-surface]')) {
            canvasStoreApi.getState().cancelPlacement()
            e.preventDefault()
            return
          }
        }

        // Hand tool: left-drag pans the canvas, even when the press lands on a
        // node (nodes let the event bubble here under Hand). No context menu, no
        // inertia, no marquee — just a straight pan.
        if (isHandToolActive(useUIStore.getState())) {
          suppressHandPanClick.current = true
          startPanDrag(0, e.clientX, e.clientY)
          e.preventDefault()
          return
        }

        // Left-click on canvas background (not on a node) => marquee selection or clear
        const target = e.target as HTMLElement
        const isOnNode = target.closest('[data-node-id]') !== null
        if (!isOnNode) {
          // Freeze any in-flight zoom/pan animation (a settling smooth-zoom from
          // a recent scroll, or leftover pan inertia) before anchoring the
          // marquee. The marquee corners are canvas-space and rendered inside the
          // world transform; if the transform keeps animating between mousemoves
          // the box drifts off the cursor ("the selection jumps"). handleWheel
          // also swallows wheel input while a marquee is active so nothing moves
          // the world mid-drag.
          cancelAllAnimations()
          const rect = canvasRef.current?.getBoundingClientRect()
          if (!rect) return

          // Stop the browser from starting a text selection on this press.
          // Preserve the background click's usual deselection and focus loss.
          e.preventDefault()
          window.getSelection()?.removeAllRanges()
          const active = document.activeElement
          if (active instanceof HTMLElement) active.blur()

          const { zoomLevel, viewportOffset } = canvasStoreApi.getState()
          const startCanvas = viewToCanvas(
            { x: e.clientX - rect.left, y: e.clientY - rect.top },
            zoomLevel,
            viewportOffset,
          )
          const startCanvasX = startCanvas.x
          const startCanvasY = startCanvas.y

          const startClientX = e.clientX
          const startClientY = e.clientY
          const shiftHeld = e.shiftKey

          let didDrag = false
          let acquiredInteracting = false

          const handleMarqueeMove = (ev: MouseEvent) => {
            // A native menu or another window can take the release. A stale
            // marquee would keep swallowing every pinch and two-finger pan.
            if (!(ev.buttons & 1)) return cancelMarquee()
            const dx = ev.clientX - startClientX
            const dy = ev.clientY - startClientY
            if (!didDrag && Math.sqrt(dx * dx + dy * dy) >= 4) {
              didDrag = true
              // Suppress iframe/webview/monaco/xterm hit-testing for the duration
              // of the marquee, exactly as every other canvas gesture does. The
              // focused panel's dim overlay is pointer-events:none, so without this
              // its webview/terminal/editor content swallows the window-level
              // mousemove/mouseup and the marquee freezes + mis-selects the moment
              // the cursor crosses onto the focused panel.
              acquireBodyClass('canvas-interacting', 'canvas-marquee')
              acquiredInteracting = true
            }
            if (didDrag) {
              const { zoomLevel: z, viewportOffset: vo } = canvasStoreApi.getState()
              const r = canvasRef.current?.getBoundingClientRect()
              if (!r) return
              const currentCanvas = viewToCanvas(
                { x: ev.clientX - r.left, y: ev.clientY - r.top },
                z,
                vo,
              )
              const currentCanvasX = currentCanvas.x
              const currentCanvasY = currentCanvas.y
              useUIStore.getState().setMarquee({
                startX: startCanvasX,
                startY: startCanvasY,
                currentX: currentCanvasX,
                currentY: currentCanvasY,
              })
            }
          }

          const cancelMarquee = () => {
            window.removeEventListener('mousemove', handleMarqueeMove)
            window.removeEventListener('mouseup', handleMarqueeUp, true)
            window.removeEventListener('pointercancel', cancelMarquee, true)
            window.removeEventListener('mousedown', cancelMarquee, true)
            window.removeEventListener('blur', cancelMarquee)
            if (cancelMarqueeRef.current === cancelMarquee) {
              cancelMarqueeRef.current = null
            }
            if (acquiredInteracting) {
              releaseBodyClass('canvas-interacting')
              acquiredInteracting = false
            }
            useUIStore.getState().setMarquee(null)
          }

          const handleMarqueeUp = (ev: MouseEvent) => {
            cancelMarquee()

            if (!didDrag) {
              // A plain click also makes the section under it the active one,
              // or none on open canvas, so a later Tidy Up targets what was
              // clicked (Sections and Arranging REQ-001).
              const point = { x: startCanvasX, y: startCanvasY }
              canvasStoreApi.setState({ activeSectionId: sectionAt(canvasStoreApi.getState().sections, point)?.id ?? null })
              canvasStoreApi.getState().clearSelection()
              canvasStoreApi.getState().unfocus()
              return
            }

            // Compute final marquee rect in canvas-space
            const { zoomLevel: z, viewportOffset: vo } = canvasStoreApi.getState()
            const r = canvasRef.current?.getBoundingClientRect()
            if (!r) return
            const endCanvas = viewToCanvas({ x: ev.clientX - r.left, y: ev.clientY - r.top }, z, vo)
            const endCanvasX = endCanvas.x
            const endCanvasY = endCanvas.y
            const mx = Math.min(startCanvasX, endCanvasX)
            const my = Math.min(startCanvasY, endCanvasY)
            const mw = Math.abs(endCanvasX - startCanvasX)
            const mh = Math.abs(endCanvasY - startCanvasY)

            const { nodes } = canvasStoreApi.getState()

            const marqueeRect = { origin: { x: mx, y: my }, size: { width: mw, height: mh } }
            const hitNodeIds = Object.values(nodes)
              .filter((n) => rectsOverlap(marqueeRect, { origin: n.origin, size: n.size }))
              .map((n) => n.id)

            if (!shiftHeld) {
              canvasStoreApi.getState().clearSelection()
            }
            // selectNodes leaves the selection un-activated (no active lead), so
            // the marquee result renders uniformly as selection rings and the
            // glowing set is exactly the moved set — there's no separate focused
            // node that looks selected but doesn't move.
            canvasStoreApi.getState().selectNodes(hitNodeIds, true)
          }

          cancelMarqueeRef.current = cancelMarquee
          window.addEventListener('mousemove', handleMarqueeMove)
          window.addEventListener('mouseup', handleMarqueeUp, true)
          window.addEventListener('pointercancel', cancelMarquee, true)
          window.addEventListener('mousedown', cancelMarquee, true)
          window.addEventListener('blur', cancelMarquee)
        }
      }
    },
    [canvasRef, canvasStoreApi, beginRightClick, startPanDrag, cancelAllAnimations],
  )

  // The inactive overlay, tab bar and split-window grab strip all represent
  // the same window. Resolve ownership before their individual menu handlers.
  const selectedGroup = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element
    if (target.closest('[data-canvas-container]') !== e.currentTarget) return
    const node = target.closest<HTMLElement>('[data-node-id]')
    if (!node || !e.currentTarget.contains(node)) return
    const { selection } = canvasStoreApi.getState()
    if (isGroupDragMember(selection, node.dataset.nodeId!)) return selection
  }, [canvasStoreApi])

  const handleMouseDownCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button === 0) suppressHandPanClick.current = false
    const controlClick = IS_MAC && e.button === 0 && e.ctrlKey
    if (e.button === 2 || controlClick) {
      const group = selectedGroup(e)
      if (group) {
        e.stopPropagation()
        beginRightClick(e, null, group)
        return
      }
    }
    // A focused editor remains hit-testable for wheel input in the Hand tool.
    // Route presses to the canvas before Monaco or Preview handles them.
    if (isHandToolOverEditor(e)) {
      handleMouseDown(e)
      e.stopPropagation()
      return
    }
    // Chromium reports macOS Control-click as a primary-button press.
    // Catch it before xterm handles it as a new text selection.
    if (!controlClick) return
    const terminalBody = terminalBodyAtPress(e.target as HTMLElement, e.clientX, e.clientY)
    if (terminalBody) beginRightClick(e, terminalBody)
  }, [beginRightClick, handleMouseDown, selectedGroup])

  const handleClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // A completed Hand drag can still produce a click after Space was released.
    const handPanClick = e.detail > 0 && suppressHandPanClick.current
    if (handPanClick) suppressHandPanClick.current = false
    const controlMenu = IS_MAC && e.ctrlKey && (selectedGroup(e) || !(e.target as Element).closest('[data-node-id]'))
    if (!handPanClick && !controlMenu && !isHandToolOverEditor(e)) return
    e.preventDefault()
    e.stopPropagation()
  }, [selectedGroup])

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isPanning.current || !lastPanPos.current) return

      // Check if the right-click has moved far enough to count as a drag
      if (!rightClickDidDrag.current && rightClickStart.current) {
        const dx = e.clientX - rightClickStart.current.x
        const dy = e.clientY - rightClickStart.current.y
        if (Math.sqrt(dx * dx + dy * dy) > RIGHT_CLICK_DRAG_THRESHOLD) {
          rightClickDidDrag.current = true
        }
      }

      const dx = e.clientX - lastPanPos.current.x
      const dy = e.clientY - lastPanPos.current.y

      const { viewportOffset, setViewportOffset } =
        canvasStoreApi.getState()

      setViewportOffset({
        x: viewportOffset.x + dx,
        y: viewportOffset.y + dy,
      })

      lastPanPos.current = { x: e.clientX, y: e.clientY }

      // Record velocity sample for right-click drag inertia (circular buffer)
      if (panButton.current === 2) {
        velocityBuffer.current[velocityIndex.current] = { dx, dy, time: performance.now() }
        velocityIndex.current = (velocityIndex.current + 1) % 5
        if (velocityCount.current < 5) velocityCount.current++
      }
    },
    [canvasStoreApi],
  )

  const handleMouseUp = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const start = rightClickStart.current
      const rightRelease = e.button === 2 || (e.button === 0 && start?.button === 0)
      if (rightRelease) {
        if (start && !rightClickDidDrag.current &&
          Math.hypot(e.clientX - start.x, e.clientY - start.y) <= RIGHT_CLICK_DRAG_THRESHOLD) {
          const target = e.target as HTMLElement
          const body = start.terminalBody
          const panelId = body?.dataset.filedropId
          if (body?.isConnected && panelId) {
            setTerminalContextMenu({ body, panelId, x: e.clientX, y: e.clientY })
          } else if (start.group || (!body && !target.closest('[data-node-id]'))) {
            const rect = canvasRef.current?.getBoundingClientRect()
            if (rect) {
              const viewPoint = {
                x: e.clientX - rect.left,
                y: e.clientY - rect.top,
              }
              const { zoomLevel, viewportOffset } = canvasStoreApi.getState()
              const canvasPoint = viewToCanvas(viewPoint, zoomLevel, viewportOffset)
              setCanvasContextMenu({
                selectionOnly: !!start.group,
                selection: start.group ?? canvasStoreApi.getState().selection,
                x: e.clientX,
                y: e.clientY,
                canvasPoint,
              })
            }
          }
        }
      }

      if (rightRelease || e.button === panButton.current) {
        // Tear down the pan (refs, cursor, refcounted body class). Idempotent, so
        // it's harmless if the window-level mouseup fallback already ran for this
        // same release.
        endPanDrag()
      }

      // Start inertia after right-click drag release
      if (rightRelease) {
        // Cancel any previously running inertia
        if (cancelInertia.current) {
          cancelInertia.current()
          cancelInertia.current = null
        }

        if (rightClickDidDrag.current && velocityCount.current >= 2) {
          // Read last 3 samples from circular buffer
          const now = performance.now()
          const recent: Array<{ dx: number; dy: number; time: number }> = []
          for (let i = 0; i < Math.min(3, velocityCount.current); i++) {
            const idx = (velocityIndex.current - 1 - i + 5) % 5
            recent.push(velocityBuffer.current[idx])
          }

          // Only use samples from the last 100ms
          const validSamples = recent.filter(s => now - s.time < 100)

          if (validSamples.length >= 2) {
            const avgDx = validSamples.reduce((sum, s) => sum + s.dx, 0) / validSamples.length
            const avgDy = validSamples.reduce((sum, s) => sum + s.dy, 0) / validSamples.length

            const speed = Math.hypot(avgDx, avgDy)
            if (speed > 2) {
              let velX = avgDx
              let velY = avgDy
              let lastTime = performance.now()
              const startTime = lastTime
              let rafId = 0

              const tick = () => {
                const now = performance.now()
                const dt = Math.min(now - lastTime, 32)
                lastTime = now

                // Frame-rate independent decay
                const factor = Math.pow(0.95, dt / 16.67)
                velX *= factor
                velY *= factor

                // Stop on low velocity or after 500ms max
                if ((Math.abs(velX) < 0.5 && Math.abs(velY) < 0.5) || now - startTime > 500) {
                  cancelInertia.current = null
                  return
                }

                const { viewportOffset, setViewportOffset } = canvasStoreApi.getState()
                const scale = dt / 16.67
                setViewportOffset({
                  x: viewportOffset.x + velX * scale,
                  y: viewportOffset.y + velY * scale,
                })

                rafId = requestAnimationFrame(tick)
              }

              rafId = requestAnimationFrame(tick)
              cancelInertia.current = () => {
                if (rafId) cancelAnimationFrame(rafId)
              }
            }
          }
        }

        velocityIndex.current = 0
        velocityCount.current = 0
      }
    },
    [canvasRef, canvasStoreApi, endPanDrag],
  )

  // ---------------------------------------------------------------------------
  // Context menu: suppress the browser default (our custom menu is shown in
  // mouseup above; this just prevents the OS menu from also appearing).
  // ---------------------------------------------------------------------------

  const handleMouseUpCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!rightClickStart.current?.group) return
    e.stopPropagation()
    handleMouseUp(e)
  }, [handleMouseUp])

  const handleContextMenuCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!rightClickStart.current?.group && !selectedGroup(e)) return
    e.preventDefault()
    e.stopPropagation()
  }, [selectedGroup])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
    },
    [],
  )

  return {
    handleWheel,
    handleClickCapture,
    handleMouseDown,
    handleMouseDownCapture,
    handleMouseMove,
    handleMouseUp,
    handleMouseUpCapture,
    handleContextMenuCapture,
    handleContextMenu,
    canvasContextMenu,
    closeCanvasContextMenu,
    terminalContextMenu,
    closeTerminalContextMenu,
  }
}
