// The command line (Research §6.8 item 10): commands, time ranges, --since-mark, --ledger,
// exit codes and messages (REQ-048 AC1, AC3, AC8; REQ-049 AC2, AC9).
// Test Plans: optimization-capture §4.7, journal-improvements §3.1
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FIX, miniJournal, tmpDir, treeHash } from './harnessJournalTestHelpers.mjs'
import { HERE, ROOTS, run } from './harnessJournalTestCommands.mjs'
import { parseCommandLine, compareVersions } from './harness-journal.mjs'

const BOTH = ['fixtures/server', 'fixtures/laptop']
const LEDGER = 'fixtures/review/ledger.jsonl'
const jsonl = (r) => r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
const events = (r) => jsonl(r).filter((x) => x.kind)
const findings = (r) => jsonl(r).map((x) => x.finding).filter(Boolean)

// --- commands -----------------------------------------------------------------------------

test('T-U-24.2.15 show is the default command: a folder first means show', () => {
  const a = run([...BOTH, '--format', 'jsonl']), b = run(['show', ...BOTH, '--format', 'jsonl'])
  assert.equal(a.code, 0)
  assert.equal(a.stdout, b.stdout)
  assert.ok(events(a).length > 300)
})

test('T-U-24.2.19 summary counts first, with the ranked findings; findings lists only them', () => {
  const s = run(['summary', ...BOTH])
  assert.equal(s.code, 0)
  assert.match(s.stdout, /^Journals {4}2/m)
  assert.match(s.stdout, /Needs review {4}\d+ findings, ranked/)
  const f = run(['findings', ...BOTH])
  assert.equal(f.code, 0)
  assert.match(f.stdout, /^# Journal · findings · /)
  assert.match(f.stdout, /## How findings are found/)
  assert.doesNotMatch(f.stdout, /^#### Turn/m) // no event stream
})

test('T-U-24.2.17 around <event> N: the event and N events either side; Nm: N minutes either side', () => {
  const all = events(run([...BOTH, '--format', 'jsonl']))
  const mid = all[150]
  const n = events(run(['around', mid.id, '4', ...BOTH, '--format', 'jsonl']))
  assert.deepEqual(n.map((e) => e.id), all.slice(146, 155).map((e) => e.id))
  assert.equal(n.filter((e) => e.merge.match).length, 1)
  const m = events(run(['around', mid.id, '2m', ...BOTH, '--format', 'jsonl']))
  const t = Date.parse(mid.ts) - (mid.merge.clockShiftMs ?? 0)
  for (const e of m) assert.ok(Math.abs(Date.parse(e.ts) - (e.merge.clockShiftMs ?? 0) - t) <= 120000, e.id)
  assert.ok(m.length > 1)
  const d = events(run(['around', mid.id, ...BOTH, '--format', 'jsonl'])) // default 20
  assert.equal(d.length, 41)
})

test('T-U-24.2.17 around without an event centres on the filter\'s matches (every flag with 5 events either side)', () => {
  const ev = events(run(['around', '200', ...BOTH, '--flags', '--format', 'jsonl']))
  assert.equal(new Set(ev.map((e) => e.id)).size, ev.length) // windows join where they overlap
  assert.equal(ev.filter((e) => e.merge.match).length, 4)
})

// A made-up journal: an event every 30 s from 15:00:30 to 15:20:00, alternating between two
// workspaces, with flags (in workspace A) at the given minutes.
function windowJournal(dir, flagMinutes) {
  const at = (s) => new Date(Date.parse('2026-12-09T15:00:00.000Z') + s * 1000).toISOString()
  const list = []
  for (let s = 30; s <= 1200; s += 30) {
    const ws = (s / 30) % 2 ? 'ws-made-up-a' : 'ws-made-up-b'
    const flag = flagMinutes.includes(s / 60) && ws === 'ws-made-up-a'
    list.push(flag ? { kind: 'user.flag', ts: at(s), ws, src: 'user', data: { note: `made-up flag at ${s / 60} min` } } : { kind: 'log.info', ts: at(s), ws, data: { message: `tick ${s}` } })
  }
  return miniJournal(dir, list)
}

test('T-U-24.2.17 the window comes from the scoped stream; two flags 5 minutes apart give one joined window, no event twice, each centre marked', () => {
  const dir = tmpDir('windows')
  try {
    // 5.5 and 10.5 min: both in workspace A (odd half-minutes).
    const journal = windowJournal(path.join(dir, 'made-up'), [5.5, 10.5])
    const all = events(run([journal, '--format', 'jsonl']))
    const ev = events(run(['around', '3m', journal, '--flags', '--workspace', 'ws-made-up-a', '--format', 'jsonl']))
    assert.ok(ev.length > 0)
    assert.ok(ev.every((e) => e.ws === 'ws-made-up-a'), 'events of the other workspace stay out')
    assert.equal(new Set(ev.map((e) => e.id)).size, ev.length, 'no event twice')
    assert.deepEqual(ev.filter((e) => e.merge.match).map((e) => e.kind), ['user.flag', 'user.flag'])
    // One joined window: every workspace-A event from 2.5 to 13.5 minutes, in order.
    const min = (e) => (Date.parse(e.ts) - Date.parse('2026-12-09T15:00:00.000Z')) / 60000
    const want = all.filter((e) => e.ws === 'ws-made-up-a' && min(e) >= 2.5 && min(e) <= 13.5).map((e) => e.id)
    assert.deepEqual(ev.map((e) => e.id), want)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.17 a window at the start or end of the journal is cut there', () => {
  const dir = tmpDir('windows-edges')
  try {
    // The first event after run.start (0.5 min) and the last (20 min) are flags.
    const journal = windowJournal(path.join(dir, 'made-up'), [0.5, 19.5])
    const all = events(run([journal, '--format', 'jsonl']))
    const ev = events(run(['around', '5', journal, '--flags', '--format', 'jsonl']))
    const ids = all.map((e) => e.id)
    const firstFlag = ids.indexOf(all.find((e) => e.kind === 'user.flag').id)
    const lastFlag = ids.lastIndexOf(all.findLast((e) => e.kind === 'user.flag').id)
    assert.equal(firstFlag, 1, 'only run.start is before the first flag')
    assert.equal(lastFlag, all.length - 2, 'one event after the last flag')
    assert.deepEqual(ev.map((e) => e.id), [...ids.slice(0, firstFlag + 6), ...ids.slice(lastFlag - 5)])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.16 help, -h and --help print the same text, naming -h, --help and every exit code', () => {
  const h = run(['help'])
  assert.equal(h.code, 0)
  assert.equal(h.stderr, '')
  assert.equal(run(['-h']).stdout, h.stdout)
  assert.equal(run(['summary', '--help']).stdout, h.stdout)
  assert.match(h.stdout, /^ {2}help, -h, --help /m)
  assert.match(h.stdout, /Exit codes: 0 done \(including "nothing matched", which it says\); 1 an unexpected failure;\n2 wrong usage/)
})

test('T-U-24.2.30 help states the two --since-mark limits', () => {
  const h = run(['help']).stdout.replace(/\s+/g, ' ')
  assert.match(h, /events a journal syncs late, older than the mark, are missed/)
  assert.match(h, /a pattern whose events straddle the mark is found in neither run/)
})

test('T-U-24.2.26 help states each pattern\'s threshold in words, as LIMITS holds them', async () => {
  const { LIMITS, PATTERNS } = await import('./harness-journal.mjs')
  const h = run(['help']).stdout.replace(/\s+/g, ' ')
  for (const name of Object.keys(PATTERNS)) if (name !== 'not-enough-to-diagnose') assert.ok(h.includes(name + ' ('), name)
  assert.ok(h.includes(`${LIMITS.repeatCalls} or more times in a session within ${LIMITS.repeatWindowMs / 60000} minutes`))
  assert.ok(h.includes(`within ${LIMITS.correctionMs / 1000} s after it`))
  assert.ok(h.includes(`within ${LIMITS.panelReopenMs / 1000} s of one closing`))
  assert.ok(h.includes(`within ${LIMITS.rereadCalls} tool calls after a compaction`))
  assert.ok(h.includes(`a successful call of ${LIMITS.slowToolMs / 1000} s or more`))
  assert.ok(h.includes(`a turn of ${LIMITS.longTurnMs / 60000} minutes or more`))
})

test('T-U-24.2.16 help prints the command line; --help is the same', () => {
  const h = run(['help'])
  assert.equal(h.code, 0)
  assert.equal(run(['--help']).stdout, h.stdout)
  for (const w of ['summary', 'findings', 'show', 'around <event> [N|Nm]', '--last', '--today', '--yesterday', '--since', '--since-mark', '--from', '--to', '--run', '--computer', '--workspace', '--session', '--turn', '--worker', '--panel', '--kind', '--lane', '--layer', '--level', '--flags', '--finding', '--ledger', '--format', '--brief', '--by', '--max-size', '--out', '--tz', 'Exit codes']) assert.ok(h.stdout.includes(w), w)
})

test('T-U-24.2.16 parseCommandLine is exported for `cooperate dev journal`: words in, options out, no files read', () => {
  const o = parseCommandLine(['findings', '--last', '24h', '--layer', 'auth', '--layer', 'connection', '--ledger', 'l.jsonl'])
  assert.equal(o.command, 'findings')
  assert.equal(o.lastMs, 86400000)
  assert.deepEqual(o.multi['--layer'], ['auth', 'connection'])
  assert.deepEqual(o.journals, [])
  const a = parseCommandLine(['around', 'evt_01ABC', '10m', 'some/journal'])
  assert.deepEqual([a.aroundId, a.window, a.journals], ['evt_01ABC', { ms: 600000 }, ['some/journal']])
})

// --- time ranges (now pinned by JOURNAL_NOW) ---------------------------------------------------

const span = (r) => { const ev = events(r); return ev.map((e) => Date.parse(e.ts) - (e.merge.clockShiftMs ?? 0)) }

test('T-U-24.2.30 --last 90m: from 90 minutes before now up to now', () => {
  const now = Date.parse('2026-12-09T16:00:00Z') // 10:00 in Chicago
  const t = span(run([...BOTH, '--last', '90m', '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-09 10:00' } }))
  assert.ok(t.length > 0)
  assert.ok(t.every((x) => x >= now - 90 * 60000 && x <= now))
  const two = span(run([...BOTH, '--last', '2d', '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-09 10:00' } }))
  assert.equal(two.length, t.length + span(run([...BOTH, '--to', '2026-12-09 08:30', '--format', 'jsonl'])).length)
})

test('T-U-24.2.30 --today and --yesterday: calendar days in the chosen zone', () => {
  const env = { JOURNAL_NOW: '2026-12-10 09:00' }
  const today = span(run([...BOTH, '--today', '--format', 'jsonl'], { env }))
  const yesterday = span(run([...BOTH, '--yesterday', '--format', 'jsonl'], { env }))
  const day = (ms) => new Date(ms - 6 * 3600000).toISOString().slice(0, 10)
  assert.ok(today.length && today.every((x) => day(x) === '2026-12-10'))
  assert.ok(yesterday.length && yesterday.every((x) => day(x) === '2026-12-09'))
  assert.equal(today.length + yesterday.length, events(run([...BOTH, '--format', 'jsonl'])).length)
  // The same instant is another day in UTC+13.
  const tz = span(run([...BOTH, '--today', '--tz', '+13:00', '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-10T15:00Z' } }))
  assert.ok(tz.every((x) => new Date(x + 13 * 3600000).toISOString().slice(0, 10) === '2026-12-11'))
})

test('T-U-24.2.30 --since <time> and --since <event>: from there up to now', () => {
  const all = events(run([...BOTH, '--format', 'jsonl']))
  const e = all[200]
  const fromEvent = events(run([...BOTH, '--since', e.id, '--format', 'jsonl']))
  assert.equal(fromEvent[0].id, e.id)
  assert.equal(fromEvent.length, all.length - 200)
  const fromTime = events(run([...BOTH, '--since', '2026-12-10 11:20', '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-10 11:21' } }))
  assert.ok(fromTime.length > 0 && fromTime.length < 40)
  const bad = run([...BOTH, '--since', 'evt_01NOSUCHEVENT0000000000000'])
  assert.equal(bad.code, 2)
  assert.match(bad.stderr, /No event evt_01NOSUCHEVENT/)
})

test('T-U-24.2.30 --since-mark: the first run reads everything to now and records the end; the second shows only newer findings', () => {
  const d = tmpDir('mark')
  try {
    const mark = path.join(d, 'review.mark')
    const first = run(['findings', ...BOTH, '--since-mark', mark, '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-09 23:00' } })
    assert.equal(first.code, 0, first.stderr)
    assert.match(first.stderr, /marked .* in /)
    const m1 = JSON.parse(fs.readFileSync(mark, 'utf8'))
    assert.ok(Date.parse(m1.end) <= Date.parse('2026-12-10T05:00:00Z'))
    assert.match(m1.event, /^evt_/)
    const f1 = findings(first)
    assert.ok(f1.length > 10 && f1.every((f) => Date.parse(f.first) <= Date.parse(m1.end)))
    const second = run(['findings', ...BOTH, '--since-mark', mark, '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-12 12:00' } })
    const f2 = findings(second)
    assert.ok(f2.length > 10)
    assert.ok(f2.every((f) => Date.parse(f.first) > Date.parse(m1.end)), 'only findings after the mark')
    const m2 = JSON.parse(fs.readFileSync(mark, 'utf8'))
    assert.ok(Date.parse(m2.end) > Date.parse(m1.end))
    // Nothing newer: the mark stays.
    const third = run(['findings', ...BOTH, '--since-mark', mark], { env: { JOURNAL_NOW: '2026-12-12 12:00' } })
    assert.match(third.stdout, /Nothing needs review in this range\./)
    assert.match(third.stderr, /no newer events; .* is unchanged/)
    assert.deepEqual(JSON.parse(fs.readFileSync(mark, 'utf8')), m2)
    // A failed run leaves the mark alone.
    const failed = run(['findings', ...BOTH, '--since-mark', mark, '--ledger', path.join(d, 'none.jsonl')], { env: { JOURNAL_NOW: '2026-12-12 12:00' } })
    assert.equal(failed.code, 2)
    assert.deepEqual(JSON.parse(fs.readFileSync(mark, 'utf8')), m2)
    // A file that isn't a mark.
    fs.writeFileSync(path.join(d, 'bad.mark'), 'not json')
    assert.equal(run(['findings', ...BOTH, '--since-mark', path.join(d, 'bad.mark')]).code, 2)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.30 T-I-24.2.02 --since-mark inside a journal is refused and nothing is written', () => {
  const before = treeHash(FIX)
  const r = run(['findings', ...BOTH, '--since-mark', 'fixtures/laptop/review.mark'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /Refusing --since-mark .*inside the journal folder fixtures\/laptop/)
  assert.equal(treeHash(FIX), before)
})

// --- review ledger --------------------------------------------------------------------------

test('T-U-24.2.27 --ledger: each finding new, still open, fixed or back after a fix; entries not seen are listed', () => {
  const r = run(['findings', ...BOTH, '--ledger', LEDGER, '--format', 'jsonl'])
  assert.equal(r.code, 0, r.stderr)
  const by = new Map(findings(r).map((f) => [f.fp ?? f.key, f.review]))
  assert.equal(by.get('log.warn:watch-stale-runtime').state, 'open')
  assert.equal(by.get('cli.error:cate.worker.start:name-taken').state, 'open') // fix-proposed
  assert.equal(by.get('agent.model.error:rate-limit').state, 'open') // wont-fix
  assert.equal(by.get('pattern:slow-tool:bash').state, 'back') // regressed
  assert.deepEqual(by.get('agent.tool.error:edit:no-match'), { state: 'fixed', status: 'fixed@0.25.0', fixedIn: '0.25.0' })
  assert.deepEqual(by.get('agent.tool.error:bash:timeout'), { state: 'back', status: 'fixed@0.23.0', fixedIn: '0.23.0', seenIn: ['0.24.0'] }) // the later line wins
  assert.equal(by.get('agent.tool.error:bash:exit-1').state, 'new')
  const md = run(['findings', ...BOTH, '--ledger', LEDGER]).stdout
  assert.match(md, /Review state: 55 new · 3 still open · 1 fixed · 2 back after a fix · 1 in the ledger not seen in this range \(agent\.tool\.error:spawn\\_agent:fetch-failed\)/)
  assert.match(md, /review: \*\*back after a fix \(fixed in 0\.23\.0, seen again in 0\.24\.0\)\*\*/)
  // Without --ledger there is no review state.
  assert.ok(findings(run(['findings', ...BOTH, '--format', 'jsonl'])).every((f) => !('review' in f)))
})

test('T-U-24.2.27 a ledger line without fingerprint or status is a usage error', () => {
  const d = tmpDir('ledger')
  try {
    fs.writeFileSync(path.join(d, 'l.jsonl'), '{"fingerprint":"x"}\n')
    const r = run(['findings', ...BOTH, '--ledger', path.join(d, 'l.jsonl')])
    assert.equal(r.code, 2)
    assert.match(r.stderr, /needs "fingerprint" and "status"/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

// --- noted findings (REQ-068) ----------------------------------------------------------------

// Made-up warnings, each fingerprint a finding seen `times` times, and a ledger about them.
function notedCase(name, warnings, ledger) {
  const d = tmpDir(name)
  let n = 0
  const events = warnings.flatMap(([fp, times]) => Array.from({ length: times }, () => ({ kind: 'log.warn', ts: new Date(Date.parse('2026-12-09T15:00:00.000Z') + ++n * 1000).toISOString(), level: 'warn', src: 'app', fp, data: { message: `Made-up warning ${fp}.` } })))
  const journal = miniJournal(path.join(d, 'made-up'), events)
  fs.writeFileSync(path.join(d, 'ledger.jsonl'), ledger.map((r) => JSON.stringify(r)).join('\n') + '\n')
  const go = (args) => run([...args, journal, '--ledger', path.join(d, 'ledger.jsonl')])
  return { go, done: () => fs.rmSync(d, { recursive: true, force: true }) }
}

test('T-U-24.3.06 each noted status shows the finding as noted, not new, counted apart in every output', () => {
  const { go, done } = notedCase('noted', [['log.warn:made-up-env', 3], ['log.warn:made-up-model', 2], ['log.warn:made-up-workflow', 4], ['log.warn:made-up-fresh', 1]], [
    { fingerprint: 'log.warn:made-up-env', status: 'noted:environment', date: '2026-12-09', count: 3 },
    { fingerprint: 'log.warn:made-up-model', status: 'noted:model-limit', date: '2026-12-09', count: 2 },
    { fingerprint: 'log.warn:made-up-workflow', status: 'noted:user-workflow', date: '2026-12-09' },
  ])
  try {
    const r = go(['findings', '--format', 'jsonl'])
    assert.equal(r.code, 0, r.stderr)
    const by = new Map(findings(r).map((f) => [f.fp, f.review]))
    assert.deepEqual(by.get('log.warn:made-up-env'), { state: 'noted', status: 'noted:environment', attribution: 'environment', count: 3 })
    assert.deepEqual(by.get('log.warn:made-up-model'), { state: 'noted', status: 'noted:model-limit', attribution: 'model-limit', count: 2 })
    assert.deepEqual(by.get('log.warn:made-up-workflow'), { state: 'noted', status: 'noted:user-workflow', attribution: 'user-workflow' })
    assert.deepEqual(by.get('log.warn:made-up-fresh'), { state: 'new' })
    const md = go(['findings']).stdout
    assert.match(md, /Review state: 1 new · 3 noted\n/)
    assert.match(md, /review: \*\*noted \(ledger: noted:environment, 3 when noted\)\*\*/)
    assert.match(md, /review: \*\*noted \(ledger: noted:user-workflow\)\*\*/)
    const summary = go(['summary']).stdout
    assert.match(summary, /review state {2}1 new · 3 noted\n/)
    assert.equal((summary.match(/\(noted\) /g) ?? []).length, 3)
    const html = go(['findings', '--format', 'html']).stdout
    assert.equal((html.match(/data-review="noted"/g) ?? []).length, 3)
    assert.match(html, /Review state: 1 new · 3 noted</)
  } finally { done() }
})

test('T-U-24.3.06 a noted finding that grew a lot since its note is marked to look at again; a small growth is not', () => {
  const { go, done } = notedCase('noted-growth', [['log.warn:made-up-grown', 12], ['log.warn:made-up-doubled', 5], ['log.warn:made-up-steady', 4], ['log.warn:made-up-uncounted', 30]], [
    // 2 → 12: double and 10 more. 2 → 5: double, only 3 more. 3 → 4: neither. No count: never.
    { fingerprint: 'log.warn:made-up-grown', status: 'noted:environment', date: '2026-12-09', count: 2 },
    { fingerprint: 'log.warn:made-up-doubled', status: 'noted:environment', date: '2026-12-09', count: 2 },
    { fingerprint: 'log.warn:made-up-steady', status: 'noted:model-limit', date: '2026-12-09', count: 3 },
    { fingerprint: 'log.warn:made-up-uncounted', status: 'noted:user-workflow', date: '2026-12-09' },
  ])
  try {
    const by = new Map(findings(go(['findings', '--format', 'jsonl'])).map((f) => [f.fp, f.review]))
    assert.deepEqual(by.get('log.warn:made-up-grown'), { state: 'noted', status: 'noted:environment', attribution: 'environment', count: 2, grown: true })
    for (const fp of ['log.warn:made-up-doubled', 'log.warn:made-up-steady', 'log.warn:made-up-uncounted']) assert.equal(by.get(fp).grown, undefined, fp)
    const md = go(['findings']).stdout
    assert.match(md, /Review state: 4 noted \(1 grown since its note\)\n/)
    assert.match(md, /review: \*\*noted \(ledger: noted:environment, 2 when noted\), grown to 12 since: look at it again\*\*/)
    assert.match(go(['summary']).stdout, /\(noted, grown: look again\) /)
    // The help says how much is a lot.
    assert.match(run(['help']).stdout, /at least double the count on its\s+ledger line and at least 10 more/)
  } finally { done() }
})

test('T-U-24.3.06 an unknown status is reported as a note and its line left out; the last known line still counts', () => {
  const { go, done } = notedCase('noted-unknown', [['log.warn:made-up-a', 2], ['log.warn:made-up-b', 2]], [
    { fingerprint: 'log.warn:made-up-a', status: 'noted:weather', date: '2026-12-09' },
    { fingerprint: 'log.warn:made-up-b', status: 'open', date: '2026-12-08' },
    { fingerprint: 'log.warn:made-up-b', status: 'done', date: '2026-12-09' },
  ])
  try {
    const r = go(['findings', '--format', 'jsonl'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stderr, /^note: .*ledger\.jsonl line 1: unknown status "noted:weather"; the line is left out$/m)
    assert.match(r.stderr, /^note: .*ledger\.jsonl line 3: unknown status "done"; the line is left out$/m)
    const by = new Map(findings(r).map((f) => [f.fp, f.review]))
    assert.deepEqual(by.get('log.warn:made-up-a'), { state: 'new' })
    assert.deepEqual(by.get('log.warn:made-up-b'), { state: 'open', status: 'open' })
  } finally { done() }
})

test('T-U-24.2.27 versions compare by number, not by text', () => {
  assert.ok(compareVersions('0.10.0', '0.9.3') > 0)
  assert.ok(compareVersions('0.24.0', '0.24.0') === 0)
  assert.ok(compareVersions('0.23.2', '0.24.0') < 0)
})

// --- filters --------------------------------------------------------------------------------

test('T-U-24.2.16 a repeated filter is OR, different filters AND', () => {
  const lines = (args) => events(run([...BOTH, ...args, '--format', 'jsonl']))
  const a = lines(['--kind', 'cli.call']), b = lines(['--kind', 'cli.error']), ab = lines(['--kind', 'cli.call', '--kind', 'cli.error'])
  assert.equal(ab.length, a.length + b.length)
  const andd = lines(['--kind', 'cli.*', '--computer', 'Studio Mac'])
  assert.ok(andd.length > 0 && andd.every((e) => e.kind.startsWith('cli.') && e.merge.computer === 'Studio Mac'))
  assert.ok(andd.length < ab.length)
})

test('T-U-24.2.15 --layer picks failures by their error record\'s layer; findings --layer keeps the findings with such events', () => {
  const ev = events(run([...BOTH, '--layer', 'connection', '--format', 'jsonl']))
  assert.ok(ev.length >= 2 && ev.every((e) => e.data.error.layer === 'connection'))
  const f = findings(run(['findings', ...BOTH, '--layer', 'connection', '--format', 'jsonl']))
  assert.ok(f.length >= 2 && f.every((x) => x.layer === 'connection'))
})

test('T-U-24.2.15 --level warn means warnings and errors; --level error only errors', () => {
  const w = events(run([...BOTH, '--level', 'warn', '--format', 'jsonl'])), e = events(run([...BOTH, '--level', 'error', '--format', 'jsonl']))
  assert.ok(w.every((x) => x.level === 'warn' || x.level === 'error'))
  assert.ok(e.every((x) => x.level === 'error') && e.length < w.length)
})

test('T-U-24.2.15 --session and --panel take an id or any title the chat or panel had', () => {
  const byTitle = events(run([...BOTH, '--session', 'PICKERS', '--format', 'jsonl']))
  const byOldTitle = events(run([...BOTH, '--session', '<summary> & "notes"', '--format', 'jsonl']))
  assert.ok(byTitle.length > 10 && byOldTitle.length > 10)
  const sid = byTitle.find((e) => e.kind === 'agent.session.start').data.session
  assert.deepEqual(events(run([...BOTH, '--session', sid.slice(0, 13), '--format', 'jsonl'])).map((e) => e.id), byTitle.map((e) => e.id))
  const panel = events(run([...BOTH, '--panel', 'harvest chart', '--format', 'jsonl']))
  assert.ok(panel.length > 0 && panel.every((e) => e.panel))
  assert.ok(panel.some((e) => e.kind === 'panel.rename' && e.data.title === 'Harvest chart (v2)'))
})

test('T-U-24.2.15 --finding <id> selects a finding\'s events', () => {
  const ev = events(run([...BOTH, '--finding', 'f-pattern-repeat-call-read', '--format', 'jsonl']))
  assert.equal(ev.length, 4)
  assert.ok(ev.every((e) => e.marks.some((m) => m.finding === 'f-pattern-repeat-call-read')))
})

// Each filter alone keeps exactly the events that match it and drops every other one: the
// selection equals the full stream filtered by the filter's meaning, worked out here.
test('T-U-24.2.15 each filter alone keeps every matching event and drops every non-matching one', () => {
  const all = events(run([...BOTH, '--format', 'jsonl']))
  const garden = all.find((e) => e.kind === 'ws.open' && e.data.name === 'Garden Board').ws
  const someRun = all.find((e) => e.merge.computer === 'Studio Mac').run
  // Chicago is UTC−6 in December; the laptop has no clock shift.
  const local = (e) => new Date(Date.parse(e.ts) - 6 * 3600000).toISOString()
  const laptopAll = events(run(['fixtures/laptop', '--format', 'jsonl']))
  const cases = [
    [['--kind', 'agent.tool.*'], (e) => e.kind.startsWith('agent.tool.')],
    [['--kind', 'cli.call'], (e) => e.kind === 'cli.call'],
    [['--level', 'warn'], (e) => e.level === 'warn' || e.level === 'error'],
    [['--computer', 'studio mac'], (e) => e.merge.computer === 'Studio Mac'],
    [['--run', someRun], (e) => e.run === someRun],
    [['--workspace', garden], (e) => e.ws === garden],
    [['--workspace', 'garden board'], (e) => e.ws === garden],
    [['--lane', 'guardianship'], (e) => e.merge.lane === 'guardianship'],
    [['--finding', 'agent.tool.error:bash:exit-1'], (e) => e.fp === 'agent.tool.error:bash:exit-1'],
    [['--flags'], (e) => e.kind === 'user.flag'],
  ]
  for (const [args, keep] of cases) {
    const got = events(run([...BOTH, ...args, '--format', 'jsonl'])).map((e) => e.id)
    const want = all.filter(keep).map((e) => e.id)
    assert.ok(want.length > 0 && want.length < all.length, `${args.join(' ')}: the fixture has events either way`)
    assert.deepEqual(got, want, args.join(' '))
  }
  // A code in the schema's laneByCode puts the event in that lane, whatever its kind's lane.
  const guardian = all.filter((e) => e.merge.lane === 'guardianship')
  assert.ok(guardian.some((e) => e.kind === 'agent.tool.error' && e.data.code === 'owner-only'), 'laneByCode: owner-only')
  assert.ok(all.some((e) => e.kind === 'agent.tool.error' && e.merge.lane !== 'guardianship'), 'the kind alone is not guardianship')
  // Dates: a --to date alone takes in the whole day; a --to time alone takes --from's date.
  const day = events(run(['fixtures/laptop', '--from', '2026-12-09', '--to', '2026-12-09', '--format', 'jsonl'])).map((e) => e.id)
  const wantDay = laptopAll.filter((e) => local(e).startsWith('2026-12-09')).map((e) => e.id)
  assert.ok(wantDay.length > 0 && wantDay.length < laptopAll.length)
  assert.deepEqual(day, wantDay)
  const hour = events(run(['fixtures/laptop', '--from', '2026-12-10 10:00', '--to', '11:00', '--format', 'jsonl'])).map((e) => e.id)
  const wantHour = laptopAll.filter((e) => local(e) >= '2026-12-10T10:00' && local(e) < '2026-12-10T11:00').map((e) => e.id)
  assert.ok(wantHour.length > 0)
  assert.deepEqual(hour, wantHour)
})

// --- edge cases and usage errors --------------------------------------------------------------

test('T-U-24.2.12 a missing folder: named, nothing written, exit 2, even with another journal', () => {
  const r = run(['show', 'fixtures/laptop', 'fixtures/no-such-journal'])
  assert.equal(r.code, 2)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /No such journal folder: fixtures\/no-such-journal/)
})

test('T-U-24.2.12 a folder that is not a journal: exit 2', () => {
  const r = run(['fixtures/not-a-journal'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /Not a journal folder .*fixtures\/not-a-journal/)
})

test('T-U-24.2.12 an empty journal: header with zero counts, exit 0', () => {
  const r = run(['fixtures/empty'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /0 events · 0 errors · 0 flags/)
  assert.match(r.stderr, /no run files yet/)
})

test('T-U-24.2.16 nothing matched: exit 0, and it says so', () => {
  const r = run(['findings', ...BOTH, '--last', '90m'], { env: { JOURNAL_NOW: '2027-01-01 12:00' } })
  assert.equal(r.code, 0)
  assert.match(r.stdout, /Nothing needs review in this range\./)
})

test('T-U-24.2.11 a newer schema: shown, counted as unknown, reported, exit 0', () => {
  const r = run(['summary', 'fixtures/newer'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /schema 2 \(newer than this tool's 1\)/)
  assert.match(r.stdout, /Unknown events {2}3/)
  const md = run(['fixtures/laptop'])
  assert.match(md.stdout, /unknown kind `agent\.plan\.update` \(v2\)/)
})

test('T-U-24.2.11 the truncated last line is skipped, counted and listed; the run is marked abnormal', () => {
  const r = run(BOTH)
  assert.equal(r.code, 0)
  assert.match(r.stderr, /skipped 1 line that did not parse/)
  const cut = JSON.parse(fs.readFileSync(path.join(FIX, 'truth.json'), 'utf8')).cutLines[0]
  assert.ok(r.stdout.includes(`## Skipped lines\n\n- Travel Laptop \`${cut.file}\`: line ${cut.line}, cut off at the end of the file`))
  assert.ok(r.stdout.includes(`ended abnormally (no run.end; last seq ${cut.line - 1}).`))
})

for (const [why, args, msg] of [
  ['unknown command', ['frobnicate', ...BOTH], /Unknown command "frobnicate"/],
  ['unknown option', [...BOTH, '--colour'], /Unknown option --colour/],
  ['an old option', [...BOTH, '--summary'], /Unknown option --summary/],
  ['bad format', [...BOTH, '--format', 'pdf'], /Bad --format "pdf": --format md\|jsonl\|html/],
  ['two range forms', [...BOTH, '--today', '--last', '2d'], /Give one time range, not --today and --last/],
  ['--since with --from', [...BOTH, '--since', '2026-12-09', '--from', '2026-12-09'], /Give one time range/],
  ['bad --last', [...BOTH, '--last', '3 weeks'], /Bad --last "3 weeks"/],
  ['bad --since', [...BOTH, '--since', 'lunchtime'], /Bad --since "lunchtime"/],
  ['an option given twice', [...BOTH, '--format', 'md', '--format', 'html'], /--format is given twice/],
  ['around without an event or filter', ['around', '5', ...BOTH], /around needs an event id, or a filter/],
  ['around with an event and a filter', ['around', 'evt_01M9X', ...BOTH, '--flags'], /around <event> takes no match filter/],
  ['an event id outside around', [...BOTH, 'evt_01M9X'], /An event id goes with around/],
  ['around an unknown event', ['around', 'evt_01NOSUCHEVENT0000000000000', ...BOTH], /No event evt_01NOSUCHEVENT/],
  ['--by without --out', [...BOTH, '--by', 'day'], /--by needs --out/],
  ['--max-size not in KB', [...BOTH, '--by', 'day', '--out', '/tmp/x', '--max-size', '4k'], /Bad --max-size "4k": --max-size <KB>/],
  ['--turn without --session', [...BOTH, '--turn', '2'], /--turn needs --session/],
  ['bad --from', [...BOTH, '--from', 'yesterday'], /Bad --from "yesterday"/],
  ['bad --lane', [...BOTH, '--lane', 'speed'], /Bad --lane "speed"/],
  ['bad --layer', [...BOTH, '--layer', 'network'], /Bad --layer "network"/],
  ['bad --level', [...BOTH, '--level', 'info'], /Bad --level "info": --level error\|warn/],
  ['summary with --out', ['summary', ...BOTH, '--out', '/tmp/x'], /summary writes to standard output only/],
  ['missing value', [...BOTH, '--kind'], /--kind needs a value/],
  ['a missing ledger', ['findings', ...BOTH, '--ledger', 'fixtures/review/none.jsonl'], /No ledger file/],
]) {
  test(`T-U-24.2.16 usage error: ${why} → exit 2, nothing on stdout`, () => {
    const r = run(args)
    assert.equal(r.code, 2, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, msg)
    assert.match(r.stderr, /Run `node journal\.mjs help` for the command line\./)
  })
}

test('T-U-24.2.16 a usage error names help as the tool was run: the launcher\'s name, or the caller\'s prog', async () => {
  const r = run(['frobnicate', ...BOTH], { env: { JOURNAL_LAUNCHER: 'tools/journal' } })
  assert.equal(r.code, 2)
  assert.match(r.stderr, /^journal: Unknown command "frobnicate"\. Run `tools\/journal help` for the command line\.\n$/)
  const { main } = await import('./harness-journal.mjs')
  let err = ''
  const code = await main(['--colour'], { prog: ['cooperate', 'dev', 'journal'], stdout: { write() {} }, stderr: { write: (s) => { err += s } }, env: {} })
  assert.equal(code, 2)
  assert.equal(err, 'journal: Unknown option --colour. Run `cooperate dev journal help` for the command line.\n')
})

test('T-I-24.2.02 --out inside a journal is refused, names the folder, writes nothing', () => {
  const before = treeHash(FIX)
  for (const out of ['fixtures/laptop/review/journal', 'fixtures/laptop', 'fixtures/server/runs']) {
    const r = run([...BOTH, '--by', 'day', '--out', out])
    assert.equal(r.code, 2, out)
    assert.match(r.stderr, /Refusing --out .*inside the journal folder fixtures\/(laptop|server)/)
  }
  assert.equal(treeHash(FIX), before)
})

test('T-U-24.2.13 standalone: the tool copied alone runs; from a journal\'s tools/ with no folder it reads that journal', () => {
  const d = tmpDir('standalone')
  try {
    fs.copyFileSync(path.join(HERE, 'journal.mjs'), path.join(d, 'journal.mjs'))
    const alone = run(['summary', path.join(FIX, 'laptop')], { cwd: d, tool: path.join(d, 'journal.mjs') })
    assert.equal(alone.code, 0, alone.stderr)
    const nowhere = run(['summary'], { cwd: d, tool: path.join(d, 'journal.mjs') })
    assert.equal(nowhere.code, 2)
    assert.match(nowhere.stderr, /Name at least one journal folder/)
    const j = path.join(d, 'My Journal ü')
    fs.cpSync(path.join(FIX, 'laptop'), j, { recursive: true })
    fs.rmSync(path.join(j, 'schema'), { recursive: true }) // works without schema/ too
    const tool = path.join(j, 'tools', 'journal.mjs')
    const inside = run(['summary'], { cwd: j, tool })
    assert.equal(inside.code, 0, inside.stderr)
    assert.match(inside.stdout, /Travel Laptop: .*My Journal ü .*lanes are unknown/)
    const md = run([], { cwd: j, tool })
    assert.equal(md.code, 0)
    const out = path.join(d, 'out dir')
    const chunks = run(['--by', 'day', '--out', out], { cwd: j, tool })
    assert.equal(chunks.code, 0, chunks.stderr)
    assert.match(fs.readFileSync(path.join(out, '2026-12-09.md'), 'utf8'), /\(\.\.\/My%20Journal%20%C3%BC\/flags\/2026-12-09\.md\)/)
    const src = fs.readFileSync(path.join(HERE, 'journal.mjs'), 'utf8')
    const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    assert.ok(imports.every((m) => m.startsWith('node:')), imports.join())
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.26 the commands a finding prints open its context exactly', () => {
  const f = findings(run(['findings', ...BOTH, ...ROOTS, '--format', 'jsonl']))
  const open = f.find((x) => x.fp === 'agent.tool.error:calendar_create_event:sign-in-expired').open.split(' ')
  assert.deepEqual(open.slice(0, 3), ['node', 'journal.mjs', 'around'])
  const r = run(open.slice(2).concat('--format', 'jsonl'))
  assert.equal(r.code, 0, r.stderr)
  assert.equal(events(r).filter((e) => e.merge.match).length, 1)
})

test('T-U-24.2.10 a server journal pairs with a computer by serverId; without a join it says its times are as written', () => {
  assert.match(run(BOTH).stdout, /Studio Mac \(server\)'s times are moved back 4\.2 s, the median clock offset measured by the 3 joins/)
  assert.match(run(['fixtures/server', 'fixtures/empty']).stdout, /Studio Mac \(server\)'s times are as written: no computer in these journals joined it/)
})


test('T-U-24.2.27 reports the number of malformed ledger lines and uses the remaining decisions', () => {
  const dir = tmpDir('ledger-malformed')
  try {
    const ledger = path.join(dir, 'review.jsonl')
    const content = 'not JSON\n{"fingerprint":"agent.tool.error:bash:exit-1","status":"open"}\n'
    fs.writeFileSync(ledger, content)
    const result = run(['findings', ...BOTH, '--ledger', ledger, '--format', 'jsonl'])
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stderr, /skipped 1 line/)
    const bash = findings(result).find(finding => finding.fp === 'agent.tool.error:bash:exit-1')
    assert.equal(bash.review.state, 'open')
    assert.equal(fs.readFileSync(ledger, 'utf8'), content)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.14 reads named paths with Unicode and spaces and escapes file links', () => {
  const dir = tmpDir('unicode-paths')
  try {
    const journal = path.join(dir, '外部ディスク', 'Optimization Journal')
    fs.mkdirSync(path.dirname(journal), { recursive: true })
    fs.cpSync(path.join(FIX, 'laptop'), journal, { recursive: true })
    const result = run(['show', journal, '--flags'])
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /Optimization%20Journal\/flags\//)
    const fromHome = run(['summary', '~/外部ディスク/Optimization Journal'], { env: { HOME: dir, USERPROFILE: dir } })
    assert.equal(fromHome.code, 0, fromHome.stderr)
    assert.match(fromHome.stdout, /Travel Laptop/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.14 journals under /home/<user>/… and /media/<drive>/…-shaped paths (made up, under a temporary root) are read; links are relative to the current folder, or to --out', () => {
  const dir = tmpDir('linux-paths')
  try {
    const home = path.join('home', 'made-up-user', 'CoOperate Harness Journal')
    const media = path.join('media', 'Made-up Drive', 'Optimization Journal')
    for (const [rel, from] of [[home, 'laptop'], [media, 'server']]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.cpSync(path.join(FIX, from), path.join(dir, rel), { recursive: true })
    }
    const both = run(['summary', home, media], { cwd: dir })
    assert.equal(both.code, 0, both.stderr)
    assert.match(both.stdout, /Travel Laptop/)
    assert.match(both.stdout, /Studio Mac/)
    const shown = run(['show', home, '--flags'], { cwd: dir })
    assert.equal(shown.code, 0, shown.stderr)
    assert.match(shown.stdout, /\]\(home\/made-up-user\/CoOperate%20Harness%20Journal\/flags\/2026-12-09\.md\)/)
    assert.doesNotMatch(shown.stdout, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'no absolute path to the temporary root')
    const out = run(['show', home, '--flags', '--out', 'review'], { cwd: dir })
    assert.equal(out.code, 0, out.stderr)
    assert.match(fs.readFileSync(path.join(dir, 'review', 'journal.md'), 'utf8'), /\]\(\.\.\/home\/made-up-user\/CoOperate%20Harness%20Journal\/flags\/2026-12-09\.md\)/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// --- exit 1, old options and malformed values (REQ-049 AC2, AC9) -------------------------------

// A file-access object whose run files fail with EACCES from their second opening: the
// journals are found and read once, then the read that writes the output fails.
function failingRunFiles() {
  const opened = new Map()
  return {
    ...fs,
    openSync(file, ...rest) {
      if (String(file).includes(`${path.sep}runs${path.sep}`)) {
        const n = (opened.get(file) ?? 0) + 1
        opened.set(file, n)
        if (n >= 2) throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' })
      }
      return fs.openSync(file, ...rest)
    },
  }
}
const sink = () => { const text = []; return { text, write: (t) => { text.push(String(t)); return true }, once() {} } }

test('T-U-24.2.16 an unexpected failure mid-read exits 1 with its message on standard error', async () => {
  const { main } = await import('./harness-journal.mjs')
  const stdout = sink(), stderr = sink()
  const code = await main([path.join(FIX, 'laptop'), '--format', 'jsonl'], { stdout, stderr, fs: failingRunFiles(), env: { JOURNAL_NOW: '2026-12-12 12:00' } })
  assert.equal(code, 1)
  assert.match(stderr.text.join(''), /(^|\n)journal: unexpected failure: Error: EACCES: permission denied/)
  assert.equal(stdout.text.join(''), '')
})

test('T-U-24.2.30 a run that exits 1 or 2 leaves the mark as it was; --last 24h and 7d read back from now', async () => {
  const { main } = await import('./harness-journal.mjs')
  const d = tmpDir('mark-failures')
  try {
    const mark = path.join(d, 'review.mark')
    const text = JSON.stringify({ v: 1, end: '2026-12-09T15:00:00.000Z', event: 'evt_01MADEUP', written: '2026-12-09T16:00:00.000Z', folders: ['fixtures/laptop'] }) + '\n'
    fs.writeFileSync(mark, text)
    const failed = await main([path.join(FIX, 'laptop'), '--since-mark', mark], { stdout: sink(), stderr: sink(), fs: failingRunFiles(), env: { JOURNAL_NOW: '2026-12-12 12:00' } })
    assert.equal(failed, 1)
    assert.equal(fs.readFileSync(mark, 'utf8'), text)
    assert.equal(run(['findings', ...BOTH, '--since-mark', mark, '--brief']).code, 2)
    assert.equal(fs.readFileSync(mark, 'utf8'), text)
    // The same run with nothing failing moves it.
    assert.equal(run(['findings', ...BOTH, '--since-mark', mark]).code, 0)
    assert.notEqual(fs.readFileSync(mark, 'utf8'), text)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
  const at = (last) => events(run([...BOTH, '--last', last, '--format', 'jsonl'], { env: { JOURNAL_NOW: '2026-12-10 12:00' } }))
  const now = Date.parse('2026-12-10T18:00:00Z')
  const day = at('24h'), week = at('7d')
  assert.ok(day.length > 0 && day.every((e) => Date.parse(e.ts) - (e.merge.clockShiftMs ?? 0) >= now - 86400000))
  assert.ok(week.length > day.length)
})

test('T-U-24.2.30 a match filter does not move the mark\'s end; a scope filter does', () => {
  const d = tmpDir('mark-filters')
  try {
    const env = { JOURNAL_NOW: '2026-12-12 12:00' }
    const mark = (name, args) => { const f = path.join(d, name); assert.equal(run(['findings', ...BOTH, '--since-mark', f, ...args], { env }).code, 0); return JSON.parse(fs.readFileSync(f, 'utf8')) }
    const plain = mark('plain.mark', [])
    assert.deepEqual(mark('match.mark', ['--level', 'error']).end, plain.end, 'a match filter keeps the newest event in range')
    // With --computer, the mark follows that computer's newest event; one of the two is not the
    // newest of both.
    const scoped = ['Studio Mac', 'Travel Laptop'].map((computer, i) => {
      const m = mark(`scope-${i}.mark`, ['--computer', computer])
      const newest = events(run([...BOTH, '--computer', computer, '--format', 'jsonl'])).at(-1)
      assert.equal(m.event, newest.id, computer)
      return m.end
    })
    assert.ok(scoped.some((end) => end !== plain.end), 'a scope filter narrows the events the mark follows')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

for (const [why, args, msg] of [
  ['--version', [...BOTH, '--version'], /Unknown option --version/],
  ['--findings', [...BOTH, '--findings'], /Unknown option --findings/],
  ['--errors', [...BOTH, '--errors'], /Unknown option --errors/],
  ['--fp', [...BOTH, '--fp', 'agent.tool.error:bash:exit-1'], /Unknown option --fp/],
  ['--around', [...BOTH, '--around', 'evt_01M9X'], /Unknown option --around/],
  ['--by week', [...BOTH, '--by', 'week', '--out', '/tmp/never-written'], /Bad --by "week": --by day\|run\|session/],
  ['findings --brief', ['findings', ...BOTH, '--brief'], /findings does not take --brief/],
  ['--max-size without --out', [...BOTH, '--max-size', '10'], /--max-size needs --out/],
  ['--from with no date', [...BOTH, '--from', '--to', '2026-12-10'], /--from needs a value/],
  ['a bad --tz', [...BOTH, '--tz', 'Mars/Olympus'], /--tz/],
]) {
  test(`T-U-24.2.16 usage error: ${why} → exit 2, nothing written`, () => {
    const r = run(args)
    assert.equal(r.code, 2, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, msg)
  })
}

test('T-U-24.2.16 around 5x is refused as a bad count, exit 2, and writes nothing', () => {
  const before = treeHash(FIX)
  const r = run(['around', '5x', ...BOTH, '--flags'])
  assert.equal(r.code, 2)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /^journal: Bad count "5x": around <event> \[N\|Nm\]\. Run `node journal\.mjs help`/)
  assert.doesNotMatch(r.stderr, /No such journal folder/)
  assert.equal(treeHash(FIX), before)
  // A folder that happens to look like a count is still a folder.
  const dir = tmpDir()
  const real = path.join(dir, '5x')
  fs.cpSync(path.join(HERE, 'fixtures/laptop'), real, { recursive: true })
  const ok = run(['around', '5x', '--flags'], { cwd: dir })
  assert.equal(ok.code, 0, ok.stderr)
})

test('T-U-24.2.30 the mark is written whole: to a temporary name beside it, then renamed over it', async () => {
  const { main } = await import('./harness-journal.mjs')
  const d = tmpDir('mark-atomic')
  try {
    const mark = path.join(d, 'review.mark')
    const before = JSON.stringify({ v: 1, end: '2026-12-09T15:00:00.000Z', event: 'evt_01MADEUP', written: '2026-12-09T16:00:00.000Z', folders: [] }) + '\n'
    fs.writeFileSync(mark, before)
    const calls = []
    const recording = { ...fs, writeFileSync(file, ...rest) { calls.push(['write', String(file)]); return fs.writeFileSync(file, ...rest) }, renameSync(from, to) { calls.push(['rename', String(from), String(to)]); return fs.renameSync(from, to) } }
    const args = ['findings', path.join(FIX, 'laptop'), '--since-mark', mark]
    assert.equal(await main(args, { stdout: sink(), stderr: sink(), fs: recording, env: { JOURNAL_NOW: '2026-12-12 12:00' }, prog: ['journal'] }), 0)
    assert.equal(calls.some(([op, file]) => op === 'write' && file === mark), false, 'never written in place')
    const [write] = calls.filter(([op]) => op === 'write')
    assert.equal(path.dirname(write[1]), d)
    assert.match(path.basename(write[1]), /^review\.mark\.\d+\.tmp$/)
    assert.deepEqual(calls.find(([op]) => op === 'rename'), ['rename', write[1], mark])
    assert.equal(JSON.parse(fs.readFileSync(mark, 'utf8')).v, 1)
    assert.deepEqual(fs.readdirSync(d), ['review.mark'])
    // A rename that fails leaves the old mark as it was and no temporary file: exit 1.
    fs.writeFileSync(mark, before)
    const failing = { ...fs, renameSync() { throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }) } }
    const stderr = sink()
    assert.equal(await main(args, { stdout: sink(), stderr, fs: failing, env: { JOURNAL_NOW: '2026-12-12 12:00' }, prog: ['journal'] }), 1)
    assert.match(stderr.text.join(''), /unexpected failure: Error: EXDEV/)
    assert.equal(fs.readFileSync(mark, 'utf8'), before)
    assert.deepEqual(fs.readdirSync(d), ['review.mark'])
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('T-U-24.2.16 help gives every filter of §7.7 its own meaning, and exit 2 names a mark file inside a journal', () => {
  const h = run(['help']).stdout
  const filters = h.slice(h.indexOf('\nFilters'), h.indexOf('\nNeeds review'))
  for (const option of ['--run', '--computer', '--workspace', '--session', '--turn', '--worker', '--panel', '--kind', '--lane', '--layer', '--level', '--flags', '--finding']) {
    const line = filters.split('\n').find((l) => l.startsWith(`  ${option} `))
    assert.ok(line, `${option} has its own line`)
    assert.match(line.slice(26), /\w{3}/, `${option} says what it does`)
  }
  assert.match(filters, /different filters combine with AND; repeating one allows several values/)
  assert.match(h, /^ {2}node scripts\/harness-journal\.mjs … +from a checkout$/m)
  assert.match(h, /2 wrong usage, a missing folder, or --out or a --since-mark file inside a journal\n/)
})
