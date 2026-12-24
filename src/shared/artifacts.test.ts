// Test Plan: cooperate-rename §4.1.12
import { describe, expect, it, vi } from 'vitest'
import { BRAND } from './brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'
import { ARTIFACT_COPY_LIMIT, ARTIFACT_FRAME_HOST, ARTIFACT_FRAME_SCHEME, ARTIFACT_FRAME_URL, clampArtifactSize, isArtifactFrameUrl, parseFrameMessage, slugifyLabel } from './artifacts'

describe('frame messages', () => {
  it('accepts the §7.4 messages and the copy relay', () => {
    expect(parseFrameMessage({ type: 'ready' })).toStrictEqual({ type: 'ready' })
    expect(parseFrameMessage({ type: 'data', value: { a: 1 } })).toStrictEqual({ type: 'data', value: { a: 1 } })
    // T-U-059: only a true `initial` marks a version's data block (the baseline).
    expect(parseFrameMessage({ type: 'data', value: { a: 1 }, initial: true })).toStrictEqual({ type: 'data', value: { a: 1 }, initial: true })
    for (const initial of [false, 'true', 1, null]) expect(parseFrameMessage({ type: 'data', value: 1, initial })).toStrictEqual({ type: 'data', value: 1 })
    expect(parseFrameMessage({ type: 'link', url: 'https://example.com/' })).toStrictEqual({ type: 'link', url: 'https://example.com/' })
    expect(parseFrameMessage({ type: 'copy', text: 'hello' })).toStrictEqual({ type: 'copy', text: 'hello' })
    expect(parseFrameMessage({ type: 'error', kind: 'compile', message: 'Bad', line: 3 })).toStrictEqual({ type: 'error', kind: 'compile', message: 'Bad', line: 3 })
    // T-U-017: only a true `blank` marks an error that left nothing on screen.
    expect(parseFrameMessage({ type: 'error', kind: 'render', message: 'Bad', blank: true })).toStrictEqual({ type: 'error', kind: 'render', message: 'Bad', blank: true })
    for (const blank of [false, 'true', 1, null]) expect(parseFrameMessage({ type: 'error', kind: 'render', message: 'Bad', blank })).toStrictEqual({ type: 'error', kind: 'render', message: 'Bad' })
  })

  it('refuses anything else', () => {
    for (const bad of [null, 'ready', { type: 'navigate', url: 'x' }, { type: 'link', url: 'file:///etc/passwd' }, { type: 'link', url: 'javascript:alert(1)' },
      { type: 'copy', text: '' }, { type: 'copy', text: 'x'.repeat(ARTIFACT_COPY_LIMIT + 1) }, { type: 'error' }]) {
      expect(parseFrameMessage(bad)).toBeNull()
    }
    expect(parseFrameMessage({ type: 'error', kind: 'weird', message: 'm', line: Number.NaN })).toStrictEqual({ type: 'error', kind: 'runtime', message: 'm' })
  })
})

describe('labels, folders, sizes and the frame URL', () => {
  it('slugifies labels into folder names', () => {
    expect(slugifyLabel('Vendor comparison')).toBe('vendor-comparison')
    expect(slugifyLabel('  Q1 — Revenue & Costs!  ')).toBe('q1-revenue-costs')
    expect(slugifyLabel('Café crème')).toBe('cafe-creme')
    expect(slugifyLabel('???')).toBe('artifact')
  })
  it('clamps sizes to the viewer minimum without limiting large dimensions', () => {
    expect(clampArtifactSize({ width: 100, height: 5000 })).toStrictEqual({ width: 360, height: 5000 })
  })
  it('recognises only the frame URL', () => {
    expect(isArtifactFrameUrl(`${ARTIFACT_FRAME_SCHEME}://frame/index.html`)).toBe(true)
    expect(isArtifactFrameUrl(`${ARTIFACT_FRAME_SCHEME}://other/index.html`)).toBe(false)
    expect(isArtifactFrameUrl('https://frame/index.html')).toBe(false)
    // The URL is built on its own; it must still be the scheme and host the protocol serves.
    expect(ARTIFACT_FRAME_URL).toBe(`${ARTIFACT_FRAME_SCHEME}://${ARTIFACT_FRAME_HOST}/index.html`)
    expect(isArtifactFrameUrl(ARTIFACT_FRAME_URL)).toBe(true)
  })
})

describe('schemes from the registry', () => {
  it('T-U-20.1.25 with the registry as shipped, the frame scheme, URL, partition and media scheme are the registry values', async () => {
    const { ARTIFACT_FRAME_PARTITION } = await import('./artifacts')
    const { MEDIA_SCHEME, mediaUrl } = await import('./media/mediaTypes')
    expect(ARTIFACT_FRAME_SCHEME).toBe(BRAND.pinned.artifactScheme)
    expect(ARTIFACT_FRAME_URL).toBe(`${BRAND.pinned.artifactScheme}://frame/index.html`)
    expect(ARTIFACT_FRAME_PARTITION).toBe(`${BRAND.pinned.artifactScheme}-frame`)
    expect(MEDIA_SCHEME).toBe(BRAND.pinned.mediaScheme)
    expect(mediaUrl('ws-1', '/a.mp4')).toBe(`${BRAND.pinned.mediaScheme}://media/ws-1?p=%2Fa.mp4`)
  })

  it('T-U-20.1.25 under a registry swap, the frame scheme, URL, partition and media scheme follow it', async () => {
    vi.resetModules()
    vi.doMock(import('./brand'), () => swappedBrandModule())
    try {
      const artifacts = await import('./artifacts')
      const media = await import('./media/mediaTypes')
      expect(artifacts.ARTIFACT_FRAME_SCHEME).toBe(SWAPPED_PINNED.artifactScheme)
      expect(artifacts.ARTIFACT_FRAME_URL).toBe(`${SWAPPED_PINNED.artifactScheme}://frame/index.html`)
      expect(artifacts.ARTIFACT_FRAME_PARTITION).toBe(`${SWAPPED_PINNED.artifactScheme}-frame`)
      expect(artifacts.isArtifactFrameUrl(artifacts.ARTIFACT_FRAME_URL)).toBe(true)
      expect(artifacts.isArtifactFrameUrl('cooperate-artifact://frame/index.html')).toBe(false)
      expect(media.MEDIA_SCHEME).toBe(SWAPPED_PINNED.mediaScheme)
      expect(media.mediaUrl('ws-1', '/a.mp4')).toBe(`${SWAPPED_PINNED.mediaScheme}://media/ws-1?p=%2Fa.mp4`)
      for (const value of [artifacts.ARTIFACT_FRAME_SCHEME, artifacts.ARTIFACT_FRAME_URL, artifacts.ARTIFACT_FRAME_PARTITION, media.MEDIA_SCHEME]) {
        expect(value).not.toMatch(/cate-(artifact|media)/)
      }
    } finally {
      vi.doUnmock('./brand')
      vi.resetModules()
    }
  })
})
