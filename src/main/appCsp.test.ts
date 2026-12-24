// Video Support REQ-002 AC8: the app CSP lets media load from the media scheme and
// frame previews show as blob: images, and keeps every directive it had.
// Test Plan: video-support §4.1.2
import { describe, expect, it } from 'vitest'
import { MEDIA_SCHEME } from '../shared/media/mediaTypes'
import { buildAppCsp } from './appCsp'

function directives(csp: string): Map<string, string[]> {
  return new Map(csp.split(';').map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]))
}

describe('app CSP (REQ-002)', () => {
  it('T-U-015 adds media-src, the media scheme in connect-src and blob: in img-src', () => {
    const d = directives(buildAppCsp())
    expect(d.get('media-src')).toStrictEqual(["'self'", `${MEDIA_SCHEME}:`])
    expect(d.get('connect-src')).toContain(`${MEDIA_SCHEME}:`)
    expect(d.get('img-src')).toContain('blob:')
  })

  it('T-U-015 keeps every existing directive and source', () => {
    const d = directives(buildAppCsp())
    expect(d.get('default-src')).toStrictEqual(["'self'"])
    expect(d.get('script-src')).toStrictEqual(["'self'"])
    expect(d.get('style-src')).toStrictEqual(["'self'", "'unsafe-inline'"])
    expect(d.get('img-src')).toStrictEqual(expect.arrayContaining(["'self'", 'data:', 'https:', 'file:']))
    expect(d.get('connect-src')).toStrictEqual(expect.arrayContaining(["'self'", 'https:', 'ws:', 'wss:', 'sentry-ipc:']))
    expect(d.get('font-src')).toStrictEqual(["'self'", 'data:'])
    expect(d.get('base-uri')).toStrictEqual(["'self'"])
  })

  it('T-U-015 the dev server build also allows inline and eval scripts, and nothing else changes', () => {
    const dev = directives(buildAppCsp({ devServer: true }))
    expect(dev.get('script-src')).toStrictEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"])
    expect(dev.get('media-src')).toStrictEqual(["'self'", `${MEDIA_SCHEME}:`])
  })
})
