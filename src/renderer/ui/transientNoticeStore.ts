// =============================================================================
// transientNoticeStore — the one transient notice a window shows (REQ-034).
// Per window, memory only. A new notice replaces the current one; the host
// component owns the fade timeline.
// =============================================================================

import { create } from 'zustand'
import type { SettingsTarget } from '../settings/settingsSections'

/** `progress`: something under way (a download, Remote Works Like Local REQ-041), held until it ends. */
export type TransientNoticeState = 'success' | 'warning' | 'error' | 'progress'

export interface TransientNotice {
  /** Monotonic; a new id restarts the host's timeline even for identical text. */
  id: number
  state: TransientNoticeState
  /** "Context copied" / "Nothing copied" / "Couldn't copy context". */
  lead: string
  icon?: 'check'
  /** A link to a place in Settings (REQ-058 AC1): activating it opens that place and clears the notice. */
  link?: { label: string; target: SettingsTarget }
  /** Success: the focus kind, rendered as a small uppercase label. */
  kind?: string
  /** Success: the display label (already cut at 40); warning: the reason. */
  what?: string
  /** The accessible name — the same text in plain form (`noticeText` joins lead and reason). */
  text: string
  /** How long it holds, when longer than the usual hold suits what it says (a loss to notice). */
  holdMs?: number
  /** The part of `lead` that gives way first when the pill must narrow (a file name): cut at its end with "…". */
  leadName?: string
  /** `what` stays whole while the lead gives way (it says what was lost). Otherwise both give way. */
  keepWhat?: boolean
  /** A button in the link's place (Cancel, REQ-041): activating it runs `run` and clears the notice. */
  action?: { label: string; run(): void }
  /** Held until cleared or replaced (a download under way), not faded out after the hold. */
  holdUntilCleared?: boolean
}

interface TransientNoticeStore {
  notice: TransientNotice | null
  show: (notice: Omit<TransientNotice, 'id'>) => void
  clear: (id: number) => void
}

let nextId = 0

export const useTransientNoticeStore = create<TransientNoticeStore>((set) => ({
  notice: null,
  show: (notice) => set({ notice: { ...notice, id: ++nextId } }),
  clear: (id) => set((state) => (state.notice?.id === id ? { notice: null } : {})),
}))

export function showTransientNotice(notice: Omit<TransientNotice, 'id'>): void {
  useTransientNoticeStore.getState().show(notice)
}

/** How long canvas warnings (a blocked section edit or arrangement, a repaired layout) hold:
 *  3.2 s, long enough to read the reason and what to do (Sections Build Spec C-02). */
export const CANVAS_WARNING_HOLD_MS = 3200
