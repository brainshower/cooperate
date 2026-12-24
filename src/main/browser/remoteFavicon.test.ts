// Remote Connection — a remote page's icon comes through the server — Phase: 23, sub-phase 1 (REQ-015, INV-03)
// Test Plan: remote-connection §4.6.3

import { describe, expect, it, vi } from 'vitest'
import { REMOTE_FAVICON_MAX_BYTES, remoteFaviconDataUrl, type StoreFetch } from './remoteFavicon'

function answer(type: string | null, bytes: number[] | Uint8Array, ok = true): ReturnType<StoreFetch> {
  const body = Uint8Array.from(bytes)
  return Promise.resolve({ ok, headers: { get: (name: string) => (name === 'content-type' ? type : null) }, arrayBuffer: async () => body.buffer })
}

describe('T-U-23.1.49 remoteFaviconDataUrl fetches a remote site icon only through the server\'s store (phase 23 INV-03)', () => {
  it('fetches an http(s) icon through the store it is given and returns it as a data URL', async () => {
    const fetchThroughStore = vi.fn<StoreFetch>(() => answer('image/x-icon; charset=binary', [1, 2, 3]))
    await expect(remoteFaviconDataUrl(fetchThroughStore, 'https://intranet.example/favicon.ico')).resolves.toBe('data:image/x-icon;base64,AQID')
    expect(fetchThroughStore).toHaveBeenCalledWith('https://intranet.example/favicon.ico', expect.objectContaining({ signal: expect.anything() }))
  })

  it('shows no icon for a failed, non-image, empty or oversized answer, or a fetch that throws', async () => {
    const url = 'http://127.0.0.1:8080/favicon.ico'
    await expect(remoteFaviconDataUrl(() => answer('image/png', [1], false), url)).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(() => answer('text/html', [60, 104]), url)).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(() => answer(null, [1]), url)).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(() => answer('image/png', []), url)).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(() => answer('image/png', new Uint8Array(REMOTE_FAVICON_MAX_BYTES + 1)), url)).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(() => Promise.reject(new Error('ERR_SOCKS_CONNECTION_FAILED')), url)).resolves.toBeNull()
  })

  it('never fetches anything but http(s): a data icon passes as is, other schemes and no icon give none', async () => {
    const fetchThroughStore = vi.fn<StoreFetch>(() => answer('image/png', [1]))
    await expect(remoteFaviconDataUrl(fetchThroughStore, 'data:image/png;base64,AQ==')).resolves.toBe('data:image/png;base64,AQ==')
    await expect(remoteFaviconDataUrl(fetchThroughStore, 'file:///etc/icon.png')).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(fetchThroughStore, 'chrome://favicon/x')).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(fetchThroughStore, 'not a url')).resolves.toBeNull()
    await expect(remoteFaviconDataUrl(fetchThroughStore, undefined)).resolves.toBeNull()
    expect(fetchThroughStore).not.toHaveBeenCalled()
  })
})
