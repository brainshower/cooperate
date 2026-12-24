// Phase 24, 24c REQ-072 AC5a: every build keeps its source maps outside the app.
// Test Plan: journal-improvements §3.1
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { archiveSourceMaps, findSourceMapSet, sourceMapSetName, SOURCE_MAP_SETS_KEPT } from './sourceMapArchive.mjs'

let root
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'source-map-archive-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function write(rel, text, mtimeMs) {
  const file = path.join(root, 'dist', rel)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  if (mtimeMs !== undefined) utimesSync(file, mtimeMs / 1000, mtimeMs / 1000)
}

const build = { version: '0.1.0-dev.7', commit: 'abc1234', dirty: false, platform: 'darwin', arch: 'arm64', timestamp: '2026-12-17T12:00:00.000Z' }

test('T-U-24.3.21 copies the maps this build wrote into a set named by version, commit, platform and CPU, with build.json', () => {
  const started = Date.now() - 5_000
  write('main/index.js', 'code')
  write('main/index.js.map', '{"main":1}')
  write('preload/index.js.map', '{"preload":1}')
  write('renderer/assets/index-x.js.map', '{"renderer":1}')
  write('main/old.js.map', '{"old":1}', started - 60_000)

  const set = archiveSourceMaps({ distDir: path.join(root, 'dist'), sinceMs: started, outRoot: path.join(root, 'maps'), build })

  expect(path.basename(set.dir)).toBe('0.1.0-dev.7-abc1234-darwin-arm64')
  expect(sourceMapSetName(build)).toBe('0.1.0-dev.7-abc1234-darwin-arm64')
  expect(readFileSync(path.join(set.dir, 'main/index.js.map'), 'utf8')).toBe('{"main":1}')
  expect(readFileSync(path.join(set.dir, 'preload/index.js.map'), 'utf8')).toBe('{"preload":1}')
  expect(readFileSync(path.join(set.dir, 'renderer/assets/index-x.js.map'), 'utf8')).toBe('{"renderer":1}')
  expect(existsSync(path.join(set.dir, 'main/old.js.map'))).toBe(false)
  expect(existsSync(path.join(set.dir, 'main/index.js'))).toBe(false)
  expect(JSON.parse(readFileSync(path.join(set.dir, 'build.json'), 'utf8'))).toStrictEqual(build)
  expect(set.files).toBe(3)
})

test('T-U-24.3.21 a rebuild of the same version and commit replaces its set rather than mixing two builds', () => {
  const started = Date.now() - 5_000
  write('main/index.js.map', '{"first":1}')
  archiveSourceMaps({ distDir: path.join(root, 'dist'), sinceMs: started, outRoot: path.join(root, 'maps'), build })
  rmSync(path.join(root, 'dist'), { recursive: true })
  write('main/other.js.map', '{"second":1}')
  const set = archiveSourceMaps({ distDir: path.join(root, 'dist'), sinceMs: started, outRoot: path.join(root, 'maps'), build })
  expect(existsSync(path.join(set.dir, 'main/index.js.map'))).toBe(false)
  expect(existsSync(path.join(set.dir, 'main/other.js.map'))).toBe(true)
})

test(`T-U-24.3.21 keeps the ${SOURCE_MAP_SETS_KEPT} newest sets and removes older ones`, () => {
  expect(SOURCE_MAP_SETS_KEPT).toBe(20)
  const outRoot = path.join(root, 'maps')
  const started = Date.now() - 5_000
  write('main/index.js.map', '{}')
  for (let i = 1; i <= SOURCE_MAP_SETS_KEPT + 2; i++) {
    archiveSourceMaps({ distDir: path.join(root, 'dist'), sinceMs: started, outRoot,
      build: { ...build, version: `0.1.0-dev.${i}`, timestamp: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() } })
  }
  const sets = readdirSync(outRoot)
  expect(sets).toHaveLength(SOURCE_MAP_SETS_KEPT)
  expect(sets).not.toContain('0.1.0-dev.1-abc1234-darwin-arm64')
  expect(sets).not.toContain('0.1.0-dev.2-abc1234-darwin-arm64')
  expect(sets).toContain(`0.1.0-dev.${SOURCE_MAP_SETS_KEPT + 2}-abc1234-darwin-arm64`)
})

test('T-U-24.3.22 finds the set for a run by version, commit and platform, whatever its CPU; none for another build', () => {
  const outRoot = path.join(root, 'maps')
  write('main/index.js.map', '{}')
  archiveSourceMaps({ distDir: path.join(root, 'dist'), sinceMs: Date.now() - 5_000, outRoot, build: { ...build, arch: 'x64' } })
  expect(path.basename(findSourceMapSet(outRoot, { version: '0.1.0-dev.7', commit: 'abc1234', os: 'darwin 15.3' }))).toBe('0.1.0-dev.7-abc1234-darwin-x64')
  expect(findSourceMapSet(outRoot, { version: '0.1.0-dev.7', commit: 'abc1234', os: 'linux 6.8' })).toBeUndefined()
  expect(findSourceMapSet(outRoot, { version: '0.1.0-dev.8', commit: 'abc1234', os: 'darwin 15.3' })).toBeUndefined()
  expect(findSourceMapSet(path.join(root, 'nowhere'), { version: '0.1.0-dev.7', commit: 'abc1234', os: 'darwin 15.3' })).toBeUndefined()
})
