// Test Plans: optimization-capture §4.8.1, optimization-capture §4.8.2, optimization-capture §4.9.3, journal-improvements §3.1
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LAPTOP_HOME, SERVER_HOME, writeFixtures } from './harness-journal-fixture.mjs'
import { miniJournal } from './harnessJournalTestHelpers.mjs'
import {
  readJournals, applyClockOffsets, parseCommandLine, resolveRange, detectFindings, selectEvents, mergeEvents, nowOf, PATTERNS
} from './harness-journal.mjs'
import { chooseEpisodes, defaultOutput } from './harness-episodes.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

let scratch, pristine
const extractor = fileURLToPath(new URL('./harness-episodes.mjs', import.meta.url))
const reader = fileURLToPath(new URL('./harness-journal.mjs', import.meta.url))
const extractorSource = () => fs.readFileSync(extractor, 'utf8')

beforeAll(() => {
  scratch = makeTestTemp('harness-episodes-')
  pristine = path.join(scratch, 'pristine')
  writeFixtures(pristine)
  // A stand-in ssh: the fixture's remote runtime host is never contacted for real.
  fs.mkdirSync(path.join(scratch, 'bin'))
  fs.writeFileSync(path.join(scratch, 'bin', 'ssh'), '#!/bin/sh\necho "ssh: Could not resolve hostname synthetic" >&2\nexit 255\n', { mode: 0o755 })
})
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

// A fresh copy of the synthetic journals for one test, so tests can change them.
let copies = 0
function inputs() {
  const folder = path.join(scratch, `case-${++copies}`)
  fs.cpSync(pristine, path.join(folder, 'input'), { recursive: true, preserveTimestamps: true })
  return folder
}

const homes = ['--root', `${LAPTOP_HOME}=input/hosts/travel-laptop`, '--root', `${SERVER_HOME}=input/hosts/studio-mac`]

function run(cwd, ...args) {
  return spawnSync(process.execPath, [extractor, ...args], {
    cwd, encoding: 'utf8',
    env: { ...process.env, TZ: 'America/Chicago', PATH: path.join(scratch, 'bin') + path.delimiter + process.env.PATH }
  })
}
const both = (cwd, ...args) => run(cwd, 'input/server', 'input/laptop', ...args)

// Every file under a folder with its hash, to show nothing changed.
function tree(folder) {
  const out = {}
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else out[path.relative(folder, file)] = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
  }
  walk(folder)
  return out
}

// The journal tool's own view of the two journals, the way the extractor sets it up.
function toolView(folder, extra = []) {
  const ctx = readJournals([path.join(folder, 'input/server'), path.join(folder, 'input/laptop')])
  applyClockOffsets(ctx)
  const options = parseCommandLine(['show', 'x', ...extra])
  options.journals = ctx.journals.map(journal => journal.given)
  resolveRange(ctx, options, { now: nowOf({}, options.zone) })
  ctx.findings = detectFindings(ctx, options)
  const selected = [...selectEvents(ctx, options)]
  return { ctx, options, selected, chosen: chooseEpisodes(ctx, selected) }
}

// The evidence list of an episode: event ids in order, with lane and source time.
function evidence(text) {
  const part = text.slice(text.indexOf('## Evidence'))
  return [...part.matchAll(/^- \[(evt_[0-9A-Z]+)\]\(#evt_[0-9A-Z]+\) · lane `([^`]+)`(?: · source time (\S+))?$/gm)]
    .map(([, id, lane, source]) => ({ id, lane, source }))
}

// --- T-U-24.2.01: reading the journals, writing only to --out ---------------------------

test('T-U-24.2.01 a full run leaves both journals byte-identical and writes only under --out', () => {
  const folder = inputs()
  const before = tree(folder)
  const result = both(folder, '--out', 'episodes', ...homes)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toMatch(/^Wrote \d+ episodes to /)
  const after = tree(folder)
  const added = Object.keys(after).filter(file => !(file in before))
  expect(added.length).toBeGreaterThan(10)
  expect(added.filter(file => !file.startsWith('episodes' + path.sep))).toStrictEqual([])
  for (const [file, hash] of Object.entries(before)) expect(after[file], file).toBe(hash)
  // The bad line in the laptop journal is skipped and counted, as the tool counts it.
  expect(result.stderr).toMatch(/input\/laptop: skipped 1 line\(s\) that did not parse/)
})

test('T-U-24.2.01 refuses to write into a journal, a --root folder or a transcript folder', () => {
  const folder = inputs()
  const before = tree(folder)
  for (const [out, reason] of [
    ['input/server/runs', 'inside the journal input/server'],
    ['input/laptop', 'inside the journal input/laptop'],
    ['input/hosts/travel-laptop/episodes', 'inside the --root folder'],
    [`${LAPTOP_HOME}/Projects/orchard-notes/.cooperate/agent/sessions/--Users-robin-poc4-Projects-orchard-notes--/episodes`, 'inside the transcript folder']
  ]) {
    const result = both(folder, '--out', out, ...homes)
    expect(result.status, out).toBe(2)
    expect(result.stderr, out).toContain(reason)
  }
  expect(tree(folder)).toStrictEqual(before)
})

test('T-U-24.2.01 a newer schema version is read for the fields it knows and reported as newer', () => {
  const folder = inputs()
  const result = run(folder, 'input/newer', '--summary')
  expect(result.status, result.stderr).toBe(0)
  expect(result.stderr).toContain('input/newer: schema 2 is newer')
  const summary = JSON.parse(result.stdout)
  expect(summary.journals[0]).toMatchObject({ schemaVersion: 2, newer: true })
  expect(summary.events).toBeGreaterThan(0)
})

test('T-U-24.2.01 counts first from the index files, and rebuilds them in memory when stale or missing', () => {
  const folder = inputs()
  const index = path.join(folder, 'input/laptop/index/fingerprints.jsonl')
  const original = JSON.parse(both(folder, '--summary').stdout)
  expect(original.indexes.map(entry => entry.fresh)).toStrictEqual([true, true])
  const ranked = original.ranking
  expect(ranked.length).toBeGreaterThan(5)
  expect(ranked.map(entry => entry.count)).toStrictEqual([...ranked.map(entry => entry.count)].sort((a, b) => b - a))

  // The ranking is the index's: a count changed in a fresh index file shows in it.
  const lines = fs.readFileSync(index, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const planted = lines.map((line, n) => n === lines.length - 1 ? { ...line, count: 999 } : line)
  fs.writeFileSync(index, planted.map(line => JSON.stringify(line)).join('\n') + '\n')
  const fresh = JSON.parse(both(folder, '--summary').stdout)
  expect(fresh.ranking[0]).toMatchObject({ fp: lines.at(-1).fp })
  expect(fresh.ranking[0].count).toBeGreaterThanOrEqual(999)

  // Older than the newest run file: rebuilt from the runs, the planted count is gone.
  const old = new Date('2026-01-01T00:00:00Z')
  fs.utimesSync(index, old, old)
  const stale = both(folder, '--summary')
  expect(stale.stderr).toContain('input/laptop: indexes missing, stale or unreadable; rebuilt them in memory from the runs.')
  const rebuilt = JSON.parse(stale.stdout)
  expect(rebuilt.indexes.find(entry => entry.journal === 'input/laptop').fresh).toBe(false)
  expect(rebuilt.ranking).toStrictEqual(ranked)

  // Missing: the same rebuild, and the index folder stays missing.
  fs.rmSync(path.join(folder, 'input/laptop/index'), { recursive: true })
  const missing = JSON.parse(both(folder, '--summary').stdout)
  expect(missing.ranking).toStrictEqual(ranked)
  expect(fs.existsSync(path.join(folder, 'input/laptop/index'))).toBe(false)
})

// Checks on the extractor's source: what it imports and that it has no reader, merge,
// detector or threshold of its own (REQ-042 AC6, AC8; REQ-043 AC1, AC2).
function structureProblems(text) {
  const problems = []
  const imports = [...text.matchAll(/^import .* from '([^']+)'/gm)].map(match => match[1])
  for (const name of imports) if (!/^node:/.test(name) && !['./harness-journal.mjs', './harnessEpisodesRemote.mjs'].includes(name)) problems.push('imports ' + name)
  const toolImports = /import \{([^}]+)\} from '\.\/harness-journal\.mjs'/.exec(text)?.[1] ?? ''
  for (const name of ['readJournals', 'mergeEvents', 'applyClockOffsets', 'selectEvents', 'detectFindings', 'PATTERNS', 'LIMITS', 'diagnosisGap']) {
    if (!new RegExp(`\\b${name}\\b`).test(toolImports)) problems.push('does not import ' + name)
  }
  if (/readFileSync\([^)]*\brun\.file|createReadStream|node:readline|'runs'\s*\)/.test(text)) problems.push('reads run files itself')
  if (/\b(?:LIMITS|PATTERNS)\s*=|repeatCalls\s*:|slowToolMs\s*:|longTurnMs\s*:/.test(text)) problems.push('defines its own pattern thresholds')
  if (/\bfunction\s+(?:detect|merge|readEvents|parseLine)/i.test(text)) problems.push('defines its own detector or reader')
  if (/cooperate\s+(?:board|map|panel)|fetch\(|https?:\/\//.test(text)) problems.push('reaches CoOperate or the network')
  return problems
}

test('T-U-24.2.01 T-U-24.2.03 the extractor reads, merges and detects only through the journal tool (structure check)', () => {
  expect(structureProblems(extractorSource())).toStrictEqual([])
  const copiedLimits = extractorSource() + '\nconst LIMITS = { repeatCalls: 3, slowToolMs: 30000 }\n'
  expect(structureProblems(copiedLimits)).toContain('defines its own pattern thresholds')
  const ownReader = extractorSource() + "\nconst rows = fs.readFileSync(run.file, 'utf8').split('\\n').map(line => JSON.parse(line))\n"
  expect(structureProblems(ownReader)).toContain('reads run files itself')
  expect(structureProblems("import x from 'some-package'\n" + extractorSource())).toContain('imports some-package')
})

// --- T-U-24.2.02: transcript excerpts on this computer ---------------------------------

// The files an episode's "transcript:" lines link to, resolved from the output folder.
const transcriptLinks = (out, text) => [...text.matchAll(/^transcript: \[[^\]]*\]\(([^)\s]+)\)/gm)]
  .map(match => path.resolve(out, decodeURI(match[1].replace(/%29/g, ')'))))

test('T-U-24.2.02 excerpts come from a local transcript and from the archive copy of a deleted chat; a lost transcript says why', () => {
  const folder = inputs()
  const result = both(folder, '--out', 'episodes', ...homes)
  expect(result.status, result.stderr).toBe(0)
  const out = path.join(folder, 'episodes')
  const episodes = fs.readdirSync(out).map(name => fs.readFileSync(path.join(out, name), 'utf8'))
  // A local transcript under a made-up home, mapped with --root: linked and quoted.
  const local = episodes.filter(text => /^transcript: \[\/Users\/robin-poc4\/Projects\/orchard-notes\/[^\]]+\]\([^)]+\)$/m.test(text))
  expect(local.length).toBeGreaterThan(0)
  expect(local.some(text => text.includes('five blocks'))).toBe(true)
  // The attached chat was deleted after its transcript was copied into archive/.
  const archived = episodes.filter(text => text.includes('(archived copy; the chat was deleted)'))
  expect(archived.length).toBeGreaterThan(0)
  expect(archived.some(text => text.includes('Explain the frost table in this file.'))).toBe(true)
  const linked = [...local, ...archived].flatMap(text => transcriptLinks(out, text))
  expect(linked.some(file => file.includes(`${path.sep}archive${path.sep}`))).toBe(true)
  for (const file of linked) expect(fs.existsSync(file), file).toBe(true)
  // A chat whose archive copy failed: the episode says so in the tool's words; the run completed.
  expect(episodes.some(text => text.includes('transcript not readable here: the chat was deleted and its copy into archive/ failed (archive-folder-unwritable)'))).toBe(true)
})

// --- T-U-24.2.03 and T-U-24.2.04: which episodes ----------------------------------------

test('T-U-24.2.03 episodes are chosen by problem from the tool’s findings; a warning seen once is not', () => {
  const { ctx, selected, chosen } = toolView(inputs())
  const ids = new Set(chosen.map(finding => finding.id))
  const findings = ctx.findings.list
  // Recurring fingerprints, every flag, every diagnosis gap.
  for (const finding of findings.filter(finding => finding.occurrences >= 2 || finding.tag === 'FLAG' || finding.type === 'diagnosis-gap')) {
    expect(ids.has(finding.id) || chosen.some(entry => entry.id.startsWith(finding.id + '-')), finding.id).toBe(true)
  }
  expect(findings.filter(finding => finding.tag === 'FLAG')).toHaveLength(4)
  // Seen once at warning level, not a flag, crash or pattern: no episode.
  const once = findings.filter(finding => finding.tag === 'WARN' && finding.occurrences === 1)
  expect(once.length).toBeGreaterThan(3)
  for (const finding of once) expect(ids.has(finding.id), finding.id).toBe(false)
  // Every crash in an episode of its own, and every error-level event in some episode.
  const crashEvents = findings.filter(finding => finding.tag === 'CRASH').flatMap(finding => finding.events)
  expect(crashEvents.length).toBeGreaterThanOrEqual(5)
  for (const id of crashEvents) expect(chosen.filter(entry => entry.tag === 'CRASH' && entry.events.includes(id)).map(entry => entry.events.length)).toStrictEqual([1])
  const covered = new Set(chosen.flatMap(entry => entry.events))
  for (const { e } of selected.filter(item => item.e.level === 'error')) expect(covered.has(e.id), e.id).toBe(true)
})

test('T-U-24.2.03 a crash finding with several events becomes one episode per crash', () => {
  const { ctx, selected } = toolView(inputs())
  const crash = ctx.findings.list.find(finding => finding.tag === 'CRASH')
  const twin = { ...crash, events: [...crash.events, selected.find(item => !crash.events.includes(item.e.id)).e.id], occurrences: 2 }
  const split = chooseEpisodes({ ...ctx, findings: { ...ctx.findings, list: [twin] } }, selected).filter(entry => entry.tag === 'CRASH')
  expect(split.map(entry => entry.events)).toStrictEqual(twin.events.map(id => [id]))
  expect(new Set(split.map(entry => entry.id)).size).toBe(2)
})

test('T-U-24.2.04 each of the tool’s six patterns gets an episode, and the near misses do not', () => {
  const { ctx, selected, chosen } = toolView(inputs())
  const labels = new Set(chosen.map(finding => finding.label))
  for (const pattern of ['repeat-call', 'correction-after-tool', 'panel-reopened', 'reread-after-compaction', 'slow-tool', 'long-turn']) {
    expect(Object.hasOwn(PATTERNS, pattern), pattern).toBe(true)
    expect(labels.has(pattern), pattern).toBe(true)
  }
  const eventsOf = label => new Set(chosen.filter(finding => finding.label === label).flatMap(finding => finding.events))
  const call = (tool, match) => selected.filter(({ e }) => e.kind === 'agent.tool.call' && e.data?.tool === tool && match(e.data?.args ?? {})).map(({ e }) => e.id)
  // Each pattern's near miss: just under the slow threshold; the same read only twice; a
  // steer long after the last tool step; a file first read after the compaction.
  const nearMisses = [
    ['slow-tool', call('bash', args => args.command === 'npx tsc --noEmit')],
    ['repeat-call', call('read', args => args.path === 'notes/frost.md')],
    ['correction-after-tool', selected.filter(({ e }) => e.kind === 'user.steer' && e.ts.startsWith('2026-12-10')).map(({ e }) => e.id)],
    ['reread-after-compaction', call('read', args => args.path === 'notes/survey-2027.md')]
  ]
  for (const [label, ids] of nearMisses) {
    expect(ids.length, label).toBeGreaterThan(0)
    for (const id of ids) expect(eventsOf(label).has(id), `${label} ${id}`).toBe(false)
  }
  // An ordinary session: none of its events is the reason for any episode.
  const chosenEvents = new Set(chosen.flatMap(finding => finding.events))
  const sessions = new Map()
  for (const { e } of selected) if (e.ref?.session) sessions.set(e.ref.session, [...sessions.get(e.ref.session) ?? [], e.id])
  expect([...sessions.values()].some(ids => ids.every(id => !chosenEvents.has(id)))).toBe(true)
})

test('T-U-24.2.04 the two goal comparisons need two sessions with the same goal', () => {
  const folder = inputs()
  const none = toolView(folder).chosen.filter(finding => finding.id.startsWith('goal-'))
  expect(none).toStrictEqual([])
  const runFolder = path.join(folder, 'input/laptop/runs/2026-12-09')
  let starts = 0
  for (const name of fs.readdirSync(runFolder)) {
    const file = path.join(runFolder, name)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').map(line => {
      if (!line.includes('"kind":"agent.session.start"') || starts >= 2) return line
      const row = JSON.parse(line)
      row.data.goal = 'Compare two synthetic sessions'
      starts++
      return JSON.stringify(row)
    }).join('\n'))
  }
  expect(starts).toBe(2)
  const goals = toolView(folder).chosen.filter(finding => finding.id.startsWith('goal-'))
  expect(goals.map(finding => finding.id.replace(/-evt_.*/, '')).sort()).toStrictEqual(['goal-longest', 'goal-most-calls'])
  const result = both(folder, '--out', 'episodes', ...homes)
  expect(result.status, result.stderr).toBe(0)
  expect(fs.readdirSync(path.join(folder, 'episodes')).filter(name => name.startsWith('goal-'))).toHaveLength(2)
})

// --- T-U-24.2.05: what an episode holds -------------------------------------------------

test('T-U-24.2.05 an episode is the tool’s window around its event, in the tool’s order, with lanes and corrected source times', () => {
  const folder = inputs()
  const result = both(folder, '--out', 'episodes', ...homes)
  expect(result.status, result.stderr).toBe(0)
  const out = path.join(folder, 'episodes')
  const read = name => fs.readFileSync(path.join(out, name), 'utf8')
  const { ctx, options } = toolView(folder)
  const order = [...mergeEvents(ctx)].map(item => item.e.id)
  const byId = new Map([...mergeEvents(ctx)].map(item => [item.e.id, item]))

  // A flag: its window is selectEvents around it, 15 before and 10 after, on its panel.
  const flagFile = fs.readdirSync(out).find(name => name.startsWith('f-flag-'))
  const flagText = read(flagFile)
  const flagId = 'evt_' + /f-flag-evt-([0-9a-z]+)/.exec(flagFile)[1].toUpperCase()
  const flag = byId.get(flagId).e
  const expected = [...selectEvents(ctx, { ...options, aroundId: flag.id, hasMatch: true, window: { before: 15, after: 10 },
    multi: { ...options.multi, '--panel': [flag.panel] } })].map(item => item.e.id)
  expect(evidence(flagText).map(entry => entry.id)).toStrictEqual(expected)
  expect(flagText).toMatch(/^# /)
  expect(flagText).toMatch(/Finding: `[^`]+` · 1 occurrence\(s\) · versions /)
  expect(flagText).toContain(`<a id="${flag.id}"></a>`)

  // Every episode lists its events in the tool's merge order, each with the tool's lane.
  const lanes = new Map(execFileSync(process.execPath, [reader, 'show', 'input/server', 'input/laptop', '--format', 'jsonl'], { cwd: folder, encoding: 'utf8' })
    .split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.id).map(row => [row.id, row.merge.lane ?? 'unknown']))
  let mixed = 0
  let corrected = 0
  for (const name of fs.readdirSync(out).filter(file => file.endsWith('.md'))) {
    const list = evidence(read(name))
    expect(list.length, name).toBeGreaterThan(0)
    const positions = list.map(entry => order.indexOf(entry.id))
    expect(positions, name).toStrictEqual([...positions].sort((a, b) => a - b))
    for (const entry of list) expect(entry.lane, `${name} ${entry.id}`).toBe(lanes.get(entry.id))
    // Two journals on one stream.
    if (new Set(list.map(entry => byId.get(entry.id).journal.index)).size === 2) mixed++
    // A remote source time is the event's srcTs less the runtime's recorded clock offset.
    for (const entry of list.filter(entry => entry.source)) {
      const event = byId.get(entry.id).e
      expect(entry.source).toBe(new Date(Date.parse(event.srcTs) - 2350).toISOString())
      corrected++
    }
  }
  expect(mixed).toBeGreaterThan(0)
  expect(corrected).toBeGreaterThan(0)
})

test('T-U-24.2.05 --before and --after set the window; the default is 15 / 10', () => {
  const folder = inputs()
  const wide = both(folder, '--out', 'wide', ...homes)
  const narrow = both(folder, '--out', 'narrow', '--before', '2', '--after', '1', ...homes)
  expect(wide.status, wide.stderr).toBe(0)
  expect(narrow.status, narrow.stderr).toBe(0)
  const name = fs.readdirSync(path.join(folder, 'wide')).find(file => file.startsWith('f-flag-'))
  const all = evidence(fs.readFileSync(path.join(folder, 'wide', name), 'utf8')).map(entry => entry.id)
  const few = evidence(fs.readFileSync(path.join(folder, 'narrow', name), 'utf8')).map(entry => entry.id)
  expect(few.length).toBeLessThanOrEqual(4)
  expect(few.length).toBeLessThan(all.length)
  expect(all.join(' ')).toContain(few.join(' '))
  // Transcript excerpts follow the window: the narrow episode quotes less of the conversation.
  const quoted = text => (text.match(/^\s*- \d\d:\d\d:\d\d \*\*(?:person|agent)\*\*/gm) ?? []).length
  const wideText = fs.readFileSync(path.join(folder, 'wide', name), 'utf8')
  const narrowText = fs.readFileSync(path.join(folder, 'narrow', name), 'utf8')
  expect(quoted(wideText)).toBeGreaterThan(quoted(narrowText))
  for (const bad of [['--before', '-1'], ['--after', 'many'], ['--before']]) {
    const result = both(folder, '--summary', ...bad)
    expect(result.status, bad.join(' ')).toBe(2)
    expect(result.stderr).toMatch(/needs a number of steps/)
  }
})

test('T-U-24.3.05 episodes follow the tool: a type, Enter, read loop gets no repeat-call episode, reads in a row do', () => {
  let n = 0
  const at = () => new Date(Date.parse('2026-12-09T15:00:00.000Z') + ++n * 6000).toISOString()
  const call = (session, tool, args = {}) => ({ id: `evt_01TERMINAL${String(n + 1).padStart(15, '0')}`, kind: 'agent.tool.call', ts: at(), src: 'agent', ref: { session, toolCall: `call-${n}` }, data: { tool, ok: true, ms: 20, args } })
  const loop = []
  for (let i = 0; i < 5; i++) loop.push(call('ses_driving', 'terminal_type', { text: `echo made-up-${i}` }), call('ses_driving', 'terminal_press', { key: 'ENTER' }), call('ses_driving', 'terminal_read'))
  const reads = Array.from({ length: 5 }, () => call('ses_polling', 'terminal_read'))
  const folder = path.join(scratch, `terminal-${++copies}`)
  miniJournal(path.join(folder, 'made-up'), [...loop, ...reads])
  const result = run(folder, 'made-up', '--summary')
  expect(result.status, result.stderr).toBe(0)
  const repeats = JSON.parse(result.stdout).patterns.filter(entry => entry.pattern === 'repeat-call')
  expect(repeats.flatMap(entry => entry.events)).toStrictEqual(reads.map(e => e.id))
})

test('T-U-24.2.05 --summary prints the tool’s counts first and writes nothing', () => {
  const folder = inputs()
  const before = tree(folder)
  const result = both(folder, '--summary')
  expect(result.status, result.stderr).toBe(0)
  expect(tree(folder)).toStrictEqual(before)
  const summary = JSON.parse(result.stdout)
  const baseline = JSON.parse(execFileSync(process.execPath, [reader, 'summary', 'input/server', 'input/laptop', '--format', 'jsonl'],
    { cwd: folder, encoding: 'utf8' }))
  expect(summary.events).toBe(baseline.events)
  expect(summary.fingerprints).toStrictEqual(baseline.fingerprints)
  expect(summary.patterns.map(entry => entry.pattern).sort()).toStrictEqual(expect.arrayContaining(['long-turn', 'repeat-call', 'slow-tool']))
})

test('T-U-24.2.05 the default output folder is dated by the day in the chosen time zone', () => {
  const env = { JOURNAL_NOW: '2026-12-09T23:30:00-06:00' }
  const chicago = parseCommandLine(['show', 'x', '--tz', '-06:00']).zone
  const utc = parseCommandLine(['show', 'x', '--tz', 'utc']).zone
  expect(defaultOutput(env, chicago).split(path.sep).slice(-3)).toStrictEqual(['test-results', '2026-12-09', 'episodes'])
  expect(defaultOutput(env, utc).split(path.sep).slice(-2)).toStrictEqual(['2026-12-10', 'episodes'])
})

// --- T-U-24.2.08: the review ledger -----------------------------------------------------

test('T-U-24.2.08 --ledger is passed to the tool: each episode’s review state is the tool’s, and fixes are checked', () => {
  const folder = inputs()
  const ledger = path.join(folder, 'input/review/ledger.jsonl')
  const result = both(folder, '--out', 'episodes', '--ledger', ledger, ...homes)
  expect(result.status, result.stderr).toBe(0)
  const states = new Map(execFileSync(process.execPath, [reader, 'findings', 'input/server', 'input/laptop', '--ledger', ledger, '--format', 'jsonl'],
    { cwd: folder, encoding: 'utf8' }).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.finding)
    .map(row => [row.finding.id, row.finding.review?.state]))
  let marked = 0
  for (const name of fs.readdirSync(path.join(folder, 'episodes'))) {
    const state = /^Review state: (\S+)$/m.exec(fs.readFileSync(path.join(folder, 'episodes', name), 'utf8'))?.[1]
    const id = name.replace(/\.md$/, '')
    if (!states.has(id)) continue
    expect(state, id).toBe(states.get(id))
    marked++
  }
  expect(marked).toBeGreaterThan(10)
  expect([...states.values()]).toStrictEqual(expect.arrayContaining(['back', 'open', 'fixed']))
  // A fixed fingerprint not seen, or seen again, is a candidate for removing its guidance.
  expect(result.stderr).toContain('agent.tool.error:spawn_agent:fetch-failed: fixed fingerprint not seen in this range; check whether guidance can be removed.')
  expect(result.stderr).toMatch(/still seen after a fix; check whether the fix or guidance should be removed/)
  expect(result.stderr).not.toContain('fixed entry has no test')
})

test('T-U-24.2.08 a fixed entry without a test is reported, and an unknown status is reported', () => {
  const folder = inputs()
  const ledger = path.join(folder, 'input/review/ledger.jsonl')
  fs.appendFileSync(ledger, JSON.stringify({ fingerprint: 'agent.tool.error:read:no-such-file', status: 'fixed@0.25.0', date: '2026-12-11' }) + '\n')
  const untested = both(folder, '--summary', '--ledger', ledger)
  expect(untested.status, untested.stderr).toBe(0)
  expect(untested.stderr).toContain('agent.tool.error:read:no-such-file: fixed entry has no test.')
  fs.appendFileSync(ledger, JSON.stringify({ fingerprint: 'agent.tool.error:read:no-such-file', status: 'done', date: '2026-12-12' }) + '\n')
  const unknown = both(folder, '--summary', '--ledger', ledger)
  expect(unknown.status, unknown.stderr).toBe(0)
  expect(unknown.stderr).toMatch(/line \d+: unknown status "done"; the line is left out/)
})

test('T-U-24.3.06 episodes show a noted finding as noted, and one grown a lot since its note is reported', () => {
  let n = 0
  const warn = fp => ({ kind: 'log.warn', ts: new Date(Date.parse('2026-12-09T15:00:00.000Z') + ++n * 1000).toISOString(), level: 'warn', src: 'app', fp, data: { message: `Made-up warning ${fp}.` } })
  const folder = path.join(scratch, `noted-${++copies}`)
  miniJournal(path.join(folder, 'made-up'), [...Array.from({ length: 12 }, () => warn('log.warn:made-up-grown')), ...Array.from({ length: 3 }, () => warn('log.warn:made-up-env'))])
  const ledger = path.join(folder, 'ledger.jsonl')
  fs.writeFileSync(ledger, [
    { fingerprint: 'log.warn:made-up-grown', status: 'noted:user-workflow', date: '2026-12-09', count: 2 },
    { fingerprint: 'log.warn:made-up-env', status: 'noted:environment', date: '2026-12-09', count: 3 },
  ].map(line => JSON.stringify(line)).join('\n') + '\n')
  const result = run(folder, 'made-up', '--out', 'episodes', '--ledger', ledger)
  expect(result.status, result.stderr).toBe(0)
  const episodes = fs.readdirSync(path.join(folder, 'episodes')).map(name => fs.readFileSync(path.join(folder, 'episodes', name), 'utf8'))
  const of = fp => episodes.find(text => text.includes(`Finding: \`${fp}\``))
  expect(of('log.warn:made-up-env')).toMatch(/^Review state: noted$/m)
  expect(of('log.warn:made-up-grown')).toMatch(/^Review state: noted \(grown to 12 since its note of 2; look at it again\)$/m)
  expect(result.stderr).toContain('log.warn:made-up-grown: noted finding grew from 2 to 12; look at it again.')
  expect(result.stderr).not.toContain('log.warn:made-up-env:')
})

test('T-U-24.2.08 the extractor creates nothing in CoOperate', () => {
  expect(structureProblems(extractorSource())).not.toContain('reaches CoOperate or the network')
})
