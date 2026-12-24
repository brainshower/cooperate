// Search adapters — Test Plan §3.5 (T-U-040 … T-U-044, T-U-052).
//
// Every case runs against the recorded responses in ./fixtures, never a live
// account, and every property case iterates SEARCH_PROVIDERS so a provider added
// later is covered the moment it is registered.

import { describe, expect, it, vi } from 'vitest'
import { SEARCH_PROVIDERS, searchProviderById } from './index'
import { recordedResponseFor, RECORDED_PROVIDER_RESPONSES } from './fixtures'
import {
  DEFAULT_SEARCH_LIMIT,
  SearchProviderError,
  type SearchContext,
  type SearchProviderAdapter,
} from '../types'

/** A fetch stub that records its calls and replies with `body` as JSON. */
function stubFetch(body: unknown, init?: { status?: number; malformed?: boolean }) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const impl = vi.fn(async (url: string | URL | Request, requestInit?: RequestInit) => {
    calls.push({ url: String(url), init: requestInit ?? {} })
    return {
      ok: (init?.status ?? 200) < 400,
      status: init?.status ?? 200,
      json: async () => {
        if (init?.malformed) throw new SyntaxError('not json')
        return body
      },
    } as unknown as Response
  })
  return { impl: impl as unknown as typeof globalThis.fetch, calls }
}

function contextFor(fetchImpl: typeof globalThis.fetch): SearchContext {
  return { apiKey: 'sk-test-do-not-leak', fetch: fetchImpl, timeoutMs: 15_000 }
}

const adapterFor = (id: string): SearchProviderAdapter => {
  const adapter = searchProviderById(id)
  if (!adapter) throw new Error(`unregistered provider ${id}`)
  return adapter
}

describe('REQ-010 adapters normalise a recorded response', () => {
  it('T-U-040 the content-returning adapter normalises and populates `content`', async () => {
    const recorded = RECORDED_PROVIDER_RESPONSES.find((r) => r.returnsContent)!
    const { impl } = stubFetch(recorded.body)
    const results = await adapterFor(recorded.providerId).search({ query: 'rope' }, contextFor(impl))

    expect(results).toStrictEqual(recorded.expected)
    // The load-bearing half: content came back in the SAME call (Spec §7.2).
    expect(results.every((r) => typeof r.content === 'string' && r.content.length > 0)).toBe(true)
  })

  it('T-U-041 the snippets-only adapter normalises with `content` absent', async () => {
    const recorded = RECORDED_PROVIDER_RESPONSES.find((r) => !r.returnsContent)!
    const { impl } = stubFetch(recorded.body)
    const results = await adapterFor(recorded.providerId).search({ query: 'rope' }, contextFor(impl))

    expect(results).toStrictEqual(recorded.expected)
    // Absent, not empty-string: an adapter must not fabricate the field.
    expect(results.every((r) => !('content' in r))).toBe(true)
  })

  it('T-U-040/T-U-041 exactly one recording exists per registered provider', () => {
    // Guards the two cases above against a provider being added with no
    // recording, which would silently narrow their scope to the old providers.
    expect(RECORDED_PROVIDER_RESPONSES.map((r) => r.providerId).sort())
      .toStrictEqual(SEARCH_PROVIDERS.map((p) => p.id).slice().sort())
    // And that the two v1 providers really do differ structurally, which is the
    // reason REQ-010 picked them.
    expect(new Set(RECORDED_PROVIDER_RESPONSES.map((r) => r.returnsContent)).size).toBe(2)
  })
})

describe('REQ-010 no provider-specific field leaks', () => {
  const ALLOWED_KEYS = ['title', 'url', 'snippet', 'content']

  for (const provider of SEARCH_PROVIDERS) {
    it(`T-U-042 ${provider.id} emits only the normalised keys`, async () => {
      const recorded = recordedResponseFor(provider.id)
      const { impl } = stubFetch(recorded.body)
      const results = await provider.search({ query: 'rope' }, contextFor(impl))

      expect(results.length).toBeGreaterThan(0)
      for (const result of results) {
        expect(Object.keys(result).sort()).toStrictEqual(
          Object.keys(result).filter((k) => ALLOWED_KEYS.includes(k)).sort(),
        )
      }
      // Positive control: the recorded body really does carry fields that WOULD
      // leak, so this case fails if normalisation is replaced by a passthrough.
      expect(JSON.stringify(recorded.body)).toMatch(/metadata|profile|meta_url/)
      expect(JSON.stringify(results)).not.toMatch(/metadata|profile|meta_url/)
    })
  }
})

describe('REQ-010 one outbound request per query', () => {
  for (const provider of SEARCH_PROVIDERS) {
    it(`T-U-043 ${provider.id} fetches exactly once, never a second call for content`, async () => {
      const recorded = recordedResponseFor(provider.id)
      const { impl, calls } = stubFetch(recorded.body)
      await provider.search({ query: 'rope' }, contextFor(impl))
      expect(calls).toHaveLength(1)
    })
  }
})

describe('REQ-008 limit handling', () => {
  for (const provider of SEARCH_PROVIDERS) {
    it(`T-U-044 ${provider.id} honours --limit and applies the documented default`, async () => {
      const recorded = recordedResponseFor(provider.id)

      const explicit = stubFetch(recorded.body)
      await provider.search({ query: 'rope', limit: 3 }, contextFor(explicit.impl))
      const sentExplicit = explicit.calls[0].url + String(explicit.calls[0].init.body ?? '')
      expect(sentExplicit, 'the requested limit must reach the provider').toMatch(/\b3\b/)

      const implied = stubFetch(recorded.body)
      await provider.search({ query: 'rope' }, contextFor(implied.impl))
      const sentImplied = implied.calls[0].url + String(implied.calls[0].init.body ?? '')
      expect(sentImplied, 'the documented default must be applied when absent')
        .toMatch(new RegExp(`\\b${DEFAULT_SEARCH_LIMIT}\\b`))
      // Different limits really do produce different requests, so the two
      // assertions above cannot both pass on a request that ignores the limit.
      expect(sentImplied).not.toBe(sentExplicit)
    })
  }
})

describe('REQ-011 outbound requests carry a timeout', () => {
  for (const provider of SEARCH_PROVIDERS) {
    it(`T-U-052 ${provider.id} passes an AbortSignal with a timeout`, async () => {
      const recorded = recordedResponseFor(provider.id)
      const { impl, calls } = stubFetch(recorded.body)
      await provider.search({ query: 'rope' }, { ...contextFor(impl), timeoutMs: 25 })

      const signal = calls[0].init.signal
      expect(signal, 'every provider call must be abortable').toBeInstanceOf(AbortSignal)
      expect(signal!.aborted).toBe(false)
      // Prove it is a TIMEOUT signal and not a never-firing one: the same
      // timeout the adapter was given must abort it on its own.
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(signal!.aborted, 'the signal must abort at the configured timeout').toBe(true)
    })
  }
})

describe('REQ-016 adapters map transport failures onto the taxonomy', () => {
  for (const provider of SEARCH_PROVIDERS) {
    it(`T-U-046 ${provider.id} maps a timeout, a network failure and a bad body`, async () => {
      const timedOut = vi.fn(async () => {
        const err = new Error('aborted')
        err.name = 'TimeoutError'
        throw err
      }) as unknown as typeof globalThis.fetch
      await expect(provider.search({ query: 'q' }, contextFor(timedOut)))
        .rejects.toMatchObject({ code: 'timeout' })

      const offline = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof globalThis.fetch
      await expect(provider.search({ query: 'q' }, contextFor(offline)))
        .rejects.toMatchObject({ code: 'network' })

      const garbage = stubFetch(null, { malformed: true })
      await expect(provider.search({ query: 'q' }, contextFor(garbage.impl)))
        .rejects.toMatchObject({ code: 'provider-error' })
    })

    it(`T-U-046 ${provider.id} maps 401/402/429/500 to distinct codes`, async () => {
      const cases: Array<[number, string]> = [
        [401, 'invalid-key'],
        [403, 'invalid-key'],
        [402, 'quota'],
        [429, 'rate-limited'],
        [500, 'provider-error'],
      ]
      for (const [status, code] of cases) {
        const { impl } = stubFetch({}, { status })
        await expect(
          provider.search({ query: 'q' }, contextFor(impl)),
          `HTTP ${status}`,
        ).rejects.toMatchObject({ code })
      }
    })

    it(`T-U-047 ${provider.id} reports zero results as zero results, not an error`, async () => {
      // The provider's own "nothing found" shape: a 200 with an empty list.
      const empty = provider.id === RECORDED_PROVIDER_RESPONSES.find((r) => r.returnsContent)!.providerId
        ? { success: true, data: [] }
        : { web: { results: [] } }
      const { impl } = stubFetch(empty)
      await expect(provider.search({ query: 'q' }, contextFor(impl))).resolves.toStrictEqual([])
    })

    it(`T-U-048 ${provider.id} never puts the API key in a thrown error`, async () => {
      const { impl } = stubFetch({}, { status: 401 })
      const error = await provider.search({ query: 'q' }, contextFor(impl)).catch((e) => e)
      expect(error).toBeInstanceOf(SearchProviderError)
      // Positive control: the key really was sent, so this is not vacuous.
      expect(JSON.stringify(String(error.message) + String(error.stack)))
        .not.toContain('sk-test-do-not-leak')
    })

    it(`T-U-048 ${provider.id} redacts the key even when fetch itself leaks it`, async () => {
      // OBS-E-001. Every message this module builds is key-free by
      // construction, but `fetch` is injected and its error text is not ours to
      // guarantee. A transport that echoes the request — headers included — must
      // still not put the key in front of the caller.
      const leaky = vi.fn(async () => {
        throw new Error('connect ECONNREFUSED — request was Authorization: Bearer sk-test-do-not-leak')
      }) as unknown as typeof globalThis.fetch

      const error = await provider.search({ query: 'q' }, contextFor(leaky)).catch((e) => e)
      expect(error).toBeInstanceOf(SearchProviderError)
      expect(error.code).toBe('network')
      expect(error.message).not.toContain('sk-test-do-not-leak')
      // Redacted, not swallowed: the diagnosis an agent needs survives.
      expect(error.message).toContain('ECONNREFUSED')
      expect(error.message).toContain('<redacted>')
    })
  }
})

describe('the key reaches the provider (control for T-U-048)', () => {
  for (const provider of SEARCH_PROVIDERS) {
    it(`${provider.id} authenticates with the supplied key`, async () => {
      const recorded = recordedResponseFor(provider.id)
      const { impl, calls } = stubFetch(recorded.body)
      await provider.search({ query: 'rope' }, contextFor(impl))
      const headers = JSON.stringify(calls[0].init.headers ?? {})
      expect(headers).toContain('sk-test-do-not-leak')
    })
  }
})
