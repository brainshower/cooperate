// =============================================================================
// Per-CLI-session search query counter (REQ-015). Scoped to CATE_CLI_SESSION_ID,
// which reaches main as the request's `clientId`.
//
// No cap, no rate limit, no spend display — REQ-015 resolves those to Phase 6,
// because a cap requires deciding what happens when it is reached.
// =============================================================================

const counts = new Map<string, number>()

/** Record one query for a session and return the session's new total. Sessions
 *  with no id share a single bucket rather than going uncounted. */
export function countSearchQuery(sessionId: string | undefined): number {
  const key = sessionId || '(no-session)'
  const next = (counts.get(key) ?? 0) + 1
  counts.set(key, next)
  return next
}

/** This session's total so far, without recording a query. */
export function searchQueryCount(sessionId: string | undefined): number {
  return counts.get(sessionId || '(no-session)') ?? 0
}

/** Test seam — the counter is process-lifetime state by design. */
export function resetSearchQueryCounts(): void {
  counts.clear()
}
