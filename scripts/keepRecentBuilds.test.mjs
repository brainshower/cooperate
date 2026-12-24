import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MANIFEST_NAME,
  cleanBuildRequested,
  keepRecentBuilds,
  listFiles,
  recordBuild,
} from './keepRecentBuilds.mjs'

let outDir

function write(...files) {
  for (const file of files) {
    const full = path.join(outDir, file)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, file)
  }
}

/** Simulate one build: write its files, then record it. */
function build(files, keep) {
  const filesBefore = listFiles(outDir)
  write(...files)
  return recordBuild({ outDir, filesBefore, newFiles: files, keep })
}

function manifest() {
  return JSON.parse(readFileSync(path.join(outDir, MANIFEST_NAME), 'utf8'))
}

beforeEach(() => {
  outDir = mkdtempSync(path.join(tmpdir(), 'keep-recent-builds-'))
})

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true })
})

describe(recordBuild, () => {
  it('keeps the files of an earlier build so an open window can still load them', () => {
    build(['index.html', 'assets/index-a.js', 'assets/MapPanel-a.js'])
    build(['index.html', 'assets/index-b.js', 'assets/MapPanel-b.js'])
    expect(listFiles(outDir)).toStrictEqual([
      'assets/MapPanel-a.js', 'assets/MapPanel-b.js', 'assets/index-a.js', 'assets/index-b.js', 'index.html',
    ])
  })

  it('deletes files only builds older than the last N used', () => {
    build(['assets/index-1.js', 'assets/shared.js'], 2)
    build(['assets/index-2.js', 'assets/shared.js'], 2)
    const deleted = build(['assets/index-3.js', 'assets/shared.js'], 2)
    expect(deleted).toStrictEqual(['assets/index-1.js'])
    expect(listFiles(outDir)).toStrictEqual(['assets/index-2.js', 'assets/index-3.js', 'assets/shared.js'])
    expect(manifest().builds).toStrictEqual([
      ['assets/index-2.js', 'assets/shared.js'],
      ['assets/index-3.js', 'assets/shared.js'],
    ])
  })

  it('never deletes a file the current build still uses, even if an old build listed it', () => {
    build(['index.html', 'assets/vendor-x.js'], 1)
    const deleted = build(['index.html', 'assets/vendor-x.js', 'assets/index-new.js'], 1)
    expect(deleted).toStrictEqual([])
    expect(existsSync(path.join(outDir, 'assets/vendor-x.js'))).toBe(true)
  })

  it('treats files already in the folder on the first run as an earlier build', () => {
    write('index.html', 'assets/index-old.js', 'assets/DocumentPanel-old.js')
    build(['index.html', 'assets/index-new.js'], 2)
    expect(listFiles(outDir)).toContain('assets/DocumentPanel-old.js')
    // …and they age out like any other build.
    build(['index.html', 'assets/index-newer.js'], 2)
    expect(listFiles(outDir)).not.toContain('assets/DocumentPanel-old.js')
  })

  it('tracks a source map next to each file and deletes it with the file', () => {
    write('assets/index-a.js.map')
    build(['assets/index-a.js'], 1)
    expect(manifest().builds[0]).toStrictEqual(['assets/index-a.js', 'assets/index-a.js.map'])
    build(['assets/index-b.js'], 1)
    expect(listFiles(outDir)).toStrictEqual(['assets/index-b.js'])
  })

  it('leaves files that no recorded build listed', () => {
    build(['assets/index-a.js'], 1)
    write('notes.txt')
    build(['assets/index-b.js'], 1)
    build(['assets/index-c.js'], 1)
    expect(listFiles(outDir)).toContain('notes.txt')
  })

  it('starts a fresh record when the manifest is unreadable', () => {
    write('assets/index-a.js')
    writeFileSync(path.join(outDir, MANIFEST_NAME), '{not json')
    expect(() => build(['assets/index-b.js'], 1)).not.toThrow()
    expect(listFiles(outDir)).toStrictEqual(['assets/index-b.js'])
  })

  it('refuses to delete outside the output folder', () => {
    const outside = path.join(path.dirname(outDir), `${path.basename(outDir)}-outside.txt`)
    writeFileSync(outside, 'keep me')
    writeFileSync(path.join(outDir, MANIFEST_NAME), JSON.stringify({ builds: [[`../${path.basename(outside)}`]] }))
    build(['assets/index-a.js'], 1)
    expect(existsSync(outside)).toBe(true)
    rmSync(outside)
  })

  it('works on an empty or missing folder', () => {
    rmSync(outDir, { recursive: true })
    expect(listFiles(outDir)).toStrictEqual([])
    mkdirSync(outDir)
    expect(build(['index.js'])).toStrictEqual([])
    expect(manifest().builds).toStrictEqual([['index.js']])
  })
})

describe(cleanBuildRequested, () => {
  it('is on only when CATE_CLEAN_BUILD is 1', () => {
    expect(cleanBuildRequested({ CATE_CLEAN_BUILD: '1' })).toBe(true)
    expect(cleanBuildRequested({ CATE_CLEAN_BUILD: '0' })).toBe(false)
    expect(cleanBuildRequested({})).toBe(false)
  })
})

describe('keepRecentBuilds plugin', () => {
  function runPlugin(files) {
    const plugin = keepRecentBuilds({ keep: 1 })
    plugin.configResolved({ root: outDir, build: { outDir: '.' } })
    plugin.buildStart()
    write(...files)
    plugin.writeBundle({}, Object.fromEntries(files.map((f) => [f, {}])))
  }

  afterEach(() => {
    delete process.env.CATE_CLEAN_BUILD
  })

  it('records each build and prunes on the following ones', () => {
    runPlugin(['a.js'])
    runPlugin(['b.js'])
    runPlugin(['c.js'])
    expect(listFiles(outDir)).toStrictEqual(['c.js'])
  })

  it('does nothing but drop the record on a clean build', () => {
    runPlugin(['a.js'])
    process.env.CATE_CLEAN_BUILD = '1'
    runPlugin(['b.js'])
    expect(existsSync(path.join(outDir, MANIFEST_NAME))).toBe(false)
    expect(listFiles(outDir)).toStrictEqual(['a.js', 'b.js'])
  })
})
