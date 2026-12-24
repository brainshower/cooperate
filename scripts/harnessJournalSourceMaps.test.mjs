// Phase 24, 24c REQ-072 AC5a: the reader turns a profile's bundle positions into source files and
// lines through the build's kept source maps.
// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, expect, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as tool from './harness-journal.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

let dir
beforeEach(() => { dir = makeTestTemp('harness-source-maps-') })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const RUN = 'run_01MADEUP0000000000000RUN1'
const START = '2026-12-09T15:00:00.000Z'

// A journal of one run whose run.start names a made-up build, and one CPU profile of the main
// process with a bundle position and one already resolved.
function journal(build) {
  const j = path.join(dir, 'journal')
  fs.mkdirSync(path.join(j, 'runs', '2026-12-09'), { recursive: true })
  fs.writeFileSync(path.join(j, 'README.md'), '# Made-up journal\n\nSchema version: 1\n')
  const events = [
    { kind: 'run.start', level: 'info', src: 'harness', msg: 'Started.', data: { build: 'release', version: build.version, commit: build.commit, electron: '41.0.0', node: '22.19.0', os: build.os, pi: '0.87.1', tzOffset: -360, computer: 'Made-up Mac', role: 'computer', capture: { keepDays: 30, capGb: 5 } } },
    { kind: 'app.profile', level: 'info', src: 'app', msg: 'A short CPU profile was taken.', data: {
      process: 'main', trigger: 'repeat', ms: 10000, samples: 1000,
      top: [
        { fn: 'readIndex', file: 'dist/main/index.js', line: 2, col: 7, pct: 30 },
        { fn: 'layoutCards', file: 'src/renderer/made-up/Board.tsx', line: 212, pct: 20 },
      ],
    } },
  ]
  const t0 = Date.parse(START)
  fs.writeFileSync(path.join(j, 'runs', '2026-12-09', `${RUN}.jsonl`), events.map((e, i) => JSON.stringify({ v: 1, id: `evt_01MADEUP${String(i + 1).padStart(17, '0')}`, ts: new Date(t0 + i * 1000).toISOString(), run: RUN, seq: i + 1, mono: i * 1000, ...e })).join('\n') + '\n')
  return j
}

// A kept set for a made-up build: dist/main/index.js.map maps the bundle's line 2 to line 11 of a
// made-up source file.
function mapSet(name) {
  const set = path.join(dir, 'maps', name, 'main')
  fs.mkdirSync(set, { recursive: true })
  fs.writeFileSync(path.join(set, 'index.js.map'), JSON.stringify({ version: 3, file: 'index.js', sources: ['../../src/main/made-up/indexRows.ts'], names: [], mappings: ';AAUA' }))
  fs.writeFileSync(path.join(dir, 'maps', name, 'build.json'), JSON.stringify({ version: '0.1.0-dev.7', commit: 'abc1234', platform: 'darwin', arch: 'arm64', timestamp: '2026-12-09T14:00:00.000Z' }))
  return path.join(dir, 'maps')
}

async function show(args, env = {}) {
  let out = '', err = ''
  const code = await tool.main(['show', ...args], { stdout: { write: (s) => { out += s; return true }, once() {} }, stderr: { write: (s) => { err += s; return true }, once() {} }, env: { TZ: 'UTC', ...env } })
  return { code, out, err }
}

test('T-U-24.3.22 a profile entry at a bundle position shows its source file and line through the matching kept set, then the bundle position', async () => {
  const j = journal({ version: '0.1.0-dev.7', commit: 'abc1234', os: 'darwin 15.3' })
  const maps = mapSet('0.1.0-dev.7-abc1234-darwin-arm64')
  const { code, out, err } = await show([j, '--maps', maps])
  expect(code).toBe(0)
  expect(out).toMatch(/readIndex `src\/main\/made-up\/indexRows\.ts:11` \(`dist\/main\/index\.js:2:7`\) 30%/)
  expect(out).toMatch(/layoutCards `src\/renderer\/made-up\/Board\.tsx:212` 20%/)
  expect(err).not.toMatch(/source maps/)
})

test('T-U-24.3.22 the kept maps are also found through COOPERATE_SOURCE_MAPS', async () => {
  const j = journal({ version: '0.1.0-dev.7', commit: 'abc1234', os: 'darwin 15.3' })
  const maps = mapSet('0.1.0-dev.7-abc1234-darwin-x64')
  const { out } = await show([j], { COOPERATE_SOURCE_MAPS: maps })
  expect(out).toMatch(/readIndex `src\/main\/made-up\/indexRows\.ts:11`/)
})

test('T-U-24.3.22 with no set for the run\'s build, the entry shows as recorded and the missing build is named once', async () => {
  const j = journal({ version: '0.1.0-dev.8', commit: 'def5678', os: 'linux 6.8' })
  const maps = mapSet('0.1.0-dev.7-abc1234-darwin-arm64')
  const { code, out, err } = await show([j, '--maps', maps])
  expect(code).toBe(0)
  expect(out).toMatch(/readIndex `dist\/main\/index\.js:2:7` 30%/)
  expect(err.match(/no kept source maps for 0\.1\.0-dev\.8 \(def5678, linux\)/g)).toHaveLength(1)
})
