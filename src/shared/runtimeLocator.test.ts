// Test Plans: cooperate-rename §4.1.12, always-on-server-fixes §4.4.1, always-on-server-fixes §4.6.2
import { describe, expect, vi, it } from 'vitest'
import {
  LOCAL_RUNTIME_ID,
  parseLocator,
  formatLocator,
  isLocalLocator,
  isRuntimeLocator,
  sameLocatedFile,
  savedLayoutPath,
  loadedLayoutPath,
  type ResourceLocator,
} from './runtimeLocator'
import { BRAND } from './brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'

const LOCATOR = `${BRAND.pinned.runtimeLocatorScheme}://`

describe('locator', () => {
  describe(parseLocator, () => {
    it('treats a bare POSIX path as local', () => {
      expect(parseLocator('/Users/anton/proj')).toStrictEqual({
        runtimeId: LOCAL_RUNTIME_ID,
        path: '/Users/anton/proj',
      })
    })

    it('treats a bare Windows path as local (drive letter is not a scheme)', () => {
      expect(parseLocator('C:\\Users\\anton\\proj')).toStrictEqual({
        runtimeId: LOCAL_RUNTIME_ID,
        path: 'C:\\Users\\anton\\proj',
      })
    })

    it('decodes a remote URI into runtime + posix path', () => {
      expect(parseLocator(`${LOCATOR}srv_a1b2c3/home/me/proj`)).toStrictEqual({
        runtimeId: 'srv_a1b2c3',
        path: '/home/me/proj',
      })
    })

    it('percent-decodes path segments', () => {
      expect(parseLocator(`${LOCATOR}wsl_ubuntu/home/my%20proj/a%23b.ts`)).toStrictEqual({
        runtimeId: 'wsl_ubuntu',
        path: '/home/my proj/a#b.ts',
      })
    })

    it('handles an authority with no path component', () => {
      expect(parseLocator(`${LOCATOR}srv_x`)).toStrictEqual({
        runtimeId: 'srv_x',
        path: '',
      })
    })
  })

  describe(formatLocator, () => {
    it('local runtime yields the bare path (no scheme)', () => {
      expect(formatLocator({ runtimeId: LOCAL_RUNTIME_ID, path: '/Users/anton/proj' })).toBe(
        '/Users/anton/proj',
      )
    })

    it('remote runtime yields a percent-encoded URI', () => {
      expect(formatLocator({ runtimeId: 'srv_x', path: '/home/my proj/a#b.ts' })).toBe(
        `${LOCATOR}srv_x/home/my%20proj/a%23b.ts`,
      )
    })

    it('preserves an authority-only locator', () => {
      expect(formatLocator({ runtimeId: 'srv_x', path: '' })).toBe(`${LOCATOR}srv_x`)
    })

    it.each(['~/project', 'home/user/project', 'cwd'])(
      'rejects a relative remote path (%s)',
      (path) => {
        expect(() => formatLocator({ runtimeId: 'wsl_ubuntu', path })).toThrow(
          'Remote workspace path must be an absolute POSIX path',
        )
      },
    )
  })

  describe('round-trips', () => {
    const locators: ResourceLocator[] = [
      { runtimeId: LOCAL_RUNTIME_ID, path: '/Users/anton/proj' },
      { runtimeId: LOCAL_RUNTIME_ID, path: 'C:\\Users\\anton\\proj' },
      { runtimeId: 'srv_a1b2c3', path: '/home/me/proj' },
      { runtimeId: 'wsl_Ubuntu-22.04', path: '/home/me/my proj/src' },
      { runtimeId: 'srv_x', path: '/weird/päth/with #&?/chars' },
    ]

    it.each(locators)('struct -> string -> struct is stable (%o)', (loc) => {
      expect(parseLocator(formatLocator(loc))).toStrictEqual(loc)
    })

    const canonicalStrings = [
      '/Users/anton/proj',
      'C:\\Users\\anton\\proj',
      `${LOCATOR}srv_a1b2c3/home/me/proj`,
      `${LOCATOR}wsl_ubuntu/home/my%20proj/a%23b.ts`,
    ]

    it.each(canonicalStrings)('canonical string -> struct -> string is stable (%s)', (s) => {
      expect(formatLocator(parseLocator(s))).toBe(s)
    })
  })

  describe(isLocalLocator, () => {
    it('bare paths are local', () => {
      expect(isLocalLocator('/Users/anton/proj')).toBe(true)
      expect(isLocalLocator('C:\\proj')).toBe(true)
    })

    it('remote URIs are not local', () => {
      expect(isLocalLocator(`${LOCATOR}srv_x/home/me`)).toBe(false)
    })
  })

  describe(isRuntimeLocator, () => {
    it('recognizes only explicitly encoded runtime locators', () => {
      expect(isRuntimeLocator(`${LOCATOR}srv_x/home/me`)).toBe(true)
      expect(isRuntimeLocator('/Users/anton/proj')).toBe(false)
      expect(isRuntimeLocator(undefined)).toBe(false)
    })
  })
})

describe('locator scheme from the registry', () => {
  it('T-U-20.1.25 under a registry swap, locators use the configured scheme and round-trip', async () => {
    vi.resetModules()
    vi.doMock(import('./brand'), () => swappedBrandModule())
    try {
      const swapped = await import('./runtimeLocator')
      const loc = { runtimeId: 'srv_x', path: '/home/my proj/a#b.ts' }
      const raw = swapped.formatLocator(loc)
      expect(raw).toBe(`${SWAPPED_PINNED.runtimeLocatorScheme}://srv_x/home/my%20proj/a%23b.ts`)
      expect(swapped.parseLocator(raw)).toStrictEqual(loc)
      expect(swapped.isRuntimeLocator(raw)).toBe(true)
      // A locator under the old scheme is not one: it is a local path verbatim.
      const old = 'cooperate-runtime://srv_x/home/proj'
      expect(raw).not.toContain('cate-runtime')
      expect(swapped.isRuntimeLocator(old)).toBe(false)
      expect(swapped.parseLocator(old)).toStrictEqual({ runtimeId: swapped.LOCAL_RUNTIME_ID, path: old })
    } finally {
      vi.doUnmock('./brand')
      vi.resetModules()
    }
  })

  it('T-U-20.1.25 with the registry as shipped, the scheme is the registry value', () => {
    expect(formatLocator({ runtimeId: 'srv_x', path: '/p' })).toBe(`${BRAND.pinned.runtimeLocatorScheme}://srv_x/p`)
  })
})

// Always-On Server Fixes REQ-012, GAP-028: an editor matches a watch event to its file.
// Test Plan: always-on-server-fixes §4.6.2
describe('T-I-23.3.25 sameLocatedFile', () => {
  const file = formatLocator({ runtimeId: 'srv_a', path: '/srv home/my notes.txt' })
  it('T-I-23.3.25 the same server file matches, however its segments are escaped', () => {
    expect(sameLocatedFile(file, file)).toBe(true)
    expect(sameLocatedFile(`${LOCATOR}srv_a/srv%20home/my%20not%65s.txt`, file)).toBe(true)
  })
  it('T-I-23.3.25 another server, another file, this computer\'s path or a malformed escape do not', () => {
    expect(sameLocatedFile(formatLocator({ runtimeId: 'srv_b', path: '/srv home/my notes.txt' }), file)).toBe(false)
    expect(sameLocatedFile(formatLocator({ runtimeId: 'srv_a', path: '/srv home/other.txt' }), file)).toBe(false)
    expect(sameLocatedFile('/srv home/my notes.txt', file)).toBe(false)
    expect(sameLocatedFile(`${LOCATOR}srv_a/srv%20home/my%2`, file)).toBe(false)
  })
  it('T-I-23.3.25 bare paths compare as written, with either slash', () => {
    expect(sameLocatedFile('C:\\proj\\a.txt', 'C:/proj/a.txt')).toBe(true)
    expect(sameLocatedFile('/proj/a.txt', '/proj/b.txt')).toBe(false)
  })
})

// Always-On Server Fixes REQ-009 AC3 with S2 REQ-022: a saved layout's paths on every screen.
// Test Plan: always-on-server-fixes §4.4.1
describe('T-U-23.3.26 saved layout paths', () => {
  const serverRoot = '/Users/made-up/serve folder/workspace'
  const joinedRoot = formatLocator({ runtimeId: 'srv_laptop', path: serverRoot })
  const onServer = (name: string) => `${serverRoot}/${name}`
  const joined = (runtimeId: string, name: string) => formatLocator({ runtimeId, path: onServer(name) })

  it('T-U-23.3.26 saved on a joined screen, a file on the workspace\'s server is kept as its bare path there', () => {
    expect(savedLayoutPath(joined('srv_laptop', 'notes one.md'), joinedRoot)).toBe(onServer('notes one.md'))
  })
  it('T-U-23.3.26 saved in a local workspace, a path is kept as it is', () => {
    expect(savedLayoutPath(onServer('a.pdf'), serverRoot)).toBe(onServer('a.pdf'))
    expect(savedLayoutPath('/elsewhere/b.pdf', serverRoot)).toBe('/elsewhere/b.pdf')
  })
  it('T-U-23.3.26 loaded on a joined screen, a bare server path or a relative one becomes a locator on its server', () => {
    expect(loadedLayoutPath(onServer('notes one.md'), joinedRoot)).toBe(joined('srv_laptop', 'notes one.md'))
    expect(loadedLayoutPath('sub/a.pdf', joinedRoot)).toBe(joined('srv_laptop', 'sub/a.pdf'))
    expect(loadedLayoutPath(joined('srv_laptop', 'a.pdf'), joinedRoot)).toBe(joined('srv_laptop', 'a.pdf'))
  })
  it('T-U-23.3.26 a locator another screen kept is named for the loading workspace: bare on the server, its own locator on a joined screen', () => {
    expect(loadedLayoutPath(joined('srv_other', 'a.pdf'), serverRoot)).toBe(onServer('a.pdf'))
    expect(loadedLayoutPath(joined('srv_other', 'a.pdf'), joinedRoot)).toBe(joined('srv_laptop', 'a.pdf'))
  })
  it('T-U-23.3.26 loaded in a local workspace, an absolute path saved before is kept as it is', () => {
    expect(loadedLayoutPath(onServer('a.pdf'), serverRoot)).toBe(onServer('a.pdf'))
    expect(loadedLayoutPath('/elsewhere/b.pdf', serverRoot)).toBe('/elsewhere/b.pdf')
  })
  it('T-U-23.3.26 a foreign locator outside the folder, a malformed locator, an empty path and no root are left as they are', () => {
    const outside = formatLocator({ runtimeId: 'srv_other', path: '/somewhere/else.pdf' })
    expect(loadedLayoutPath(outside, serverRoot)).toBe(outside)
    expect(loadedLayoutPath(`${LOCATOR}srv_other/a%2`, serverRoot)).toBe(`${LOCATOR}srv_other/a%2`)
    expect(savedLayoutPath(`${LOCATOR}srv_laptop/a%2`, joinedRoot)).toBe(`${LOCATOR}srv_laptop/a%2`)
    expect(loadedLayoutPath('', joinedRoot)).toBe('')
    expect(loadedLayoutPath('a.pdf', undefined)).toBe('a.pdf')
  })
})
