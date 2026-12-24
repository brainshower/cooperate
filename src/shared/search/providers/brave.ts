// =============================================================================
// Brave Search adapter. The structural counterpart to Firecrawl: snippets only,
// no page content, so `content` is always absent from its results. Keeping both
// in v1 is what proves the interface was shaped by a real difference rather than
// by two lookalike APIs (REQ-010).
// =============================================================================

import {
  asText,
  resolveSearchLimit,
  searchFetchJson,
  type SearchProviderAdapter,
  type SearchResult,
} from '../types'

const BASE_URL = 'https://api.search.brave.com'

interface BraveHit {
  title?: unknown
  url?: unknown
  description?: unknown
}

export const braveAdapter = {
  id: 'brave' as const,
  // eslint-disable-next-line messages/no-hardcoded-message -- Brave Search is the provider product name
  label: 'Brave Search',
  keyUrl: 'https://brave.com/search/api/',

  async search(query, context) {
    const base = context.endpoint ?? BASE_URL
    const params = new URLSearchParams({
      q: query.query,
      count: String(resolveSearchLimit(query.limit)),
    })
    const body = await searchFetchJson(`${base}/res/v1/web/search?${params}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': context.apiKey,
      },
    }, context)

    const hits = (body as { web?: { results?: unknown } } | null)?.web?.results
    if (!Array.isArray(hits)) return []
    return hits.flatMap((raw): SearchResult[] => {
      const hit = raw as BraveHit
      const url = asText(hit.url)
      if (!url) return []
      // No `content`: Brave returns snippets only. Synthesising it with a second
      // request is forbidden by Requirements §7.2.
      return [{ title: asText(hit.title), url, snippet: asText(hit.description) }]
    })
  },
} satisfies SearchProviderAdapter
