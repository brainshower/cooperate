// Test Plan: phase-5-multi-agent-research §4.3
import { EventEmitter } from 'node:events'
import type { Cookie, Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createResearchGrants } from './researchGrants'

function fixture() {
  let rows = [
    { domain: '.a.example.com', name: 'a', value: 'secret', path: '/', secure: true },
    { domain: 'example.com', name: 'b', value: 'secret', path: '/login', secure: false },
    { domain: 'b.other.org', name: 'c', value: 'secret', path: '/', secure: true },
  ] as Cookie[]
  const cookies = Object.assign(new EventEmitter(), {
    get: vi.fn(async () => rows),
    remove: vi.fn(async (_url: string, name: string) => { rows = rows.filter(row => row.name !== name) }),
  })
  const clearStorageData = vi.fn(async (_options: { origin: string }) => {})
  const grants = createResearchGrants({ cookies, clearStorageData } as unknown as Session, () => 123)
  return { cookies, clearStorageData, grants }
}

describe('research grants', () => {
  it('T-U-5.3.10 groups sites, sorts observed changes, clears both protocols and leaves other sites', async () => {
    const { cookies, clearStorageData, grants } = fixture()
    cookies.emit('changed', {}, (await cookies.get())[0], 'explicit', false)
    await expect(grants.list()).resolves.toStrictEqual([
      { host: 'example.com', cookieCount: 2, newest: 123 },
      { host: 'other.org', cookieCount: 1, newest: 0 },
    ])
    await expect(grants.clearResearchSite('example.com')).resolves.toStrictEqual({ removed: 2 })
    expect(cookies.remove.mock.calls).toStrictEqual([
      ['https://a.example.com/', 'a'], ['http://example.com/login', 'b'],
    ])
    expect(clearStorageData.mock.calls).toStrictEqual([[{ origin: 'https://example.com' }], [{ origin: 'http://example.com' }]])
    await expect(grants.list()).resolves.toStrictEqual([{ host: 'other.org', cookieCount: 1, newest: 0 }])
  })

  it('respects public and private suffixes and never treats expiration as creation time', async () => {
    const { cookies, grants } = fixture()
    cookies.get.mockResolvedValue([
      { domain: '.a.example.co.uk', name: 'a', expirationDate: 9999999999 },
      { domain: '.first.github.io', name: 'b' },
      { domain: '.second.github.io', name: 'c' },
    ] as Cookie[])
    await expect(grants.list()).resolves.toStrictEqual([
      { host: 'example.co.uk', cookieCount: 1, newest: 0 },
      { host: 'first.github.io', cookieCount: 1, newest: 0 },
      { host: 'second.github.io', cookieCount: 1, newest: 0 },
    ])
    await expect(grants.clearResearchSite('com')).rejects.toThrow('Invalid research site')
    await expect(grants.clearResearchSite('co.uk')).rejects.toThrow('Invalid research site')
    await expect(grants.clearResearchSite('github.io')).rejects.toThrow('Invalid research site')
  })
  it('groups localhost and IP fixtures, and matches domains only at a dot boundary', async () => {
    const { cookies, grants } = fixture()
    cookies.get.mockResolvedValue([
      { domain: 'localhost', name: 'a' },
      { domain: '127.0.0.1', name: 'b' },
      { domain: 'notexample.com', name: 'c' },
    ] as Cookie[])
    expect((await grants.list()).map(row => row.host)).toStrictEqual(['127.0.0.1', 'localhost', 'notexample.com'])
    await expect(grants.clearResearchSite('example.com')).resolves.toStrictEqual({ removed: 0 })
    expect(cookies.remove).not.toHaveBeenCalled()
    await expect(grants.clearResearchSite('127.0.0.1')).resolves.toStrictEqual({ removed: 1 })
    expect(cookies.remove).toHaveBeenCalledWith('http://127.0.0.1/', 'b')
  })

  it('signs out bracketed and raw IPv6 cookies using valid URL authorities, rejecting URL injection', async () => {
    const { cookies, clearStorageData, grants } = fixture()
    cookies.get.mockResolvedValue([
      { domain: '[::1]', name: 'a', path: '/', secure: true },
      { domain: '::1', name: 'b', path: '/login', secure: false },
      { domain: '[2001:db8::1]', name: 'other', path: '/' },
    ] as Cookie[])
    await expect(grants.list()).resolves.toContainEqual({ host: '[::1]', cookieCount: 2, newest: 0 })
    await expect(grants.clearResearchSite('[::1]')).resolves.toStrictEqual({ removed: 2 })
    expect(cookies.remove.mock.calls).toStrictEqual([
      ['https://[::1]/', 'a'], ['http://[::1]/login', 'b'],
    ])
    expect(clearStorageData.mock.calls).toStrictEqual([
      [{ origin: 'https://[::1]' }], [{ origin: 'http://[::1]' }],
    ])
    cookies.remove.mockClear()
    clearStorageData.mockClear()
    for (const host of ['[::1]:80', '[::1]/path', '[::1]@example.com', '[::1]#fragment', '[::g]', 'example.com/path', 'example.com:80', 'example.com\\evil']) {
      await expect(grants.clearResearchSite(host)).rejects.toThrow('Invalid research site')
    }
    expect(cookies.remove).not.toHaveBeenCalled()
    expect(clearStorageData).not.toHaveBeenCalled()
  })

})
