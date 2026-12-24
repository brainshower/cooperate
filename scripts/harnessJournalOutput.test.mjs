// The outputs (REQ-050, REQ-049 AC5–AC6): the Markdown, JSONL and summary renderings, the
// time zone, and the chunk files written with --by, --max-size and --out.
// Test Plan: optimization-capture §4.7.2, optimization-capture §4.7.3
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { miniJournal, tmpDir } from './harnessJournalTestHelpers.mjs'
import { run } from './harnessJournalTestCommands.mjs'

const BOTH = ['fixtures/server', 'fixtures/laptop']

// --- REQ-052 AC2: the provider text is data.message, the record data.error ----------------------

test('T-U-24.2.20 a model error in the writer\'s shape prints the provider text and the record\'s code and layer', () => {
  const dir = tmpDir('model-error')
  try {
    const journal = miniJournal(path.join(dir, 'made-up'), [
      { kind: 'agent.model.error', level: 'error', src: 'agent', msg: 'The model provider failed: throttled.', fp: 'agent.model.error:throttled', data: { provider: 'synthetic', model: 'synthetic/model-small', code: 'throttled', message: 'Synthetic provider failure TEXT', errorLevel: 'model_error', error: { code: 'throttled', layer: 'provider', diagnostic: { providerCode: 'SLOW_DOWN' } } } },
      { kind: 'agent.model.error', level: 'error', src: 'agent', msg: 'The model provider failed: overloaded.', fp: 'agent.model.error:overloaded', data: { provider: 'synthetic', model: 'synthetic/model-small', code: 'overloaded', message: 'Second made-up provider text', errorLevel: 'model_error' } },
      { kind: 'agent.model.error', level: 'error', src: 'agent', msg: 'The model provider failed: rate-limit.', fp: 'agent.model.error:rate-limit', data: { provider: 'synthetic', model: 'synthetic/model-small', code: 'rate-limit', error: 'rate-limit: an older line with the text in data.error', errorLevel: 'model_error' } },
    ])
    for (const args of [[journal], [journal, '--brief']]) {
      const r = run(args)
      assert.equal(r.code, 0, r.stderr)
      assert.doesNotMatch(r.stdout, /object Object/)
      const line = (code) => r.stdout.split('\n').find((l) => l.includes('**model error**') && l.includes(`\`${code}\``))
      assert.match(line('throttled'), /\*\*model error\*\* `throttled` · record `throttled` · layer provider: Synthetic provider failure TEXT/)
      assert.match(line('overloaded'), /\*\*model error\*\* `overloaded`: Second made-up provider text( <a id=|$)/)
      // An older line, as POC-4's fixture writes it, prints as before.
      assert.match(line('rate-limit'), /\*\*model error\*\* `rate-limit`: rate-limit: an older line with the text in data\.error( <a id=|$)/)
    }
    const html = run([journal, '--format', 'html']).stdout
    assert.match(html, /<strong>model error<\/strong> <code>throttled<\/code> · record <code>throttled<\/code> · layer provider: Synthetic provider failure TEXT/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// --- REQ-049 AC5, AC6: chunks and parts ---------------------------------------------------------

const files = (dir) => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

// A Markdown part: its body (the events, after the header and "Needs review", without the
// skipped-lines list at the end), the finding ids its list holds and those its events mark.
function partOf(text) {
  const list = text.indexOf('\n## Needs review\n') + 1
  const start = list + text.slice(list).search(/\n## (?!Needs review)|\n### /) + 1
  const end = text.indexOf('\n## Skipped lines\n')
  const body = text.slice(start, end >= 0 ? end : undefined)
  const ids = (re, from) => [...new Set([...from.matchAll(re)].map((m) => m[1]))].sort()
  return { body, listed: ids(/<a id="(f-[^"]+)"/g, text.slice(list, start)), marked: ids(/\]\(#(f-[^)]+)\)/g, body) }
}
const eventLines = (body) => (body.match(/^ *- \d\d:\d\d:\d\d /gm) ?? []).length
// Null when a body is within 10 KB (the re-written headings in force included), or is one
// larger event alone (REQ-049 AC6).
const oversize = (body) => Buffer.byteLength(body) <= 10 * 1024 || eventLines(body) <= 1 ? null : `${Buffer.byteLength(body)} bytes in ${eventLines(body)} events`

test('T-U-24.2.18 --max-size 10 splits at event boundaries; each part repeats the header and has its own "Needs review"', () => {
  const dir = tmpDir('parts')
  try {
    const out = path.join(dir, 'parts')
    const r = run([...BOTH, '--by', 'day', '--max-size', '10', '--out', out])
    assert.equal(r.code, 0, r.stderr)
    const names = files(out)
    assert.match(r.stdout, new RegExp(`^Wrote ${names.length} chunks \\(\\d+ KB\\) to ${out.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\n$`))
    assert.ok(names.length > 8 && names.every((n) => /^2026-12-\d\d\.\d+\.md$/.test(n)), names.join())
    let events = 0
    const bodies = []
    for (const n of names) {
      const text = fs.readFileSync(path.join(out, n), 'utf8')
      const part = Number(n.split('.')[1])
      assert.match(text, new RegExp(`^# Journal · part ${part} · ${n.slice(0, 10)} · `), n)
      assert.match(text, /\n## Needs review\n/, `${n} has its own list`)
      const { body, listed, marked } = partOf(text)
      bodies.push(body)
      events += eventLines(body)
      assert.deepEqual(oversize(body), null, n)
      // Its "Needs review" lists exactly the findings marked on its own events.
      assert.ok(listed.length > 0, n)
      assert.deepEqual(listed, marked, n)
    }
    assert.ok(events > 300)
    // The check catches a body over 10 KB that holds more than one event.
    assert.match(oversize(bodies[0] + bodies[1]), /bytes in \d+ events/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.18 --by alone splits at 200 KB; --by session puts run-level events in outside-sessions.md; without --by the file is journal.md', () => {
  const dir = tmpDir('chunk-names')
  try {
    const plain = path.join(dir, 'by-day'), sized = path.join(dir, 'by-day-200')
    assert.equal(run([...BOTH, '--by', 'day', '--out', plain]).code, 0)
    assert.equal(run([...BOTH, '--by', 'day', '--max-size', '200', '--out', sized]).code, 0)
    assert.deepEqual(files(plain), files(sized))
    for (const f of files(plain)) assert.equal(fs.readFileSync(path.join(plain, f), 'utf8'), fs.readFileSync(path.join(sized, f), 'utf8'), f)
    const small = path.join(dir, 'by-day-30')
    assert.equal(run([...BOTH, '--by', 'day', '--max-size', '30', '--out', small]).code, 0)
    assert.ok(files(small).length > files(plain).length, 'a smaller limit makes more parts')
    const sessions = path.join(dir, 'by-session')
    assert.equal(run([...BOTH, '--by', 'session', '--out', sessions]).code, 0)
    assert.ok(files(sessions).includes('outside-sessions.md'))
    assert.match(fs.readFileSync(path.join(sessions, 'outside-sessions.md'), 'utf8'), /run start · release/)
    assert.ok(files(sessions).filter((f) => /^ses_.*\.md$/.test(f)).length >= 8)
    const single = path.join(dir, 'single')
    const r = run([...BOTH, '--level', 'error', '--out', single])
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(files(single), ['journal.md'])
    assert.match(r.stdout, /^Wrote 1 chunk \(\d+ KB\) to /)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.18 a missing --out folder is created, files of the same name are replaced, other files are untouched', () => {
  const dir = tmpDir('out-folder')
  try {
    const out = path.join(dir, 'new', 'nested')
    assert.equal(run([...BOTH, '--by', 'day', '--out', out]).code, 0)
    const keep = path.join(out, 'my-notes.txt')
    fs.writeFileSync(keep, 'made-up notes')
    const day = path.join(out, files(out).find((f) => f.endsWith('.md')))
    fs.writeFileSync(day, 'stale')
    const t = fs.statSync(keep).mtimeMs
    assert.equal(run([...BOTH, '--by', 'day', '--out', out]).code, 0)
    assert.match(fs.readFileSync(day, 'utf8'), /^# Journal · /)
    assert.equal(fs.readFileSync(keep, 'utf8'), 'made-up notes')
    assert.equal(fs.statSync(keep).mtimeMs, t)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// --- REQ-050 AC12: the time zone ----------------------------------------------------------------

test('T-U-24.2.29 the header names the zone: local (UTC−6) in Chicago, UTC, or a fixed offset; JSONL ts is unchanged', () => {
  const head = (args) => run([...BOTH, '--kind', 'run.*', ...args]).stdout.split('\n').slice(0, 5).join('\n')
  assert.match(head([]), /times are local \(UTC−6\)/)
  assert.match(head(['--tz', 'utc']), /times are UTC/)
  assert.match(head(['--tz', '+05:30']), /times are at \(UTC\+5:30\)/)
  assert.match(head([]), /^# Journal · Wed 9 Dec 2026, 05:59 – /)
  assert.match(head(['--tz', 'utc']), /^# Journal · Wed 9 Dec 2026, 11:59 – /)
  assert.match(head(['--tz', '+05:30']), /^# Journal · Wed 9 Dec 2026, 17:29 – /)
  const ts = (args) => run([...BOTH, '--kind', 'run.*', '--format', 'jsonl', ...args]).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind).map((x) => x.ts)
  assert.deepEqual(ts(['--tz', '+05:30']), ts([]))
  const bad = run([...BOTH, '--tz', '5h'])
  assert.equal(bad.code, 2)
  assert.match(bad.stderr, /--tz takes local, utc or ±HH:MM, not "5h"/)
})

// --- REQ-050 AC8, AC9: JSONL ----------------------------------------------------------------------

test('T-U-24.2.21 JSONL: findings first, merge.n counts 1, 2, 3 …, the server lines carry their clock shift, match only with a match filter', () => {
  const lines = (args) => run([...BOTH, '--format', 'jsonl', ...args]).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const all = lines([])
  const firstEvent = all.findIndex((x) => x.kind)
  assert.ok(firstEvent > 10 && all.slice(0, firstEvent).every((x) => x.finding && !x.kind))
  const ev = all.slice(firstEvent)
  assert.ok(ev.every((x) => x.kind))
  assert.deepEqual(ev.map((x) => x.merge.n), ev.map((_, i) => i + 1))
  // The server's lines carry the median join offset (the header's "moved back 4.2 s"); the computer's none.
  assert.ok(ev.filter((x) => x.merge.computer === 'Studio Mac').every((x) => x.merge.clockShiftMs === -4201))
  assert.ok(ev.filter((x) => x.merge.computer === 'Travel Laptop').every((x) => !('clockShiftMs' in x.merge)))
  assert.ok(ev.every((x) => x.merge.match === false))
  const flagged = run(['around', '5', ...BOTH, '--flags', '--format', 'jsonl']).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.kind)
  assert.deepEqual(flagged.filter((x) => x.merge.match).map((x) => x.kind), ['user.flag', 'user.flag', 'user.flag', 'user.flag'])
  const r = run([...BOTH, '--format', 'jsonl'])
  assert.match(r.stderr, /note: 1 skipped line, 3 unknown events|note: Travel Laptop: skipped 1 line/)
})
