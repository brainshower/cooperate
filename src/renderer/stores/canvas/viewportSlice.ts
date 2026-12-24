import { sectionRect } from '../../../shared/canvasSections'
import { restingRect } from '../../../shared/canvasGeometry'
// =============================================================================
// Viewport slice — zoom, viewport offset, the zoom/pan animation tweens, and
// canvas<->view coordinate conversion. The rAF handles for the tweens live on
// the per-instance ctx so they stay isolated per store.
// =============================================================================

import { ZOOM_MIN, ZOOM_MAX } from '../../../shared/types'
import { viewToCanvas as viewToCanvasCoords } from '../../lib/canvas/coordinates'
import type { CanvasGet, CanvasSet, CanvasStoreActions } from './storeTypes'
import type { CanvasStoreCtx } from './storeCtx'
import { focusedNodeId } from './selectionModel'
import { cameraEaseForElapsed, zoomEaseForElapsed } from '../../lib/canvas/zoomAnimation'
import { boundsOf, focusFraming, frameTarget } from './focusFraming'

type ViewportActions = Pick<
  CanvasStoreActions,
  | 'cancelZoomAnimation'
  | 'setZoom'
  | 'setViewportOffset'
  | 'setZoomAndOffset'
  | 'setContainerSize'
  | 'zoomAroundCenter'
  | 'animateZoomTo'
  | 'animateViewportTo'
  | 'animateCameraTo'
  | 'canvasToView'
  | 'viewToCanvas'
  | 'viewFrame'
  | 'zoomToFit'
  | 'zoomToSelection'
>

export function createViewportSlice(set: CanvasSet, get: CanvasGet, ctx: CanvasStoreCtx): ViewportActions {
  return {
    // Gestures call this when a drag or wheel begins; the camera move must
    // stop with it (REQ-014.3).
    cancelZoomAnimation: () => {
      ctx.cancelZoomAnim()
      ctx.cancelOffsetAnim()
      ctx.cancelCameraAnim()
    },

    setZoom(level) {
      ctx.cancelCameraAnim()
      const clamped = Math.min(Math.max(level, ZOOM_MIN), ZOOM_MAX)
      set({ zoomLevel: clamped })
    },

    setViewportOffset(offset) {
      // A manual pan (wheel / drag) interrupts any in-flight keyboard tween and
      // resumes auto-focus-largest.
      ctx.cancelOffsetAnim()
      ctx.cancelCameraAnim()
      if (get().suppressAutoFocus) set({ viewportOffset: offset, suppressAutoFocus: false })
      else set({ viewportOffset: offset })
    },

    setZoomAndOffset(zoom, offset) {
      ctx.cancelCameraAnim()
      const clamped = Math.min(Math.max(zoom, ZOOM_MIN), ZOOM_MAX)
      set({ zoomLevel: clamped, viewportOffset: offset, suppressAutoFocus: false })
    },

    setContainerSize(size) {
      set({ containerSize: size })
    },

    zoomAroundCenter(newZoom) {
      ctx.cancelCameraAnim()
      const state = get()
      const clamped = Math.min(Math.max(newZoom, ZOOM_MIN), ZOOM_MAX)
      if (clamped === state.zoomLevel) return
      const cs = state.containerSize
      if (cs.width === 0 || cs.height === 0) {
        // Fallback if container size not yet measured
        set({ zoomLevel: clamped })
        return
      }
      const centerView = { x: cs.width / 2, y: cs.height / 2 }
      const centerCanvas = {
        x: (centerView.x - state.viewportOffset.x) / state.zoomLevel,
        y: (centerView.y - state.viewportOffset.y) / state.zoomLevel,
      }
      set({
        zoomLevel: clamped,
        suppressAutoFocus: false,
        viewportOffset: {
          x: centerView.x - centerCanvas.x * clamped,
          y: centerView.y - centerCanvas.y * clamped,
        },
      })
    },

    animateZoomTo(targetZoom) {
      ctx.cancelZoomAnim()
      ctx.cancelOffsetAnim()
      ctx.cancelCameraAnim()
      ctx.cameraMoveEpoch++
      if (get().suppressAutoFocus) set({ suppressAutoFocus: false })

      const clampedTarget = Math.min(Math.max(targetZoom, ZOOM_MIN), ZOOM_MAX)
      let lastFrameAt = performance.now()

      const tick = (now: number) => {
        const state = get()
        const diff = clampedTarget - state.zoomLevel

        if (Math.abs(diff) < 0.001) {
          // Snap to exact target
          const centerX = (state.containerSize?.width || window.innerWidth) / 2
          const centerY = (state.containerSize?.height || window.innerHeight) / 2
          const canvasPoint = viewToCanvasCoords({ x: centerX, y: centerY }, state.zoomLevel, state.viewportOffset)
          set({
            zoomLevel: clampedTarget,
            viewportOffset: {
              x: centerX - canvasPoint.x * clampedTarget,
              y: centerY - canvasPoint.y * clampedTarget,
            },
          })
          ctx.activeZoomAnimationRafId = 0
          return
        }

        const ease = zoomEaseForElapsed(now - lastFrameAt)
        lastFrameAt = now
        const newZoom = state.zoomLevel + diff * ease
        const centerX = (state.containerSize?.width || window.innerWidth) / 2
        const centerY = (state.containerSize?.height || window.innerHeight) / 2
        const canvasPoint = viewToCanvasCoords({ x: centerX, y: centerY }, state.zoomLevel, state.viewportOffset)
        set({
          zoomLevel: newZoom,
          viewportOffset: {
            x: centerX - canvasPoint.x * newZoom,
            y: centerY - canvasPoint.y * newZoom,
          },
        })

        ctx.activeZoomAnimationRafId = requestAnimationFrame(tick)
      }

      ctx.activeZoomAnimationRafId = requestAnimationFrame(tick)
    },

    animateViewportTo(target) {
      // A pan and a zoom-recentre must not both drive viewportOffset at once.
      ctx.cancelZoomAnim()
      ctx.cancelCameraAnim()
      ctx.cameraMoveEpoch++
      ctx.offsetAnimTarget = target

      // No RAF (e.g. the node test environment) — apply instantly.
      if (typeof requestAnimationFrame !== 'function') {
        ctx.activeOffsetAnimationRafId = 0
        ctx.offsetAnimTarget = null
        set({ viewportOffset: target })
        return
      }

      // A loop is already running — it will glide to the updated target.
      if (ctx.activeOffsetAnimationRafId) return

      const EASE = 0.18
      const tick = () => {
        const t = ctx.offsetAnimTarget
        if (!t) {
          ctx.activeOffsetAnimationRafId = 0
          return
        }
        const { viewportOffset: o } = get()
        const dx = t.x - o.x
        const dy = t.y - o.y
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
          set({ viewportOffset: { x: t.x, y: t.y } })
          ctx.activeOffsetAnimationRafId = 0
          ctx.offsetAnimTarget = null
          return
        }
        set({ viewportOffset: { x: o.x + dx * EASE, y: o.y + dy * EASE } })
        ctx.activeOffsetAnimationRafId = requestAnimationFrame(tick)
      }
      ctx.activeOffsetAnimationRafId = requestAnimationFrame(tick)
    },

    animateCameraTo(target, onFrame) {
      // One camera: the zoom tween, the pan glide and a previous camera move
      // all yield to this one (REQ-014.3).
      ctx.cancelZoomAnim()
      ctx.cancelOffsetAnim()
      ctx.cancelCameraAnim()
      ctx.cameraMoveEpoch++

      const zoom = Math.min(Math.max(target.zoom, ZOOM_MIN), ZOOM_MAX)
      const offset = { x: target.offset.x, y: target.offset.y }

      // No rAF (the node test environment) — apply instantly, like the glide.
      if (typeof requestAnimationFrame !== 'function') {
        set({ zoomLevel: zoom, viewportOffset: offset })
        onFrame?.(true)
        return
      }

      let lastFrameAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const tick = (now: number) => {
        const state = get()
        const dz = zoom - state.zoomLevel
        const dx = offset.x - state.viewportOffset.x
        const dy = offset.y - state.viewportOffset.y
        // Snap when within the glide's 0.5px and the zoom tween's 0.001, so the
        // move ends exactly on target (REQ-014.1–2).
        if (Math.abs(dz) < 0.001 && Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
          set({ zoomLevel: zoom, viewportOffset: offset })
          ctx.activeCameraAnimationRafId = 0
          onFrame?.(true)
          return
        }
        const ease = cameraEaseForElapsed(now - lastFrameAt)
        lastFrameAt = now
        set({
          zoomLevel: state.zoomLevel + dz * ease,
          viewportOffset: { x: state.viewportOffset.x + dx * ease, y: state.viewportOffset.y + dy * ease },
        })
        ctx.activeCameraAnimationRafId = requestAnimationFrame(tick)
        onFrame?.(false)
      }
      ctx.activeCameraAnimationRafId = requestAnimationFrame(tick)
    },

    // --- Derived getters ---

    canvasToView(point) {
      const { zoomLevel, viewportOffset } = get()
      return {
        x: point.x * zoomLevel + viewportOffset.x,
        y: point.y * zoomLevel + viewportOffset.y,
      }
    },

    viewToCanvas(point) {
      const { zoomLevel, viewportOffset } = get()
      return {
        x: (point.x - viewportOffset.x) / zoomLevel,
        y: (point.y - viewportOffset.y) / zoomLevel,
      }
    },

    viewFrame(nodeId) {
      const { nodes, zoomLevel } = get()
      const node = nodes[nodeId]
      if (!node) return null
      const viewOrigin = get().canvasToView(node.origin)
      return {
        origin: viewOrigin,
        size: {
          width: node.size.width * zoomLevel,
          height: node.size.height * zoomLevel,
        },
      }
    },

    zoomToFit(preserveSelection = false) {
      const state = get()
      const nodeList = Object.values(state.nodes)
      if (nodeList.length === 0 && !state.sections.length) return
      const cs = state.containerSize
      if (cs.width === 0 || cs.height === 0) return

      // Explicit camera commands preserve selection. Older internal callers
      // may still request a keyboard navigation lead on sectionless canvases.
      if (preserveSelection || state.sections.length) {
        set({ suppressAutoFocus: true })
      } else {
        // Phase 13 REQ-011: Cmd+1 always leaves exactly one window selected and
        // none active — the active window, else the lead of the selection, else
        // the topmost window — so the next Cmd+Arrow has a reference.
        const active = focusedNodeId(state)
        let lead: string | null = active
        if (!lead && state.selection.length > 0) lead = state.selection[state.selection.length - 1]
        if (!lead || !state.nodes[lead]) {
          lead = nodeList.reduce((top, n) => (n.zOrder > top.zOrder ? n : top), nodeList[0]).id
        }
        set({
          selection: [lead],
          selectionActive: false,
          // A selected-not-active window must not be re-activated by the
          // auto-focus-largest hook as the camera arrives.
          suppressAutoFocus: true,
        })
      }

      // Today's framing: all-node bounds with 60px padding (REQ-011.5).
      const targets = [...nodeList.map(restingRect), ...state.sections.map(sectionRect)]
      const minX = Math.min(...targets.map((r) => r.origin.x))
      const minY = Math.min(...targets.map((r) => r.origin.y))
      const maxX = Math.max(...targets.map((r) => r.origin.x + r.size.width))
      const maxY = Math.max(...targets.map((r) => r.origin.y + r.size.height))

      const padding = 60
      const contentW = maxX - minX + padding * 2
      const contentH = maxY - minY + padding * 2
      let zoom = Math.min(Math.max(Math.min(cs.width / contentW, cs.height / contentH), ZOOM_MIN), ZOOM_MAX)
      const heading = state.sections.length && zoom < 0.5 ? 38 : 0
      if (heading) zoom = Math.max(ZOOM_MIN, Math.min(zoom, (cs.height - heading) / contentH))

      get().animateCameraTo({
        zoom,
        offset: {
          x: (cs.width - contentW * zoom) / 2 - (minX - padding) * zoom,
          y: (cs.height + heading - contentH * zoom) / 2 - (minY - padding) * zoom,
        },
      })
    },

    zoomToSelection() {
      const state = get()
      const cs = state.containerSize
      if (cs.width === 0 || cs.height === 0) return

      const section = state.zoomSectionId && state.sections.find(s => s.id === state.zoomSectionId)
      if (section) {
        if (!state.suppressAutoFocus) set({ suppressAutoFocus: true })
        get().animateCameraTo(frameTarget(sectionRect(section), cs, true))
        return
      }

      // Target the selection, else the focused node, else fall back to fit-all
      // (REQ-013.4). Selection and activation are left as they are (REQ-013.5).
      let target = Object.values(state.nodes).filter((n) => state.selection.includes(n.id))
      if (target.length === 0) {
        const focusedId = focusedNodeId(state)
        const focused = focusedId ? state.nodes[focusedId] : null
        if (focused) target = [focused]
      }
      // An empty target changes nothing but the camera (REQ-015 AC2).
      if (target.length === 0) {
        get().zoomToFit(true)
        return
      }

      const bounds = boundsOf(target.map((n) => ({ origin: n.origin, size: n.size })))!
      if (!state.selectionActive && !state.suppressAutoFocus) set({ suppressAutoFocus: true })
      get().animateCameraTo(focusFraming(bounds, cs))
    },
  }
}
