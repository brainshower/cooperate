// Video Support REQ-002: the cooperate-media: protocol — Range parsing, the
// 200/206/416/404/503 responses, headers, chunking and the single privileged
// scheme registration. The runtime is a fake FileHost over an in-memory buffer.
// Test Plan: video-support §4.1.2
import { describe, expect, it, vi } from 'vitest'

const { registerSchemesAsPrivileged } = vi.hoisted(() => ({ registerSchemesAsPrivileged: vi.fn() }))
vi.mock('electron', () => ({
  protocol: { registerSchemesAsPrivileged },
  session: { defaultSession: { protocol: { handle: vi.fn() } }, fromPartition: vi.fn() },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { createMediaHandler, MEDIA_CHUNK_BYTES, parseRange, type MediaProtocolDeps } from './mediaProtocol'
import { registerPrivilegedSchemes } from '../privilegedSchemes'
import { AccessDeniedError, runtimeNotRegistered } from '../runtime/runtimeErrors'
import { MEDIA_CONTENT_TYPES, MEDIA_SCHEME, mediaUrl } from '../../shared/media/mediaTypes'
import { BRAND } from '../../shared/brand'

function fakeHost(bytes: Buffer) {
  const readRange = vi.fn(async (_p: string, offset: number, length: number) => {
    const span = Math.min(length, MEDIA_CHUNK_BYTES)
    return { data: bytes.subarray(offset, offset + span), size: bytes.length }
  })
  const deps: MediaProtocolDeps = { resolve: (filePath) => ({ file: { readRange }, path: filePath }) }
  return { readRange, handler: createMediaHandler(deps) }
}

const url = (p = '/ws/call.mp4', ws = 'ws-1') => mediaUrl(ws, p)
const get = (u: string, range?: string) => new Request(u, range ? { headers: { range } } : undefined)

async function bodyBytes(res: Response): Promise<Buffer> {
  return Buffer.from(await res.arrayBuffer())
}

describe('parseRange (REQ-002)', () => {
  it('T-U-007 handles none, a-b, a-, -n, and clamps an end past the size', () => {
    expect(parseRange(null, 100)).toStrictEqual({ kind: 'full' })
    expect(parseRange('', 100)).toStrictEqual({ kind: 'full' })
    expect(parseRange('bytes=10-19', 100)).toStrictEqual({ kind: 'partial', start: 10, end: 19 })
    expect(parseRange('bytes=90-', 100)).toStrictEqual({ kind: 'partial', start: 90, end: 99 })
    expect(parseRange('bytes=-5', 100)).toStrictEqual({ kind: 'partial', start: 95, end: 99 })
    expect(parseRange('bytes=-500', 100)).toStrictEqual({ kind: 'partial', start: 0, end: 99 })
    expect(parseRange('bytes=50-5000', 100)).toStrictEqual({ kind: 'partial', start: 50, end: 99 })
  })

  it('T-U-008 start at or past the size, and malformed headers, are unsatisfiable', () => {
    for (const header of ['bytes=100-', 'bytes=500-600', 'bytes=-0', 'bytes=-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=abc']) {
      expect(parseRange(header, 100), header).toStrictEqual({ kind: 'unsatisfiable' })
    }
  })
})

describe('cooperate-media handler (REQ-002)', () => {
  const small = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251))

  it('T-U-008 an unsatisfiable range answers 416 with Content-Range bytes */size', async () => {
    const { handler } = fakeHost(small)
    for (const range of ['bytes=1000-', 'bytes=nonsense']) {
      const res = await handler(get(url(), range))
      expect(res.status).toBe(416)
      expect(res.headers.get('content-range')).toBe('bytes */1000')
    }
  })

  it('T-U-009 no Range gives 200 with Content-Length and the shared headers', async () => {
    const { handler } = fakeHost(small)
    const res = await handler(get(url()))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('1000')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect([...await bodyBytes(res)]).toStrictEqual([...small])
  })

  it('T-U-009 a large file streams in chunks of 4 MiB or less, never one whole read', async () => {
    const big = Buffer.alloc(MEDIA_CHUNK_BYTES * 2 + 123, 9)
    const { handler, readRange } = fakeHost(big)
    const res = await handler(get(url()))
    expect(res.status).toBe(200)
    await expect((bodyBytes(res))).resolves.toHaveLength(big.length)
    expect(readRange.mock.calls.length).toBeGreaterThanOrEqual(3)
    for (const [, , length] of readRange.mock.calls) expect(length).toBeLessThanOrEqual(MEDIA_CHUNK_BYTES)
  })

  it('T-U-010 a Range request gives 206 with Content-Range, Content-Length and the exact bytes', async () => {
    const { handler } = fakeHost(small)
    const cases: Array<[string, number, number]> = [['bytes=100-199', 100, 199], ['bytes=990-', 990, 999], ['bytes=-10', 990, 999], ['bytes=995-5000', 995, 999]]
    for (const [range, start, end] of cases) {
      const res = await handler(get(url(), range))
      expect(res.status, range).toBe(206)
      expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/1000`)
      expect(res.headers.get('content-length')).toBe(String(end - start + 1))
      expect(res.headers.get('accept-ranges')).toBe('bytes')
      expect([...await bodyBytes(res)]).toStrictEqual([...small.subarray(start, end + 1)])
    }
  })

  it('T-U-011 outside the workspace, a missing file, an unknown workspace and a malformed URL all give the same 404', async () => {
    const denied = createMediaHandler({ resolve: (p) => ({ file: { readRange: async () => { throw new AccessDeniedError({ key: 'workspace:files.errors.symlink', params: { path: '/etc/secret.mp4' } }) } }, path: p }) })
    const missing = createMediaHandler({ resolve: (p) => ({ file: { readRange: async () => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }) } }, path: p }) })
    const { handler } = fakeHost(small)
    const responses = [
      await denied(get(url('/etc/secret.mp4'))),
      await missing(get(url('/ws/gone.mp4'))),
      await denied(get(url('/ws/call.mp4', 'unknown-ws'))),
      await handler(get(`${MEDIA_SCHEME}://media/`)),
      await handler(get(`${MEDIA_SCHEME}://other/ws-1?p=%2Fws%2Fcall.mp4`)),
      await handler(get(url('/ws/notes.txt'))),
    ]
    for (const res of responses) {
      expect(res.status).toBe(404)
      await expect(res.text()).resolves.toBe('Not found')
    }
  })

  it('T-U-012 runtime unavailable gives 503', async () => {
    const unregistered = createMediaHandler({ resolve: () => { throw runtimeNotRegistered('remote-1') } })
    expect((await unregistered(get(url()))).status).toBe(503)
    const dropped = createMediaHandler({ resolve: (p) => ({ file: { readRange: async () => { throw new Error('connection closed') } }, path: p }) })
    expect((await dropped(get(url()))).status).toBe(503)
  })

  it('T-U-013 Content-Type matches the Spec §7.1 table for every extension', async () => {
    const expected: Record<string, string> = {
      '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ogv': 'video/ogg',
      '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.flac': 'audio/flac',
    }
    expect(MEDIA_CONTENT_TYPES).toStrictEqual(expected)
    const { handler } = fakeHost(small)
    for (const [ext, type] of Object.entries(expected)) {
      const res = await handler(get(url(`/ws/Clip${ext.toUpperCase()}`)))
      expect(res.headers.get('content-type'), ext).toBe(type)
    }
  })

  it('T-U-011 passes the workspace as the access scope and the decoded path to the runtime', async () => {
    const { handler, readRange } = fakeHost(small)
    await handler(get(url('/ws/a b#c.mp4', 'ws-9')))
    expect(readRange).toHaveBeenCalledWith('/ws/a b#c.mp4', 0, MEDIA_CHUNK_BYTES, { scopeId: 'ws-9' })
  })
})

describe('privileged scheme registration (REQ-002 AC1)', () => {
  it('T-U-014 one call registers the artifact scheme unchanged and the media scheme with streaming privileges', () => {
    registerPrivilegedSchemes()
    expect(registerSchemesAsPrivileged).toHaveBeenCalledTimes(1)
    const [schemes] = registerSchemesAsPrivileged.mock.calls[0]
    expect(schemes).toStrictEqual([
      { scheme: BRAND.pinned.artifactScheme, privileges: { standard: true, secure: true, codeCache: true } },
      { scheme: BRAND.pinned.mediaScheme, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
    ])
  })
})
