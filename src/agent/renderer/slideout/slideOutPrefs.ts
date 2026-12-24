// REQ-031 AC3–AC4: one slide-out width for every Pi Agent panel and one
// collapsed state per section kind, both remembered across restarts (the
// `treeCollapse.ts` localStorage pattern).

import { create } from 'zustand'

export const SLIDEOUT_DEFAULT_WIDTH = 286
export const SLIDEOUT_MIN_WIDTH = 240
export const SLIDEOUT_MAX_WIDTH = 600
/** Docked, the chat keeps at least this much; overlaid, at least OVERLAY_CHAT_FLOOR. */
export const SLIDEOUT_CHAT_MIN = 320
export const SLIDEOUT_OVERLAY_CHAT_FLOOR = 48
/** Panels this wide or wider dock the slide-out; narrower ones overlay it. */
export const SLIDEOUT_DOCK_AT = 640

export type SectionKind = 'sub-agents' | 'resources' | 'media' | 'files' | 'skills' | 'tools'

const WIDTH_KEY = 'cate.piAgent.slideOutWidth'
const COLLAPSED_KEY = 'cate.piAgent.collapsedSections'

function read<T>(key: string, parse: (raw: string) => T, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw == null ? fallback : parse(raw)
  } catch {
    return fallback
  }
}
function write(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* a nicety, never fatal */ }
}

/** REQ-031 AC2, REQ-037 AC2: docked on a ≥640px panel; overlaid otherwise and always in the sidebar. */
export function slideOutOverlays(hostWidth: number, host: 'panel' | 'sidebar'): boolean {
  return host === 'sidebar' || hostWidth < SLIDEOUT_DOCK_AT
}

/** The width shown for a stored preference in a host of `hostWidth`. */
export function slideOutWidth(stored: number, hostWidth: number, docked: boolean): number {
  const preferred = Math.min(SLIDEOUT_MAX_WIDTH, Math.max(SLIDEOUT_MIN_WIDTH, stored))
  if (docked) return Math.max(SLIDEOUT_MIN_WIDTH, Math.min(preferred, SLIDEOUT_MAX_WIDTH, hostWidth - SLIDEOUT_CHAT_MIN))
  return Math.max(0, Math.min(preferred, hostWidth - SLIDEOUT_OVERLAY_CHAT_FLOOR))
}

interface SlideOutPrefs {
  width: number
  collapsed: SectionKind[]
  setWidth(width: number): void
  toggleSection(kind: SectionKind): void
}

export const useSlideOutPrefs = create<SlideOutPrefs>(set => ({
  width: read(WIDTH_KEY, raw => Number(raw) || SLIDEOUT_DEFAULT_WIDTH, SLIDEOUT_DEFAULT_WIDTH),
  collapsed: read(COLLAPSED_KEY, raw => (JSON.parse(raw) as SectionKind[]).filter(kind => typeof kind === 'string'), [] as SectionKind[]),
  setWidth: width => set(() => {
    const next = Math.round(Math.min(SLIDEOUT_MAX_WIDTH, Math.max(SLIDEOUT_MIN_WIDTH, width)))
    write(WIDTH_KEY, String(next))
    return { width: next }
  }),
  toggleSection: kind => set(state => {
    const collapsed = state.collapsed.includes(kind) ? state.collapsed.filter(item => item !== kind) : [...state.collapsed, kind]
    write(COLLAPSED_KEY, JSON.stringify(collapsed))
    return { collapsed }
  }),
}))

/** Re-read both preferences from storage (tests, and a second window's writes). */
export function reloadSlideOutPrefs(): void {
  useSlideOutPrefs.setState({
    width: read(WIDTH_KEY, raw => Number(raw) || SLIDEOUT_DEFAULT_WIDTH, SLIDEOUT_DEFAULT_WIDTH),
    collapsed: read(COLLAPSED_KEY, raw => JSON.parse(raw) as SectionKind[], [] as SectionKind[]),
  })
}

/** Session-only open state, scoped to the host identity; never written to disk. */
export const useSlideOutOpen = create<{
  panels: Record<string, boolean>
  setOpen(key: string, open: boolean): void
}>(set => ({
  panels: {},
  setOpen: (key, open) => set(state => ({ panels: { ...state.panels, [key]: open } })),
}))
