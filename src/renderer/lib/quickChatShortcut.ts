// =============================================================================
// The quick chat key (Agent UI Redesign REQ-037 AC5–AC7): which window it opens
// a quick chat on, and the request it leaves for that window's title bar, which
// opens the chat as its Quick chat button does (DockTabStack).
// =============================================================================

import { create } from 'zustand'
import type { PanelType } from '../../shared/types'

export interface QuickChatTargetReads {
  activePanelId(): string | null
  panelType(id: string): PanelType | undefined
  /** The active leaf window of the canvas's focused node, or null. */
  focusedLeaf(canvasPanelId: string): string | null
}

export interface ScreenPoint { x: number; y: number }

/** Each press with a target bumps `seq`; the title bar showing `panelId` opens one
 *  quick chat. `at` is where the pointer was (client coordinates), for REQ-034 AC9. */
export const useQuickChatRequest = create<{ seq: number; panelId: string | null; at?: ScreenPoint }>(() => ({ seq: 0, panelId: null }))

let pointer: ScreenPoint | undefined
/** The pointer's last position in this window, kept by useShortcuts. */
export function notePointer(at: ScreenPoint): void { pointer = at }
export function lastPointer(): ScreenPoint | undefined { return pointer }

const openPoints = new Map<string, ScreenPoint>()
/** Where a quick chat opened from the key should open, until its frame is placed. */
export function setOpenPoint(chatId: string, at: ScreenPoint): void { openPoints.set(chatId, at) }
export function openPointOf(chatId: string): ScreenPoint | undefined { return openPoints.get(chatId) }

/** The window the user is clicked into: a docked window, or on the canvas the focused node's window. */
export function quickChatTarget(reads: QuickChatTargetReads): string | null {
  const active = reads.activePanelId()
  if (!active) return null
  const type = reads.panelType(active)
  if (!type) return null
  return type === 'canvas' ? reads.focusedLeaf(active) : active
}

/** Ask the target window for a new quick chat. False when there is no target. */
export function requestQuickChat(reads: QuickChatTargetReads, at?: ScreenPoint): boolean {
  const panelId = quickChatTarget(reads)
  if (!panelId) return false
  useQuickChatRequest.setState(state => ({ seq: state.seq + 1, panelId, at }))
  return true
}
