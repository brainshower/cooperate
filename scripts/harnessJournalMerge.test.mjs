// Merge order (REQ-048 AC4-AC7; Research §5.7.3), checked against the generator's ground truth.
// Test Plan: optimization-capture §4.7.1
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FIX } from './harnessJournalTestHelpers.mjs'
import { readJournals, mergeEvents, applyClockOffsets } from './harness-journal.mjs'

const truth = JSON.parse(fs.readFileSync(path.join(FIX, 'truth.json'), 'utf8'))
const trueT = new Map(truth.order.map((x) => [x.id, x.trueT]))
const merged = (dirs, { correct = false } = {}) => {
  const ctx = readJournals(dirs.map((d) => path.join(FIX, d)))
  if (correct) applyClockOffsets(ctx)
  return [...mergeEvents(ctx)]
}
function inversions(items) {
  let n = 0, worst = 0
  const ids = items.map((x) => x.e.id)
  for (let i = 0; i < ids.length; i++) for (let k = i + 1; k < ids.length; k++) {
    const d = trueT.get(ids[i]) - trueT.get(ids[k])
    if (d > 0) { n++; worst = Math.max(worst, d) }
  }
  return { n, worst }
}

test('T-U-24.2.10 T-U-24.2.11 every parsed event appears once; the cut-off line is not among them', () => {
  const items = merged(['server', 'laptop'])
  const ids = items.map((x) => x.e.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(ids.length, truth.order.length)
  assert.deepEqual([...ids].sort(), truth.order.map((x) => x.id).sort())
  for (const c of truth.cutLines) assert.ok(!ids.includes(c.id))
})

test('T-U-24.2.10 within every run, seq order holds, even across the clock jump', () => {
  for (const order of [['server', 'laptop'], ['laptop', 'server']]) {
    const last = new Map()
    for (const x of merged(order)) {
      const prev = last.get(x.e.run) ?? 0
      assert.ok(x.e.seq > prev, `${x.e.run} seq ${x.e.seq} after ${prev}`)
      last.set(x.e.run, x.e.seq)
    }
  }
  assert.equal(truth.clocks.laptop.jumps.length, 1)
  const jumped = merged(['server', 'laptop']).filter((x) => x.jump)
  assert.equal(jumped.length, 1)
  assert.ok(Math.abs(jumped[0].jump - truth.clocks.laptop.jumps[0].deltaMs) <= 1000, `jump ${jumped[0].jump} ≈ ${truth.clocks.laptop.jumps[0].deltaMs}`)
})

test('T-U-24.2.10 ties: across journals by command-line order, within a journal by run id', () => {
  const cross = truth.ties.crossJournal[0]
  assert.ok(cross, 'the fixtures hold a cross-journal tie')
  const pos = (items, id) => items.findIndex((x) => x.e.id === id)
  const sl = merged(['server', 'laptop']), ls = merged(['laptop', 'server'])
  const serverId = sl.find((x) => x.e.id === cross.a || x.e.id === cross.b && x.journal.role === 'server')
  const [srv, lap] = sl.find((x) => x.e.id === cross.a).journal.role === 'server' ? [cross.a, cross.b] : [cross.b, cross.a]
  void serverId
  assert.ok(pos(sl, srv) < pos(sl, lap), 'server first when named first')
  assert.ok(pos(ls, lap) < pos(ls, srv), 'laptop first when named first')
  const within = truth.ties.withinJournal[0]
  const [ea, eb] = [sl.find((x) => x.e.id === within.a).e, sl.find((x) => x.e.id === within.b).e]
  const [first, second] = ea.run < eb.run ? [ea, eb] : [eb, ea]
  assert.ok(pos(sl, first.id) < pos(sl, second.id), 'lower run id first')
})

test('T-U-24.2.10 argument order changes only the order of events with equal ts', () => {
  const key = (items) => items.map((x) => x.t)
  const sl = merged(['server', 'laptop']), ls = merged(['laptop', 'server'])
  assert.deepEqual(key(sl), key(ls))
  const group = (items) => { const m = new Map(); for (const x of items) { if (!m.has(x.t)) m.set(x.t, []); m.get(x.t).push(x.e.id) } return [...m.values()].map((g) => g.sort().join()) }
  assert.deepEqual(group(sl), group(ls))
})

test('T-U-24.2.10 a folder named twice is read once', () => {
  assert.equal(merged(['laptop', 'laptop', 'server']).length, merged(['laptop', 'server']).length)
})

// Measured, not ideal: the spec'd merge (ts as written) misorders events within the server's
// 4.2 s skew and the laptop's 90 s clock jump. These numbers are the spike's evidence for Q2.
test('T-U-24.2.10 against the true order: spec merge, then with the median join offset (the default)', () => {
  const spec = inversions(merged(['server', 'laptop']))
  const corrected = inversions(merged(['server', 'laptop'], { correct: true }))
  assert.equal(spec.n, 26)
  assert.equal(corrected.n, 21)
  assert.ok(corrected.worst <= Math.abs(truth.clocks.laptop.jumps[0].deltaMs), 'what is left comes from the jump')
  // Without the jump's window, the corrected merge has no inversion at all.
  const jumpAt = Date.parse(truth.clocks.laptop.jumps[0].atTs)
  const outside = merged(['server', 'laptop'], { correct: true }).filter((x) => Math.abs(trueT.get(x.e.id) - jumpAt) > 10 * 60000)
  assert.equal(inversions(outside).n, 0)
  const specOutside = merged(['server', 'laptop']).filter((x) => Math.abs(trueT.get(x.e.id) - jumpAt) > 10 * 60000)
  assert.ok(inversions(specOutside).n > 0, 'the skew alone misorders the spec merge')
})

test('T-U-24.2.13 the export: span and actor scopes, and a window of 3 before and 1 after', async () => {
  const { parseCommandLine: parseArgs, selectEvents } = await import('./harness-journal.mjs')
  const ctx = readJournals(['server', 'laptop'].map((d) => path.join(FIX, d)))
  const all = [...mergeEvents(ctx)]
  const turn = all.find((x) => x.e.kind === 'agent.turn' && x.e.data.toolCalls > 3)
  const o = { ...parseArgs([]), spans: [turn.e.span] }
  const inTurn = [...selectEvents(ctx, o)]
  assert.ok(inTurn.length > turn.e.data.toolCalls && inTurn.every((x) => x.e.ref?.session === turn.e.ref.session))
  const actor = turn.e.actor
  assert.ok([...selectEvents(ctx, { ...parseArgs([]), actors: [actor] })].every((x) => x.e.actor === actor))
  const w = [...selectEvents(ctx, { ...parseArgs(['--flags']), window: { before: 3, after: 1 } })]
  assert.equal(w.filter((x) => x.match).length, 4)
  const first = w.findIndex((x) => x.match)
  assert.equal(first, 3, 'three events before the first flag')
})

test('T-U-24.2.13 the standalone reader has only built-ins and uses the injected file access', async () => {
  const reader = new URL('./harness-journal.mjs', import.meta.url)
  const text = fs.readFileSync(reader, 'utf8')
  const imports = [...text.matchAll(/^import\s+.+?\s+from\s+['"]([^'"]+)['"]/gm)].map(match => match[1])
  assert.ok(imports.length > 0)
  assert.ok(imports.every(name => name.startsWith('node:')))
  const module = await import('./harness-journal.mjs')
  for (const name of ['readJournals', 'mergeEvents', 'resolveRange', 'selectEvents', 'parseCommandLine', 'main']) {
    assert.equal(typeof module[name], 'function', name)
  }
  const requested = []
  const fsx = {
    ...fs,
    readFileSync(file, ...args) {
      requested.push(file)
      return fs.readFileSync(file, ...args)
    }
  }
  const context = module.readJournals([path.join(FIX, 'laptop')], { fs: fsx })
  assert.equal(context.journals[0].schemaVersion, 1)
  assert.ok(requested.some(file => file.endsWith('README.md')))
  assert.ok(requested.every(file => !file.includes(path.sep + 'index' + path.sep)))
})

// --- clock offsets and plain sorts, on small journals built here ----------------------------------

// A journal of one run: a run.start naming the computer (and the server's id for a server),
// then `events` at the given times.
function smallJournal(dir, { computer, role = 'computer', serverId, run, events }) {
  fs.mkdirSync(path.join(dir, 'runs', '2026-12-09'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'README.md'), '# Made-up journal\n\nSchema version: 1\n')
  const start = { kind: 'run.start', ts: '2026-12-09T15:00:00.000Z', data: { build: 'release', version: '0.24.0', computer, role, ...(serverId && { serverId }) } }
  const lines = [start, ...events].map((e, i) => JSON.stringify({ v: 1, id: e.id ?? `evt_01${run.slice(-6)}${String(i + 1).padStart(14, '0')}`, ts: e.ts, run, seq: i + 1, mono: Date.parse(e.ts) - Date.parse(start.ts), level: 'info', src: 'harness', msg: e.kind, ...e }))
  fs.writeFileSync(path.join(dir, 'runs', '2026-12-09', `${run}.jsonl`), lines.join('\n') + '\n')
  return dir
}
const joinAt = (ts, clockOffset) => ({ kind: 'ws.open', ts, ws: 'ws-made-up', data: { name: 'Made-up Board', remote: 'joined', server: 'srv_made_up', clockOffset } })
const tick = (ts) => ({ kind: 'log.info', ts, data: { message: ts } })

test('T-U-24.2.10 the server is moved by the median join offset: of two joins the lower; a null offset is ignored; the header says how many', async () => {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const dir = tmpDir('median-offset')
  try {
    const server = smallJournal(path.join(dir, 'server'), { computer: 'Made-up Server', role: 'server', serverId: 'srv_made_up', run: 'run_01MADEUPSERVER0000000SRV1', events: [tick('2026-12-09T15:10:00.000Z')] })
    const a = smallJournal(path.join(dir, 'a'), { computer: 'Made-up A', run: 'run_01MADEUPCOMPUTERA00000CA1', events: [joinAt('2026-12-09T15:01:00.000Z', 3000)] })
    const b = smallJournal(path.join(dir, 'b'), { computer: 'Made-up B', run: 'run_01MADEUPCOMPUTERB00000CB1', events: [joinAt('2026-12-09T15:02:00.000Z', 1000)] })
    const c = smallJournal(path.join(dir, 'c'), { computer: 'Made-up C', run: 'run_01MADEUPCOMPUTERC00000CC1', events: [joinAt('2026-12-09T15:03:00.000Z', null)] })
    const ctx = applyClockOffsets(readJournals([server, a, b, c]))
    assert.equal(ctx.clockOffsets[0], 1000, 'two joins: the lower of the two; the null one is not counted')
    assert.deepEqual(ctx.offsetNotes, ["Made-up Server (server)'s times are moved back 1.0 s, the median clock offset measured by the 2 joins in these journals."])
    const tickOut = [...mergeEvents(ctx)].find((x) => x.e.kind === 'log.info')
    assert.equal(tickOut.t, Date.parse('2026-12-09T15:10:00.000Z') - 1000)
    // A third join: the middle one of three.
    const d = smallJournal(path.join(dir, 'd'), { computer: 'Made-up D', run: 'run_01MADEUPCOMPUTERD00000CD1', events: [joinAt('2026-12-09T15:04:00.000Z', 2000)] })
    assert.equal(applyClockOffsets(readJournals([server, a, b, c, d])).clockOffsets[0], 2000)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T-U-24.2.10 two computers that are not joined are merged as written, with no offset and no note', async () => {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const dir = tmpDir('unjoined')
  try {
    const a = smallJournal(path.join(dir, 'a'), { computer: 'Made-up A', run: 'run_01MADEUPCOMPUTERA00000CA1', events: ['15:01', '15:03', '15:05'].map((m) => tick(`2026-12-09T${m}:00.000Z`)) })
    const b = smallJournal(path.join(dir, 'b'), { computer: 'Made-up B', run: 'run_01MADEUPCOMPUTERB00000CB1', events: ['15:02', '15:04'].map((m) => tick(`2026-12-09T${m}:00.000Z`)) })
    const ctx = applyClockOffsets(readJournals([a, b]))
    assert.deepEqual(ctx.clockOffsets, {})
    assert.deepEqual(ctx.offsetNotes, [])
    const out = [...mergeEvents(ctx)].filter((x) => x.e.kind === 'log.info')
    assert.deepEqual(out.map((x) => x.e.data.message.slice(11, 16)), ['15:01', '15:02', '15:03', '15:04', '15:05'])
    for (const x of out) assert.equal(x.t, Date.parse(x.e.ts))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// The checks a plain sort by ts must fail: seq order within every run (the laptop's clock jumps
// back) and the tie order across journals.
function mergeOrderProblems(items) {
  const problems = []
  const last = new Map()
  for (const x of items) {
    if ((last.get(x.e.run) ?? 0) > x.e.seq) problems.push(`${x.e.run} seq ${x.e.seq} after ${last.get(x.e.run)}`)
    last.set(x.e.run, Math.max(last.get(x.e.run) ?? 0, x.e.seq))
  }
  return problems
}

test('T-U-24.2.10 prove-fail: a plain sort by ts breaks seq order inside the run whose clock jumped; the merge does not', () => {
  const ctx = readJournals(['server', 'laptop'].map((d) => path.join(FIX, d)))
  const merge = [...mergeEvents(ctx)]
  assert.deepEqual(mergeOrderProblems(merge), [])
  const plain = [...merge].sort((x, y) => Date.parse(x.e.ts) - Date.parse(y.e.ts))
  assert.ok(mergeOrderProblems(plain).length > 0, 'a plain sort by ts fails the check')
})

test('T-U-24.2.11 a stale index/ changes nothing: the stream and every figure are read from the run files', async () => {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const { run } = await import('./harnessJournalTestCommands.mjs')
  const dir = tmpDir('stale-index')
  try {
    const copy = path.join(dir, 'laptop')
    fs.cpSync(path.join(FIX, 'laptop'), copy, { recursive: true })
    // Stale: every count wrong, a run that no longer exists, a fingerprint never seen.
    const indexFiles = fs.readdirSync(path.join(copy, 'index'), { recursive: true }).map((f) => path.join(copy, 'index', f)).filter((f) => f.endsWith('.jsonl'))
    assert.ok(indexFiles.length >= 3, indexFiles.join())
    for (const file of indexFiles) {
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      const stale = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? v + 97 : v])))
      stale.push({ id: 'run_01MADEUPGONE00000000000000', fp: 'log.error:made-up-stale', count: 9, session: 'ses_made-up-stale' })
      fs.writeFileSync(file, stale.map((r) => JSON.stringify(r)).join('\n') + '\n')
    }
    for (const args of [['summary'], ['summary', '--format', 'jsonl'], ['findings', '--format', 'jsonl'], ['show', '--format', 'jsonl']]) {
      const fresh = run([...args, 'fixtures/laptop']).stdout
      const stale = run([...args, copy]).stdout
      assert.equal(stale.split(copy).join('fixtures/laptop'), fresh, args.join(' '))
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// REQ-048 AC7 names README.md or schema/ (§5.4: the tool also reads schema/'s version).
test('T-U-24.2.11 a schema/ naming a newer version is reported as newer, even when the README does not', async () => {
  const { tmpDir } = await import('./harnessJournalTestHelpers.mjs')
  const { run } = await import('./harnessJournalTestCommands.mjs')
  const dir = tmpDir('schema-newer')
  try {
    const copy = path.join(dir, 'laptop')
    fs.cpSync(path.join(FIX, 'laptop'), copy, { recursive: true })
    const schemaFile = path.join(copy, 'schema', 'events.schema.json')
    const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'))
    schema['x-cooperate'].schemaVersion = 2
    fs.writeFileSync(schemaFile, JSON.stringify(schema))
    assert.match(fs.readFileSync(path.join(copy, 'README.md'), 'utf8'), /Schema version: 1/)
    const ctx = readJournals([copy])
    assert.equal(ctx.journals[0].newer, true)
    assert.equal(ctx.journals[0].schemaVersion, 2)
    const r = run(['summary', copy])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /schema 2 \(newer than this tool's 1\)/)
    assert.match(r.stderr, /schema 2 is newer than this tool's 1/)
    // The fixture as written (README and schema/ both 1) is not newer.
    assert.equal(readJournals([path.join(FIX, 'laptop')]).journals[0].newer, false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
