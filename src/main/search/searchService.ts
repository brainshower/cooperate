// =============================================================================
// Search service — the main-process half of `cate search` (REQ-008 … REQ-016).
//
// Everything outbound happens here, in main, never in a browser panel guest:
// issuing the request from a guest would place it in the user's browsing session
// (REQ-011). The service resolves the provider, fetches the key from the
// encrypted store, calls the one adapter, counts the query, and maps every
// failure onto the fixed taxonomy.
// =============================================================================

import { setKeyHealth } from '../keyHealth'
import { t, englishT } from '../../shared/i18n'
import log from '../logger'
import { getSetting } from '../settingsFile'
import {
  SEARCH_TIMEOUT_MS,
  SearchProviderError,
  redactSearchKey,
  resolveSearchLimit,
  type SearchError,
  type SearchResponse,
} from '../../shared/search/types'
import { resultToMarkdown } from '../../shared/search/markdown'
import {
  DEFAULT_SEARCH_PROVIDER,
  searchProviderById,
} from '../../shared/search/providers'
import { getSearchKey } from './searchKeyStore'
import { countSearchQuery } from './queryCounter'

/** Where the user fixes a key problem. Named in the error so an agent hitting a
 *  missing key can tell the human exactly where to go (REQ-016, T-E-016). */
export const SEARCH_SETTINGS_LOCATION = t('main:search.settingsLocation')

export interface SearchRequest {
  query: string
  limit?: number
  /** Overrides the configured default for THIS invocation only (REQ-008). */
  provider?: string
  disabledProviders?: readonly string[]
  /** CATE_CLI_SESSION_ID — the counter's scope (REQ-015). */
  sessionId?: string
  /** Opt in to Markdown-normalised `snippet` and `content` (REQ-033). Off by
   *  default: the raw provider text is what shipped, and a caller picking a
   *  link out of a result list does not need it rewritten. */
  markdown?: boolean
}

export interface SearchDeps {
  fetch: typeof globalThis.fetch
  /** Provider base-URL override. E2E points this at a local stub so no test
   *  depends on a live account. */
  endpoint?: string
}

function defaultDeps(): SearchDeps {
  return {
    fetch: globalThis.fetch,
    endpoint: process.env.CATE_E2E === '1' ? process.env.CATE_E2E_SEARCH_ENDPOINT : undefined,
  }
}

function fail(code: SearchError['code'], message: string): SearchError {
  return { code, message }
}

/**
 * Run one search. Returns the normalised response, or a taxonomy error — never
 * throws, and never includes the API key in either (REQ-012, REQ-016).
 */
export async function runSearch(
  request: SearchRequest,
  deps: SearchDeps = defaultDeps(),
): Promise<SearchResponse | SearchError> {
  const query = request.query.trim()
  if (!query) return fail('provider-error', englishT('main:webSearch.queryRequired'))

  // `--provider` beats the setting, which beats the registry's default. Nothing
  // is written back, so the override lasts exactly one invocation.
  const configured = getSetting('searchProvider')
  const providerId = request.provider
    || (typeof configured === 'string' && configured ? configured : DEFAULT_SEARCH_PROVIDER)
  const provider = searchProviderById(providerId)
  if (!provider) {
    return fail('provider-error', englishT('main:webSearch.unknownProvider', { provider: String(providerId), settings: String(SEARCH_SETTINGS_LOCATION) }))
  }

  if (request.disabledProviders?.includes(provider.id)) {
    return fail('provider-error', t('externalTools:builtIn.offWorkspace', { tool: provider.label }))
  }

  const apiKey = await getSearchKey(provider.id)
  if (!apiKey) {
    return fail(
      'missing-key',
      englishT('main:webSearch.apiKeyMissing', { provider: String(provider.label), settings: String(SEARCH_SETTINGS_LOCATION) }),
    )
  }

  try {
    const results = await provider.search(
      { query, limit: resolveSearchLimit(request.limit) },
      {
        apiKey,
        fetch: deps.fetch,
        timeoutMs: SEARCH_TIMEOUT_MS,
        ...(deps.endpoint ? { endpoint: deps.endpoint } : {}),
      },
    )
    // Counted once per query that reached the provider and came back. Zero
    // results is a successful query and still counts (REQ-016: zero results is
    // not an error).
    // Applied here, once, for every provider — REQ-033's "across the board"
    // clause. Doing it per adapter would duplicate it and invite the two to
    // drift apart.
    setKeyHealth(provider.id, 'ok')
    const normalised = request.markdown ? results.map(resultToMarkdown) : results
    return { results: normalised, provider: provider.id, queryCount: countSearchQuery(request.sessionId) }
  } catch (err) {
    if (err instanceof SearchProviderError) {
      if (err.code === 'invalid-key') setKeyHealth(provider.id,'needsAttention')
      else if (['network','timeout','provider-error'].includes(err.code)) setKeyHealth(provider.id,'unreachable')
      log.warn('[search] %s query failed (%s)', provider.id, err.code)
      return fail(err.code, err.message)
    }
    // An adapter bug, not a provider failure. Log the provider and the message,
    // never the error object — `%O` would walk `cause`, and an adapter that
    // attached its request to the error would put the key in the log (REQ-012).
    log.warn(
      '[search] %s adapter threw: %s',
      provider.id,
      redactSearchKey(err instanceof Error ? err.message : String(err), apiKey),
    )
    return fail('provider-error', englishT('main:webSearch.unexpectedFailure'))
  }
}
