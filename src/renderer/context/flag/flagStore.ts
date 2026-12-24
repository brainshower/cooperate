import { create } from 'zustand'
import type { CaptureOverview, OptimizationCaptureStatus } from '../../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../../shared/contextCapture'

export interface FlagDraft {
  envelope: ContextEnvelope
  panel?: DOMRect
  focus?: HTMLElement
  workspaceId: string
  server?: boolean
}

export const useFlagStore = create<{
  draft: FlagDraft | null
  focusRequest: number
  localStatus: OptimizationCaptureStatus
  server: CaptureOverview | null
}>(() => ({ draft: null, focusRequest: 0, localStatus: 'off', server: null }))

export function flagBoxOwnsEscape(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-flag-note-box]') !== null
}
