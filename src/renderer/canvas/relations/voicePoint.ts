import type { Point } from '../../../shared/types'
import { useUIStore } from '../../stores/uiStore'

/** A screen-pixel box, as `getBoundingClientRect()` gives it. */
export interface Box { left: number; top: number; right: number; bottom: number }

/**
 * Where Voice is, for one canvas (Toolbar and Sidebar REQ-005):
 * - `button`: Voice is closed and its toolbar button is on screen.
 * - `open`: the Voice panel is open; the point is on its canvas-facing edge.
 * - `away`: closed with no button on screen (a folded compact toolbar, a
 *   detached window, a hidden rail); the point is on the canvas's right edge.
 */
export type VoicePointState = 'button' | 'open' | 'away'

/** Before any measurement, the point sits this far above the canvas's bottom:
 *  the middle of the bottom toolbar (16 px inset + half its 44 px height). */
export const VOICE_FALLBACK_INSET = 16 + 22

export interface VoicePointInput {
  state: VoicePointState
  /** The canvas container, in screen pixels. */
  canvas: Box
  /** The Voice panel, while open. */
  panel?: Box
  /** The toolbar's Voice button, when it is on screen. */
  button?: Box
}
/** The last y measured from the button, so the point keeps its height when the
 *  button goes off screen (the panel opens, the toolbar folds). */
export interface VoicePointMemory { y?: number }

const centreX = (box: Box) => (box.left + box.right) / 2
const centreY = (box: Box) => (box.top + box.bottom) / 2
const hasSize = (box: Box | undefined): box is Box => !!box && box.right > box.left && box.bottom > box.top

/** Where voice pulses start and end, in screen pixels. */
export function resolveVoicePoint(input: VoicePointInput, memory: VoicePointMemory): Point {
  const { state, canvas, panel, button } = input
  if (hasSize(button)) memory.y = centreY(button)
  const y = memory.y ?? canvas.bottom - VOICE_FALLBACK_INSET
  if (state === 'button' && hasSize(button)) return { x: centreX(button), y }
  if (state === 'open' && panel) return { x: panel.left, y }
  return { x: canvas.right, y }
}

const shared: VoicePointMemory = {}

export interface VoicePointSources {
  ui?: Pick<ReturnType<typeof useUIStore.getState>, 'rightSidebarHidden' | 'activeRightSidebarView'>
}

/** A Voice button that is really on screen: not inside a closed compact fly-out. */
function shown(element: Element | null | undefined): Box | undefined {
  if (!element || element.closest('[aria-hidden="true"]')) return undefined
  const box = element.getBoundingClientRect()
  return hasSize(box) ? box : undefined
}

/**
 * Read the voice point for a canvas from this window's DOM and UI state, fresh
 * each frame. `canvasElement` is the canvas container. Its own toolbar's Voice
 * button is preferred — one in the same canvas area, never a nested canvas's —
 * then the window's right rail while it is shown.
 */
export function readVoicePoint(canvasElement: Element, memory: VoicePointMemory = shared, sources: VoicePointSources = {}): Point {
  const ui = sources.ui ?? useUIStore.getState()
  const canvas = canvasElement.getBoundingClientRect()
  const doc = canvasElement.ownerDocument
  const area = canvasElement.closest('[data-canvas-area]')
  const scope = area ?? canvasElement
  const own = [...scope.querySelectorAll('[data-toolbar-voice]')].find(el => el.closest('[data-canvas-area]') === area)
  const sidebar = doc.querySelector('[data-sidebar-side="right"]')
  // A hidden rail is clipped to nothing, but its button keeps a box off screen.
  const rail = ui.rightSidebarHidden ? undefined : shown(sidebar?.querySelector('[data-toolbar-voice]'))
  const button = shown(own) ?? rail
  const open = !!sidebar && !ui.rightSidebarHidden && ui.activeRightSidebarView === 'cateAgent'
  if (open) return resolveVoicePoint({ state: 'open', canvas, panel: sidebar.getBoundingClientRect(), button }, memory)
  return resolveVoicePoint({ state: button ? 'button' : 'away', canvas, button }, memory)
}
