// The generator is deterministic: regenerating writes the same bytes as fixtures/.
// Test Plan: optimization-capture §4.9.4
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FIX, tmpDir } from './harnessJournalTestHelpers.mjs'
import { LAPTOP_HOME, SERVER_HOME, writeFixtures } from './harness-journal-fixture.mjs'

function files(dir) {
  const out = {}
  const walk = (d) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p) } }
  walk(dir)
  return out
}

test('T-U-24.2.09 regenerating the fixtures gives byte-identical files', () => {
  const d = tmpDir('regen')
  try {
    writeFixtures(d)
    const a = files(FIX), b = files(d)
    assert.deepEqual(Object.keys(b), Object.keys(a))
    for (const k of Object.keys(a)) assert.ok(a[k].equals(b[k]), k)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.09 the journal layout of Requirements §7.1 is present', () => {
  for (const j of ['laptop', 'server']) for (const p of ['README.md', 'schema/events.schema.json', 'schema/kinds.md', 'runs', 'archive', 'index/runs.jsonl', 'index/sessions.jsonl', 'index/fingerprints.jsonl', 'index/live', 'flags', 'tools/journal.mjs', 'tools/journal', 'tools/journal.cmd']) {
    assert.ok(fs.existsSync(path.join(FIX, j, p)), `${j}/${p}`)
  }
  assert.ok(fs.existsSync(path.join(FIX, 'laptop/archive/2026-12-09')))
  assert.equal(fs.readFileSync(path.join(FIX, 'laptop/tools/journal.mjs'), 'utf8'), fs.readFileSync(new URL('./harness-journal.mjs', import.meta.url), 'utf8'))
  assert.ok(fs.existsSync(path.join(FIX, 'review/ledger.jsonl')))
})

const allFiles = (dir) => Object.keys(files(dir)).map((rel) => path.join(dir, rel))
const pi = (file) => { const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); try { return lines.map((l) => JSON.parse(l)) } catch { return null } }

test('T-U-24.2.09 the transcripts are in Pi\'s format; one is read from archive/ and one is gone with its copy failed', () => {
  const transcripts = allFiles(FIX).filter((f) => !f.includes(`${path.sep}runs${path.sep}`) && !f.includes(`${path.sep}index${path.sep}`) && f.endsWith('.jsonl') && !f.endsWith('.events.jsonl')).map((f) => [f, pi(f)]).filter(([, l]) => l?.[0]?.type === 'session')
  assert.ok(transcripts.length >= 7, `${transcripts.length} transcripts`)
  for (const [f, lines] of transcripts) {
    assert.ok(lines[0].id && lines[0].cwd && lines[0].timestamp, `${f}: Pi session header`)
    for (const e of lines.slice(1)) {
      assert.ok(e.id && e.type && e.timestamp, `${f}: entry has id, type and timestamp`)
      if (e.type === 'message') assert.ok(['user', 'assistant', 'toolResult', 'bashExecution', 'custom'].includes(e.message.role), `${f}: role ${e.message.role}`)
    }
  }
  assert.ok(transcripts.some(([f]) => f.includes(`${path.sep}archive${path.sep}`)), 'one transcript is read from archive/')
  const failed = allFiles(path.join(FIX, 'laptop/runs')).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)).map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter((e) => e?.kind === 'agent.transcript.archived' && e.data.copied === false)
  assert.equal(failed.length, 1)
  assert.equal(fs.existsSync(failed[0].data.original.replace('/Users/robin-poc4', path.join(FIX, 'hosts/travel-laptop'))), false, 'its transcript is gone')
})

test('T-U-24.2.09 side files, a flag file and a review ledger are written', () => {
  const details = allFiles(path.join(FIX, 'laptop/details'))
  assert.ok(details.length >= 1)
  for (const f of details) assert.doesNotThrow(() => JSON.parse(fs.readFileSync(f, 'utf8')), f)
  assert.ok(fs.readdirSync(path.join(FIX, 'laptop/flags')).length >= 1)
  const ledger = fs.readFileSync(path.join(FIX, 'review/ledger.jsonl'), 'utf8').split('\n').filter(Boolean)
  assert.ok(ledger.length >= 3)
})

test('T-U-24.2.09 every pattern the tool finds is in the fixtures', async () => {
  const { run } = await import('./harnessJournalTestCommands.mjs')
  const { PATTERNS } = await import('./harness-journal.mjs')
  const r = run(['findings', 'fixtures/server', 'fixtures/laptop', '--format', 'jsonl'])
  assert.equal(r.code, 0, r.stderr)
  const found = new Set(r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).finding.key).filter((k) => k.startsWith('pattern:')).map((k) => k.split(':')[1]))
  for (const p of Object.keys(PATTERNS)) assert.ok(found.has(p), `pattern ${p}`)
})

test('T-U-24.2.09 names, paths and text are made up: no real home, user or computer name of this machine', () => {
  // The SSH build box's made-up home, written literally in the generator.
  const REMOTE_HOME = '/home/robin'
  // Machine-independent: every home-shaped path in the data is under one of the made-up homes,
  // and the computers are the made-up ones. (A word match on this machine's user name would
  // depend on the machine: a user called "node" would match the fixture's own "node" key.)
  const hits = []
  const computers = new Set()
  // The data only: tools/ holds the reader's own code, which is checked as code elsewhere.
  for (const f of allFiles(FIX).filter((x) => !x.includes(`${path.sep}tools${path.sep}`))) {
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(/(?:\/Users|\/home)\/[^/"\s\\)]+/g)) if (![LAPTOP_HOME, SERVER_HOME, REMOTE_HOME].includes(m[0])) hits.push(`${path.relative(FIX, f)}: ${m[0]}`)
    for (const m of text.matchAll(/"computer":"([^"]+)"/g)) computers.add(m[1])
  }
  assert.deepEqual(hits, [])
  assert.ok(computers.size >= 2)
  for (const c of computers) assert.ok(['Future Laptop', 'Studio Mac', 'Travel Laptop'].includes(c), `made-up computer: ${c}`)
  // And none is this machine's own home or computer name.
  for (const own of [os.homedir(), os.hostname().replace(/\.local$/, '')]) assert.ok(![LAPTOP_HOME, SERVER_HOME, REMOTE_HOME].includes(own) && !computers.has(own), own)
  // The homes the journals recorded are the made-up ones.
  assert.match(fs.readFileSync(path.join(FIX, 'laptop/index/sessions.jsonl'), 'utf8'), /\/Users\/robin-poc4\//)
})
