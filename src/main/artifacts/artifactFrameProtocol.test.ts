import { describe, expect, it, vi } from 'vitest'

const { frameSession } = vi.hoisted(() => ({ frameSession: {
  protocol: { handle: vi.fn() }, webRequest: { onBeforeRequest: vi.fn() }, on: vi.fn(),
  setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setProxy: vi.fn(async () => {}),
} }))
vi.mock('electron', () => ({ protocol: {}, session: { fromPartition: () => frameSession } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ARTIFACT_FRAME_CSP, ARTIFACT_FRAME_PROXY, installArtifactFrameProtocol, isAllowedFrameRequest, restrictArtifactFrameWebRTC, recordArtifactLoadFailure, resolveFrameFile, takeArtifactLoadFailures } from './artifactFrameProtocol'

import { ARTIFACT_FRAME_SCHEME } from '../../shared/artifacts'

const root = '/app/dist/artifact-frame'

describe('artifact frame serving', () => {
  it('T-U-004 serves only files inside the frame folder', () => {
    expect(resolveFrameFile(`${ARTIFACT_FRAME_SCHEME}://frame/index.html`, root)).toBe(`${root}/index.html`)
    expect(resolveFrameFile(`${ARTIFACT_FRAME_SCHEME}://frame/`, root)).toBe(`${root}/index.html`)
    expect(resolveFrameFile(`${ARTIFACT_FRAME_SCHEME}://frame/chunks/a-1.js?x=1`, root)).toBe(`${root}/chunks/a-1.js`)
  })

  it('T-U-004 rejects traversal, other hosts and other schemes', () => {
    for (const url of [
      `${ARTIFACT_FRAME_SCHEME}://frame/..%2f..%2fetc%2fpasswd`,
      `${ARTIFACT_FRAME_SCHEME}://other/index.html`, 'file:///etc/passwd', 'https://frame/index.html', `${ARTIFACT_FRAME_SCHEME}://frame/%00`, 'not a url',
    ]) expect(resolveFrameFile(url, root), url).toBeNull()
  })

  it('T-U-004 the CSP blocks every network request', () => {
    expect(ARTIFACT_FRAME_CSP).toContain("connect-src 'none'")
    expect(ARTIFACT_FRAME_CSP).toContain("default-src 'none'")
    expect(ARTIFACT_FRAME_CSP).not.toMatch(/https?:/)
    expect(isAllowedFrameRequest('https://example.com/a.png')).toBe(false)
    expect(isAllowedFrameRequest('ws://example.com/')).toBe(false)
    expect(isAllowedFrameRequest('file:///etc/passwd')).toBe(false)
    expect(isAllowedFrameRequest(`${ARTIFACT_FRAME_SCHEME}://frame/frame.js`)).toBe(true)
    expect(isAllowedFrameRequest('data:image/png;base64,AAAA')).toBe(true)
  })

  it('records blocked requests per frame and hands them over once', () => {
    recordArtifactLoadFailure(5, 'https://example.com/a')
    recordArtifactLoadFailure(6, 'https://example.com/b')
    recordArtifactLoadFailure(undefined, 'https://example.com/c')
    expect(takeArtifactLoadFailures(5)).toStrictEqual(['https://example.com/a'])
    expect(takeArtifactLoadFailures(5)).toStrictEqual([])
    expect(takeArtifactLoadFailures(6)).toStrictEqual(['https://example.com/b'])
  })

  it('T-I-001 the frame session has no route to the network and grants no media', () => {
    installArtifactFrameProtocol('/app/dist/artifact-frame')
    // Every socket the request filter cannot see goes to a proxy nothing listens on, loopback included.
    expect(frameSession.setProxy).toHaveBeenCalledWith(ARTIFACT_FRAME_PROXY)
    expect(ARTIFACT_FRAME_PROXY).toStrictEqual({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
    const request = frameSession.setPermissionRequestHandler.mock.calls[0][0] as (contents: unknown, permission: string, callback: (granted: boolean) => void) => void
    const check = frameSession.setPermissionCheckHandler.mock.calls[0][0] as (contents: unknown, permission: string) => boolean
    for (const permission of ['media', 'mediaKeySystem', 'geolocation', 'clipboard-read']) {
      const granted = vi.fn()
      request(null, permission, granted)
      expect(granted, permission).toHaveBeenCalledWith(false)
      expect(check(null, permission), permission).toBe(false)
    }
    expect(check(null, 'clipboard-sanitized-write')).toBe(true)
  })

  it('T-I-001 a frame\'s WebRTC may not use UDP', () => {
    const contents = { setWebRTCIPHandlingPolicy: vi.fn() }
    restrictArtifactFrameWebRTC(contents)
    expect(contents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
    expect(() => restrictArtifactFrameWebRTC({})).not.toThrow()
  })
})
