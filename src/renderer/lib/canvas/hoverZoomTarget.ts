import type { StoreApi } from 'zustand'
import { isCanvasCameraAnimating, type CanvasStore } from '../../stores/canvasStore'
import { getActivePanelId, useActivePanelStore } from '../activePanel'
import { useAppStore } from '../../stores/appStore'
import { isHandToolActive, useUIStore } from '../../stores/uiStore'
import { useDragStore } from '../../drag/store'
import { useSwitcherStore } from '../../canvas/switcher/switcherStore'
import { matchShortcutEvent } from '../../stores/shortcutStore'

interface HoverTargetController {
  clear: () => void
  take: () => string | null
}

// Key by getState: Zustand's bound hook and vanilla API are different objects.
// These controllers exist only while their canvas is mounted, never in history
// or session state. Updating the cue does not re-render any panel content.
const controllers = new WeakMap<StoreApi<CanvasStore>['getState'], HoverTargetController>()

export function clearHoverZoomTarget(canvas: StoreApi<CanvasStore>): void {
  controllers.get(canvas.getState)?.clear()
}

/** User-command entry point only; zoomToSelection itself stays selection-based. */
export function activateHoverZoomTarget(canvas: StoreApi<CanvasStore>): boolean {
  const id = controllers.get(canvas.getState)?.take()
  if (!id) return false
  // Same activation as Enter. CanvasNode restores its preferred split leaf and
  // the panel's existing focus effect gives that leaf keyboard ownership.
  canvas.getState().focusNode(id)
  return true
}

export function installHoverZoomTarget(
  container: HTMLElement,
  canvas: StoreApi<CanvasStore>,
  panelId: string,
): () => void {
  let target: HTMLElement | null = null
  let pointer: { x: number; y: number } | null = null
  const clear = () => {
    target?.removeAttribute('data-zoom-hover-target')
    target = null
  }
  const eligible = () => {
    const state = canvas.getState()
    const ui = useUIStore.getState()
    if (getActivePanelId() !== panelId || state.zoomSectionId || state.selectionActive || state.selection.length > 1 || state.pendingPlacement) return false
    if (isCanvasCameraAnimating(canvas) || useDragStore.getState().isDragging || ui.marquee || document.body.classList.contains('canvas-interacting')) return false
    if (useSwitcherStore.getState().open || ui.showCommandPalette || ui.showSettings || ui.showLayoutsDialog || ui.showSkillsDialog || ui.toolCreation) return false
    const active = document.activeElement
    if (active && active !== document.body && active !== container) return false
    return !Array.from(document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]'))
      .some(el => el.getClientRects().length > 0)
  }
  const hitNode = (): HTMLElement | null => {
    if (!pointer) return null
    const hit = document.elementFromPoint(pointer.x, pointer.y)
    if (!hit || hit.closest('[data-canvas-container]') !== container) return null
    const node = hit.closest<HTMLElement>('[data-node-id]')
    const nodes = canvas.getState().nodes
    if (node && node.closest('[data-canvas-container]') === container) {
      const state = nodes[node.dataset.nodeId!]
      return state && state.animationState !== 'exiting' ? node : null
    }
    // In Hand mode content is inert. Only look through the bare canvas/world,
    // never through toolbar buttons, menus or other overlay elements.
    if (!isHandToolActive(useUIStore.getState()) || (hit !== container && !hit.hasAttribute('data-canvas-world'))) return null
    let front: HTMLElement | null = null
    let frontZ = -Infinity
    for (const candidate of container.querySelectorAll<HTMLElement>('[data-node-id]')) {
      if (candidate.closest('[data-canvas-container]') !== container) continue
      const state = nodes[candidate.dataset.nodeId!]
      if (!state || state.animationState === 'exiting' || state.zOrder <= frontZ) continue
      const rect = candidate.getBoundingClientRect()
      if (pointer.x >= rect.left && pointer.x < rect.right && pointer.y >= rect.top && pointer.y < rect.bottom) {
        front = candidate
        frontZ = state.zOrder
      }
    }
    return front
  }
  const onMove = (event: MouseEvent) => {
    // A stationary pointer can receive enter/move events when the camera or
    // layout moves underneath it. Only changed screen coordinates arm a cue.
    if (pointer?.x === event.clientX && pointer?.y === event.clientY) return
    pointer = { x: event.clientX, y: event.clientY }
    const next = event.buttons === 0 && eligible() ? hitNode() : null
    if (next === target) return
    clear()
    target = next
    target?.setAttribute('data-zoom-hover-target', '')
  }
  const onKey = (event: KeyboardEvent) => {
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return
    if (matchShortcutEvent(event) !== 'zoomToSelection') clear()
  }
  const controller: HoverTargetController = {
    clear,
    take: () => {
      const id = target && eligible() && target.isConnected && hitNode() === target ? target.dataset.nodeId! : null
      clear()
      return id
    },
  }
  controllers.set(canvas.getState, controller)
  const unsubscribers = [
    canvas.subscribe((state, prev) => {
      if (!target) return
      if (state.zoomLevel !== prev.zoomLevel || state.viewportOffset !== prev.viewportOffset || state.containerSize !== prev.containerSize ||
          state.zoomSectionId !== prev.zoomSectionId || state.selection !== prev.selection || state.selectionActive !== prev.selectionActive ||
          state.nodes !== prev.nodes || state.pendingPlacement !== prev.pendingPlacement) clear()
    }),
    useActivePanelStore.subscribe(clear),
    useAppStore.subscribe((state, prev) => { if (state.selectedWorkspaceId !== prev.selectedWorkspaceId) clear() }),
    useUIStore.subscribe(() => { if (target && !eligible()) clear() }),
    useDragStore.subscribe((state) => { if (state.isDragging) clear() }),
    useSwitcherStore.subscribe((state) => { if (state.open) clear() }),
  ]
  document.addEventListener('mousemove', onMove, true)
  document.addEventListener('mousedown', clear, true)
  document.addEventListener('dragstart', clear, true)
  document.addEventListener('focusin', clear, true)
  document.addEventListener('keydown', onKey, true)
  container.addEventListener('mouseleave', clear)
  window.addEventListener('blur', clear)
  window.addEventListener('resize', clear)
  return () => {
    clear()
    if (controllers.get(canvas.getState) === controller) controllers.delete(canvas.getState)
    unsubscribers.forEach(unsubscribe => unsubscribe())
    document.removeEventListener('mousemove', onMove, true)
    document.removeEventListener('mousedown', clear, true)
    document.removeEventListener('dragstart', clear, true)
    document.removeEventListener('focusin', clear, true)
    document.removeEventListener('keydown', onKey, true)
    container.removeEventListener('mouseleave', clear)
    window.removeEventListener('blur', clear)
    window.removeEventListener('resize', clear)
  }
}
