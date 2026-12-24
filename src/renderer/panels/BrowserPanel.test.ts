// =============================================================================
// URL helpers used by BrowserPanel address bar.
//
// Regression: prior versions hard-coded an http(s)-only protocol prefix, which
// rewrote `file:///path/to/index.html` into `https://file:///...` and made
// local HTML files unreachable from the browser panel (issue #106).
// =============================================================================
// Test Plan: remote-connection §4.6.1

import { describe, it, expect } from 'vitest'
import { isUrl, normalizeUrl } from './browserUrl'
import { pageLoadErrorFrom, remoteLoadErrorFrom } from './browserLoadError'

describe(isUrl, () => {
  it('recognises absolute http(s) URLs', () => {
    expect(isUrl('http://example.com')).toBe(true)
    expect(isUrl('https://example.com/path')).toBe(true)
  })

  it('recognises file:// URLs', () => {
    expect(isUrl('file:///Users/foo/index.html')).toBe(true)
  })

  it('recognises POSIX absolute paths', () => {
    expect(isUrl('/Users/foo/index.html')).toBe(true)
    expect(isUrl('/etc/hosts')).toBe(true)
  })

  it('recognises Windows absolute paths', () => {
    expect(isUrl('C:\\Users\\foo\\index.html')).toBe(true)
    expect(isUrl('C:/Users/foo/index.html')).toBe(true)
  })

  it('recognises domains and localhost', () => {
    expect(isUrl('example.com')).toBe(true)
    expect(isUrl('localhost:3000')).toBe(true)
    expect(isUrl('myhost:8080/path')).toBe(true)
  })

  it('treats spaces as a search query', () => {
    expect(isUrl('how to use file://')).toBe(false)
  })

  it('recognises remote-workspace locators (never leaked to a search engine)', () => {
    expect(isUrl('cooperate-runtime://srv_x/%2Fhome%2Fdev%2Findex.html')).toBe(true)
  })

  it('treats single bare words as search queries', () => {
    expect(isUrl('react')).toBe(false)
  })
})

describe(normalizeUrl, () => {
  it('passes http(s) and about: through unchanged', () => {
    expect(normalizeUrl('http://example.com')).toBe('http://example.com')
    expect(normalizeUrl('https://example.com')).toBe('https://example.com')
    expect(normalizeUrl('about:blank')).toBe('about:blank')
  })

  it('passes data URLs through unchanged', () => {
    const url = 'data:text/html,<h1>Hello world</h1>'
    expect(isUrl(url)).toBe(true)
    expect(normalizeUrl(url)).toBe(url)
  })

  it('passes file:// URLs through unchanged', () => {
    expect(normalizeUrl('file:///Users/foo/index.html')).toBe('file:///Users/foo/index.html')
  })

  it('passes remote-workspace locators through untouched (never rewritten to file:// or https://)', () => {
    const locator = 'cooperate-runtime://srv_x/%2Fhome%2Fdev%2Findex.html'
    expect(normalizeUrl(locator)).toBe(locator)
  })

  it('prepends file:// to POSIX absolute paths', () => {
    expect(normalizeUrl('/Users/foo/index.html')).toBe('file:///Users/foo/index.html')
  })

  it('escapes #, ?, and % in POSIX paths so they are not parsed as URL syntax', () => {
    expect(normalizeUrl('/tmp/a#b.html')).toBe('file:///tmp/a%23b.html')
    expect(normalizeUrl('/tmp/a?b.html')).toBe('file:///tmp/a%3Fb.html')
    expect(normalizeUrl('/tmp/100%done.html')).toBe('file:///tmp/100%25done.html')
  })

  it('converts Windows absolute paths to file:// URLs with forward slashes', () => {
    expect(normalizeUrl('C:\\Users\\foo\\index.html')).toBe('file:///C:/Users/foo/index.html')
    expect(normalizeUrl('C:/Users/foo/index.html')).toBe('file:///C:/Users/foo/index.html')
  })

  it('escapes URL syntax characters in Windows paths', () => {
    expect(normalizeUrl('C:\\tmp\\a#b.html')).toBe('file:///C:/tmp/a%23b.html')
  })

  it('prepends http:// for localhost variants', () => {
    expect(normalizeUrl('localhost')).toBe('http://localhost')
    expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
  })

  it('prepends https:// for bare domains', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com')
    expect(normalizeUrl('example.com/path')).toBe('https://example.com/path')
  })
})

describe(pageLoadErrorFrom, () => {
  it('reports main-frame failures with their description', () => {
    expect(
      pageLoadErrorFrom({ errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true }),
    ).toBe('ERR_NAME_NOT_RESOLVED')
  })

  it('falls back to a generic message when the main-frame error has no description', () => {
    expect(pageLoadErrorFrom({ errorCode: -2, isMainFrame: true })).toBe('Failed to load page')
  })

  it('ignores subframe failures so a blocked tracker does not hide the page', () => {
    expect(
      pageLoadErrorFrom({ errorCode: -118, errorDescription: 'ERR_CONNECTION_TIMED_OUT', isMainFrame: false }),
    ).toBeNull()
  })

  it('ignores aborted loads (ERR_ABORTED) even on the main frame', () => {
    expect(
      pageLoadErrorFrom({ errorCode: -3, errorDescription: 'ERR_ABORTED', isMainFrame: true }),
    ).toBeNull()
  })

  it('treats a missing isMainFrame flag as a main-frame failure', () => {
    expect(pageLoadErrorFrom({ errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED' })).toBe(
      'ERR_NAME_NOT_RESOLVED',
    )
  })
})

// Remote Connection — the reason a remote workspace's panel gives for a failed
// load — Phase 23, sub-phase 1 (REQ-017 AC2, REQ-020 AC4).
describe(remoteLoadErrorFrom, () => {
  const server = 'matt@nas.local'
  it('T-U-23.1.32 a server program without the browser route says the server needs an update, whatever Chromium reported', () => {
    expect(remoteLoadErrorFrom({ errorCode: -130, errorDescription: 'ERR_PROXY_CONNECTION_FAILED', isMainFrame: true, serverNeedsUpdate: true }, server))
      .toMatch(/^.+ on this server needs an update for this\.$/)
    expect(remoteLoadErrorFrom({ errorCode: -120, isMainFrame: true, serverNeedsUpdate: true }, server)).not.toContain('{{appName}}')
  })

  it('T-U-23.1.32 any other route failure names the server; other failures keep Chromium\'s words; ignored failures stay ignored', () => {
    for (const errorCode of [-111, -120, -121, -130]) {
      expect(remoteLoadErrorFrom({ errorCode, errorDescription: 'ERR_X', isMainFrame: true }, server)).toBe("Couldn't load this page through matt@nas.local.")
    }
    expect(remoteLoadErrorFrom({ errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true }, server)).toBe('ERR_NAME_NOT_RESOLVED')
    expect(remoteLoadErrorFrom({ errorCode: -3, isMainFrame: true, serverNeedsUpdate: true }, server)).toBeNull()
    expect(remoteLoadErrorFrom({ errorCode: -120, isMainFrame: false, serverNeedsUpdate: true }, server)).toBeNull()
  })
})
