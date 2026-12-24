import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { keyHealth, setKeyHealth } from '../../main/keyHealth'
import { getRepoMeta, parseRepo } from './githubCrawl'
import { slugifySkillName, getSkillTarget } from '../../shared/skills'

afterEach(() => { vi.unstubAllGlobals(); setKeyHealth('github', 'ok') })

test.each([
  [403, { 'x-ratelimit-remaining': '0' }, ''],
  [403, { 'retry-after': '60' }, ''],
  [403, {}, 'API rate limit exceeded'],
  [429, {}, ''],
])('phase17 T-I-146 keeps the GitHub token on rate limit %i', async (status, headers, body) => {
  const fetch = vi.fn(async () => new Response(body, { status, headers }))
  vi.stubGlobal('fetch', fetch)
  await expect(getRepoMeta('owner/repo', 'token')).rejects.toThrow('rate limit with token')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(keyHealth('github')).toBe('ok')
})

test.each([401, 403])('phase17 T-I-146 retries anonymously after a GitHub %i rejection', async status => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status })).mockResolvedValueOnce(new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await getRepoMeta('owner/repo', 'token')
  expect(keyHealth('github')).toBe('needsAttention')
  expect(fetch.mock.calls[1][1].headers.Authorization).toBeUndefined()
  // While the token stays marked rejected, later catalog requests go anonymous from the start.
  fetch.mockResolvedValueOnce(new Response('{}', { status: 200 }))
  await getRepoMeta('owner/other', 'token')
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls[2][1].headers.Authorization).toBeUndefined()
})

test('without a token, reports a rate-limited 403 as a rate limit and a plain 403 as refused', async () => {
  const limited = new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
  vi.stubGlobal('fetch', vi.fn(async () => limited))
  await expect(getRepoMeta('owner/repo')).rejects.toThrow(/^GitHub rate limit$/)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })))
  await expect(getRepoMeta('owner/private')).rejects.toThrow(/^GitHub 403 for /)
})

describe(parseRepo, () => {
  it('parses owner/name', () => {
    expect(parseRepo('anthropics/skills')).toStrictEqual({ owner: 'anthropics', name: 'skills' })
  })

  it('parses a full GitHub URL and strips .git / trailing slash', () => {
    expect(parseRepo('https://github.com/foo/bar.git')).toStrictEqual({ owner: 'foo', name: 'bar' })
    expect(parseRepo('github.com/foo/bar/')).toStrictEqual({ owner: 'foo', name: 'bar' })
  })

  it('throws on an invalid repo', () => {
    expect(() => parseRepo('not-a-repo')).toThrow()
  })
})

describe(slugifySkillName, () => {
  it('produces an OpenCode-safe slug (^[a-z0-9]+(-[a-z0-9]+)*$)', () => {
    const re = /^[a-z0-9]+(-[a-z0-9]+)*$/
    expect(re.test(slugifySkillName('PDF Tools!'))).toBe(true)
    expect(slugifySkillName('PDF Tools!')).toBe('pdf-tools')
    expect(slugifySkillName('  Weird __ Name -- ')).toBe('weird-name')
  })

  it('falls back to "skill" for empty input', () => {
    expect(slugifySkillName('   ')).toBe('skill')
  })
})

describe(getSkillTarget, () => {
  it('returns target info', () => {
    expect(getSkillTarget('claude-code').label).toBe('Claude Code')
  })
})
