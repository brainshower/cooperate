// =============================================================================
// Provider registry. This module and its siblings are the ONLY place in the tree
// that names a search provider — adding one is a new adapter module plus a line
// here, and nothing else changes (REQ-010, asserted structurally by T-U-063).
// =============================================================================

import type { SearchProviderAdapter } from '../types'
import { braveAdapter } from './brave'
import { firecrawlAdapter } from './firecrawl'

export const SEARCH_PROVIDERS = [firecrawlAdapter, braveAdapter] as const

export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number]['id']

/** The out-of-the-box default, overridable by the `searchProvider` setting and
 *  per-invocation by `--provider`. */
export const DEFAULT_SEARCH_PROVIDER: SearchProviderId = SEARCH_PROVIDERS[0].id

/** Ids in registration order — what the settings dropdown renders, so the UI
 *  never hard-codes a provider name. */
export const SEARCH_PROVIDER_IDS: readonly string[] = SEARCH_PROVIDERS.map((p) => p.id)

/** The adapter for an id, or undefined for an unknown one. */
export function searchProviderById(id: string): SearchProviderAdapter | undefined {
  return SEARCH_PROVIDERS.find((provider) => provider.id === id)
}
