/** Internal page-search IPC. Markdown never crosses a workspace/runtime boundary. */
export type PageExtraction =
  | { empty: false; url?: string; title?: string; markdown: string; chars: number; estimatedTokens: number }
  | { empty: true; reason: string }
export interface BrowserPageSearchResult {
  panelId: string
  url?: string
  title?: string
  hits: { section: string; sectionLabel: string; snippet: string; score: number }[]
  empty?: true
  reason?: string
}
export type PageSearchAction =
  | { type: 'begin'; refresh?: boolean }
  | { type: 'commit'; snapshot: string; extraction: PageExtraction }
  | { type: 'query'; snapshot: string; query: string; limit?: number }
  | { type: 'read'; section: string }
  | { type: 'invalidate' }
  /** Wait up to `waitMs` for the page to stop loading: `{ loaded, waitedMs }`. */
  | { type: 'settle'; waitMs: number }
export interface PageSearchTicket { snapshot: string; cached: boolean }
export const STALE_SECTION = 'stale-section: Search the current page again to obtain a new section handle.'
export function validatePageSearch(query: unknown, limit: unknown = 5): asserts query is string {
  if (typeof query !== 'string' || !query.trim()) throw new Error('query-required')
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid-search-limit')
}

/** How long `browser_search` and `browser_read` wait for a page that is still loading
 *  before they answer `page-loading` (review 2026-12-16, part 2). */
export const PAGE_LOAD_WAIT_MS = 10_000

/** How long opening or moving a browser waits for its navigation to start. */
export const NAVIGATION_WAIT_MS = 8_000
