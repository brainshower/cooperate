// catePathEnv prepends the bundled CLI dir whenever it exists — NOT gated on
// COOPERATE_API, so `cooperate` is callable (with a how-to-enable message) even while the
// endpoint is disabled. We can't force the tarball layout in a unit test, so we
// assert the behaviour that does not depend on the filesystem, plus that a
// present PATH is preserved when it no-ops (dev/direct mode has no tarball).
// Test Plan: cooperate-rename §4.1.6
import { afterEach, describe, it, expect, vi } from 'vitest'
import { catePathEnv, cateBinDir, cateCliPath } from './workspaceCliEnvironment'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { BRAND } from '../shared/brand'
import { swappedBrandModule } from '../test/brandSwap'

describe(catePathEnv, () => {
  it('returns env unchanged (never drops keys) regardless of the tarball state', () => {
    const env = { PATH: '/usr/bin', COOPERATE_API: 'http://127.0.0.1:1', FOO: 'bar' }
    const out = catePathEnv(env)
    expect(out.COOPERATE_API).toBe('http://127.0.0.1:1')
    expect(out.FOO).toBe('bar')
    // PATH is either unchanged (no tarball in this test env) or prefixed with the
    // bin dir — but the original entry must still be present either way.
    expect(out.PATH).toContain('/usr/bin')
  })

  it('prepends cateBinDir() to PATH even without COOPERATE_API (disabled endpoint keeps `cooperate` callable)', () => {
    const env = { PATH: '/usr/bin' }
    const out = catePathEnv(env)
    if (existsSync(cateBinDir())) {
      expect(out.PATH).toBe(cateBinDir() + path.delimiter + '/usr/bin')
    } else {
      expect(out.PATH).toBe('/usr/bin')
    }
  })

  it('cateBinDir/cateCliPath resolve under a shared install root', () => {
    expect(cateCliPath().startsWith(path.dirname(path.dirname(cateBinDir())))).toBe(true)
    expect(cateBinDir().endsWith(path.join(BRAND.pinned.cliCommand, 'bin'))).toBe(true)
    expect(cateCliPath().endsWith(path.join(BRAND.pinned.cliCommand, 'dist', 'cli.cjs'))).toBe(true)
  })
})

describe('the PATH entry follows the registry command name', () => {
  const roots: string[] = []
  afterEach(() => {
    vi.doUnmock('../shared/brand')
    vi.doUnmock('./installRoot')
    vi.unstubAllEnvs()
    vi.resetModules()
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  /** cateCli loaded with the swapped registry and an install root in a temp folder. */
  async function swappedCli(withFolders: string[]) {
    const root = mkdtempSync(path.join(tmpdir(), 'cli-path-env-'))
    roots.push(root)
    for (const folder of withFolders) mkdirSync(path.join(root, folder), { recursive: true })
    vi.stubEnv('CATE_E2E', '')
    vi.resetModules()
    vi.doMock(import('../shared/brand'), () => swappedBrandModule())
    vi.doMock(import('./installRoot'), () => ({ installRoot: () => root }))
    return { root, cli: await import('./workspaceCliEnvironment') }
  }

  it('T-U-20.1.13 catePathEnv() prepends <root>/<cliCommand>/bin', async () => {
    const { root, cli } = await swappedCli([path.join('zzcmd', 'bin'), path.join('cate', 'bin')])
    const out = cli.catePathEnv({ PATH: '/usr/bin', FOO: 'bar' })
    expect(out.PATH).toBe(path.join(root, 'zzcmd', 'bin') + path.delimiter + '/usr/bin')
    expect(out.PATH).not.toContain(path.join(root, 'cate'))
    expect(out.FOO).toBe('bar')
    expect(cli.cateBinDir()).toBe(path.join(root, 'zzcmd', 'bin'))
    expect(cli.cateCliPath()).toBe(path.join(root, 'zzcmd', 'dist', 'cli.cjs'))
  })

  it('T-U-20.1.13 the Windows-style Path key gets the configured folder too', async () => {
    const { root, cli } = await swappedCli([path.join('zzcmd', 'bin')])
    expect(cli.catePathEnv({ Path: 'C:\\bin' })).toStrictEqual({ Path: path.join(root, 'zzcmd', 'bin') + path.delimiter + 'C:\\bin' })
  })

  it('T-U-20.1.13 with the configured folder absent PATH is unchanged, even if an old-name folder exists', async () => {
    const { cli } = await swappedCli([path.join('cate', 'bin')])
    expect(cli.catePathEnv({ PATH: '/usr/bin' })).toStrictEqual({ PATH: '/usr/bin' })
  })
})
