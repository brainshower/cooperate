// The tool alone (REQ-048 AC1–AC3, AC8, AC11, AC12; REQ-049 AC9): Node runs the script, a
// journal's tools/journal.mjs copy and its tools/journal launcher, with no CoOperate around,
// and nothing is ever written into the journal or the transcripts it reads.
// Test Plan: optimization-capture §4.7.1
import { afterAll, test } from 'vitest'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { FIX, tmpDir } from './harnessJournalTestHelpers.mjs'
import { HERE, NOW, TZ } from './harnessJournalTestCommands.mjs'
import * as tool from './harness-journal.mjs'

const SCRIPT = path.join(HERE, 'journal.mjs')
const home = tmpDir('standalone-home')
const work = tmpDir('standalone-work')
afterAll(() => { for (const d of [home, work]) fs.rmSync(d, { recursive: true, force: true }) })

// A scrubbed environment: no CATE_* or COOPERATE_* variable, a temporary HOME with no
// ~/.cooperate, Node first on PATH, nothing of the person's own.
const PATH = [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter)
const ENV = { HOME: home, USERPROFILE: home, PATH, TZ, JOURNAL_NOW: NOW, LANG: 'C' }

// Every path, size, modification time and hash under a folder.
function snapshot(dir) {
  const out = []
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name)
      const st = fs.lstatSync(p)
      if (st.isDirectory()) { out.push(`${path.relative(dir, p)}/ ${st.mtimeMs}`); walk(p) }
      else out.push(`${path.relative(dir, p)} ${st.size} ${st.mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`)
    }
  }
  walk(dir)
  return out.join('\n')
}

function exec(file, args, { cwd = work, node = true } = {}) {
  const r = node
    ? spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', env: ENV })
    : spawnSync(file, args, { cwd, encoding: 'utf8', env: ENV })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

test('T-I-24.2.02 the environment really is scrubbed', () => {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { encoding: 'utf8', env: ENV })
  const env = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(env).filter((k) => /^(CATE|COOPERATE|ELECTRON)_/.test(k)), [])
  assert.equal(env.HOME, home)
  assert.ok(!fs.existsSync(path.join(home, '.cooperate')))
})

test('T-I-24.2.02 the script, the tools/journal.mjs copy and the tools/journal launcher run every command and format, and change nothing they read', () => {
  const laptop = path.join(FIX, 'laptop')
  const watched = [laptop, path.join(FIX, 'server'), path.join(FIX, 'hosts')]
  const before = watched.map(snapshot)
  const event = JSON.parse(fs.readFileSync(path.join(laptop, 'index', 'fingerprints.jsonl'), 'utf8').split('\n')[0]).examples[0]
  assert.match(event, /^evt_/)
  const runs = [
    ['summary'], ['findings'], ['show'], ['show', '--format', 'jsonl'], ['show', '--format', 'html'], ['around', event, '5'],
  ]
  const callers = [
    { name: 'script', file: SCRIPT, folders: [laptop] },
    { name: 'copy', file: path.join(laptop, 'tools', 'journal.mjs'), folders: [] },
    { name: 'launcher', file: path.join(laptop, 'tools', 'journal'), folders: [], node: false },
  ]
  for (const c of callers) {
    for (const args of runs) {
      const r = exec(c.file, [...args, ...c.folders], { node: c.node !== false })
      assert.equal(r.code, 0, `${c.name} ${args.join(' ')}: ${r.stderr}`)
      assert.ok(r.stdout.length > 100, `${c.name} ${args.join(' ')} wrote its output`)
      watched.forEach((d, i) => assert.equal(snapshot(d), before[i], `${c.name} ${args.join(' ')} left ${path.basename(d)} as it was`))
    }
    const out = path.join(work, `by-day-${c.name}`)
    const r = exec(c.file, ['--by', 'day', '--out', out, ...c.folders], { node: c.node !== false })
    assert.equal(r.code, 0, r.stderr)
    assert.ok(fs.readdirSync(out).some((f) => /^2026-12-\d\d\.md$/.test(f)))
    watched.forEach((d, i) => assert.equal(snapshot(d), before[i], `${c.name} --by day left ${path.basename(d)} as it was`))
  }
})

test('T-I-24.2.02 --out or a mark inside the journal is refused with exit 2 and writes nothing; --out beside it works', () => {
  const d = tmpDir('standalone-copy')
  try {
    const journal = path.join(d, 'journal')
    fs.cpSync(path.join(FIX, 'laptop'), journal, { recursive: true })
    const before = snapshot(journal)
    for (const args of [['--out', path.join(journal, 'review')], ['--by', 'day', '--out', journal], ['findings', '--since-mark', path.join(journal, 'review.mark')]]) {
      const r = exec(SCRIPT, [...args, journal])
      assert.equal(r.code, 2, args.join(' '))
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /Refusing --(out|since-mark) .*inside the journal folder/)
      assert.equal(snapshot(journal), before)
    }
    const parent = exec(SCRIPT, [journal, '--out', d])
    assert.equal(parent.code, 0, parent.stderr)
    assert.ok(fs.existsSync(path.join(d, 'journal.md')))
    assert.equal(snapshot(journal), before)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.13 it exports every name of REQ-048 AC11, and importing it prints nothing and runs no command line', () => {
  for (const name of ['SCHEMA_VERSION', 'KNOWN_KINDS', 'UsageError', 'readJournals', 'mergeEvents', 'applyClockOffsets', 'COMMANDS', 'HELP', 'parseCommandLine', 'resolveRange', 'readLedger', 'applyLedger', 'selectEvents', 'summarize', 'renderSummary', 'detectFindings', 'PATTERNS', 'LIMITS', 'diagnosisGap', 'renderMarkdown', 'markdownPieces', 'renderJsonl', 'jsonlPieces', 'renderHtml', 'htmlPieces', 'main']) {
    assert.ok(tool[name] !== undefined, name)
  }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL('./harness-journal.mjs', import.meta.url).href)})`], { cwd: work, encoding: 'utf8', env: ENV })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, '')
  assert.equal(r.stderr, '')
})

test('T-U-24.2.13 --version and the other old options are refused as unknown, exit 2', () => {
  for (const old of ['--version', '--summary', '--findings', '--errors', '--fp', '--around']) {
    const r = exec(SCRIPT, [path.join(FIX, 'laptop'), old])
    assert.equal(r.code, 2, old)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, new RegExp(`Unknown option ${old}\\.`))
  }
  assert.match(exec(SCRIPT, ['help']).stdout, /\(schema version 1\)/)
})
