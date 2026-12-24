// "Needs review" (Research §6.8 item 9, §6.5) and the error record (§5.17): every pattern is
// found, the near misses are not, findings and marks link both ways, failures carry their
// layer and evidence, and the ranking puts crashes first.
// Test Plans: optimization-capture §4.7.5, journal-improvements §3.1
import { test } from 'vitest'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FIX } from './harnessJournalTestHelpers.mjs'
import { ROOTS, run } from './harnessJournalTestCommands.mjs'
import { readJournals, applyClockOffsets, detectFindings, parseCommandLine, LIMITS, diagnosisGap } from './harness-journal.mjs'

const BOTH = ['fixtures/server', 'fixtures/laptop']
const lines = (r) => r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
const F = lines(run(['findings', ...BOTH, '--format', 'jsonl'])).map((x) => x.finding)
const E = lines(run([...BOTH, '--format', 'jsonl'])).filter((x) => x.kind)
const byId = new Map(E.map((e) => [e.id, e]))
const patterns = (name) => F.filter((f) => f.tag === 'PATTERN' && f.label === name)
const argsOf = (id) => byId.get(id).data.args ?? {}

test('T-U-24.2.26 every pattern is found in the fixtures', () => {
  for (const name of ['repeat-call', 'correction-after-tool', 'panel-reopened', 'reread-after-compaction', 'slow-tool', 'long-turn', 'not-enough-to-diagnose']) assert.ok(patterns(name).length, name)
  const rc = patterns('repeat-call')
  assert.equal(rc.length, 1)
  assert.deepEqual([...new Set(rc[0].events.map((id) => argsOf(id).path))], ['schedule/week-51.md'])
  assert.deepEqual(patterns('correction-after-tool').map((f) => f.key).sort(), ['pattern:correction-after-tool:abort', 'pattern:correction-after-tool:edit', 'pattern:correction-after-tool:steer'])
  assert.deepEqual(patterns('panel-reopened').map((f) => f.key), ['pattern:panel-reopened:artifact'])
  assert.deepEqual(patterns('reread-after-compaction')[0].events.map((id) => byId.get(id).kind), ['agent.compaction', 'agent.tool.call'])
  assert.equal(argsOf(patterns('reread-after-compaction')[0].events[1]).path, 'notes/survey-west.md')
  assert.deepEqual(patterns('slow-tool')[0].events.map((id) => argsOf(id).command), ['npm run export:schedule'])
  assert.equal(patterns('long-turn')[0].instances, 2)
})

test('T-U-24.2.26 the near misses are not flagged', () => {
  const marked = new Set(F.flatMap((f) => f.events))
  const markedBy = (name) => new Set(patterns(name).flatMap((f) => f.events))
  const calls = E.filter((e) => e.kind === 'agent.tool.call')
  // The same read twice (frost.md) is not a repeat; a new file after a compaction is not a re-read.
  assert.ok(calls.filter((e) => e.data.args?.path === 'notes/frost.md').every((e) => !markedBy('repeat-call').has(e.id)))
  assert.ok(calls.filter((e) => e.data.args?.path === 'notes/survey-2027.md').every((e) => !markedBy('reread-after-compaction').has(e.id)))
  // Just under the slow limit (tsc, 28 s), and ask_user (41 s: it waits on the person).
  assert.ok(calls.filter((e) => e.data.args?.command === 'npx tsc --noEmit' || e.data.tool === 'ask_user').every((e) => !markedBy('slow-tool').has(e.id)))
  // A steer 40 s after the last tool step is not a correction of it.
  const late = E.find((e) => e.kind === 'user.steer' && E.some((c) => c.kind === 'agent.tool.call' && c.data.args?.command === 'npx tsc --noEmit'))
  const steers = E.filter((e) => e.kind === 'user.steer')
  assert.ok(late && steers.length >= 2)
  const flaggedSteers = steers.filter((e) => markedBy('correction-after-tool').has(e.id))
  assert.equal(flaggedSteers.length, 1, 'only the steer right after a tool')
  // The editor reopened 20 minutes later is not "reopened soon".
  assert.ok(E.filter((e) => e.kind === 'panel.open' && e.data.type === 'editor').every((e) => !markedBy('panel-reopened').has(e.id)))
  // The person's cancellation needs no diagnosis; a fully recorded failure is not a gap.
  const gaps = new Set(patterns('not-enough-to-diagnose').flatMap((f) => f.events))
  assert.ok(E.filter((e) => e.data?.code === 'aborted').every((e) => !gaps.has(e.id)))
  assert.ok(!gaps.has(E.find((e) => e.data?.code === 'invalid-params').id))
})

test('T-U-24.2.26 not enough to diagnose: the record-less extension error and the bash failure without evidence', () => {
  const gapEvents = patterns('not-enough-to-diagnose').flatMap((f) => f.events).map((id) => byId.get(id))
  assert.deepEqual(gapEvents.map((e) => e.kind).sort(), ['agent.tool.error', 'ext.error'])
  assert.equal(diagnosisGap(gapEvents.find((e) => e.kind === 'ext.error')), 'no error record (no layer)')
  assert.match(diagnosisGap(gapEvents.find((e) => e.kind === 'agent.tool.error')), /^layer server without its evidence/)
})

test('T-U-24.2.26 prove-fail: widening the panel-reopen window flags the near miss, so the near-miss test catches a wrong window', () => {
  const ctx = readJournals(BOTH.map((d) => path.join(FIX, '..', d)))
  applyClockOffsets(ctx)
  const o = { ...parseCommandLine([]), zone: { name: 'utc', offset: () => 0 } }
  const keys = () => detectFindings(ctx, o).list.map((f) => f.key)
  assert.ok(!keys().includes('pattern:panel-reopened:editor'))
  const keep = LIMITS.panelReopenMs
  try {
    LIMITS.panelReopenMs = 30 * 60000
    assert.ok(keys().includes('pattern:panel-reopened:editor'), 'the 20-minute reopen is now flagged')
  } finally { LIMITS.panelReopenMs = keep }
})

test('T-U-24.2.26 findings and marks link both ways', () => {
  const ids = new Set(F.map((f) => f.id))
  for (const f of F) for (const id of f.events) assert.ok(byId.get(id).marks?.some((m) => m.finding === f.id), `${id} marks ${f.id}`)
  for (const e of E) for (const m of e.marks ?? []) { assert.ok(ids.has(m.finding), m.finding); assert.ok(F.find((f) => f.id === m.finding).events.includes(e.id)) }
  // Markdown: an anchor per finding and per marked event; the marks link to the findings.
  const md = run([...BOTH, ...ROOTS]).stdout
  for (const f of F) assert.ok(md.includes(`<a id="${f.id}"></a>`), f.id)
  for (const e of E.filter((x) => x.marks)) assert.ok(md.includes(`<a id="${e.id}"></a>`), e.id)
  assert.match(md, /\[\\\[PATTERN repeat-call\\\]\]\(#f-pattern-repeat-call-read\)/)
  assert.match(md, /\[\\\[FLAG\\\]\]\(#f-flag-evt-/)
})

test('T-U-24.2.26 ranking: severity × frequency; crashes before a flood of warnings', () => {
  const rank = (fp) => F.find((f) => (f.fp ?? f.key) === fp).rank
  assert.deepEqual(F.map((f) => f.rank), F.map((_, i) => i + 1))
  for (const f of F.filter((x) => x.severity === 'critical')) assert.ok(f.rank < rank('log.warn:watch-stale-runtime'), f.key)
  for (let i = 1; i < F.length; i++) assert.ok(F[i - 1].score >= F[i].score)
})

test('T-U-24.2.26 failures carry an error record with a layer and that layer\'s evidence; the summary counts by layer', () => {
  const failures = E.filter((e) => ['agent.tool.error', 'cli.error', 'ws.runtime.fail', 'app.internal', 'mcp.server.exit', 'mcp.fail'].includes(e.kind))
  assert.ok(failures.length >= 20)
  for (const e of failures) { assert.equal(typeof e.data.error, 'object', e.id); assert.ok(e.data.error.layer, e.id); if (e.kind !== 'mcp.server.exit') assert.equal(typeof e.data.message, 'string', e.id) }
  const s = run(['summary', ...BOTH]).stdout
  assert.match(s, /^ {2}by layer {6}server \d+ · /m)
})

test('T-U-24.2.26 §5.17 cases: each MCP failure shows its layer and key evidence on its line', () => {
  const md = run([...BOTH, ...ROOTS]).stdout
  const line = (code) => md.split('\n').find((l) => l.includes('**error**') && l.includes(`\`${code}\``))
  assert.match(line('invalid-params'), /layer protocol · JSON-RPC -32602/)
  assert.match(line('output-schema-mismatch'), /layer interpretation · output schema check failed/)
  assert.match(line('provider-denied'), /HTTP 403 · provider PERMISSION\\_DENIED · server said "Request had insufficient authentication scopes/)
  assert.match(line('sign-in-expired'), /layer auth · HTTP 401 .*sign-in refresh failed \(invalid\\_grant\)/)
  assert.match(line('server-exited'), /layer server · exit 1, stderr "TypeError/)
  assert.match(line('connection-refused'), /layer connection · ECONNREFUSED/)
  assert.match(md, /layer server · timed out in call after 1 min \(limit 1 min\), server side/)
  assert.match(md, /\*\*internal error\*\* reverse endpoint cate\.board\.archive · layer host · TypeError/)
  // The reference stays, so a person can quote it.
  assert.match(line('invalid-params'), /ref ref\\_[0-9a-f]+/)
  // A result the agent framework didn't mark as an error, which the journal counts as a failure.
  assert.match(md, /\*\*result\*\* · not marked an error, but the tool's outcome is failed/)
  // The record and its side file, in full.
  assert.match(md, /- \*\*side file\*\* \[details\/2026-12-10\/evt\\_[0-9A-Z]+\.json\]/)
})

test('T-U-24.2.26 a failure is joined to the agent\'s retry', () => {
  const md = run([...BOTH, ...ROOTS]).stdout
  assert.match(md, /`invalid-params` .*the agent retried mailbox\\_send\\_message [\d.]+ s later: ok/)
  assert.match(md, /`no-match` .*the agent retried edit [\d.]+ s later: ok/)
})

test('T-U-24.2.26 Q6: by-problem findings use the index\'s fingerprints, and their counts agree', async () => {
  const fs = await import('node:fs')
  for (const j of ['laptop', 'server']) {
    const idx = fs.readFileSync(path.join(FIX, j, 'index', 'fingerprints.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const got = lines(run(['findings', `fixtures/${j}`, '--format', 'jsonl'])).map((x) => x.finding).filter((f) => f.fp)
    // Every warning or error fingerprint in the index is a finding with the same count and occurrences.
    assert.deepEqual(got.map((f) => [f.fp, f.instances, f.occurrences]).sort(), idx.map((f) => [f.fp, f.count, f.occurrences]).sort(), j)
  }
})

test('T-U-24.2.26 a shell failure is joined to a retry of the same command only', () => {
  const md = run([...BOTH, ...ROOTS, '--brief']).stdout
  const line = (code) => md.split('\n').find((l) => l.includes('**error**') && l.includes(`\`${code}\``))
  assert.doesNotMatch(line('exit-1'), /retried/, 'the next bash ran another command')
})

test('T-U-24.2.27 regressed in the ledger reads as back after a fix', () => {
  const f = lines(run(['findings', ...BOTH, '--ledger', 'fixtures/review/ledger.jsonl', '--format', 'jsonl'])).map((x) => x.finding)
  assert.deepEqual(f.find((x) => x.key === 'pattern:slow-tool:bash').review, { state: 'back', status: 'regressed@0.24.0', regressedIn: '0.24.0' })
})

test('T-U-24.2.26 Needs review shows the first failure\'s layer and key evidence', () => {
  const f = lines(run(['findings', ...BOTH, '--format', 'jsonl'])).map((x) => x.finding)
  assert.match(f.find((x) => x.code === 'invalid-params').evidence, /^layer protocol · JSON-RPC -32602/)
  assert.match(run(['findings', ...BOTH]).stdout, /evidence \(first\): layer auth · HTTP 401/)
})

test('T-U-24.2.26 two keys that give one id: the later finding in rank order gets -2, -3, and every link stays unique', async () => {
  const fs = await import('node:fs')
  const { miniJournal, tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const dir = tmpDir('id-collision')
  try {
    const failure = (fp, i) => ({ id: `evt_01COLLIDE${String(i).padStart(16, '0')}`, kind: 'app.unhandled', level: 'error', src: 'app', msg: `Made-up failure ${fp}.`, fp, data: { where: 'renderer', message: `Made-up failure ${fp}` } })
    const journal = miniJournal(path.join(dir, 'made-up'), [failure('a.b', 1), failure('a-b', 2), failure('a_b', 3), failure('a.b', 4)])
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    // a.b happened twice, so it ranks first and keeps the plain id; a-b and a_b follow in rank order.
    assert.deepEqual(found.map((f) => [f.fp, f.id]), [['a.b', 'f-a-b'], ['a-b', 'f-a-b-2'], ['a_b', 'f-a-b-3']])
    const events = lines(run([journal, '--format', 'jsonl'])).filter((x) => x.kind)
    assert.deepEqual(events.filter((e) => e.marks).map((e) => [e.fp, e.marks.map((m) => m.finding).join(' ')]), [['a.b', 'f-a-b'], ['a-b', 'f-a-b-2'], ['a_b', 'f-a-b-3'], ['a.b', 'f-a-b']])
    // --finding picks one finding only.
    assert.deepEqual(lines(run([journal, '--finding', 'f-a-b-2', '--format', 'jsonl'])).filter((x) => x.kind).map((e) => e.fp), ['a-b'])
    assert.deepEqual(lines(run([journal, '--finding', 'f-a-b', '--format', 'jsonl'])).filter((x) => x.kind).map((e) => e.fp), ['a.b', 'a.b'])
    // HTML: no id attribute twice, and each mark links to its own finding.
    const html = run([journal, '--format', 'html']).stdout
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
    assert.equal(new Set(ids).size, ids.length, 'every id attribute is unique')
    for (const id of ['f-a-b', 'f-a-b-2', 'f-a-b-3']) assert.ok(html.includes(`href="#${id}"`), id)
    assert.ok(fs.existsSync(journal))
  } finally { (await import('node:fs')).rmSync(dir, { recursive: true, force: true }) }
})

// --- by-problem sources, the retry join and where the list sits, on journals built here ---------

const madeUp = async (name, events) => {
  const fs = await import('node:fs')
  const { miniJournal, tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const dir = tmpDir(name)
  return { journal: miniJournal(path.join(dir, 'made-up'), events), done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}
const at = (minutes) => new Date(Date.parse('2026-12-09T15:00:00.000Z') + minutes * 60000).toISOString()

test('T-U-24.2.26 each by-problem source gives one finding: a fingerprint, a flag, a crash, an internal failure, a timeout, a cancellation', async () => {
  const session = { session: 'ses_made-up', toolCall: 'call-made-up' }
  const { journal, done } = await madeUp('sources', [
    { kind: 'log.warn', ts: at(1), level: 'warn', src: 'app', fp: 'log.warn:made-up-warning', data: { message: 'Made-up warning.' } },
    { kind: 'log.warn', ts: at(2), level: 'warn', src: 'app', fp: 'log.warn:made-up-warning', data: { message: 'Made-up warning.' } },
    { kind: 'user.flag', ts: at(3), src: 'user', data: { note: 'Made-up note' } },
    { kind: 'app.crash', ts: at(4), level: 'error', src: 'app', fp: 'app.crash:renderer:crashed', data: { process: 'renderer', reason: 'crashed', exitCode: 11 } },
    { kind: 'app.internal', ts: at(5), level: 'error', src: 'app', fp: 'app.internal:made-up', data: { where: 'made-up', message: 'Made-up internal failure', error: { layer: 'host', code: 'host-exception', exception: { stack: 'Error: made up' } } } },
    { kind: 'agent.tool.error', ts: at(6), level: 'error', src: 'agent', fp: 'agent.tool.error:bash:timeout', ref: session, data: { tool: 'bash', code: 'timeout', error: { layer: 'server', code: 'timeout', timing: { timedOutSide: 'client' } } } },
    // The person's cancellation: a finding by its fingerprint, and no record is needed for it.
    { kind: 'agent.tool.error', ts: at(7), level: 'error', src: 'agent', fp: 'agent.tool.error:bash:aborted', ref: session, data: { tool: 'bash', code: 'aborted' } },
  ])
  try {
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    const keys = found.map((f) => f.key).sort()
    const flag = found.find((f) => f.tag === 'FLAG')
    assert.deepEqual(keys, ['agent.tool.error:bash:aborted', 'agent.tool.error:bash:timeout', 'app.crash:renderer:crashed', 'app.internal:made-up', flag.key, 'log.warn:made-up-warning'].sort())
    const by = new Map(found.map((f) => [f.key, f]))
    assert.equal(by.get('log.warn:made-up-warning').instances, 2, 'two events of one fingerprint are one finding')
    assert.equal(by.get('app.crash:renderer:crashed').tag, 'CRASH')
    assert.equal(found[0].key, 'app.crash:renderer:crashed', 'the crash ranks first')
    assert.equal(by.get('agent.tool.error:bash:timeout').layer, 'server')
    assert.ok(!found.some((f) => f.label === 'not-enough-to-diagnose'), 'the cancellation is not a diagnosis gap')
  } finally { done() }
})

test('T-U-24.2.26 a failure and its retry 10 minutes later are joined; one 11 minutes later is not', async () => {
  const call = (minutes, span, ok, session) => ({ kind: 'agent.tool.call', ts: at(minutes), src: 'agent', span, ref: { session, toolCall: span }, data: { tool: 'read', ok, ms: 5, args: { path: '/made-up/file.txt' } } })
  const { journal, done } = await madeUp('retry-window', [
    call(1, 'spn_fail_a', false, 'ses_a'), call(11, 'spn_retry_a', true, 'ses_a'),
    call(1, 'spn_fail_b', false, 'ses_b'), call(12, 'spn_retry_b', true, 'ses_b'),
  ])
  try {
    const { meta } = readJournals([journal])
    assert.deepEqual(meta.retries.get('spn_fail_a'), { tool: 'read', ok: true, afterMs: 600000, id: meta.retries.get('spn_fail_a').id })
    assert.equal(meta.retries.has('spn_fail_b'), false, 'eleven minutes is past the window')
  } finally { done() }
})

test('T-U-24.2.26 the list leads every output and every part', async () => {
  const fs = await import('node:fs')
  const firstHeading = (text) => text.split('\n').find((l) => l.startsWith('## '))
  for (const name of ['full.md', 'brief.md', 'findings.md']) {
    const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'harness-journal', name), 'utf8')
    assert.equal(firstHeading(text), '## Needs review', name)
  }
  for (const folder of ['by-day', 'by-run', 'by-session-12k']) {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'harness-journal', folder)
    const parts = fs.readdirSync(dir).filter((f) => f.endsWith('.md'))
    assert.ok(parts.length > 1, folder)
    for (const part of parts) assert.equal(firstHeading(fs.readFileSync(path.join(dir, part), 'utf8')), '## Needs review', `${folder}/${part}`)
  }
  // JSONL: every finding line comes before the first event line.
  const out = lines(run([...BOTH, '--format', 'jsonl']))
  const firstEvent = out.findIndex((x) => x.kind)
  assert.ok(firstEvent > 0)
  assert.ok(out.slice(0, firstEvent).every((x) => x.finding) && out.slice(firstEvent).every((x) => !x.finding))
})

// --- repeat-call and terminal use (REQ-067) ------------------------------------------------

test('T-U-24.3.05 type, Enter and read five times is not a repeat call; five reads or three Enters in a row still are', async () => {
  let n = 0
  const call = (session, tool, args = {}) => ({ id: `evt_01TERMINAL${String(++n).padStart(15, '0')}`, kind: 'agent.tool.call', ts: at(n / 10), src: 'agent', ref: { session, toolCall: `call-${n}` }, data: { tool, ok: true, ms: 20, args } })
  const loop = []
  for (let i = 0; i < 5; i++) loop.push(call('ses_driving', 'terminal_type', { text: `echo made-up-${i}` }), call('ses_driving', 'terminal_press', { key: 'ENTER' }), call('ses_driving', 'terminal_read'))
  const reads = Array.from({ length: 5 }, () => call('ses_polling', 'terminal_read'))
  const presses = Array.from({ length: 3 }, () => call('ses_pressing', 'terminal_press', { key: 'ENTER' }))
  const { journal, done } = await madeUp('terminal-loop', [...loop, ...reads, ...presses])
  try {
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding).filter((f) => f.label === 'repeat-call')
    const by = new Map(found.map((f) => [f.key, f]))
    assert.deepEqual(by.get('pattern:repeat-call:terminal_read')?.events, reads.map((e) => e.id), 'only the reads in a row')
    assert.deepEqual(by.get('pattern:repeat-call:terminal_press')?.events, presses.map((e) => e.id), 'only the Enters in a row')
    const looped = new Set(loop.filter((e) => e.data.tool !== 'terminal_type').map((e) => e.id))
    assert.ok(found.every((f) => f.events.every((id) => !looped.has(id))), 'nothing from the type, Enter, read loop')
  } finally { done() }
})

// --- stalls of the main process (REQ-069) --------------------------------------------------

test('T-U-24.3.07 an app.stall reads as its length, its longest calls and its GC share, and its stalls are one performance warning', async () => {
  const ipc = [
    { channel: 'made-up:wait-for-answer', ms: 2350, running: true },
    { channel: 'made-up:read-everything', ms: 1950, running: false },
    { channel: 'made-up:list', ms: 400, running: false },
    { channel: 'made-up:quick', ms: 3, running: false },
  ]
  const stall = (minutes, ms, data = {}) => ({ kind: 'app.stall', ts: at(minutes), level: 'warn', src: 'app', fp: 'app.stall:main-process', msg: 'The main process stopped answering.', data: { ms, ipc, gcMs: 575, heapMb: 412, rssMb: 1180, ...data } })
  const { journal, done } = await madeUp('stalls', [stall(1, 2300), stall(2, 1100, { ipc: [], gcMs: 0, stalls: 3 })])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /main process stalled · 2\.3 s · GC 0\.6 s \(25%\) · heap 412 MB, 1180 MB in use · calls `made-up:wait-for-answer` 2\.4 s running, `made-up:read-everything` 1\.9 s, `made-up:list` 0\.4 s, \+1 more/)
    assert.match(shown, /main process stalled · 1\.1 s \(the longest of 3\) · heap 412 MB, 1180 MB in use · no calls/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.key, f.tag, f.type, f.instances]), [['app.stall:main-process', 'WARN', 'performance', 2]])
  } finally { done() }
})

// --- a flagged browser panel's page evidence (REQ-070) ----------------------------------------

test('T-U-24.3.10 browser.evidence reads as its counts and its most telling lines, and is not a finding; a page that stops answering is a performance warning', async () => {
  const flag = 'evt_01M9EA0HV2J7V3W5X8Y9Z0A1B2'
  const evidence = { kind: 'browser.evidence', ts: at(2), level: 'info', src: 'panel', panel: 'made-up-browser', msg: "A flagged browser panel's recent page evidence.", data: {
    flag, host: 'video.example',
    console: [{ ago: 9000, level: 'warning', text: 'Made-up slow warning' }, { ago: 8000, level: 'error', text: 'Made-up player error' }],
    requests: [{ ago: 31000, host: 'media.video.example', type: 'xhr', ms: 31000, pending: true }, { ago: 5000, host: 'cdn.video.example', type: 'media', status: 503, ms: 420 }],
    page: [{ ago: 40000, event: 'play' }, { ago: 31000, event: 'pause' }, { ago: 20000, event: 'unresponsive' }],
    media: [
      { ago: 31500, player: 1, kind: 'event', name: 'kSeek', value: 'time=184.2' },
      { ago: 31000, player: 1, kind: 'property', name: 'kBufferingState', value: 'BUFFERING_HAVE_NOTHING' },
      { ago: 6000, player: 1, kind: 'message', level: 'error', text: 'Made-up demuxer failure' },
      { ago: 5000, player: 1, kind: 'error', name: 'PipelineError', code: 3 },
    ],
    aborted: 4,
  } }
  const hang = (minutes) => ({ kind: 'browser.unresponsive', ts: at(minutes), level: 'warn', src: 'panel', panel: 'made-up-browser', fp: 'browser.unresponsive:page', msg: 'A browser page stopped responding.', data: { host: 'video.example' } })
  const flagged = { kind: 'user.flag', id: flag, ts: at(2), src: 'user', panel: 'made-up-browser', data: { note: 'Made-up: the video stopped after a seek' } }
  const { journal, done } = await madeUp('page-evidence', [hang(1), flagged, evidence, hang(3)])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /page evidence video\.example for flag `evt_01M9EA0HV2J7V3W5X8Y9Z0A1B2` · 1 console error, 1 warning · 1 failed request, 1 stuck, 4 cancelled · \*\*stuck\*\* media\.video\.example xhr open 31\.0 s · \*\*failed\*\* cdn\.video\.example media 503 after 0\.4 s · \*\*console\*\* "Made-up player error" · \*\*not responding\*\* · last pause 31\.0 s before · \*\*media\*\* "Made-up demuxer failure", PipelineError 3 · media last kBufferingState BUFFERING\\_HAVE\\_NOTHING 31\.0 s before/)
    assert.match(shown, /\*\*page not responding\*\* video\.example/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.key.startsWith('flag:') ? 'flag' : f.key, f.tag, f.type, f.instances]).sort(), [['browser.unresponsive:page', 'WARN', 'performance', 2], ['flag', 'FLAG', 'user-report', 1]])
    // The evidence is one of its flag's events, and shows with the flags.
    const flagFinding = found.find((f) => f.tag === 'FLAG')
    assert.equal(flagFinding.events.length, 2)
    assert.match(run(['show', journal, '--flags']).stdout, /page evidence video\.example for flag/)
  } finally { done() }
})

// --- lag evidence: slow frames, CPU profiles and a flag's last minute (REQ-072, REQ-075) --------

test('T-U-24.3.20 slow frames read as their counts, longest scripts and panels, are one performance warning, and carry the profile they started with its functions', async () => {
  const slowId = 'evt_01M9FASJ2B7Q4W8E5R6T7Y8V9H'
  const slow = { kind: 'app.slowframe', id: slowId, ts: at(1), level: 'warn', src: 'app', fp: 'app.slowframe:window:src.renderer.made-up.Board.tsx:layoutCards', msg: 'A window or the main process was slow to respond.', data: {
    process: 'window', frames: 4, totalMs: 1310, longestMs: 520, layoutMs: 140,
    scripts: [{ file: 'src/renderer/made-up/Board.tsx', fn: 'layoutCards', ms: 310 }, { file: 'src/renderer/made-up/store.ts', fn: 'applyPatch', ms: 120 }],
    panels: { editor: 2, terminal: 1 },
  } }
  const { id: _first, ...rest } = slow
  const again = { ...rest, ts: at(3) }
  const main = { kind: 'app.slowframe', ts: at(4), level: 'warn', src: 'app', fp: 'app.slowframe:main:unattributed', msg: 'A window or the main process was slow to respond.', data: { process: 'main', frames: 3, totalMs: 1120, longestMs: 420, scripts: [] } }
  const profile = { kind: 'app.profile', ts: at(2), level: 'info', src: 'app', msg: 'A short CPU profile was taken.', data: {
    process: 'window', trigger: 'repeat', ms: 10000, samples: 1002, cause: slowId, file: '2026-12-09/window-150100-1.cpuprofile',
    top: [
      { fn: 'layoutCards', file: 'src/renderer/made-up/Board.tsx', line: 212, pct: 28.4 },
      { fn: 'readIndex', file: 'dist/main/index.js', line: 4410, col: 17, pct: 9.1 },
      { fn: '(garbage collector)', file: '', line: 0, pct: 6.2 },
      { fn: 'a', file: 'src/a.ts', line: 1, pct: 1 }, { fn: 'b', file: 'src/b.ts', line: 1, pct: 1 }, { fn: 'c', file: 'src/c.ts', line: 1, pct: 1 },
    ],
  } }
  const { journal, done } = await madeUp('slow-frames', [slow, profile, again, main])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /window slow · 4 frames, 1\.3 s, longest 0\.5 s · layout 0\.1 s · `src\/renderer\/made-up\/Board\.tsx` layoutCards 0\.3 s, `src\/renderer\/made-up\/store\.ts` applyPatch 0\.1 s · on screen editor 2, terminal 1/)
    assert.match(shown, /main process slow · 3 stalls, 1\.1 s, longest 0\.4 s/)
    assert.match(shown, /CPU profile of the window \(repeat\) · 10\.0 s, 1002 samples · for `evt_01M9FASJ2B7Q4W8E5R6T7Y8V9H` · layoutCards `src\/renderer\/made-up\/Board\.tsx:212` 28\.4%, readIndex `dist\/main\/index\.js:4410:17` 9\.1%, \(garbage collector\) 6\.2%, \+3 more · \[evidence\/2026-12-09\/window-150100-1\.cpuprofile\]\([^)]*evidence\/2026-12-09\/window-150100-1\.cpuprofile\)/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.key, f.tag, f.type, f.instances]).sort(), [
      ['app.slowframe:main:unattributed', 'WARN', 'performance', 1],
      ['app.slowframe:window:src.renderer.made-up.Board.tsx:layoutCards', 'WARN', 'performance', 2],
    ])
    // The profile is one of the events of the slow frames that started it, not a finding.
    const window = found.find((f) => f.key.startsWith('app.slowframe:window'))
    assert.equal(window.events.length, 3)
    // Showing the finding's events shows its profile with them.
    const detail = run(['show', journal, '--finding', window.id]).stdout
    assert.match(detail, /CPU profile of the window \(repeat\)[^\n]*layoutCards `src\/renderer\/made-up\/Board\.tsx:212` 28\.4%/)
    assert.match(run(['summary', journal]).stdout, /performance/)
  } finally { done() }
})

test('T-U-24.3.20 a flag\'s lag evidence reads as its last minute, goes with its flag, and so do the profiles the flag started', async () => {
  const flag = 'evt_01M9FATB4N5M6Q7W8E9R0T1Y2S'
  const flagged = { kind: 'user.flag', id: flag, ts: at(2), src: 'user', data: { note: 'Made-up: the board lags' } }
  const evidence = { kind: 'perf.evidence', ts: at(2), level: 'info', src: 'app', msg: "A flag's recent lag evidence.", data: {
    flag, frames: [
      { ago: 41700, process: 'window', ms: 520, layoutMs: 140, file: 'src/renderer/made-up/Board.tsx', fn: 'layoutCards' },
      { ago: 30000, process: 'window', ms: 240 },
      { ago: 12000, process: 'main', ms: 430 },
    ], counters: [{ ago: 10000, what: 'ipc', name: 'made-up:read', count: 40 }], perf: [], dropped: 2,
  } }
  const profile = { kind: 'app.profile', ts: at(3), level: 'info', src: 'app', msg: 'A short CPU profile was taken.', data: {
    process: 'main', trigger: 'flag', ms: 10000, samples: 990, cause: flag, top: [{ fn: 'readIndex', file: 'dist/main/index.js', line: 4410, col: 17, pct: 9.1 }],
  } }
  const { journal, done } = await madeUp('lag-evidence', [flagged, evidence, profile])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /lag evidence for flag `evt_01M9FATB4N5M6Q7W8E9R0T1Y2S` · 2 slow frames, 1 stall in the last minute · longest 0\.5 s layoutCards `src\/renderer\/made-up\/Board\.tsx` · 1 counter, 0 process samples · most ipc `made-up:read` 40 · 2 older dropped/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.tag, f.events.length]), [['FLAG', 3]])
    const withFlags = run(['show', journal, '--flags']).stdout
    assert.match(withFlags, /lag evidence for flag/)
    assert.match(withFlags, /CPU profile of the main process \(flag\)/)
  } finally { done() }
})

// --- work storms, process samples, memory growth and a busy process (REQ-073, REQ-074) ---------

test('T-U-24.3.16 a work storm reads as what was repeated, how often and what came with it, and is one performance warning', async () => {
  const storm = { kind: 'app.storm', ts: at(1), level: 'warn', src: 'app', fp: 'app.storm:ipc:made-up:sync', msg: 'The same work was done far too often.', data: {
    what: 'ipc', name: 'made-up:sync', count: 640, windowMs: 10000, bytes: 5420000, ms: 180, process: 'main',
    alongside: [{ what: 'render', name: 'SyntheticList', count: 610 }, { what: 'store', name: 'syntheticStore', count: 320 }],
  } }
  const again = { ...storm, ts: at(3), data: { ...storm.data, count: 700, repeats: 4 } }
  const file = { kind: 'app.storm', ts: at(4), level: 'warn', src: 'app', fp: 'app.storm:file:board-card', msg: 'The same work was done far too often.', data: { what: 'file', name: 'board card', count: 75, windowMs: 10000, process: 'main' } }
  const { journal, done } = await madeUp('work-storms', [storm, again, file])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /storm of ipc `made-up:sync` · 640 in 10\.0 s in main · 5\.2 MB, 0\.2 s · alongside render `SyntheticList` 610, store `syntheticStore` 320/)
    assert.match(shown, /storm of ipc `made-up:sync` · 700 in 10\.0 s[^\n]* · ×4/)
    assert.match(shown, /storm of file `board card` · 75 in 10\.0 s in main/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.key, f.tag, f.type, f.instances, f.occurrences]).sort(), [
      ['app.storm:file:board-card', 'WARN', 'performance', 1, 1],
      ['app.storm:ipc:made-up:sync', 'WARN', 'performance', 2, 5],
    ])
  } finally { done() }
})

test('T-U-24.3.17 process samples read as their processes and what is open, and the summary gives one performance line, not every sample', async () => {
  const perf = (minutes, windowCpu, mainMb) => ({ kind: 'app.perf', ts: at(minutes), level: 'info', src: 'app', msg: 'CPU and memory of each process, and what is open.', data: {
    procs: [
      { type: 'window', cpu: windowCpu, rssMb: 610, heapMb: 240 },
      { type: 'main', cpu: 6.2, rssMb: mainMb, heapMb: 180 },
      { type: 'gpu', cpu: 3.1, rssMb: 190 },
      { type: 'page', name: 'example.com', cpu: 1.4, rssMb: 160 },
    ],
    counts: { windows: 1, panels: { editor: 2, terminal: 1 }, terminals: 1, chats: 2, agents: 1, workspaces: 1 },
  } })
  const { journal, done } = await madeUp('process-samples', [perf(0, 11.5, 420), perf(5, 42.5, 450), perf(10, 9, 470)])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /processes · window 11\.5% 610 MB, main 6\.2% 420 MB, gpu 3\.1% 190 MB, \+1 more · 1 window, 3 panels, 1 terminal, 2 chats, 1 agent running, 1 workspace/)
    const summary = run(['summary', journal]).stdout
    assert.match(summary, /^Performance +3 process samples · busiest window 42\.5% · largest window 610 MB$/m)
    assert.equal(summary.match(/process sample/g).length, 1)
    // Samples are information, never a finding.
    assert.equal(lines(run(['findings', journal, '--format', 'jsonl'])).length, 0)
    assert.equal(JSON.parse(run(['summary', journal, '--format', 'jsonl']).stdout).performance.samples, 3)
  } finally { done() }
})

test('T-U-24.3.18 memory growth reads as its rise and what was allocating, a busy process as its CPU, both performance warnings, and the busy process carries its profile', async () => {
  const busyId = 'evt_01M9FB0C1D2E3F4G5H6J7K8M9N'
  const growth = { kind: 'app.memory.growth', ts: at(1), level: 'warn', src: 'app', fp: 'app.memory.growth:main', msg: "A process's memory kept growing.", data: {
    process: 'main', fromMb: 410, toMb: 640, overMin: 120, samples: [{ ago: 7200000, mb: 410 }, { ago: 0, mb: 640 }],
    allocation: {
      top: [{ fn: 'cacheRows', file: 'src/main/made-up/rowCache.ts', line: 42, mb: 96.4 }, { fn: 'parseIndex', file: 'src/main/made-up/index.ts', line: 118, mb: 21.2 }],
      types: [{ name: 'old_space', mb: 512 }, { name: 'large_object_space', mb: 88 }],
    },
  } }
  const bare = { kind: 'app.memory.growth', ts: at(2), level: 'warn', src: 'app', fp: 'app.memory.growth:gpu', msg: "A process's memory kept growing.", data: { process: 'gpu', fromMb: 300, toMb: 520, overMin: 120, samples: [{ ago: 7200000, mb: 300 }, { ago: 0, mb: 520 }] } }
  const busy = { kind: 'app.cpu.busy', id: busyId, ts: at(3), level: 'warn', src: 'app', fp: 'app.cpu.busy:extension', msg: 'A process kept a processor core busy.', data: { process: 'extension', name: 'made-up-extension', cpu: 97.2, ms: 30000 } }
  const profile = { kind: 'app.profile', ts: at(4), level: 'info', src: 'app', msg: 'A short CPU profile was taken.', data: { process: 'window', trigger: 'cpu', ms: 10000, samples: 990, cause: busyId, top: [{ fn: 'spin', file: 'src/made-up/spin.ts', line: 7, pct: 61 }] } }
  const { journal, done } = await madeUp('growth-and-busy', [growth, bare, busy, profile])
  try {
    const shown = run(['show', journal]).stdout
    assert.match(shown, /main process memory grew 410 → 640 MB over 2 h · allocating cacheRows `src\/main\/made-up\/rowCache\.ts:42` 96\.4 MB, parseIndex `src\/main\/made-up\/index\.ts:118` 21\.2 MB · held `old_space` 512 MB, `large_object_space` 88 MB/)
    assert.match(shown, /gpu memory grew 300 → 520 MB over 2 h · no allocation sample/)
    assert.match(shown, /extension `made-up-extension` busy · 97\.2% of a core for 30\.0 s/)
    const found = lines(run(['findings', journal, '--format', 'jsonl'])).map((x) => x.finding)
    assert.deepEqual(found.map((f) => [f.key, f.tag, f.type]).sort(), [
      ['app.cpu.busy:extension', 'WARN', 'performance'],
      ['app.memory.growth:gpu', 'WARN', 'performance'],
      ['app.memory.growth:main', 'WARN', 'performance'],
    ])
    assert.equal(found.find((f) => f.key === 'app.cpu.busy:extension').events.length, 2)
    assert.match(run(['summary', journal]).stdout, /^Performance +2 memory growths · 1 busy process$/m)
  } finally { done() }
})

test('T-U-24.3.19 a flag\'s lag evidence names its largest counter and its busiest process', async () => {
  const flag = 'evt_01M9FB1D2E3F4G5H6J7K8M9N0P'
  const flagged = { kind: 'user.flag', id: flag, ts: at(2), src: 'user', data: { note: 'Made-up: typing lags' } }
  const evidence = { kind: 'perf.evidence', ts: at(2), level: 'info', src: 'app', msg: "A flag's recent lag evidence.", data: {
    flag, frames: [],
    counters: [{ ago: 20000, what: 'ipc', name: 'made-up:read', count: 40 }, { ago: 10000, what: 'render', name: 'SyntheticList', count: 260 }, { ago: 10000, what: 'file', name: 'board card', count: 9, op: 'write' }],
    perf: [{ ago: 4000, type: 'main', cpu: 12, rssMb: 400 }, { ago: 4000, type: 'window', cpu: 88.5, rssMb: 700, heapMb: 300 }],
  } }
  const { journal, done } = await madeUp('lag-evidence-work', [flagged, evidence])
  try {
    assert.match(run(['show', journal]).stdout, /3 counters, 2 process samples · most render `SyntheticList` 260 · busiest window 88\.5% 700 MB/)
  } finally { done() }
})
