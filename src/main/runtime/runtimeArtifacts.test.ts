// Phase 20 (CoOperate Rename). Test Plan: cooperate-rename
// REQ-020 / INV-07: no runtime download from the upstream project's releases.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ userData: '', appPath: '', isPackaged: true }))
vi.mock('electron', () => ({
  app: {
    get isPackaged() { return h.isPackaged },
    getPath: () => h.userData,
    getAppPath: () => h.appPath,
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { ensureLocalTarball, releaseUrl } from './runtimeArtifacts'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'runtime-artifacts-'))
  h.userData = path.join(root, 'userData')
  h.appPath = path.join(root, 'app')
  h.isPackaged = true
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

describe('runtime release downloads', () => {
  it('T-U-20.1.38 there is no release URL while the registry names no release of the fork', () => {
    expect(releaseUrl('1.0.0', 'linux-x64')).toBeNull()
  })

  it('T-U-20.1.38 fetching a missing tarball makes no request and says the build has no download', async () => {
    await expect(ensureLocalTarball('1.0.0', 'linux-x64')).rejects.toMatchObject({ ref: { key: 'workspace:runtime.errors.install.noRelease' } })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('runtime-cache pruning', () => {
  it('T-U-20.1.49 keeps only the current version\'s tarballs; other versions and partial downloads go', async () => {
    const { mkdirSync, writeFileSync, readdirSync } = await import('node:fs')
    const { pruneRuntimeCache } = await import('./runtimeArtifacts')
    const cache = path.join(root, 'runtime-cache')
    mkdirSync(cache, { recursive: true })
    const files = [
      'cooperate-runtime-2.0.0-linux-x64.tgz', 'cooperate-runtime-2.0.0-darwin-arm64.tgz',
      'cooperate-runtime-1.9.0-linux-x64.tgz', `cooperate-runtime-2.0.0-linux-x64.tgz.${2 ** 22 + 12345}.part`, 'notes.txt',
    ]
    for (const file of files) writeFileSync(path.join(cache, file), 'x')
    const removed = await pruneRuntimeCache('2.0.0', cache)
    expect(readdirSync(cache).sort()).toStrictEqual(['cooperate-runtime-2.0.0-darwin-arm64.tgz', 'cooperate-runtime-2.0.0-linux-x64.tgz'])
    expect(removed.sort()).toStrictEqual(['cooperate-runtime-1.9.0-linux-x64.tgz', `cooperate-runtime-2.0.0-linux-x64.tgz.${2 ** 22 + 12345}.part`, 'notes.txt'])
  })

  it('T-U-20.1.49 a download of this version still being written by a live process is kept; a dead one\'s goes', async () => {
    const { mkdirSync, writeFileSync, readdirSync } = await import('node:fs')
    const { pruneRuntimeCache } = await import('./runtimeArtifacts')
    const cache = path.join(root, 'runtime-cache')
    mkdirSync(cache, { recursive: true })
    const live = `cooperate-runtime-2.0.0-linux-x64.tgz.${process.pid}.part`
    const dead = `cooperate-runtime-2.0.0-linux-x64.tgz.${2 ** 22 + 12345}.part`
    const otherVersion = `cooperate-runtime-1.0.0-linux-x64.tgz.${process.pid}.part`
    for (const file of [live, dead, otherVersion]) writeFileSync(path.join(cache, file), 'x')
    await pruneRuntimeCache('2.0.0', cache)
    expect(readdirSync(cache)).toStrictEqual([live])
  })

  it('T-U-20.1.49 a missing cache folder is fine', async () => {
    const { pruneRuntimeCache } = await import('./runtimeArtifacts')
    await expect(pruneRuntimeCache('2.0.0', path.join(root, 'absent'))).resolves.toStrictEqual([])
  })
})

// Phase 23 sub-phase 1 (REQ-009). Test Plan: remote-connection §4.4
describe('runtime Set up source: this app\'s own copy first', () => {
  let resources: string
  const realResources = process.resourcesPath
  beforeEach(() => {
    resources = path.join(root, 'Resources')
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true, writable: true })
  })
  afterEach(() => {
    Object.defineProperty(process, 'resourcesPath', { value: realResources, configurable: true, writable: true })
  })

  async function setUp(files: { shipped?: boolean; cached?: boolean }) {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { hostRuntimeTarget } = await import('./runtimeArtifacts')
    const { RUNTIME_VERSION } = await import('../../runtime/version')
    const target = hostRuntimeTarget()!
    const shippedName = process.platform === 'darwin' ? `runtime-host-${process.arch}.tgz` : 'runtime-host.tgz'
    mkdirSync(resources, { recursive: true })
    if (files.shipped) writeFileSync(path.join(resources, shippedName), 'shipped')
    const cached = path.join(h.userData, 'runtime-cache', `cooperate-runtime-${RUNTIME_VERSION}-${target}.tgz`)
    if (files.cached) { mkdirSync(path.dirname(cached), { recursive: true }); writeFileSync(cached, 'cached') }
    return { target, version: RUNTIME_VERSION, shipped: path.join(resources, shippedName), cached }
  }

  it('T-U-23.1.20 packaged and processors match: the shipped copy is chosen before the cache and release, with no fetch', async () => {
    const { canSupplyServerProgram, localTarballIfPresent } = await import('./runtimeArtifacts')
    const s = await setUp({ shipped: true, cached: true })
    await expect(ensureLocalTarball(s.version, s.target)).resolves.toBe(s.shipped)
    expect(localTarballIfPresent(s.version, s.target)).toBe(s.shipped)
    expect(canSupplyServerProgram(s.version, s.target)).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('T-U-23.1.20 the shipped copy is never used for another processor or another release', async () => {
    const { shippedTarballFor } = await import('./runtimeArtifacts')
    const s = await setUp({ shipped: true })
    const other = s.target === 'linux-x64' ? 'linux-arm64' : 'linux-x64'
    expect(shippedTarballFor(s.version, other)).toBeNull()
    expect(shippedTarballFor('0.0.1', s.target)).toBeNull()
    await expect(ensureLocalTarball(s.version, other)).rejects.toMatchObject({ ref: { key: 'workspace:runtime.errors.install.noRelease' } })
  })

  it('T-U-23.1.21 packaged but the shipped copy is missing: falls back to the cache', async () => {
    const s = await setUp({ cached: true })
    await expect(ensureLocalTarball(s.version, s.target)).resolves.toBe(s.cached)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('T-U-23.1.21 every source failing gives the "can\'t set up" error, and nothing can be supplied', async () => {
    const { canSupplyServerProgram } = await import('./runtimeArtifacts')
    const s = await setUp({})
    await expect(ensureLocalTarball(s.version, s.target)).rejects.toMatchObject({ ref: { key: 'workspace:runtime.errors.install.noRelease' } })
    expect(canSupplyServerProgram(s.version, s.target)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})
