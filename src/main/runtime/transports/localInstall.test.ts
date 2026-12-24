// =============================================================================
// Local runtime provisioning: content-keyed install dirs + atomic swap.
//
// Regression cover for the bug where a packaged Cate and a dev build, both at
// the same RUNTIME_VERSION but with different daemon tarballs, shared ONE
// install dir (~/.cooperate/runtime/<version>/<target>). Each app read the other's
// `.ok` marker as stale, `rm -rf`d the live directory and re-extracted 110MB
// of node into it. For the minutes that took, <installDir>/runtime/bin/node
// did not exist — and that exact path is embedded in every agent hook bridge
// wrapper, so every hook that fired in the window died with
// "no such file or directory".
//
// Real tar, real dirs, tiny fake tarballs — no mocks.
// =============================================================================
// Test Plans: cooperate-rename §4.1.4, cooperate-rename §4.4.1, remote-connection §4.4.1

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, vi, it } from 'vitest'
import { LocalSubprocessTransport, localInstallRoot } from './localTransport'
import { BRAND } from '../../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../../test/brandSwap'
import type { RuntimeTarget } from '../runtimeArtifacts'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { ownManifest } from './serverProgramSetup'
import { makeTestTemp } from '../../../test/testTempFolder'

const execFileP = promisify(execFile)
const TARGET: RuntimeTarget = 'linux-x64' // fixed, so the layout assertions are host-independent
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'

let root: string

beforeEach(async () => {
  root = makeTestTemp('local-install-')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/** A minimal but structurally real runtime tarball: the two files isInstalled
 *  probes, with `body` as their content so a swap is detectable byte-wise. */
async function makeTarball(name: string, body: string): Promise<string> {
  const stage = path.join(root, `stage-${name}`)
  await fs.mkdir(path.join(stage, 'runtime', 'bin'), { recursive: true })
  await fs.writeFile(path.join(stage, 'runtime', 'bin', nodeName), body)
  await fs.writeFile(path.join(stage, 'runtime.cjs'), body)
  const tgz = path.join(root, `${name}.tgz`)
  await execFileP('tar', ['-czf', tgz, '-C', stage, '.'])
  return tgz
}

function transportFor(tarballPath: string, installRoot: string): LocalSubprocessTransport {
  return new LocalSubprocessTransport({ root, id: 'srv_test', tarballPath, installRoot, target: TARGET })
}

async function nodeBytes(installDir: string): Promise<string> {
  return fs.readFile(path.join(installDir, 'runtime', 'bin', nodeName), 'utf-8')
}

describe('install root (INV-06)', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('T-U-20.1.51 an e2e run installs into its own runtime root, never under the home folder', () => {
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_RUNTIME_ROOT', root)
    expect(localInstallRoot()).toBe(path.join(root, RUNTIME_VERSION))
  })

  it('T-U-20.1.51 the e2e root is ignored outside e2e runs', () => {
    vi.stubEnv('CATE_E2E', '')
    vi.stubEnv('CATE_E2E_RUNTIME_ROOT', root)
    expect(localInstallRoot()).toBe(path.join(os.homedir(), BRAND.pinned.homeDirName, 'runtime', RUNTIME_VERSION))
  })
})

describe('content-keyed install dirs', () => {
  it('two different builds of the SAME version never share a directory', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const a = transportFor(await makeTarball('a', 'DAEMON-A'), installRoot)
    const b = transportFor(await makeTarball('b', 'DAEMON-B'), installRoot)

    const dirA = await a.installDir()
    const dirB = await b.installDir()

    expect(dirA).toBeTruthy()
    expect(dirB).toBeTruthy()
    expect(dirA).not.toBe(dirB)
    // Both still live under <version>/, keyed by target so the layout stays legible.
    expect(path.dirname(dirA!)).toBe(installRoot)
    expect(path.basename(dirA!).startsWith(`${TARGET}-`)).toBe(true)
  })

  it('the same tarball always resolves to the same directory', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const tgz = await makeTarball('a', 'DAEMON-A')
    await expect(transportFor(tgz, installRoot).installDir()).resolves
      .toBe(await transportFor(tgz, installRoot).installDir())
  })

  it('provisioning build B leaves build A fully intact and runnable', async () => {
    // THE regression: this is the sequence that deleted the node binary out
    // from under a running daemon (and every agent hook bridge pointing at it).
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const a = transportFor(await makeTarball('a', 'DAEMON-A'), installRoot)
    const b = transportFor(await makeTarball('b', 'DAEMON-B'), installRoot)

    await a.bootstrap(RUNTIME_VERSION)
    const dirA = (await a.installDir())!
    await expect(nodeBytes(dirA)).resolves.toBe('DAEMON-A')

    await b.bootstrap(RUNTIME_VERSION)
    const dirB = (await b.installDir())!

    await expect(nodeBytes(dirA)).resolves.toBe('DAEMON-A') // untouched
    await expect(nodeBytes(dirB)).resolves.toBe('DAEMON-B')
    await expect(a.isInstalled(RUNTIME_VERSION)).resolves.toBe(true)
    await expect(b.isInstalled(RUNTIME_VERSION)).resolves.toBe(true)
  })

  it('an already-provisioned install is not re-extracted', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const a = transportFor(await makeTarball('a', 'DAEMON-A'), installRoot)
    await a.bootstrap(RUNTIME_VERSION)
    const dir = (await a.installDir())!

    // A local edit survives a no-op bootstrap; a re-extract would erase it.
    await fs.writeFile(path.join(dir, 'sentinel'), 'x')
    await a.bootstrap(RUNTIME_VERSION)
    expect(existsSync(path.join(dir, 'sentinel'))).toBe(true)
  })
})

describe('atomic swap', () => {
  it('a failed extraction leaves the previous install complete', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const tgz = await makeTarball('a', 'DAEMON-A')
    const a = transportFor(tgz, installRoot)
    await a.bootstrap(RUNTIME_VERSION)
    const dir = (await a.installDir())!

    // Same path, now garbage: a forced re-provision must fail WITHOUT leaving
    // the install dir emptied or half-populated.
    await fs.writeFile(tgz, 'not a tarball')
    await expect(a.bootstrap(RUNTIME_VERSION, true)).rejects.toThrow()

    expect(existsSync(path.join(dir, 'runtime', 'bin', nodeName))).toBe(true)
    await expect(nodeBytes(dir)).resolves.toBe('DAEMON-A')
    expect(existsSync(path.join(dir, 'runtime.cjs'))).toBe(true)
  })

  it('a forced re-provision swaps the tree in whole and leaves no staging dirs', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const a = transportFor(await makeTarball('a', 'DAEMON-A'), installRoot)
    await a.bootstrap(RUNTIME_VERSION)
    const dir = (await a.installDir())!

    await a.bootstrap(RUNTIME_VERSION, true)
    await expect(nodeBytes(dir)).resolves.toBe('DAEMON-A')

    // No `.staging-*` / `.retired-*` leftovers next to the install.
    const siblings = await fs.readdir(installRoot)
    expect(siblings).toStrictEqual([path.basename(dir)])
  })

  it('two installs started at once in one process leave one complete copy', async () => {
    // Two windows (or the local workspace and a loopback connect) asking for
    // the same copy together once shared a staging dir: one deleted the
    // other's half-written tree, leaving a copy marked complete with files missing.
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const tgz = await makeTarball('a', 'DAEMON-A')
    const first = transportFor(tgz, installRoot)
    const second = transportFor(tgz, installRoot)

    await Promise.all([first.bootstrap(RUNTIME_VERSION), second.bootstrap(RUNTIME_VERSION), first.bootstrap(RUNTIME_VERSION)])

    const dir = (await first.installDir())!
    await expect(nodeBytes(dir)).resolves.toBe('DAEMON-A')
    expect(existsSync(path.join(dir, 'runtime.cjs'))).toBe(true)
    await expect(first.isInstalled(RUNTIME_VERSION)).resolves.toBe(true)
    await expect(fs.readdir(installRoot)).resolves.toStrictEqual([path.basename(dir)])
  })
})

describe('T-U-20.1.07 local install root from the brand registry', () => {
  afterEach(() => { vi.doUnmock('../../../shared/brand'); vi.resetModules(); vi.unstubAllEnvs() })
  it('T-U-20.1.07 the local install root is ~/<home folder>/runtime/<version>', async () => {
    vi.resetModules()
    vi.doMock('../../../shared/brand', () => swappedBrandModule())
    vi.stubEnv('CATE_E2E', '')
    const { localInstallRoot: swapped } = await import('./localTransport')
    expect(swapped()).toBe(path.join(os.homedir(), SWAPPED_PINNED.homeDirName, 'runtime', RUNTIME_VERSION))
    expect(swapped()).not.toContain('.cooperate')
  })
})

describe('REQ-008 the local copy carries its contract manifest', () => {
  const manifestOf = async (dir: string) => JSON.parse(await fs.readFile(path.join(dir, 'contract.json'), 'utf-8'))

  it('T-U-23.1.18 unpacking writes contract.json (release, contract, features, processor) beside the copy', async () => {
    const t = transportFor(await makeTarball('a', 'DAEMON-A'), path.join(root, 'runtime', RUNTIME_VERSION))
    await t.bootstrap(RUNTIME_VERSION)
    const manifest = await manifestOf((await t.installDir())!)
    expect(manifest).toStrictEqual(ownManifest(TARGET))
    expect(manifest).toMatchObject({ release: RUNTIME_VERSION, processor: TARGET })
  })

  it('T-U-23.1.18 a complete copy unpacked before manifests existed gets one when it is next checked', async () => {
    const t = transportFor(await makeTarball('a', 'DAEMON-A'), path.join(root, 'runtime', RUNTIME_VERSION))
    await t.bootstrap(RUNTIME_VERSION)
    const dir = (await t.installDir())!
    await fs.rm(path.join(dir, 'contract.json'))
    await expect(t.isInstalled(RUNTIME_VERSION)).resolves.toBe(true)
    await expect(manifestOf(dir)).resolves.toStrictEqual(ownManifest(TARGET))
  })

  it('T-U-23.1.18 a copy that is not this build gets no manifest written into it', async () => {
    const installRoot = path.join(root, 'runtime', RUNTIME_VERSION)
    const t = transportFor(await makeTarball('a', 'DAEMON-A'), installRoot)
    await t.bootstrap(RUNTIME_VERSION)
    const dir = (await t.installDir())!
    await fs.rm(path.join(dir, 'contract.json'))
    await fs.writeFile(path.join(dir, '.ok'), 'another build')
    await expect(t.isInstalled(RUNTIME_VERSION)).resolves.toBe(false)
    expect(existsSync(path.join(dir, 'contract.json'))).toBe(false)
  })
})
