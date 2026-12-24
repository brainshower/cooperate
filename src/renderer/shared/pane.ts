/** Shared body preview threshold and detail pane resize clamp. */
export const BODY_PREVIEW_LINES = 6
export const DETAIL_MIN_WIDTH = 340

export const BODY_PREVIEW_MAX_HEIGHT = 88

/** Narrow Panels REQ-004: what stays visible beside a details pane (one padded map column). */
export const PANE_CONTENT_MIN_WIDTH = 272

/** Narrow Panels REQ-002: there is no room for a pane beside its content. Not laid out yet (0) counts as wide. */
export function isPaneNarrow(innerWidth: number): boolean {
  return innerWidth > 0 && innerWidth < DETAIL_MIN_WIDTH + PANE_CONTENT_MIN_WIDTH
}

/** Narrow Panels REQ-004: the width to draw for a remembered width. An unmeasured panel doesn't limit it. */
export function clampPaneWidth(width: number, innerWidth: number): number {
  const wanted = Number.isFinite(width) ? Math.max(DETAIL_MIN_WIDTH, width) : DETAIL_MIN_WIDTH
  return innerWidth > 0 ? Math.max(DETAIL_MIN_WIDTH, Math.min(wanted, Math.floor(innerWidth - PANE_CONTENT_MIN_WIDTH))) : wanted
}
