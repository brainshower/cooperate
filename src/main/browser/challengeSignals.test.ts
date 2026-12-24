import { describe, expect, it, vi } from 'vitest'
import type { HeadersReceivedResponse, OnHeadersReceivedListenerDetails, Session } from 'electron'
import {
  browserChallengeHint,
  clearBrowserChallengeResponse,
  recordBrowserChallengeResponse,
  watchBrowserChallengeResponses,
} from './challengeSignals'

function response(overrides: Partial<OnHeadersReceivedListenerDetails> = {}): OnHeadersReceivedListenerDetails {
  return {
    id: 1,
    url: 'https://example.test/article',
    method: 'GET',
    resourceType: 'mainFrame',
    referrer: '',
    timestamp: 1,
    statusLine: 'HTTP/1.1 403 Forbidden',
    statusCode: 403,
    webContentsId: 42,
    responseHeaders: { 'Cf-Mitigated': ['challenge'] },
    ...overrides,
  }
}

describe('browser challenge response signals', () => {
  it('records only Cloudflare main-frame challenge headers for the matching page', () => {
    recordBrowserChallengeResponse(response())
    expect(browserChallengeHint(42, 'https://example.test/article#section')).toBe('cloudflare')
    expect(browserChallengeHint(42, 'https://example.test/other')).toBeUndefined()
    expect(browserChallengeHint(41, 'https://example.test/article')).toBeUndefined()

    clearBrowserChallengeResponse(42)
    recordBrowserChallengeResponse(response({ resourceType: 'script' }))
    expect(browserChallengeHint(42, 'https://example.test/article')).toBeUndefined()
    recordBrowserChallengeResponse(response({ responseHeaders: { server: ['cloudflare'] } }))
    expect(browserChallengeHint(42, 'https://example.test/article')).toBeUndefined()
  })

  it('installs once per session and leaves response headers unchanged', () => {
    type HeaderListener = (details: OnHeadersReceivedListenerDetails, callback: (response: HeadersReceivedResponse) => void) => void
    const observed: { listener?: HeaderListener } = {}
    const onHeadersReceived = vi.fn((next: HeaderListener) => { observed.listener = next })
    const targetSession = { webRequest: { onHeadersReceived } } as unknown as Session
    watchBrowserChallengeResponses(targetSession)
    watchBrowserChallengeResponses(targetSession)
    expect(onHeadersReceived).toHaveBeenCalledOnce()

    const callback = vi.fn()
    observed.listener?.(response({ webContentsId: 43 }), callback)
    expect(callback).toHaveBeenCalledWith({})
    expect(browserChallengeHint(43, 'https://example.test/article')).toBe('cloudflare')
    clearBrowserChallengeResponse(43)
  })
})
