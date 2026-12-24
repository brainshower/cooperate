// Test Plans: phase-3b-pi-runtime §4.1, video-support §4.6.7
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertPiVersionAgreement,
  assertPortableStage,
  PRUNE_DEPS,
  pruneStageDependencies,
  syncPiVersion,
} from './build-pi-tarball.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot() {
  const root = makeTestTemp('pi-build-test-')
  roots.push(root)
  return root
}

function file(root, relative, contents = '') {
  const target = path.join(root, relative)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, contents)
  return target
}

describe('Pi tarball build guards', () => {
  it('T-U-3b.1.01 / T-U-3b.1.02 prunes esbuild packages at every node_modules depth while keeping chord and siblings', () => {
    const stage = tempRoot()
    for (const relative of [
      'node_modules/esbuild/package.json',
      'node_modules/@esbuild/darwin-arm64/package.json',
      'node_modules/consumer/node_modules/esbuild/package.json',
      'node_modules/consumer/node_modules/@esbuild/linux-x64/package.json',
      'node_modules/.bin/esbuild',
      'node_modules/consumer/node_modules/.bin/esbuild.cmd',
      'node_modules/consumer/node_modules/.bin/esbuild.ps1',
      'node_modules/@earendil-works/chord/package.json',
      'node_modules/consumer/node_modules/kept/package.json',
    ]) file(stage, relative, '{}')

    pruneStageDependencies(stage)

    expect(() => readFileSync(path.join(stage, 'node_modules/esbuild/package.json'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/@esbuild/darwin-arm64/package.json'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/consumer/node_modules/esbuild/package.json'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/consumer/node_modules/@esbuild/linux-x64/package.json'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/.bin/esbuild'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/consumer/node_modules/.bin/esbuild.cmd'))).toThrow()
    expect(() => readFileSync(path.join(stage, 'node_modules/consumer/node_modules/.bin/esbuild.ps1'))).toThrow()
    expect(readFileSync(path.join(stage, 'node_modules/@earendil-works/chord/package.json'), 'utf8')).toBe('{}')
    expect(readFileSync(path.join(stage, 'node_modules/consumer/node_modules/kept/package.json'), 'utf8')).toBe('{}')
  })

  it.each([
    ['Mach-O', Buffer.from([0xcf, 0xfa, 0xed, 0xfe])],
    ['fat Mach-O 64', Buffer.from([0xca, 0xfe, 0xba, 0xbf])],
    ['fat Mach-O 64 swapped', Buffer.from([0xbf, 0xba, 0xfe, 0xca])],
    ['ELF', Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
    ['PE', Buffer.from([0x4d, 0x5a, 0x90, 0x00])],
  ])('T-U-3b.1.03 rejects an extensionless %s executable', (_kind, magic) => {
    const stage = tempRoot()
    file(stage, 'node_modules/suspect/bin', magic)
    expect(() => assertPortableStage(stage)).toThrow(/node_modules\/suspect\/bin/)
  })

  it('T-U-060 keeps Pi\'s image library: without photon Pi drops every image a user sends (Video Support REQ-028)', () => {
    expect(PRUNE_DEPS).not.toContain('@silvia-odwyer')
    const stage = tempRoot()
    file(stage, 'node_modules/@silvia-odwyer/photon-node/photon_rs.js', 'module.exports = {}')
    file(stage, 'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm', '\0asm')
    pruneStageDependencies(stage)
    expect(readFileSync(path.join(stage, 'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm'), 'utf8')).toBe('\0asm')
    expect(() => assertPortableStage(stage)).not.toThrow()
  })

  it('T-U-3b.1.04 allows only explicitly listed native files', () => {
    const stage = tempRoot()
    const allowed = 'node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-arm64/darwin-modifiers.node'
    file(stage, allowed, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
    expect(() => assertPortableStage(stage)).not.toThrow()
    file(stage, 'node_modules/other/addon.node')
    file(stage, 'node_modules/other/module.wasm')
    expect(() => assertPortableStage(stage)).toThrow(/addon\.node[\s\S]*module\.wasm/)
  })

  it('allows Pi 0.87.1 platform helpers while rejecting unlisted native files', () => {
    const stage = tempRoot()
    for (const relative of [
      'darwin/prebuilds/darwin-arm64/darwin-platform.node',
      'darwin/prebuilds/darwin-x64/darwin-platform.node',
      'linux/prebuilds/linux-arm64/linux-platform-x11.node',
      'linux/prebuilds/linux-x64/linux-platform-x11.node',
      'win32/prebuilds/win32-arm64/win32-platform.node',
      'win32/prebuilds/win32-x64/win32-platform.node',
    ]) file(stage, `node_modules/@earendil-works/pi-tui/native/${relative}`)
    expect(() => assertPortableStage(stage)).not.toThrow()
    file(stage, 'node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-x64/unlisted.node')
    expect(() => assertPortableStage(stage)).toThrow(/unlisted\.node/)
  })

  it('T-U-3b.1.03 exits non-zero when the build encounters a planted executable', () => {
    const root = tempRoot()
    const script = file(root, 'scripts/build-pi-tarball.mjs', readFileSync(new URL('./build-pi-tarball.mjs', import.meta.url)))
    file(root, 'scripts/brand.mjs', readFileSync(new URL('./brand.mjs', import.meta.url)))
    file(root, 'resources/brand/brand.json', readFileSync(new URL('../resources/brand/brand.json', import.meta.url)))
    file(root, 'package.json', '{"devDependencies":{"@earendil-works/pi-coding-agent":"0.80.6"}}')
    file(root, 'src/runtime/piVersion.ts')
    file(root, 'src/runtime/piLauncher.mjs')
    file(root, 'src/runtime/piCredentialBridge.mjs')
    file(root, 'node_modules/@earendil-works/pi-coding-agent/package.json', '{"version":"0.80.6"}')
    file(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
    file(root, 'node_modules/@earendil-works/pi-coding-agent/hidden-binary', Buffer.from('7f454c46', 'hex'))
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 10_000 })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('hidden-binary (ELF)')
  })

  it('T-U-3b.1.05 rejects disagreement between staged, pinned and generated Pi versions', () => {
    const root = tempRoot()
    const staged = file(root, 'stage/package.json', '{"version":"0.80.6"}')
    const project = file(root, 'package.json', '{"dependencies":{"@earendil-works/pi-coding-agent":"0.85.1"}}')
    const generated = file(root, 'piVersion.ts', "export const PI_VERSION = '0.85.1'\n")
    expect(() => assertPiVersionAgreement(staged, project, generated)).toThrow(/staged 0\.80\.6[\s\S]*pin 0\.85\.1/)
  })

  it('T-U-3b.1.06 syncs the generated version and accepts complete agreement', () => {
    const root = tempRoot()
    const staged = file(root, 'stage/package.json', '{"version":"0.80.6"}')
    const project = file(root, 'package.json', '{"dependencies":{"@earendil-works/pi-coding-agent":"0.80.6"}}')
    const generated = path.join(root, 'piVersion.ts')
    syncPiVersion('0.80.6', generated)
    expect(readFileSync(generated, 'utf8')).toContain("PI_VERSION = '0.80.6'")
    expect(() => assertPiVersionAgreement(staged, project, generated)).not.toThrow()
    writeFileSync(generated, "export const PI_VERSION = '0.85.1'\n")
    expect(() => assertPiVersionAgreement(staged, project, generated)).toThrow(/generated 0\.85\.1/)
  })
})
