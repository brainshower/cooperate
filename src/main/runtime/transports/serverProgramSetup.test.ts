// Remote connection — the set-up decision — Phase: 23, sub-phase 1 (REQ-008, REQ-009, REQ-010)
// Test Plan: remote-connection §4.3.3, remote-connection §4.4.1, remote-connection §4.4.2, remote-connection §4.4.3
//
// The decision is pure; the listing and removal commands run in a real /bin/sh
// against a temporary home, never the real one.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BRAND } from '../../../shared/brand'
import {
  buildListCopiesCommand,
  buildRemoveOtherVersionsCommand,
  buildRemoveSetUpCopiesCommand,
  classifyCopyFolder,
  decideServerProgram,
  parseCopyListing,
  parseManifest,
  type ServerCopy,
  REMOVED_TAG,
} from './serverProgramSetup'

const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'] as const
const LOCAL = '0.1.0-dev.18'
const RANGE = { oldest: 3, newest: 3 }

function copy(over: Partial<ServerCopy> & Pick<ServerCopy, 'release'>): ServerCopy {
  const kind = over.kind ?? 'own'
  const processor = over.processor ?? 'linux-x64'
  const folder = over.folder ?? (kind === 'own' ? `${processor}-0123456789abcdef` : processor)
  return {
    folder,
    processor,
    kind,
    complete: true,
    manifest: { release: over.release, contract: 3, features: [], processor },
    dir: `/home/u/.cooperate/runtime/${over.release}/${folder}`,
    ...over,
  }
}

describe('serverProgramSetup decision (REQ-008)', () => {
  it('T-U-23.1.18 a complete own copy with a compatible contract is used whatever its release, and nothing is copied', () => {
    const own = copy({ release: '0.1.0-dev.17' })
    const probe = decideServerProgram({ copies: [own], processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(probe.decision).toStrictEqual({ kind: 'use', dir: own.dir, release: '0.1.0-dev.17', copy: 'own' })
    expect(probe.server).toStrictEqual({ setUpCopy: false, serverRelease: '0.1.0-dev.17', localRelease: LOCAL, processorsMatch: true, canSupply: true })
  })

  it('T-U-23.1.18 with several compatible copies the newest release is used (numeric prerelease order)', () => {
    const probe = decideServerProgram({
      copies: [copy({ release: '0.1.0-dev.9' }), copy({ release: '0.1.0-dev.18', kind: 'setUp' }), copy({ release: '0.1.0-dev.10' })],
      processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE,
    })
    expect(probe.decision).toMatchObject({ kind: 'use', release: '0.1.0-dev.18', copy: 'setUp' })
    expect(probe.server.setUpCopy).toBe(true)
  })

  it('T-U-23.1.18 a set-up copy whose marker names its release is used', () => {
    const probe = decideServerProgram({ copies: [copy({ release: LOCAL, kind: 'setUp' })], processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(probe.decision).toMatchObject({ kind: 'use', copy: 'setUp', release: LOCAL })
  })

  it('T-U-23.1.18 a copy outside the range, one whose contract can\'t be read, a half-extracted one and another processor\'s are ignored', () => {
    const ignored = [
      copy({ release: '0.1.0-dev.20', manifest: { release: '0.1.0-dev.20', contract: 4, features: [], processor: 'linux-x64' } }),
      copy({ release: '0.1.0-dev.19', manifest: null }),
      copy({ release: '0.1.0-dev.21', complete: false }),
      copy({ release: '0.1.0-dev.22', processor: 'linux-arm64' }),
    ]
    const probe = decideServerProgram({ copies: ignored, processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(probe.decision.kind).not.toBe('use')
  })

  it('T-U-23.1.18 a manifest is read back only when it is whole', () => {
    expect(parseManifest('{"release":"1.0.0","contract":3,"features":["a"],"processor":"linux-x64"}')).toStrictEqual({ release: '1.0.0', contract: 3, features: ['a'], processor: 'linux-x64' })
    expect(parseManifest('')).toBeNull()
    expect(parseManifest('{"release":"1.0.0"}')).toBeNull()
    expect(parseManifest('{not json')).toBeNull()
  })

  it('T-U-23.1.18 folder names: exact processor = set-up copy, processor-hash = own, anything else is skipped', () => {
    expect(classifyCopyFolder('darwin-arm64', TARGETS)).toStrictEqual({ processor: 'darwin-arm64', kind: 'setUp' })
    expect(classifyCopyFolder('darwin-arm64-f07608bfde795881', TARGETS)).toStrictEqual({ processor: 'darwin-arm64', kind: 'own' })
    expect(classifyCopyFolder('darwin-arm64-f07608bfde795881.staging-12', TARGETS)).toBeNull()
    expect(classifyCopyFolder('notes', TARGETS)).toBeNull()
  })
})

describe('serverProgramSetup decision when nothing is compatible (REQ-009, REQ-010)', () => {
  it('T-U-23.1.40 same processor, the server has its own copy but nothing compatible: doesn\'t work with this computer, both releases and which is newer', () => {
    const older = decideServerProgram({ copies: [copy({ release: '0.1.0-dev.17', manifest: null })], processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(older.decision).toStrictEqual({ kind: 'incompatible', info: { serverRelease: '0.1.0-dev.17', localRelease: LOCAL, newer: 'computer' } })
    const newer = decideServerProgram({
      copies: [copy({ release: '0.2.0', manifest: { release: '0.2.0', contract: 4, features: [], processor: 'linux-x64' } })],
      processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE,
    })
    expect(newer.decision).toStrictEqual({ kind: 'incompatible', info: { serverRelease: '0.2.0', localRelease: LOCAL, newer: 'server' } })
  })

  it('T-U-23.1.40 no own copy at all: not set up (a stale set-up copy doesn\'t count as the server having it)', () => {
    const probe = decideServerProgram({ copies: [copy({ release: '0.1.0-dev.12', kind: 'setUp', manifest: null })], processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(probe.decision).toStrictEqual({ kind: 'missing' })
    expect(probe.server.setUpCopy).toBe(true)
  })

  it('T-U-23.1.22 processors differ: the server\'s newest release below the range names the server\'s side and its release', () => {
    const probe = decideServerProgram({ copies: [copy({ release: '0.1.0-dev.12', manifest: null }), copy({ release: '0.1.0-dev.17', manifest: null })], processor: 'linux-x64', canSupply: false, localProcessor: 'darwin-arm64', localRelease: LOCAL, range: RANGE })
    expect(probe.decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'server', serverRelease: '0.1.0-dev.17', localRelease: LOCAL } })
    expect(probe.server.processorsMatch).toBe(false)
  })

  it('T-U-23.1.22 "processors match" is the server\'s processor against this computer\'s own copy, not whether some copy is at hand', () => {
    // A cached copy for the server's processor lets Set up work (the card), but
    // Update copies this computer's own program, which is for another processor.
    const cached = decideServerProgram({ copies: [copy({ release: '0.1.0-dev.17' })], processor: 'linux-x64', canSupply: true, localProcessor: 'darwin-arm64', localRelease: LOCAL, range: RANGE })
    expect(cached.server).toMatchObject({ processorsMatch: false, canSupply: true })
    expect(cached.decision.kind).toBe('use')
    const same = decideServerProgram({ copies: [], processor: 'linux-x64', canSupply: true, localProcessor: 'linux-x64', localRelease: LOCAL, range: RANGE })
    expect(same.server).toMatchObject({ processorsMatch: true, canSupply: true })
    const none = decideServerProgram({ copies: [], processor: 'linux-x64', canSupply: false, localProcessor: null, localRelease: LOCAL, range: RANGE })
    expect(none.server.processorsMatch).toBe(false)
  })

  it('T-U-23.1.22 processors differ and the server is above the range: this computer\'s side', () => {
    const probe = decideServerProgram({
      copies: [copy({ release: '0.3.0', manifest: { release: '0.3.0', contract: 5, features: [], processor: 'linux-x64' } })],
      processor: 'linux-x64', canSupply: false, localProcessor: 'darwin-arm64', localRelease: LOCAL, range: RANGE,
    })
    expect(probe.decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'computer', serverRelease: '0.3.0', localRelease: LOCAL } })
  })

  it('T-U-23.1.22 processors differ and no own copy (or none complete): the "can\'t set up" wording, with no release', () => {
    const none = decideServerProgram({ copies: [], processor: 'linux-x64', canSupply: false, localProcessor: 'darwin-arm64', localRelease: LOCAL, range: RANGE })
    expect(none.decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'server', localRelease: LOCAL } })
    const unreadable = decideServerProgram({ copies: [copy({ release: '0.1.0-dev.17', complete: false })], processor: 'linux-x64', canSupply: false, localProcessor: 'darwin-arm64', localRelease: LOCAL, range: RANGE })
    expect(unreadable.decision).toStrictEqual({ kind: 'updateNeeded', info: { side: 'server', localRelease: LOCAL } })
  })
})

describe('serverProgramSetup shell commands in a real shell (REQ-007, REQ-008)', () => {
  let home: string
  let runtime: string
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'server home '))
    runtime = path.join(home, BRAND.pinned.homeDirName, 'runtime')
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  function place(release: string, folder: string, opts: { complete?: boolean; manifest?: object } = {}): string {
    const dir = path.join(runtime, release, folder)
    mkdirSync(path.join(dir, 'runtime', 'bin'), { recursive: true })
    if (opts.complete !== false) {
      writeFileSync(path.join(dir, 'runtime', 'bin', 'node'), '')
      chmodSync(path.join(dir, 'runtime', 'bin', 'node'), 0o755)
      writeFileSync(path.join(dir, 'runtime.cjs'), '')
      writeFileSync(path.join(dir, '.ok'), `${release}:abc`)
    }
    if (opts.manifest) writeFileSync(path.join(dir, 'contract.json'), JSON.stringify(opts.manifest))
    return dir
  }
  const sh = (command: string) => execFileSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: home } })

  it('T-U-23.1.18 one command lists every copy with its completeness and manifest; nothing is changed', () => {
    const own = place('0.1.0-dev.17', 'linux-x64-0123456789abcdef', { manifest: { release: '0.1.0-dev.17', contract: 3, features: [], processor: 'linux-x64' } })
    place('0.1.0-dev.18', 'linux-x64', { complete: false })
    const listing = parseCopyListing(sh(buildListCopiesCommand()), TARGETS)
    expect(listing.home).toBe(home)
    expect(listing.copies).toHaveLength(2)
    const ownCopy = listing.copies.find(c => c.kind === 'own')!
    expect(ownCopy).toMatchObject({ release: '0.1.0-dev.17', processor: 'linux-x64', complete: true, dir: own })
    expect(ownCopy.manifest?.contract).toBe(3)
    expect(listing.copies.find(c => c.kind === 'setUp')).toMatchObject({ complete: false, manifest: null })
    expect(existsSync(own)).toBe(true)
  })

  it('T-U-23.1.18 a server with no runtime folder lists its home and no copies', () => {
    const listing = parseCopyListing(sh(buildListCopiesCommand()), TARGETS)
    expect(listing).toStrictEqual({ home, copies: [] })
  })

  it('T-U-23.1.16 Remove deletes only set-up <release>/<processor> folders, never own copies, and leaves release folders that still hold one', () => {
    const own = place('0.1.0-dev.17', 'darwin-arm64-f07608bfde795881')
    place('0.1.0-dev.17', 'darwin-arm64')
    place('0.1.0-dev.18', 'linux-x64')
    const project = path.join(home, 'project', '.cate')
    mkdirSync(project, { recursive: true })
    expect(sh(buildRemoveSetUpCopiesCommand(TARGETS))).toContain(REMOVED_TAG)
    expect(readdirSync(runtime)).toStrictEqual(['0.1.0-dev.17'])
    expect(readdirSync(path.join(runtime, '0.1.0-dev.17'))).toStrictEqual(['darwin-arm64-f07608bfde795881'])
    expect(existsSync(own)).toBe(true)
    expect(existsSync(project)).toBe(true)
  })

  it('T-U-23.1.16 Remove on a server that has no runtime folder still finishes', () => {
    expect(sh(buildRemoveSetUpCopiesCommand(TARGETS))).toContain(REMOVED_TAG)
  })

  it('T-U-23.1.19 the clean-up of other versions never deletes <processor>-<hash> folders', () => {
    const own = place('0.1.0-dev.12', 'linux-x64-0123456789abcdef')
    place('0.1.0-dev.12', 'linux-x64')
    place('0.1.0-dev.17', 'linux-x64')
    const installDir = place('0.1.0-dev.18', 'linux-x64')
    sh(buildRemoveOtherVersionsCommand(installDir, '0.1.0-dev.18', TARGETS))
    expect(readdirSync(runtime).sort()).toStrictEqual(['0.1.0-dev.12', '0.1.0-dev.18'])
    expect(readdirSync(path.join(runtime, '0.1.0-dev.12'))).toStrictEqual(['linux-x64-0123456789abcdef'])
    expect(existsSync(own)).toBe(true)
    expect(existsSync(installDir)).toBe(true)
  })
})
