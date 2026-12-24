// `summary` agrees with the index files it never reads (REQ-049 AC7, REQ-048 AC9).
// Test Plan: optimization-capture §4.7.1, optimization-capture §4.7.2
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FIX, tmpDir } from './harnessJournalTestHelpers.mjs'
import { run } from './harnessJournalTestCommands.mjs'

const readIndex = (j, f) => fs.readFileSync(path.join(FIX, j, 'index', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const summary = (args) => { const r = run(['summary', ...args, '--format', 'jsonl']); assert.equal(r.code, 0, r.stderr); return JSON.parse(r.stdout) }
const RUN_FIELDS = ['events', 'byLevel', 'toolCalls', 'toolErrors', 'bashCalls', 'bashFailed', 'crashesWithPanel', 'crashesWithoutPanel', 'runCrashed', 'flags', 'lastFlagTs']

for (const j of ['laptop', 'server']) {
  test(`T-U-24.2.19 ${j}: per-run figures equal index/runs.jsonl`, () => {
    const s = summary([`fixtures/${j}`])
    const idx = readIndex(j, 'runs.jsonl')
    assert.equal(s.runs.length, idx.length)
    for (const r of idx) {
      const got = s.runs.find((x) => x.id === r.id)
      assert.ok(got, r.id)
      for (const f of RUN_FIELDS) assert.deepEqual(got[f], r[f], `${r.id} ${f}`)
    }
    const skippedIdx = idx.reduce((n, r) => n + r.skipped, 0)
    assert.equal(s.skipped.length, skippedIdx)
  })
  test(`T-U-24.2.19 ${j}: fingerprints equal index/fingerprints.jsonl`, () => {
    const s = summary([`fixtures/${j}`])
    const idx = readIndex(j, 'fingerprints.jsonl')
    assert.deepEqual(s.fingerprints.map((f) => [f.fp, f.count, f.occurrences]).sort(), idx.map((f) => [f.fp, f.count, f.occurrences]).sort())
  })
  test(`T-U-24.2.19 ${j}: sessions equal index/sessions.jsonl`, () => {
    const s = summary([`fixtures/${j}`])
    const idx = readIndex(j, 'sessions.jsonl')
    assert.equal(s.sessions, idx.length)
    assert.equal(s.workers, idx.filter((x) => x.role === 'worker').length)
  })
}

test('T-U-24.2.19 both journals: totals are the sums of the two indexes', () => {
  const s = summary(['fixtures/server', 'fixtures/laptop'])
  const idx = [...readIndex('laptop', 'runs.jsonl'), ...readIndex('server', 'runs.jsonl')]
  assert.equal(s.events, idx.reduce((n, r) => n + r.events, 0))
  for (const l of ['debug', 'info', 'warn', 'error']) assert.equal(s.byLevel[l], idx.reduce((n, r) => n + r.byLevel[l], 0), l)
  assert.equal(s.flags, idx.reduce((n, r) => n + r.flags, 0))
})

test('T-U-24.2.11 T-U-24.2.19 with index/ removed, the summary is unchanged', () => {
  const d = tmpDir('noindex')
  try {
    fs.cpSync(path.join(FIX, 'laptop'), path.join(d, 'laptop'), { recursive: true })
    fs.rmSync(path.join(d, 'laptop', 'index'), { recursive: true })
    const a = run(['summary', 'fixtures/laptop']).stdout
    const b = run(['summary', path.join(d, 'laptop')]).stdout
    assert.equal(b.replace(path.join(d, 'laptop'), 'fixtures/laptop'), a)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// The index counts a run on the day folder it started in (REQ-010 AC7); the summary's day
// table counts an event on its own date (REQ-049 AC5). They differ for a run that passes
// midnight. This test pins the difference so it is decided, not discovered.
test('T-U-24.2.19 per-day: index day folders and the summary differ by the run that passed midnight', () => {
  const s = summary(['fixtures/laptop'])
  const byFolder = {}
  for (const r of readIndex('laptop', 'runs.jsonl')) byFolder[r.day] = (byFolder[r.day] ?? 0) + r.events
  const byDate = Object.fromEntries(s.days.map((d) => [d.day, d.events]))
  assert.equal(byFolder['2026-12-09'] + byFolder['2026-12-10'], byDate['2026-12-09'] + byDate['2026-12-10'])
  assert.ok(byFolder['2026-12-09'] > byDate['2026-12-09'], 'events after midnight move to the next date')
})

// T-U-24.2.19: the same comparison against the index the writer itself builds (journalIndex.ts,
// REQ-010 AC1) over the generator's run files, so the tool is checked against the writer's code.
for (const j of ['laptop', 'server']) {
  test(`T-U-24.2.19 ${j}: summary equals the index the writer's own rebuild writes`, async () => {
    const { rebuildJournalIndex } = await import('../src/main/journal/journalIndex.ts')
    const d = tmpDir(`writer-index-${j}`)
    try {
      const copy = path.join(d, j)
      fs.cpSync(path.join(FIX, j), copy, { recursive: true })
      fs.rmSync(path.join(copy, 'index'), { recursive: true })
      fs.mkdirSync(path.join(copy, 'index')) // the writer keeps the folder; only its files are rebuilt
      await rebuildJournalIndex(copy, Date.parse('2026-12-12T18:00:00Z'))
      const index = (f) => fs.readFileSync(path.join(copy, 'index', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      const runsBefore = fs.readFileSync(path.join(copy, 'index', 'runs.jsonl'))
      const r = run(['summary', copy, '--format', 'jsonl'])
      assert.equal(r.code, 0, r.stderr)
      const s = JSON.parse(r.stdout)
      const runs = index('runs.jsonl')
      assert.equal(s.runs.length, runs.length)
      for (const row of runs) {
        const got = s.runs.find((x) => x.id === row.id)
        assert.ok(got, row.id)
        for (const f of RUN_FIELDS) assert.deepEqual(got[f], row[f], `${row.id} ${f}`)
      }
      assert.equal(s.events, runs.reduce((n, x) => n + x.events, 0))
      for (const l of ['debug', 'info', 'warn', 'error']) assert.equal(s.byLevel[l], runs.reduce((n, x) => n + x.byLevel[l], 0), l)
      assert.equal(s.skipped.length, runs.reduce((n, x) => n + x.skipped, 0))
      assert.deepEqual(s.fingerprints.map((f) => [f.fp, f.count, f.occurrences]).sort(), index('fingerprints.jsonl').map((f) => [f.fp, f.count, f.occurrences]).sort())
      const sessions = index('sessions.jsonl')
      assert.equal(s.sessions, sessions.length)
      assert.equal(s.workers, sessions.filter((x) => x.role === 'worker').length)
      // Nothing is written: the index the writer made is as it was.
      assert.ok(fs.readFileSync(path.join(copy, 'index', 'runs.jsonl')).equals(runsBefore))
    } finally { fs.rmSync(d, { recursive: true, force: true }) }
  })
}

test('T-U-24.2.19 with --workspace, the figures are those of the filtered stream', () => {
  const ws = summary(['fixtures/laptop', '--workspace', 'Orchard Notes'])
  const all = summary(['fixtures/laptop'])
  const r = run(['fixtures/laptop', '--workspace', 'Orchard Notes', '--format', 'jsonl'])
  const events = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind)
  assert.equal(ws.events, events.length)
  assert.ok(ws.events > 0 && ws.events < all.events)
  assert.equal(ws.byLevel.error, events.filter((e) => e.level === 'error').length)
})

test('T-U-24.2.19 a shell call counts as failed as the writer counts it: failure, timeout, execution-error, never aborted', async () => {
  const { miniJournal } = await import('./harnessJournalTestHelpers.mjs')
  const d = tmpDir('shell-outcomes')
  try {
    const call = (outcome, i) => ({ kind: 'agent.tool.call', level: outcome === 'success' ? 'info' : 'warn', src: 'agent', ws: 'ws_madeup', session: 's-madeup', data: { tool: 'bash', toolCallId: `call_${i}`, ms: 10, shell: { outcome, exitCode: outcome === 'failure' ? 1 : outcome === 'success' ? 0 : null } } })
    miniJournal(d, ['success', 'failure', 'timeout', 'execution-error', 'aborted', 'aborted'].map(call))
    const s = summary([d])
    assert.equal(s.runs[0].bashCalls, 6)
    assert.equal(s.runs[0].bashFailed, 3)
    const text = run(['summary', d])
    assert.match(text.stdout, /shell 6 \(3 not successful\)/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})
