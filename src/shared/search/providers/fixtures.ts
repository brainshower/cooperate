// =============================================================================
// Recorded provider responses. One entry per registered adapter, carrying the
// raw body the provider returns and the normalised SearchResult[] the adapter
// must produce from it.
//
// Recorded from each provider's documented response shape, deliberately padded
// with the provider-specific junk those APIs really carry (ids, scores, profile
// blocks, favicons) so T-U-042's no-leakage assertion has something to prove.
// No test may depend on a live account, so these are the only provider bodies
// the suite ever sees — the unit adapter cases and the E2E stub server both read
// them from here (Test Plan §3.5, §5.4).
//
// This file lives inside the adapter directory on purpose: it is the one place
// besides the adapters themselves that knows a provider's wire shape (T-U-063).
// =============================================================================

import type { SearchResult } from '../types'

export interface RecordedProviderResponse {
  providerId: string
  /** Path prefix the adapter requests — enough for a stub server to route on. */
  path: string
  /** Raw provider body. */
  body: unknown
  /** What the adapter MUST normalise `body` into, in order. */
  expected: SearchResult[]
  /** The same results after REQ-033's `--markdown` normalisation. Declared per
   *  provider so a newly registered adapter must state both forms, and so the
   *  expected Markdown for a real provider body lives beside that body. */
  expectedMarkdown: SearchResult[]
  /** Whether this provider returns page content in the same call (REQ-010). */
  returnsContent: boolean
}

export const RECORDED_PROVIDER_RESPONSES: readonly RecordedProviderResponse[] = [
  {
    providerId: 'firecrawl',
    path: '/v1/search',
    returnsContent: true,
    body: {
      success: true,
      warning: null,
      data: [
        {
          url: 'https://example.test/rope',
          // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
          title: 'How rope is made',
          description: 'A short account of <strong>laying</strong> and twisting &#x2014; Cooper&#x27;s method.',
          markdown: '# How rope is made\n\nStrands are twisted one way, the rope the other.\n\n```html\n<div class="strand">twist</div>\n```',
          metadata: { statusCode: 200, sourceURL: 'https://example.test/rope', language: 'en' },
        },
        {
          url: 'https://example.test/knots',
          // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
          title: 'Knots that hold',
          description: 'Bowline, sheet bend, and when each fails.',
          markdown: '# Knots that hold\n\nThe bowline does not slip under load.',
          metadata: { statusCode: 200, sourceURL: 'https://example.test/knots' },
        },
      ],
    },
    expected: [
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'How rope is made',
        url: 'https://example.test/rope',
        snippet: 'A short account of <strong>laying</strong> and twisting &#x2014; Cooper&#x27;s method.',
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies page content
        content: '# How rope is made\n\nStrands are twisted one way, the rope the other.\n\n```html\n<div class="strand">twist</div>\n```',
      },
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'Knots that hold',
        url: 'https://example.test/knots',
        snippet: 'Bowline, sheet bend, and when each fails.',
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies page content
        content: '# Knots that hold\n\nThe bowline does not slip under load.',
      },
    ],
    expectedMarkdown: [
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'How rope is made',
        url: 'https://example.test/rope',
        snippet: 'A short account of **laying** and twisting — Cooper\'s method.',
        // The fenced example is byte-identical: REQ-033 must not strip tags
        // inside a code fence, which is where a page's own markup examples live.
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies page content
        content: '# How rope is made\n\nStrands are twisted one way, the rope the other.\n\n```html\n<div class="strand">twist</div>\n```',
      },
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'Knots that hold',
        url: 'https://example.test/knots',
        snippet: 'Bowline, sheet bend, and when each fails.',
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies page content
        content: '# Knots that hold\n\nThe bowline does not slip under load.',
      },
    ],
  },
  {
    providerId: 'brave',
    path: '/res/v1/web/search',
    returnsContent: false,
    body: {
      type: 'search',
      query: { original: 'rope', country: 'us' },
      mixed: { type: 'mixed', main: [{ type: 'web', index: 0, all: false }] },
      web: {
        type: 'search',
        family_friendly: true,
        results: [
          {
            type: 'search_result',
            // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
            title: 'How rope is made',
            url: 'https://example.test/rope',
            description: 'A short account of <strong>laying</strong> and twisting &#x2014; Cooper&#x27;s method.',
            age: '3 days ago',
            profile: { name: 'Example', long_name: 'example.test', img: 'https://example.test/f.ico' },
            meta_url: { scheme: 'https', netloc: 'example.test', path: '/rope' },
            language: 'en',
          },
          {
            type: 'search_result',
            // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
            title: 'Knots that hold',
            url: 'https://example.test/knots',
            description: 'Bowline, sheet bend, and when each fails.',
            profile: { name: 'Example', long_name: 'example.test' },
            meta_url: { scheme: 'https', netloc: 'example.test', path: '/knots' },
          },
        ],
      },
    },
    expected: [
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'How rope is made',
        url: 'https://example.test/rope',
        snippet: 'A short account of <strong>laying</strong> and twisting &#x2014; Cooper&#x27;s method.',
      },
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'Knots that hold',
        url: 'https://example.test/knots',
        snippet: 'Bowline, sheet bend, and when each fails.',
      },
    ],
    expectedMarkdown: [
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'How rope is made',
        url: 'https://example.test/rope',
        snippet: 'A short account of **laying** and twisting — Cooper\'s method.',
      },
      {
        // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture supplies a result title
        title: 'Knots that hold',
        url: 'https://example.test/knots',
        snippet: 'Bowline, sheet bend, and when each fails.',
      },
    ],
  },
]

/** The recorded response for a provider id. Throws rather than returning
 *  undefined so a newly registered adapter without a recording fails loudly. */
export function recordedResponseFor(providerId: string): RecordedProviderResponse {
  const found = RECORDED_PROVIDER_RESPONSES.find((r) => r.providerId === providerId)
  // eslint-disable-next-line messages/no-hardcoded-message -- this recorded test fixture reports a missing recording to the test runner
  if (!found) throw new Error(`no recorded response for search provider '${providerId}'`)
  return found
}
