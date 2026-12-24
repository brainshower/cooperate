import { englishT } from '../i18n'
// =============================================================================
// Search provider contract — Requirements §7.2 (REQ-010, REQ-011, REQ-016).
//
// The shapes here are normative and fixed by the spec: an adapter normalises its
// provider's response into SearchResult[] and nothing provider-specific may
// travel any further. `content` is populated ONLY where the provider returns it
// in the same call; an adapter must never issue a second request to fill it.
//
// This file is deliberately provider-agnostic — no provider is named here, which
// is half of what makes the abstraction real (T-U-063).
// =============================================================================

/** One search, as asked for by the caller. */
export interface SearchQuery {
  query: string
  limit?: number
}

/** One normalised result. `content` is optional and present only when the
 *  provider returned page text alongside the hit in the SAME call. */
export interface SearchResult {
  title: string
  url: string
  snippet: string
  content?: string
}

/** A successful search. `queryCount` is how many queries this CLI session has
 *  made (REQ-015). */
export interface SearchResponse {
  results: SearchResult[]
  provider: string
  queryCount: number
}

/** The closed error taxonomy (Requirements §7.2). Provider failures are mapped
 *  onto these; no adapter may invent a code. */
export const SEARCH_ERROR_CODES = [
  'missing-key',
  'invalid-key',
  'quota',
  'rate-limited',
  'timeout',
  'network',
  'provider-error',
] as const

export type SearchErrorCode = (typeof SEARCH_ERROR_CODES)[number]

export interface SearchError {
  code: SearchErrorCode
  message: string
}

/** Thrown by an adapter (or the service) so a failure carries its taxonomy code
 *  all the way out. Never carries the API key — REQ-012 forbids it in any error. */
export class SearchProviderError extends Error {
  constructor(public readonly code: SearchErrorCode, message: string) {
    super(message)
    this.name = 'SearchProviderError'
  }
}

/** Everything an adapter needs to make its one call. `fetch` and `endpoint` are
 *  injected so adapters are testable without a live account and without a
 *  network (T-U-040 … T-U-043), and so E2E can point them at a local stub. */
export interface SearchContext {
  apiKey: string
  fetch: typeof globalThis.fetch
  timeoutMs: number
  /** Overrides the provider's own base URL. Test/E2E seam only. */
  endpoint?: string
}

/** The whole provider interface. Adding a provider is a new module exporting one
 *  of these plus a line in the registry — REQ-010. */
export interface SearchProviderAdapter {
  /** Stable id used by `--provider` and the `searchProvider` setting. */
  readonly id: string
  /** Human label for the settings dropdown. */
  readonly label: string
  /** Where the user gets a key, shown in settings. */
  readonly keyUrl: string
  search(query: SearchQuery, context: SearchContext): Promise<SearchResult[]>
}

/** `--limit`'s documented default (REQ-008). */
export const DEFAULT_SEARCH_LIMIT = 10

/** Hard ceiling on `--limit` so a typo cannot ask a provider for thousands of
 *  results. Providers clamp further; this is Cate's own bound. */
const MAX_SEARCH_LIMIT = 50

/** REQ-011's outbound budget. Matches the catalog fetch's order of magnitude. */
export const SEARCH_TIMEOUT_MS = 15_000

/** Map an HTTP status onto the taxonomy. These are HTTP semantics, not provider
 *  quirks, so both adapters get the same reading through searchFetchJson. */
function searchErrorForStatus(status: number): SearchErrorCode {
  if (status === 401 || status === 403) return 'invalid-key'
  if (status === 402) return 'quota'
  if (status === 429) return 'rate-limited'
  return 'provider-error'
}

/**
 * The single outbound call an adapter makes: `fetch` + `AbortSignal.timeout`
 * (REQ-011, matching src/main/extensions/catalog.ts:108), with every failure
 * mode already mapped onto the taxonomy. Returns parsed JSON.
 */
export async function searchFetchJson(
  url: string,
  init: RequestInit,
  context: SearchContext,
): Promise<unknown> {
  let response: Response
  try {
    response = await context.fetch(url, {
      ...init,
      signal: AbortSignal.timeout(context.timeoutMs),
    })
  } catch (err) {
    // A timeout is distinguishable from any other transport failure (REQ-011:
    // "A timeout MUST surface as a distinguishable error, not an empty result
    // set"). AbortSignal.timeout rejects with a TimeoutError DOMException.
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new SearchProviderError('timeout', englishT('main:searchProvider.timedOut', { milliseconds: String(context.timeoutMs) }))
    }
    throw new SearchProviderError(
      'network',
      englishT('main:searchProvider.requestFailed', { detail: String(redactSearchKey(errorText(err), context.apiKey)) }),
    )
  }
  if (!response.ok) {
    throw new SearchProviderError(
      searchErrorForStatus(response.status),
      englishT('main:searchProvider.httpStatus', { status: String(response.status) }),
    )
  }
  try {
    return await response.json()
  } catch {
    throw new SearchProviderError('provider-error', englishT('main:searchProvider.malformedResponse'))
  }
}

/** An error's own message, never the request that produced it. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Strip the API key out of any text that is about to be shown or logged.
 *
 * REQ-012's "MUST NOT appear in logs, in CLI output, or in any error message" is
 * absolute, and every message this module builds is already key-free by
 * construction. What is NOT ours to guarantee is the text a `fetch`
 * implementation puts in its own errors — `fetch` is injected here, and Node's
 * is not the only thing that can be passed in. This makes the guarantee
 * structural instead of contingent on a third party's error strings.
 *
 * No-ops on an empty key: replacing the empty string would splice the
 * replacement between every character.
 */
export function redactSearchKey(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join('<redacted>') : text
}

/** Clamp a requested limit into [1, MAX_SEARCH_LIMIT], defaulting when absent. */
export function resolveSearchLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_SEARCH_LIMIT
  if (!Number.isInteger(limit) || limit < 1) return DEFAULT_SEARCH_LIMIT
  return Math.min(limit, MAX_SEARCH_LIMIT)
}

/** Coerce an unknown JSON value to a trimmed string, or ''. Adapters use this so
 *  a provider returning null/undefined for a field cannot leak `undefined` into
 *  the normalised result. */
export function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** What Settings knows about a provider's stored key: whether one exists, never
 *  what it is (REQ-012, REQ-013). */
export interface SearchKeyStatus {
  providerId: string
  stored: boolean
  /** A joined workspace's server can't be reached now: its keys can't be read or changed. */
  unreachable?: boolean
  /** The key is a joined workspace's server's (its status, or unreachable), not this computer's.
   *  Absent for this computer's own keys, an older server app's included (no `serve.keys`). */
  served?: boolean
}
