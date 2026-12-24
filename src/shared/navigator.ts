// The Navigator window (the left sidebar popped out): its saved state, the
// layout for a width, and where it may reopen.

export const NAVIGATOR_WINDOW_URL = 'about:blank#navigator'

/** Give each sidebar request its own same-origin child document. */
export function navigatorFrameName(generation: number): string {
  return `cate-navigator-${generation}`
}

export function navigatorGeneration(frameName: string): number | undefined {
  const match = /^cate-navigator-([1-9]\d*)$/.exec(frameName)
  const generation = Number(match?.[1])
  return Number.isSafeInteger(generation) ? generation : undefined
}

export interface NavigatorBounds { x: number; y: number; width: number; height: number }

export interface NavigatorState {
  poppedOut: boolean
  /** Follow the most recently focused main window. */
  follow: boolean
  bounds?: NavigatorBounds
  /** The monitor it was last on. */
  displayId?: number
}

export const DEFAULT_NAVIGATOR_STATE: NavigatorState = { poppedOut: false, follow: true }
export const NAVIGATOR_MIN_SIZE = { width: 240, height: 320 } as const
export const NAVIGATOR_DEFAULT_SIZE = { width: 320, height: 720 } as const

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function normalizeBounds(raw: unknown): NavigatorBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const b = raw as Record<string, unknown>
  if (!finite(b.x) || !finite(b.y) || !finite(b.width) || !finite(b.height)) return undefined
  if (b.width < NAVIGATOR_MIN_SIZE.width || b.height < NAVIGATOR_MIN_SIZE.height) return undefined
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
}

/** Tolerates a missing or hand-edited file. */
export function normalizeNavigatorState(raw: unknown): NavigatorState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_NAVIGATOR_STATE }
  const o = raw as Record<string, unknown>
  const bounds = normalizeBounds(o.bounds)
  return {
    poppedOut: o.poppedOut === true,
    follow: o.follow !== false,
    ...(bounds ? { bounds } : {}),
    ...(finite(o.displayId) ? { displayId: o.displayId } : {}),
  }
}

export type NavigatorLayout = 'one' | 'two' | 'side'
export const NAVIGATOR_LAYOUT_WIDTH = { two: 600, side: 980 } as const

/** One column (like the docked sidebar), chats beside stacked sections, or
 *  every section side by side. */
export function navigatorLayout(width: number): NavigatorLayout {
  if (width >= NAVIGATOR_LAYOUT_WIDTH.side) return 'side'
  if (width >= NAVIGATOR_LAYOUT_WIDTH.two) return 'two'
  return 'one'
}

export interface DisplayArea { id: number; workArea: NavigatorBounds }

function overlap(a: NavigatorBounds, b: NavigatorBounds): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** Where to reopen, or null to dock back instead: its monitor is gone, or most
 *  of the window would be off every screen. */
export function restorableBounds(state: NavigatorState, displays: readonly DisplayArea[]): NavigatorBounds | null {
  const { bounds, displayId } = state
  if (!bounds) return null
  if (displayId !== undefined && !displays.some(display => display.id === displayId)) return null
  const visible = displays.reduce((sum, display) => sum + overlap(bounds, display.workArea), 0)
  return visible >= (bounds.width * bounds.height) / 2 ? bounds : null
}

/** Ask a main renderer to draw a sidebar, or release its existing sidebar. */
export type NavigatorHostMessage = { generation: number } | null

/** Shown to every main window: popped out or not, Follow, and how many main
 *  windows there are (the Follow switch only shows with two or more). */
export interface NavigatorStatus { poppedOut: boolean; follow: boolean; mainWindows: number }
