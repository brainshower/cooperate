// =============================================================================
// The browser start page's address comes from the registry (Phase 20 REQ-012):
// `<startPageScheme>://newtab` is the start page; once the scheme differs, the
// old `cooperate://newtab` is an unknown address the address bar searches for.
// =============================================================================
// Test Plan: cooperate-rename §4.1.12

import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'

afterEach(() => {
  vi.doUnmock('../../shared/brand')
  vi.resetModules()
})

describe('start page address', () => {
  it('T-U-20.1.26 with the registry as shipped, <startPageScheme>://newtab is the start page', async () => {
    const { BROWSER_NEW_TAB_URL, isStartPageUrl } = await import('../../shared/types')
    expect(BROWSER_NEW_TAB_URL).toBe(`${BRAND.pinned.startPageScheme}://newtab`)
    expect(isStartPageUrl(`${BRAND.pinned.startPageScheme}://newtab`)).toBe(true)
    for (const other of [undefined, null, '', 'about:blank', 'https://example.com/', `${BRAND.pinned.startPageScheme}://other`]) {
      expect(isStartPageUrl(other)).toBe(false)
    }
  })

  it('T-U-20.1.26 under a registry swap, only the configured scheme is the start page and the old address is a search', async () => {
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    const { BROWSER_NEW_TAB_URL, isStartPageUrl } = await import('../../shared/types')
    const { isUrl } = await import('./browserUrl')
    expect(BROWSER_NEW_TAB_URL).toBe(`${SWAPPED_PINNED.startPageScheme}://newtab`)
    expect(isStartPageUrl(`${SWAPPED_PINNED.startPageScheme}://newtab`)).toBe(true)
    expect(isStartPageUrl('cooperate://newtab')).toBe(false)
    // Not the start page and not URL-shaped: the address bar treats it as a search (INV-02).
    expect(isUrl('cooperate://newtab')).toBe(false)
  })
})
