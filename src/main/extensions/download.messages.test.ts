// The failures of an artifact download carry a message key for the settings
// window; their English (logs, and the detail field of the result) is unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/cate-dl-msg', getAppPath: () => '/tmp/cate-dl-msg' } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { messageText } from '../../shared/i18n'
import { refOf } from '../../shared/i18n/messageError'
import { ARTIFACT_FETCH_TIMEOUT_MS, stageArtifact } from './download'
import type { CatalogEntry } from './catalog'

const URL = 'https://example.test/hello.tgz'
const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  manifest: { id: 'cate.msg', name: 'Msg', version: '9.9.9', panels: [{ id: 'm', label: 'M' }] },
  artifactUrl: URL,
  sha256: 'a'.repeat(64),
  sourceIsLocal: false,
  ...over,
})
const failure = (e: CatalogEntry): Promise<Error & { code?: string }> =>
  stageArtifact(e, true).then(() => { throw new Error('expected a failure') }, (error: Error) => error)

afterEach(() => vi.unstubAllGlobals())

describe('artifact download failures', () => {
  it('a refused download shows its own sentence', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const error = await failure(entry())
    expect(error.message).toBe(`artifact download failed: HTTP 500 (${URL})`)
    expect(error.code).toBe('download-failed')
    expect(messageText(refOf(error)!)).toBe(error.message)
  })

  it.each([401, 403])('HTTP %i keeps its English detail and shows the sign-in wording it always has', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    const error = await failure(entry())
    expect(error.message).toBe(`artifact download failed: HTTP ${status} (${URL})`)
    expect(error.code).toBe('download-rejected')
    expect(refOf(error)).toStrictEqual({ key: 'context:errors.friendly.githubRejected' })
  })

  it('a timed-out download names the limit and the URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }) }))
    const error = await failure(entry())
    expect(error.message).toBe(`artifact download timed out after ${ARTIFACT_FETCH_TIMEOUT_MS}ms (${URL})`)
    expect(messageText(refOf(error)!)).toBe(error.message)
  })

  it('an over-size artifact keeps its sentence', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { headers: { 'content-length': String(1024 ** 4) } })))
    const error = await failure(entry())
    expect(error.message).toMatch(/^artifact \(https:\/\/example\.test\/hello\.tgz\) exceeds max size \d+ bytes \(Content-Length \d+\)$/)
    expect(messageText(refOf(error)!)).toBe(error.message)
  })

  it('trust and checksum refusals keep their sentences', async () => {
    const notHttp = await failure(entry({ artifactUrl: '/etc/passwd' }))
    expect(notHttp.message).toBe('artifact for cate.msg@9.9.9 came from a remote catalog and must use an http(s) artifactUrl (got "/etc/passwd")')
    const noSha = await failure(entry({ sha256: undefined }))
    expect(noSha.message).toBe('remote artifact for cate.msg@9.9.9 is missing a required sha256')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bytes')))
    const mismatch = await failure(entry())
    expect(mismatch.message).toBe('sha256 mismatch for cate.msg@9.9.9')
    for (const error of [notHttp, noSha, mismatch]) expect(messageText(refOf(error)!)).toBe(error.message)
  })

  it('a network failure that is not ours carries no key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    expect(refOf(await failure(entry()))).toBeUndefined()
  })
})
