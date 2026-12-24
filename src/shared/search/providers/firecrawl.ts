// =============================================================================
// Firecrawl adapter. Chosen (with Brave) because the two differ structurally:
// Firecrawl returns page content in the SAME call as the results, so it is what
// shapes SearchResult.content into an optional field rather than a second fetch.
//
// One call per query, always (T-U-043). If Firecrawl declines to scrape a hit,
// `content` is simply absent for that result — never synthesised.
// =============================================================================

import {
  asText,
  resolveSearchLimit,
  searchFetchJson,
  type SearchProviderAdapter,
  type SearchResult,
} from '../types'

const BASE_URL = 'https://api.firecrawl.dev'

interface FirecrawlHit {
  title?: unknown
  url?: unknown
  description?: unknown
  markdown?: unknown
}

export const firecrawlAdapter = {
  id: 'firecrawl' as const,
  // eslint-disable-next-line messages/no-hardcoded-message -- Firecrawl is the provider product name
  label: 'Firecrawl',
  keyUrl: 'https://firecrawl.dev',

  async search(query, context) {
    const base = context.endpoint ?? BASE_URL
    const body = await searchFetchJson(`${base}/v1/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${context.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: query.query,
        limit: resolveSearchLimit(query.limit),
        // Asking for markdown in the same request is the whole point of this
        // provider: it is what lets `content` be populated without a second
        // fetch (Requirements §7.2).
        scrapeOptions: { formats: ['markdown'] },
      }),
    }, context)

    const hits = (body as { data?: unknown } | null)?.data
    if (!Array.isArray(hits)) return []
    return hits.flatMap((raw): SearchResult[] => {
      const hit = raw as FirecrawlHit
      const url = asText(hit.url)
      if (!url) return []
      const content = asText(hit.markdown)
      return [{
        title: asText(hit.title),
        url,
        snippet: asText(hit.description),
        // Optional, and only when the provider actually returned it.
        ...(content ? { content } : {}),
      }]
    })
  },
} satisfies SearchProviderAdapter
