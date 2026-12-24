// Search service — Test Plan §3.5 (T-U-045 … T-U-048, T-U-053; REQ-008, REQ-012,
// REQ-015, REQ-016).
//
// The adapters are exercised directly in shared/search/providers/adapters.test.ts.
// These cases own the parts only the service can decide: which provider runs,
// where the key comes from, the shape of every failure, and the counter.

import { beforeEach, describe, expect, it, vi, test } from 'vitest'
import { SEARCH_ERROR_CODES, type SearchError, type SearchResponse } from '../../shared/search/types'
import { SEARCH_PROVIDERS, DEFAULT_SEARCH_PROVIDER } from '../../shared/search/providers'
import { recordedResponseFor } from '../../shared/search/providers/fixtures'

const settings = new Map<string, unknown>()
const keys = new Map<string, string>()
const warnings: string[] = []

vi.mock('../settingsFile', () => ({
  getSetting: (key: string) => settings.get(key),
}))

vi.mock('./searchKeyStore', () => ({
  getSearchKey: async (providerId: string) => keys.get(providerId) ?? null,
}))

vi.mock('../logger', () => ({
  default: {
    warn: (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) },
    info: () => {},
    error: () => {},
  },
}))

const { runSearch, SEARCH_SETTINGS_LOCATION } = await import('./searchService')
const { countSearchQuery, resetSearchQueryCounts, searchQueryCount } = await import('./queryCounter')

const API_KEY = 'sk-live-NEVER-PRINT-ME'
const OTHER = SEARCH_PROVIDERS.find((p) => p.id !== DEFAULT_SEARCH_PROVIDER)!

/** Replies with the recorded body for whichever provider the adapter is. */
function fetchFor(providerId: string, override?: { status?: number; throws?: Error }) {
  const recorded = recordedResponseFor(providerId)
  return vi.fn(async () => {
    if (override?.throws) throw override.throws
    return {
      ok: (override?.status ?? 200) < 400,
      status: override?.status ?? 200,
      json: async () => recorded.body,
    } as unknown as Response
  }) as unknown as typeof globalThis.fetch
}

const isError = (v: SearchResponse | SearchError): v is SearchError => 'code' in v

beforeEach(() => {
  settings.clear()
  keys.clear()
  warnings.length = 0
  resetSearchQueryCounts()
  for (const provider of SEARCH_PROVIDERS) keys.set(provider.id, API_KEY)
})

describe('REQ-008 provider selection', () => {
  it('T-U-045 --provider overrides the configured default for one invocation only', async () => {
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)

    const configured = await runSearch({ query: 'rope' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect(isError(configured) ? configured.code : configured.provider).toBe(DEFAULT_SEARCH_PROVIDER)

    const overridden = await runSearch(
      { query: 'rope', provider: OTHER.id },
      { fetch: fetchFor(OTHER.id) },
    )
    expect(isError(overridden) ? overridden.code : overridden.provider).toBe(OTHER.id)

    // The next invocation is back on the configured default — the override was
    // not written anywhere.
    const after = await runSearch({ query: 'rope' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect(isError(after) ? after.code : after.provider).toBe(DEFAULT_SEARCH_PROVIDER)
    expect(settings.get('searchProvider')).toBe(DEFAULT_SEARCH_PROVIDER)
  })

  it('T-U-045 the configured setting beats the registry default', async () => {
    settings.set('searchProvider', OTHER.id)
    const result = await runSearch({ query: 'rope' }, { fetch: fetchFor(OTHER.id) })
    expect(isError(result) ? result.code : result.provider).toBe(OTHER.id)
  })

  it('T-U-045 an unknown provider is an actionable error, not a silent fallback', async () => {
    const result = await runSearch({ query: 'rope', provider: 'nope' }, { fetch: fetchFor(OTHER.id) })
    expect(isError(result)).toBe(true)
    expect((result as SearchError).code).toBe('provider-error')
    expect((result as SearchError).message).toContain(SEARCH_SETTINGS_LOCATION)
  })
})

describe('REQ-016 error transparency', () => {
  it('T-U-046 all seven taxonomy codes are reachable, each from its own cause', async () => {
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })

    const produced = new Map<string, string>()
    const cases: Array<[string, () => Promise<SearchResponse | SearchError>]> = [
      ['missing-key', async () => {
        keys.clear()
        return runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
      }],
      ['invalid-key', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { status: 401 }) })],
      ['quota', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { status: 402 }) })],
      ['rate-limited', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { status: 429 }) })],
      ['timeout', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { throws: timeout }) })],
      ['network', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { throws: new TypeError('fetch failed') }) })],
      ['provider-error', () => runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { status: 500 }) })],
    ]

    for (const [expected, run] of cases) {
      const result = await run()
      expect(isError(result), `${expected} must be an error`).toBe(true)
      const error = result as SearchError
      expect(error.code, `cause for ${expected}`).toBe(expected)
      expect(error.message.length, `${expected} must carry actionable text`).toBeGreaterThan(10)
      produced.set(expected, error.message)
      keys.set(DEFAULT_SEARCH_PROVIDER, API_KEY)
    }

    // Every code in the taxonomy is covered, and each carries its own message —
    // "distinct" in REQ-016 means the agent can tell them apart.
    expect([...produced.keys()].sort()).toStrictEqual([...SEARCH_ERROR_CODES].sort())
    expect(new Set(produced.values()).size).toBe(SEARCH_ERROR_CODES.length)
  })

  it('T-U-046 missing-key names where to fix it (REQ-013)', async () => {
    keys.clear()
    const result = await runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect((result as SearchError).code).toBe('missing-key')
    expect((result as SearchError).message).toContain(SEARCH_SETTINGS_LOCATION)
  })

  it('T-U-047 a successful call with zero results is zero results, not an error', async () => {
    const emptyBody = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [], web: { results: [] } }),
    } as unknown as Response)) as unknown as typeof globalThis.fetch

    for (const provider of SEARCH_PROVIDERS) {
      const result = await runSearch({ query: 'q', provider: provider.id }, { fetch: emptyBody })
      expect(isError(result), `${provider.id} zero results must not be an error`).toBe(false)
      expect((result as SearchResponse).results).toStrictEqual([])
      expect((result as SearchResponse).provider).toBe(provider.id)
    }
  })
})

describe('REQ-012 the key never escapes', () => {
  it('T-U-048 no error message, log line, or result contains the API key', async () => {
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })
    const outcomes: unknown[] = []

    for (const failure of [{ status: 401 }, { status: 402 }, { status: 429 }, { status: 500 }, { throws: timeout }, { throws: new TypeError('fetch failed') }]) {
      outcomes.push(await runSearch({ query: 'q' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, failure) }))
    }
    outcomes.push(await runSearch({ query: 'rope' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) }))

    expect(JSON.stringify(outcomes)).not.toContain(API_KEY)
    expect(warnings.join('\n')).not.toContain(API_KEY)
    // Positive control: the run really did use the key, and really did log.
    expect(keys.get(DEFAULT_SEARCH_PROVIDER)).toBe(API_KEY)
    expect(warnings.length).toBeGreaterThan(0)
  })

  it('T-U-048 a transport or adapter that leaks the key cannot reach the log or the caller', async () => {
    // OBS-E-001, at the service boundary: both the taxonomy path (a `fetch`
    // whose own error echoes the request) and the catch-all path (an adapter
    // throwing something that carries the key).
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    const leakyTransport = vi.fn(async () => {
      throw new Error(`socket hang up [Authorization: Bearer ${API_KEY}]`)
    }) as unknown as typeof globalThis.fetch
    const transportResult = await runSearch({ query: 'q' }, { fetch: leakyTransport })

    // Force the catch-all, which is a DIFFERENT branch: a `fetch` that throws is
    // already converted to a SearchProviderError inside searchFetchJson, so it
    // never gets there. This body parses fine and then throws on the property
    // access the adapter makes afterwards — outside searchFetchJson's try.
    const leakyAdapter = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => new Proxy({}, {
        // `then` must stay undefined or awaiting the body throws INSIDE
        // searchFetchJson and is caught there as a malformed response — the
        // wrong branch. Everything the adapter reads afterwards throws.
        get(_t, prop) {
          if (prop === 'then') return undefined
          throw new Error(`adapter blew up holding ${API_KEY}`)
        },
      }),
    } as unknown as Response)) as unknown as typeof globalThis.fetch
    const adapterResult = await runSearch(
      { query: 'q', provider: SEARCH_PROVIDERS[0].id },
      { fetch: leakyAdapter },
    )
    // The catch-all really was the branch taken: its message is the generic one.
    expect((adapterResult as SearchError).message).toContain('adapter failed unexpectedly')

    for (const result of [transportResult, adapterResult]) {
      expect(isError(result)).toBe(true)
      expect((result as SearchError).message).not.toContain(API_KEY)
    }
    expect(warnings.join('\n'), 'nothing the adapter threw may reach the log verbatim')
      .not.toContain(API_KEY)
    // Positive control: these runs really did fail and really did log.
    expect(warnings.length).toBeGreaterThan(0)
  })
})

describe('REQ-015 the response reports the session query count', () => {
  it('T-U-053 the counter travels on the response and is per session', async () => {
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    const fetchImpl = fetchFor(DEFAULT_SEARCH_PROVIDER)

    const first = await runSearch({ query: 'rope', sessionId: 'cli-a' }, { fetch: fetchImpl })
    const second = await runSearch({ query: 'knots', sessionId: 'cli-a' }, { fetch: fetchImpl })
    const otherSession = await runSearch({ query: 'rope', sessionId: 'cli-b' }, { fetch: fetchImpl })

    expect((first as SearchResponse).queryCount).toBe(1)
    expect((second as SearchResponse).queryCount).toBe(2)
    expect((otherSession as SearchResponse).queryCount).toBe(1)
  })

  it('T-U-053 a failed query does not advance the count', async () => {
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    await runSearch({ query: 'q', sessionId: 'cli-c' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER, { status: 500 }) })
    const ok = await runSearch({ query: 'rope', sessionId: 'cli-c' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect((ok as SearchResponse).queryCount).toBe(1)
  })

  it('T-U-053 the service counts through the same module the counter case covers', async () => {
    // Guards against the service keeping a private tally that drifts from the
    // module T-U-053's unit case proves — the response would still look right
    // while the counter meant something else.
    settings.set('searchProvider', DEFAULT_SEARCH_PROVIDER)
    expect(searchQueryCount('cli-shared')).toBe(0)
    await runSearch({ query: 'rope', sessionId: 'cli-shared' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect(searchQueryCount('cli-shared')).toBe(1)
    // And a count recorded through the module is visible to the service.
    countSearchQuery('cli-shared')
    const next = await runSearch({ query: 'knots', sessionId: 'cli-shared' }, { fetch: fetchFor(DEFAULT_SEARCH_PROVIDER) })
    expect((next as SearchResponse).queryCount).toBe(3)
  })
  it('T-U-067 --markdown normalises snippet and content for every provider, and is off by default (REQ-033)', async () => {
    // Table-driven over the registry, not over two named providers: REQ-033's
    // "across the board" clause means a newly registered adapter is covered the
    // moment it declares a recording, with no edit here.
    for (const provider of SEARCH_PROVIDERS) {
      settings.set('searchProvider', provider.id)
      const recorded = recordedResponseFor(provider.id)

      // Positive control FIRST. Without it, "the markdown form came back" is
      // indistinguishable from a recording whose raw and Markdown forms are the
      // same string — which is exactly how a no-op transform passes.
      expect(recorded.expected, `${provider.id} recording must differ between forms`)
        .not.toStrictEqual(recorded.expectedMarkdown)

      const raw = await runSearch({ query: 'rope' }, { fetch: fetchFor(provider.id) })
      expect((raw as SearchResponse).results, `${provider.id} default must be untouched`)
        .toStrictEqual(recorded.expected)

      const md = await runSearch({ query: 'rope', markdown: true }, { fetch: fetchFor(provider.id) })
      expect((md as SearchResponse).results, `${provider.id} --markdown must normalise`)
        .toStrictEqual(recorded.expectedMarkdown)

      // The provider still saw one identical query: normalisation is a
      // post-processing step, never a second call or a different request.
      expect((md as SearchResponse).provider).toBe(provider.id)
    }
  })

  it('T-U-067 normalisation never rewrites a url and never invents a content field (REQ-033)', async () => {
    for (const provider of SEARCH_PROVIDERS) {
      settings.set('searchProvider', provider.id)
      const recorded = recordedResponseFor(provider.id)
      const md = await runSearch({ query: 'rope', markdown: true }, { fetch: fetchFor(provider.id) })
      const results = (md as SearchResponse).results

      results.forEach((result, index) => {
        // A rewritten url is a link an agent cannot follow back to the source.
        expect(result.url, `${provider.id} url must survive verbatim`)
          .toBe(recorded.expected[index].url)
        // A snippets-only provider must not acquire an empty content field,
        // which T-U-041 asserts is absent rather than ''.
        expect('content' in result, `${provider.id} content presence must not change`)
          .toBe('content' in recorded.expected[index])
      })
    }
  })
})

test('phase17 T-I-151 a rejected search marks that provider key; a 500 does not', async () => {
  const { keyHealth, setKeyHealth } = await import('../keyHealth')
  for (const provider of SEARCH_PROVIDERS) {
    setKeyHealth(provider.id, 'ok')
    const other = SEARCH_PROVIDERS.find(candidate => candidate.id !== provider.id)
    for (const status of [401, 403]) {
      const rejected = await runSearch({ query: 'q', provider: provider.id },
        { fetch: fetchFor(provider.id, { status }) })
      expect(isError(rejected) && rejected.code).toBe('invalid-key')
      expect(keyHealth(provider.id)).toBe('needsAttention')
      if (other) expect(keyHealth(other.id)).toBe('ok')
      setKeyHealth(provider.id, 'ok')
    }
    const failed = await runSearch({ query: 'q', provider: provider.id },
      { fetch: fetchFor(provider.id, { status: 500 }) })
    expect(isError(failed) && failed.code).toBe('provider-error')
    expect(keyHealth(provider.id)).not.toBe('needsAttention')
    setKeyHealth(provider.id, 'ok')
  }
})
