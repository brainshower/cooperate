// E2E status — case coverage, requirement provenance and review evidence
// NO-TRACE: Contributor tooling for the E2E traceability status command.
import { readHeader } from './e2e-trace-check.mjs'
import { describe, expect, it, test } from 'vitest'
import {
  buildStatus, CONFIG, formatJsonl, formatTable, laneOf, parseArgs, parseList, parseRegister, parseResults, parseTsc,
  planKey, planKeyIndex, selectTests, testRanges,
} from './e2eStatus.mjs'

// ---- synthetic inputs (no real data) ----------------------------------------

const PLAN_A = '/plans/phase-1/Reading Test Plan.md'
const PLAN_B = '/plans/phase-13/Canvas Test Plan.md'
const plans = {
  [PLAN_A]: [
    '## REQ-026 jars', '| Test ID | File | Description |', '|---|---|---|',
    '| T-E-008 | `e2e/jars.spec.ts` | cookies do not cross |',
    '| T-E-009 | `e2e/jars.spec.ts` | storage does not cross |',
    '| T-E-011 | `e2e/other.spec.ts` | survives a restart |',
  ].join('\n'),
  [PLAN_B]: ['## REQ-026 hover', '| T-E-008 | `e2e/canvas.spec.ts` | fit then navigate |'].join('\n'),
}
const priv = (register = null) => ({ planIndex: Object.keys(plans), readPlan: (p) => plans[p], register })

const REQ_OK = "{ annotation: [{ type: 'requirement', description: 'REQ-026: When the user signs in twice, the browser shall keep the two cookie jars apart.' }] }"
/** A spec whose tests sit at known lines: T-E-008 at 6–10, T-E-009 at 12–14. */
const jarsSpec = (plan = `docs/development/phase-1/Reading Test Plan.md`) => [
  '// Jars — cookie partitions — Phase 1 (REQ-026)', //   1
  `// Test Plan: ${plan} §5`, //                         2
  '// One app per test.', //                             3
  "import { test, expect } from '@playwright/test'", //  4
  '', //                                                 5
  `test('T-E-008 cookies do not cross', ${REQ_OK}, async ({ page }) => {`, // 6
  "  await page.click('#a')", //                         7
  '  // prose', //                                       8
  "  await expect(page).toHaveTitle('x')", //            9
  '})', //                                               10
  '', //                                                 11
  "test('T-E-009 storage does not cross', async ({ page }) => {", // 12
  "  await expect(page).toHaveTitle('y')", //            13
  '})', //                                               14
  '', //                                                 15
].join('\n')

const spec = (file, line, title, extra = {}) => ({ file, line, column: 1, title, ...extra })
const jarsTests = (annotations = {}) => [
  spec('jars.spec.ts', 6, 'T-E-008 cookies do not cross', { annotations: annotations[6] ?? [{ type: 'requirement', description: 'REQ-026: When the user signs in twice, the browser shall keep the two cookie jars apart.' }] }),
  spec('jars.spec.ts', 12, 'T-E-009 storage does not cross', { annotations: annotations[12] ?? [] }),
]

/** Playwright `--list --reporter=json` output for specs, optionally in a describe block. */
function listJson(specs) {
  const byFile = Map.groupBy(specs, (s) => s.file)
  const suites = [...byFile].map(([file, list]) => {
    const top = list.filter((s) => !s.describe)
    const inner = Map.groupBy(list.filter((s) => s.describe), (s) => s.describe)
    const asSpec = (s) => ({
      title: s.title, file, line: s.line, column: s.column ?? 1, tags: s.tags ?? [],
      tests: [{ annotations: s.annotations ?? [], status: 'skipped', results: [] }],
    })
    return {
      title: file, file, specs: top.map(asSpec),
      suites: [...inner].map(([title, l]) => ({ title, file, specs: l.map(asSpec), suites: [] })),
    }
  })
  return JSON.stringify({ config: {}, suites, errors: [] })
}

const baseInput = (over = {}) => {
  const tests = parseList([listJson(over.specs ?? jarsTests())])
  const sources = { 'jars.spec.ts': jarsSpec(), ...(over.sources ?? {}) }
  return {
    tests, selected: over.selected ?? tests,
    readSpec: (file) => sources[file],
    lint: over.lint ?? new Map(), types: over.types === undefined ? new Map() : over.types,
    priv: over.priv === undefined ? null : over.priv,
    results: over.results ?? null,
    testIds: over.testIds,
    options: over.options ?? {},
  }
}
const run = (over) => buildStatus(baseInput(over))
const fileRec = (records, file = 'e2e/jars.spec.ts') => records.find((r) => r.file === file)
const testRec = (records, line, file = 'e2e/jars.spec.ts') => fileRec(records, file).tests.find((t) => t.test === `${file}:${line}`)
const checks = (items) => items.map((i) => i.check)
const summary = (records) => records.at(-1)

test('fails status when an app ID collides with a reserved dynamic prefix', () => {
  const collision = { prefix: 'canvas-node-', owner: 'src/Canvas.tsx', file: 'src/Other.tsx', line: 5, id: 'canvas-node-static' }
  const options = { specs: [jarsTests()[0]], sources: { 'jars.spec.ts': jarsSpec('reading') } }
  expect(summary(run(options)).exit).toBe(0)
  const records = run({ ...options, testIds: { missing: [], unused: [], prefixCollisions: [collision] } })
  expect(records).toContainEqual({ testIdPrefixCollisions: [collision] })
  expect(summary(records).exit).toBe(1)
  expect(formatTable(records)).toContain('src/Other.tsx:5')
})

// ---- arguments ----------------------------------------------------------------

describe(parseArgs, () => {
  it('reads every selection form and they combine', () => {
    const args = parseArgs(['e2e/jars.spec.ts', 'e2e/board.spec.ts:58', '--family', 'agent', '--grep', 'cookies', '--list', 'a.json', '--list', 'b.json', '--results', 'r.json', '--context', '--verbose', '--table', '--no-types'])
    expect(args.ok).toBe(true)
    expect(args.selectors).toStrictEqual({ files: [{ file: 'jars.spec.ts' }, { file: 'board.spec.ts', line: 58 }], families: ['agent'], greps: ['cookies'], all: false })
    expect(args).toMatchObject({ lists: ['a.json', 'b.json'], results: 'r.json', context: true, verbose: true, table: true, types: false })
    expect(parseArgs(['--all'])).toMatchObject({ ok: true, selectors: { all: true }, types: true, context: false })
  })

  it('refuses no selection, an unknown option and an option without its value', () => {
    expect(parseArgs([])).toMatchObject({ ok: false, error: expect.stringMatching(/select/i) })
    expect(parseArgs(['--context'])).toMatchObject({ ok: false })
    expect(parseArgs(['--all', '--bogus'])).toMatchObject({ ok: false, error: expect.stringContaining('--bogus') })
    expect(parseArgs(['--family'])).toMatchObject({ ok: false, error: expect.stringContaining('--family') })
    expect(parseArgs(['e2e/x.spec.ts:abc'])).toMatchObject({ ok: false })
  })
})

// ---- list, lanes, keys, ranges ----------------------------------------------------

describe(parseList, () => {
  it('reads titles with their describe path, tags, annotations, covers and plan, merged across lists and sorted', () => {
    const a = listJson([
      spec('b.spec.ts', 3, 'T-E-002 second', { tags: ['perf'] }),
      spec('a.spec.ts', 9, 'T-E-001 inner', { describe: 'on macOS', annotations: [{ type: 'covers', description: 'T-E-004, T-E-005' }, { type: 'plan', description: 'X Test Plan.md' }] }),
    ])
    const b = listJson([spec('b.spec.ts', 3, 'T-E-002 second', { tags: ['perf'] }), spec('c.spec.ts', 1, 'T-E-003 engine')])
    const tests = parseList([a, b])
    expect(tests.map((t) => `${t.file}:${t.line}`)).toStrictEqual(['a.spec.ts:9', 'b.spec.ts:3', 'c.spec.ts:1'])
    expect(tests[0]).toMatchObject({ title: 'T-E-001 inner', fullTitle: 'on macOS › T-E-001 inner', covers: ['T-E-004', 'T-E-005'], plan: 'X Test Plan.md' })
    expect(tests[1].tags).toStrictEqual(['perf'])
  })

  it('keeps tests generated on one line apart by title', () => {
    const tests = parseList([listJson([spec('a.spec.ts', 4, 'T-E-001 in dark'), spec('a.spec.ts', 4, 'T-E-001 in light')])])
    expect(tests.map((t) => t.title)).toStrictEqual(['T-E-001 in dark', 'T-E-001 in light'])
  })
})

describe(laneOf, () => {
  it('puts each spec in the lane playwright.config.ts gives it', () => {
    expect(laneOf('perf-loop.spec.ts')).toBe('perf')
    expect(laneOf('perf-leak-panels.spec.ts')).toBe('profile')
    expect(laneOf('perf-profile-session.spec.ts')).toBe('profile')
    expect(laneOf('source-cli.spec.ts')).toBe('engine')
    expect(laneOf('jars.spec.ts')).toBe('default')
  })
})

describe('plan keys', () => {
  it('derives a key from the plan file name', () => {
    expect(planKey('/x/Map Panel Test Plan.md')).toBe('map-panel')
    expect(planKey('docs/y/Always-On Server Fixes Test Plan.md')).toBe('always-on-server-fixes')
    expect(planKey('Pinned Folders.md')).toBe('pinned-folders')
  })

  it('indexes keys both ways and reports two plans that would share a key', () => {
    const index = planKeyIndex(['/a/Map Panel Test Plan.md', '/b/Map panel Test Plan.md', PLAN_A])
    expect(index.byKey.get('reading')).toBe(PLAN_A)
    expect(index.keyOf.get(PLAN_A)).toBe('reading')
    expect(index.collisions).toStrictEqual([{ key: 'map-panel', plans: ['/a/Map Panel Test Plan.md', '/b/Map panel Test Plan.md'] }])
    expect(index.byKey.has('map-panel')).toBe(false)
  })
})

describe(testRanges, () => {
  it('finds the start and end line of each test call, including modifiers and generated tests', () => {
    expect(testRanges(jarsSpec())).toStrictEqual([{ line: 6, column: 1, endLine: 10 }, { line: 12, column: 1, endLine: 14 }])
    const loop = "for (const k of ['a', 'b']) {\n  test.skip(`T-E-001 ${k}`, async () => {\n    await x()\n  })\n}\ntest.describe('d', () => {\n  test('T-E-002 y', async () => {})\n})\n"
    expect(testRanges(loop)).toStrictEqual([{ line: 2, column: 3, endLine: 4 }, { line: 7, column: 3, endLine: 7 }])
  })
})

describe(selectTests, () => {
  const tests = () => parseList([listJson([
    ...jarsTests(),
    spec('agent-status.spec.ts', 3, 'T-E-001 shows the dot'),
    spec('agent.spec.ts', 3, 'T-E-002 opens'),
  ])])
  const read = (file) => (file === 'jars.spec.ts' ? jarsSpec() : "test('x', async () => {\n})\n\n")
  const sel = (selectors) => selectTests(tests(), { files: [], families: [], greps: [], all: false, ...selectors }, read)

  it('selects by file, by a line inside a test, by family, by title text, or all, and the forms combine', () => {
    expect(sel({ files: [{ file: 'jars.spec.ts' }] }).tests).toHaveLength(2)
    expect(sel({ files: [{ file: 'jars.spec.ts', line: 8 }] }).tests.map((t) => t.line)).toStrictEqual([6])
    expect(sel({ families: ['agent'] }).tests.map((t) => t.file)).toStrictEqual(['agent-status.spec.ts', 'agent.spec.ts'])
    expect(sel({ greps: ['STORAGE'] }).tests.map((t) => t.line)).toStrictEqual([12])
    expect(sel({ all: true }).tests).toHaveLength(4)
    expect(sel({ families: ['jars'], greps: ['opens'] }).tests).toHaveLength(3)
  })

  it('reports a file not in the list and a line inside no test', () => {
    expect(sel({ files: [{ file: 'nowhere.spec.ts' }] }).errors).toStrictEqual([expect.stringContaining('nowhere.spec.ts')])
    expect(sel({ files: [{ file: 'jars.spec.ts', line: 5 }] }).errors).toStrictEqual([expect.stringContaining('jars.spec.ts:5')])
  })
})

// ---- tool outputs ---------------------------------------------------------------

describe(parseTsc, () => {
  it('maps type errors to spec files under e2e/', () => {
    const out = "e2e/jars.spec.ts(9,11): error TS2345: Argument of type 'number' is not assignable.\ne2e/fixtures/board.ts(1,1): error TS1005: ';' expected.\nsrc/x.ts(2,2): error TS1: other\n  continued line\n"
    const map = parseTsc(out)
    expect(map.get('jars.spec.ts')).toStrictEqual([{ line: 9, message: "TS2345: Argument of type 'number' is not assignable." }])
    expect(map.get('fixtures/board.ts')).toHaveLength(1)
    expect(map.has('src/x.ts')).toBe(false)
  })
})

const REGISTER = [
  '# E2E Review Register', '', '## 3. Findings index', '', '## 4. Findings', '',
  '### E2E-001 — jars.spec.ts:6 — something', '', '| Field | Value |', '|---|---|', '| Type | Test fix |', '| Severity | Minor |', '| Status | Fixed |', '',
  '### E2E-002 — jars.spec.ts:6 — open one', '', '| Field | Value |', '|---|---|', '| Type | Test fix |', '| Severity | Major |', '| Status | Open |', '',
  '## 5. Tests', '', '### jars', '',
  '| File:line | Test | Case ID(s) | Objective | Verdict | Change made / finding |', '|---|---|---|---|---|---|',
  '| `jars.spec.ts:6` | T-E-008 cookies do not cross | T-E-008 | Cookies stay apart | Test fix | Batch 12: E2E-001, E2E-002. Batch 30 (Resolve): E2E-001 Fixed |',
  '| `jars.spec.ts:12` | T-E-009 storage does not cross | T-E-009 |  |  |  |',
  '| `jars.spec.ts:40` | T-E-010 gone | T-E-010 | x | Removed | Batch 5 |',
  '', '## 6. Later', '',
].join('\n')

describe(parseRegister, () => {
  it('reads §5 rows with the latest batch, and each finding\'s status', () => {
    const reg = parseRegister(REGISTER)
    expect(reg.rows).toStrictEqual([
      expect.objectContaining({ file: 'jars.spec.ts', title: 'T-E-008 cookies do not cross', verdict: 'Test fix', batch: 30 }),
      expect.objectContaining({ file: 'jars.spec.ts', title: 'T-E-009 storage does not cross', verdict: '', batch: null }),
      expect.objectContaining({ verdict: 'Removed' }),
    ])
    expect(reg.status.get('E2E-001')).toBe('Fixed')
    expect(reg.status.get('E2E-002')).toBe('Open')
  })
})

describe(parseResults, () => {
  it('reads each test\'s last result, with retries', () => {
    const results = JSON.stringify({ suites: [{ title: 'jars.spec.ts', file: 'jars.spec.ts', specs: [
      { title: 'T-E-008 cookies do not cross', file: 'jars.spec.ts', line: 6, tests: [{ status: 'flaky', results: [{ status: 'failed' }, { status: 'passed' }] }] },
      { title: 'T-E-009 storage does not cross', file: 'jars.spec.ts', line: 12, tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
      { title: 'T-E-010 x', file: 'jars.spec.ts', line: 20, tests: [{ status: 'unexpected', results: [{ status: 'failed' }] }] },
    ], suites: [] }] })
    const map = parseResults(results)
    expect(map.get('jars.spec.ts › T-E-008 cookies do not cross')).toBe('flaky (passed on retry 1)')
    expect(map.get('jars.spec.ts › T-E-009 storage does not cross')).toBe('passed')
    expect(map.get('jars.spec.ts › T-E-010 x')).toBe('failed')
  })
})

// ---- public checks ------------------------------------------------------------------

describe('buildStatus: public checks', () => {
  it('turns a Test Plan path into a plan-key fix that needs no judgment', () => {
    const file = fileRec(run())
    const item = file.fix.find((i) => i.check === 'header/plan-key')
    expect(item).toMatchObject({ rule: 'standard §1', at: 'e2e/jars.spec.ts:2', auto: true, do: 'replace with: // Test Plan: reading §5' })
  })

  it('keeps a list of sections with its plan, in path and in key form', () => {
    const sections = { 'jars.spec.ts': jarsSpec().replace('§5', '§5.1, §5.3') }
    expect(fileRec(run({ sources: sections })).fix.filter((i) => i.check === 'header/plan-key')).toStrictEqual([
      expect.objectContaining({ do: 'replace with: // Test Plan: reading §5.1, §5.3', auto: true }),
    ])
    const prose = { 'jars.spec.ts': jarsSpec().replace('§5', '§5.1, T-E-012 and T-E-013,') }
    expect(fileRec(run({ sources: prose })).fix.filter((i) => i.check === 'header/plan-key')).toStrictEqual([
      expect.objectContaining({ do: 'replace with: // Test Plan: reading §5.1, T-E-012 and T-E-013,', auto: true }),
    ])
    const keyed = { 'jars.spec.ts': jarsSpec('reading').replace('§5', '§5.1, §5.3') }
    expect(checks(fileRec(run({ sources: keyed, priv: priv() })).fix)).not.toContain('header/plan-key')
  })

  it('accepts a header already in key form: any well-formed key in public, a known key in private', () => {
    const keyed = { 'jars.spec.ts': jarsSpec('reading') }
    expect(checks(fileRec(run({ sources: keyed })).fix)).not.toContain('header/plan-key')
    const records = run({ sources: keyed, priv: priv() })
    expect(checks(fileRec(records).fix)).not.toContain('header/plan-key')
    // The trace check still resolves the file's IDs through the keyed plan.
    expect(checks(fileRec(records).fix)).not.toContain('trace/no-plan')
    expect(checks(testRec(records, 6).fix)).not.toContain('trace/id-missing')
    const unknown = run({ sources: { 'jars.spec.ts': jarsSpec('nowhere') }, priv: priv() })
    expect(fileRec(unknown).fix.find((i) => i.check === 'header/plan-key')).toMatchObject({ auto: false, problem: expect.stringContaining('nowhere') })
  })

  it('reports a missing or wrongly formed requirement annotation per test, and passes a template one', () => {
    const records = run({ specs: jarsTests({ 12: [{ type: 'requirement', description: 'REQ-026 the storage is separate' }] }) })
    expect(checks(testRec(records, 6).fix)).not.toContain('requirement/template')
    expect(testRec(records, 12).fix.find((i) => i.check === 'requirement/template')).toMatchObject({ rule: 'plan §5', at: 'e2e/jars.spec.ts:12', auto: false })
    const missing = run()
    expect(testRec(missing, 12).fix.find((i) => i.check === 'requirement/missing')).toMatchObject({ at: 'e2e/jars.spec.ts:12', auto: false })
  })

  it('asks a NO-TRACE file for a statement without requiring a private Plan', () => {
    const noTrace = '// NO-TRACE: repro for a focus bug\nimport { test } from "@playwright/test"\n\ntest(\'focus survives\', async () => {\n})\n'
    const records = run({ specs: [spec('repro.spec.ts', 4, 'focus survives', { annotations: [] })], sources: { 'repro.spec.ts': noTrace } })
    expect(checks(testRec(records, 4, 'e2e/repro.spec.ts').fix)).toStrictEqual(['requirement/missing'])
    expect(testRec(records, 4, 'e2e/repro.spec.ts').state).toBe('fix')
  })

  it('flags private doc paths except on the Test Plan line and in allowlisted files, and home-folder paths', () => {
    const leaky = jarsSpec().replace('// One app per test.', '// See docs/research/x.md and /Users/someone/notes; /home/.agents is fake')
    const records = run({ sources: { 'jars.spec.ts': leaky } })
    const file = fileRec(records)
    expect(file.fix.filter((i) => i.check === 'paths/private-docs').map((i) => i.at)).toStrictEqual(['e2e/jars.spec.ts:3'])
    expect(file.fix.filter((i) => i.check === 'paths/home').map((i) => i.at)).toStrictEqual(['e2e/jars.spec.ts:3'])
    const allowed = run({
      specs: [spec('pinned-folders.spec.ts', 6, 'T-E-008 cookies do not cross')],
      sources: { 'pinned-folders.spec.ts': leaky },
    })
    expect(checks(fileRec(allowed, 'e2e/pinned-folders.spec.ts').fix)).not.toContain('paths/private-docs')
  })

  it('checks the tier tag against the lane: perf and profile tests carry theirs, default tests carry neither', () => {
    const perfSpec = jarsSpec()
    const records = run({
      specs: [
        spec('perf-loop.spec.ts', 6, 'T-E-008 a', { tags: [] }), spec('perf-loop.spec.ts', 12, 'T-E-009 b', { tags: ['perf'] }),
        spec('jars.spec.ts', 6, 'T-E-008 c', { tags: ['profile'] }), spec('jars.spec.ts', 12, 'T-E-009 d', { tags: ['focus'] }),
      ],
      sources: { 'perf-loop.spec.ts': perfSpec },
    })
    expect(fileRec(records, 'e2e/perf-loop.spec.ts').fix.find((i) => i.check === 'tier/tag')).toMatchObject({ at: 'e2e/perf-loop.spec.ts:6', problem: expect.stringContaining('@perf') })
    expect(fileRec(records).fix.filter((i) => i.check === 'tier/tag')).toHaveLength(1)
    expect(testRec(records, 6, 'e2e/perf-loop.spec.ts').lane).toBe('perf')
  })

  it('assigns lint messages to the test whose lines hold them, otherwise to the file', () => {
    const lint = new Map([['jars.spec.ts', [
      { ruleId: 'playwright/no-raw-locators', line: 7, column: 3, message: 'Avoid raw locators', fixable: false },
      { ruleId: 'playwright/prefer-to-be', line: 13, column: 3, message: 'Use toBe', fixable: true },
      { ruleId: 'no-unused-vars', line: 4, column: 1, message: 'unused', fixable: false },
      { ruleId: 'e2e/case-id', line: 12, column: 6, message: 'Start the title with its case ID', fixable: false },
      { ruleId: 'e2e/purpose-header', messageId: 'incomplete', line: 1, column: 1, message: 'The header block is missing the Phase', fixable: false },
      { ruleId: null, line: 2, column: 1, message: 'Parsing error', fixable: false },
    ]]])
    const records = run({ lint })
    expect(checks(testRec(records, 6).fix)).toContain('lint/playwright/no-raw-locators')
    expect(testRec(records, 12).fix.find((i) => i.check === 'lint/playwright/prefer-to-be')).toMatchObject({ at: 'e2e/jars.spec.ts:13', auto: true })
    expect(testRec(records, 12).fix.find((i) => i.check === 'title/case-id')).toMatchObject({ rule: 'standard §2' })
    const file = fileRec(records)
    expect(checks(file.fix)).toStrictEqual(expect.arrayContaining(['lint/no-unused-vars', 'header/fields', 'lint/parse']))
    expect(checks(file.fix)).not.toContain('lint/e2e/purpose-header')
  })

  it('reports type errors on the file, and says when types were skipped', () => {
    const records = run({ types: new Map([['jars.spec.ts', [{ line: 9, message: 'TS2345: bad' }]]]) })
    expect(fileRec(records).fix.find((i) => i.check === 'types')).toMatchObject({ at: 'e2e/jars.spec.ts:9', problem: 'TS2345: bad' })
    expect(summary(run({ types: null }))).toMatchObject({ types: false })
  })

  it('a test with nothing to do is ok, its file takes the worst state, and the run exits 0 only when nothing is in fix', () => {
    const keyed = { 'jars.spec.ts': jarsSpec('reading') }
    const one = baseInput({ sources: keyed })
    one.selected = one.tests.filter((t) => t.line === 6)
    const records = buildStatus(one)
    expect(testRec(records, 6)).toMatchObject({ state: 'ok', fix: [], review: [] })
    expect(fileRec(records).state).toBe('ok')
    expect(fileRec(records).tests).toHaveLength(1)
    expect(summary(records)).toMatchObject({ summary: true, files: 1, tests: 1, fix: 0, review: 0, ok: 1, private: false, exit: 0 })
    const both = run({ sources: keyed })
    expect(fileRec(both).state).toBe('fix')
    expect(summary(both)).toMatchObject({ fix: 1, ok: 1, exit: 1 })
  })

  it('lists the passing checks only with --verbose', () => {
    expect(testRec(run(), 6).pass).toBeUndefined()
    expect(testRec(run({ options: { verbose: true } }), 6).pass).toContain('requirement')
  })
})

// ---- private checks -------------------------------------------------------------------

describe('buildStatus: private half', () => {
  const twoFiles = (over = {}) => run({
    specs: [...jarsTests(), spec('other.spec.ts', 6, 'T-E-009 also storage', { annotations: [] }), spec('other.spec.ts', 12, 'T-E-099 nowhere', { annotations: [] })],
    sources: { 'other.spec.ts': jarsSpec() },
    priv: priv(parseRegister(REGISTER)),
    ...over,
  })

  it('maps the trace check onto tests: an ID not in the plan, and a case two tests cover, naming the other', () => {
    const records = twoFiles()
    expect(testRec(records, 12, 'e2e/other.spec.ts').fix.find((i) => i.check === 'trace/id-missing')).toMatchObject({ at: 'e2e/other.spec.ts:12', problem: expect.stringContaining('T-E-099') })
    expect(testRec(records, 12).fix.find((i) => i.check === 'trace/case-duplicated')).toMatchObject({ problem: expect.stringContaining('e2e/other.spec.ts:6') })
    expect(testRec(records, 6, 'e2e/other.spec.ts').fix.find((i) => i.check === 'trace/case-duplicated')).toMatchObject({ problem: expect.stringContaining('e2e/jars.spec.ts:12') })
  })

  it('reports a file whose header names no plan', () => {
    const records = run({ sources: { 'jars.spec.ts': jarsSpec().replace(/^\/\/ Test Plan.*$/m, '// nothing') }, priv: priv() })
    expect(checks(fileRec(records).fix)).toContain('trace/no-plan')
  })

  it('writes a plan record for uncovered cases whose spec is selected, and exits 1', () => {
    const records = run({ priv: priv() })
    // T-E-011 is planned for other.spec.ts, which is not selected; canvas.spec.ts neither.
    expect(records.filter((r) => r.plan)).toStrictEqual([])
    const all = twoFiles({ specs: jarsTests().slice(0, 1), sources: {} })
    expect(all.filter((r) => r.plan)).toStrictEqual([{ plan: 'reading', uncovered: ['T-E-009'] }])
    expect(summary(all)).toMatchObject({ uncovered: 1, private: true, exit: 1 })
    // --all reports every uncovered case, even one planned for a spec no test lives in.
    const everything = run({ priv: priv(), options: { all: true } })
    expect(everything.filter((r) => r.plan)).toStrictEqual([{ plan: 'canvas', uncovered: ['T-E-008'] }, { plan: 'reading', uncovered: ['T-E-011'] }])
  })

  it('gives each test its judgment from the register and the last run', () => {
    const results = new Map([['jars.spec.ts › T-E-008 cookies do not cross', 'flaky (passed on retry 1)']])
    const records = twoFiles({ results })
    expect(testRec(records, 6).judgment).toStrictEqual({
      review: 'Test fix (batch 30)', round: 'earlier', changedSinceReview: null, breakIt: 'none',
      openFindings: ['E2E-002'], lastRun: 'flaky (passed on retry 1)', needs: ['fix-run', 'review'],
    })
    expect(testRec(records, 12).judgment).toMatchObject({ review: 'none', round: 'none', openFindings: [], lastRun: null, needs: ['review'] })
    expect(testRec(records, 6, 'e2e/other.spec.ts').judgment).toMatchObject({ review: 'none', round: 'none' })
    expect(testRec(records, 12).state).toBe('fix')
  })

  it('puts the plan case row in the record with --context', () => {
    const records = twoFiles({ options: { context: true } })
    expect(testRec(records, 6).context).toStrictEqual({ cases: [{ id: 'T-E-008', plan: 'reading', row: 'T-E-008 | `e2e/jars.spec.ts` | cookies do not cross' }] })
    expect(testRec(twoFiles(), 6).context).toBeUndefined()
  })

  it('reports plans that would share a key in the summary', () => {
    const clash = { ...plans, '/plans/x/reading Test Plan.md': '' }
    const records = run({ priv: { planIndex: Object.keys(clash), readPlan: (p) => clash[p], register: null } })
    expect(summary(records).keyCollisions).toStrictEqual([{ key: 'reading', plans: ['/plans/phase-1/Reading Test Plan.md', '/plans/x/reading Test Plan.md'] }])
    expect(fileRec(records).fix.find((i) => i.check === 'header/plan-key')).toMatchObject({ auto: false })
  })

  it('without the private docs gives no judgment and no plan records, and says so', () => {
    const records = run()
    expect(testRec(records, 6).judgment).toBeUndefined()
    expect(records.filter((r) => r.plan)).toStrictEqual([])
    expect(summary(records)).toMatchObject({ private: false })
  })
})

// ---- output ------------------------------------------------------------------------------

describe('output', () => {
  it('is the same bytes for the same tree, whatever order the inputs came in, summary last', () => {
    const forward = baseInput({ specs: [...jarsTests(), spec('a.spec.ts', 6, 'T-E-008 x')], sources: { 'a.spec.ts': jarsSpec() } })
    const backward = { ...forward, tests: [...forward.tests].reverse(), selected: [...forward.selected].reverse() }
    const a = formatJsonl(buildStatus(forward))
    expect(formatJsonl(buildStatus(backward))).toBe(a)
    const lines = a.trimEnd().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => l.file ?? l.family ?? 'summary')).toStrictEqual(['e2e/a.spec.ts', 'e2e/jars.spec.ts', 'a', 'jars', 'summary'])
    expect(Object.keys(lines[0])).toStrictEqual(['file', 'state', 'fix', 'review', 'tests'])
    expect(a.endsWith('\n')).toBe(true)
  })

  it('prints a compact table for people', () => {
    const table = formatTable(run({ priv: priv() }))
    expect(table).toContain('e2e/jars.spec.ts')
    expect(table).toMatch(/fix\s+e2e\/jars\.spec\.ts:12/)
    expect(table).toMatch(/exit 1/)
  })
})

describe('traceability regression checks', () => {
  it('reads and converts a plan citation wrapped onto a second line', () => {
    const first = 'docs/development/phase-1/Reading Test Plan.md'
    const second = 'docs/development/phase-13/Canvas Test Plan.md'
    const source = jarsSpec().replace(`Test Plan: ${first} §5`, `Test Plans: ${first} §5,\n// and ${second} §4`)
    expect(readHeader(source).plans).toStrictEqual([first, second])
    const records = run({ sources: { 'jars.spec.ts': source }, priv: priv() })
    expect(fileRec(records).fix).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'header/plan-key', do: 'replace with: // Test Plans: reading §5, canvas §4' }),
    ]))
    expect(checks(fileRec(records).fix)).not.toContain('paths/private-docs')
  })

  it('accepts the plain EARS requirement and rejects malformed variants', () => {
    for (const [description, valid] of [
      ['REQ-026: The browser shall keep storage isolated.', true],
      ['REQ-026: The browser should keep storage isolated.', false],
      ['REQ-026: When signing in, storage shall be isolated.', false],
    ]) {
      const records = run({ specs: jarsTests({ 12: [{ type: 'requirement', description }] }) })
      expect(checks(testRec(records, 12).fix).includes('requirement/template'), description).toBe(!valid)
    }
  })

  it('uses the same engine, profile and perf patterns as the Playwright config', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../playwright.config.ts', import.meta.url), 'utf8')
    const engine = source.match(/const engineSpecs = \[(.*?)\]\.map/)?.[1].match(/[\w-]+/g)
    const perf = source.match(/E2E_INCLUDE_PERF[^?]+\?\s*\[\]\s*:\s*\[(.*?)\]/)?.[1].match(/[\w-]+\.spec\.ts/g)
    const profile = source.match(/E2E_INCLUDE_PROFILE[^?]+\?\s*\[\]\s*:\s*\[(.*?)\]/)?.[1].match(/[\w-]+-\*\.spec\.ts/g)
    expect(CONFIG.lanes.engine).toStrictEqual(engine?.map((name) => `${name}.spec.ts`))
    expect(CONFIG.lanes.perf).toStrictEqual(perf)
    expect(CONFIG.lanes.profile.map((pattern) => pattern.source)).toStrictEqual(profile?.map((glob) => '^' + glob.replaceAll('.', '\\.').replace('*', '.*') + '$'))
  })

  it('includes every selected family and attributes uncovered cases by planned spec', () => {
    const specs = [jarsTests()[0], spec('other.spec.ts', 6, 'T-E-010 unrelated')]
    const records = run({ specs, priv: priv(), sources: { 'jars.spec.ts': jarsSpec('reading'), 'other.spec.ts': jarsSpec('reading') } })
    expect(records.filter((record) => record.family)).toStrictEqual([
      { family: 'jars', files: 1, tests: 1, fix: 0, review: 1, ok: 0, uncovered: 1 },
      { family: 'other', files: 1, tests: 1, fix: 1, review: 0, ok: 0, uncovered: 1 },
    ])
    expect(formatTable(records)).toContain('jars: 1 tests, ok 0, review 1, fix 0')
  })
})

describe('status review records', () => {
  it('compares body tokens instead of titles, annotations and comments', async () => {
    const { testBodyHash } = await import('./e2eStatus.mjs')
    const original = jarsSpec('reading')
    const edited = original.replace("'T-E-008 cookies do not cross'", "'T-E-008 stays separate'")
      .replace('// prose', '// a different comment').replace("'x')", "'x' )")
    const hash = testBodyHash(original, 6)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(testBodyHash(edited, 6)).toBe(hash)
    expect(testBodyHash(edited.replace("toHaveTitle('x' )", "toHaveTitle('y')"), 6)).not.toBe(hash)
  })

  it('reads current verdict, body hash, requirement hash and fixed break-it records', async () => {
    const { testBodyHash, contentHash } = await import('./e2eStatus.mjs')
    const hash = testBodyHash(jarsSpec('reading'), 6)
    const requirement = 'The browser keeps cookie jars separate.'
    const note = `Traceability review: ${hash}; Requirement confirmed: REQ-026 ${contentHash(requirement)}; Break-it: abc1234 src/browser.ts — share the jar`
    const register = parseRegister(REGISTER.replace(/Batch 12:.*E2E-001 Fixed/, note))
    const options = {
      specs: jarsTests().slice(0, 1),
      sources: { 'jars.spec.ts': jarsSpec('reading') },
      priv: { ...priv(register), requirementText: () => requirement },
    }
    expect(testRec(run(options), 6).judgment).toMatchObject({
      round: 'traceability', changedSinceReview: false, requirementChanged: false,
      breakIt: 'abc1234 src/browser.ts — share the jar', breakItCurrent: true,
    })
    const changed = {
      ...options,
      sources: { 'jars.spec.ts': jarsSpec('reading').replace("toHaveTitle('x')", "toHaveTitle('y')") },
      priv: { ...options.priv, requirementText: () => 'The browser shall use separate profiles.' },
    }
    expect(testRec(run(changed), 6).judgment).toMatchObject({
      changedSinceReview: true, requirementChanged: true, breakItCurrent: false,
    })
  })

  it('checks the explicit requirement source instead of an identically numbered requirement in the case plan', async () => {
    const { testBodyHash, contentHash } = await import('./e2eStatus.mjs')
    const source = jarsSpec('reading')
    const requirement = 'The browser shall display the selected pane.'
    const note = `Traceability review: ${testBodyHash(source, 6)}; Requirement confirmed: REQ-026 ${contentHash(requirement)}`
    const register = parseRegister(REGISTER.replace(/Batch 12:.*E2E-001 Fixed/, note))
    const spec = jarsTests({ 6: [
      { type: 'requirement', description: 'REQ-026: The browser shall display the selected pane.' },
      { type: 'requirement-source', description: 'REQ-026: canvas' },
    ] })[0]
    const options = {
      specs: [spec],
      sources: { 'jars.spec.ts': source },
      priv: {
        ...priv(register),
        requirementText: (_id, selectedPlans) => selectedPlans.includes(PLAN_B) ? requirement : 'The browser shall separate cookie jars.',
      },
    }

    const record = testRec(run({ ...options, options: { context: true } }), 6)

    expect(record.context.cases.map(({ plan }) => plan)).toStrictEqual(['reading'])
    expect(record.fix).toStrictEqual([])
    expect(record.judgment.requirementChanged).toBe(false)
  })

  it('reports an unknown requirement source even when the case plan has the same requirement number', () => {
    const spec = jarsTests({ 6: [
      ...jarsTests()[0].annotations,
      { type: 'requirement-source', description: 'REQ-026: absent' },
    ] })[0]

    const record = testRec(run({ specs: [spec], sources: { 'jars.spec.ts': jarsSpec('reading') }, priv: {
      ...priv(), requirementText: () => 'The browser shall separate cookie jars.',
    } }), 6)

    expect(checks(record.fix)).toContain('requirement/source')
  })

  it('drafts the criterion from the explicit source named for a borrowed requirement', () => {
    const spec = jarsTests({ 6: [
      { type: 'requirement', description: 'REQ-026: The browser shall display the selected pane.' },
      { type: 'requirement-source', description: 'REQ-026: canvas' },
    ] })[0]
    const caseRequirement = '## REQ-026 Jars\n\nAC1: The browser MUST keep cookie jars separate.'
    const borrowedRequirement = '## REQ-026 Panes\n\nAC1: The browser MUST display the selected pane.'
    const record = testRec(run({
      specs: [spec],
      sources: { 'jars.spec.ts': jarsSpec('reading') },
      options: { context: true },
      priv: {
        ...priv(),
        readPlan: (plan) => plans[plan].replace('cookies do not cross |', 'cookies do not cross (REQ-026 AC1) |'),
        readRequirements: (plan) => plan === PLAN_B ? borrowedRequirement : caseRequirement,
        requirementText: (_id, selectedPlans) => selectedPlans.includes(PLAN_B) ? borrowedRequirement : caseRequirement,
      },
    }), 6)

    expect(record.context.cases[0].drafts).toStrictEqual([
      { status: 'draft', requirement: 'REQ-026', criterion: 'AC1', statement: 'REQ-026: The browser shall display the selected pane.' },
    ])
  })

  it('treats a smell as a judgment and requires statements on NO-TRACE tests', () => {
    const records = run({
      specs: [spec('jars.spec.ts', 6, 'repro of a jar problem', { annotations: [] })],
      sources: { 'jars.spec.ts': jarsSpec('reading').replace(/^.*\n/, '// NO-TRACE: historic repro\n') },
      lint: new Map([['jars.spec.ts', [{ ruleId: 'e2e/negative-first', line: 7, message: 'Check a positive signal first' }]]]),
    })
    expect(checks(testRec(records, 6).fix)).toStrictEqual(['requirement/missing'])
    expect(checks(testRec(records, 6).review)).toStrictEqual(['smell/negative-first'])
  })
})

describe('--fix scope', () => {
  it('recognizes the opt-in flag and keeps fixes restricted to selected tests', async () => {
    const { selectedAutoEdits } = await import('./e2eStatus.mjs')
    expect(parseArgs(['--fix', 'jars.spec.ts:12'])).toMatchObject({ ok: true, fix: true })
    const source = jarsSpec('reading')
    const req = { test: 'e2e/jars.spec.ts:12', fix: [{ at: 'e2e/jars.spec.ts:13', auto: true }] }
    const lint = [
      { line: 7, fix: { range: [1, 2], text: 'a' } },
      { line: 13, fix: { range: [3, 4], text: 'b' } },
    ]
    expect(selectedAutoEdits({ source, record: { tests: [req], fix: [] }, lint })).toStrictEqual([lint[1].fix])
  })
})

test('ties earlier review rows to their review commit, with start as fallback', async () => {
  const { reviewedBodyHash } = await import('./e2eStatus.mjs')
  const register = parseRegister(REGISTER.replace('## 6. Later', [
    '## 6. Batch reports',
    '### Batch 30 — review',
    '- **Commit at start:** `abcdef1`',
    '- **Commit at review:** `abcdef2`',
  ].join('\n')))
  expect(register.rows[0].commit).toBe('abcdef2')
  const old = jarsSpec('reading').replace('// One app per test.\n', '// A comment\n// Another comment\n')
  const row = register.rows[0]
  const seen = []
  expect(reviewedBodyHash(row, (commit, file) => {
    seen.push({ commit, file })
    return old
  })).toMatch(/^[a-f0-9]{64}$/)
  expect(seen).toStrictEqual([{ commit: 'abcdef2', file: 'jars.spec.ts' }])
})

test('reports private docs dependencies from imported fixtures with their source location', () => {
  const input = baseInput()
  input.readSpec = () => jarsSpec('reading').replace("'@playwright/test'", "'./fixtures/cookies'")
  input.readFixture = (file) => ({
    'fixtures/cookies.ts': "import './helper'\n",
    'fixtures/helper.ts': "import './cookies'\nconst stored = resolve('../docs/development/sample.json')\n",
  })[file]
  expect(fileRec(buildStatus(input)).fix).toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ check: 'paths/private-docs', at: 'e2e/fixtures/helper.ts:2' }),
  ]))
})

test('marks a recorded break-it stale when its own commit contains a different test body', async () => {
  const { testBodyHash } = await import('./e2eStatus.mjs')
  const source = jarsSpec('reading')
  const recorded = testBodyHash(source, 6)
  const register = parseRegister(REGISTER.replace(/Batch 12:.*E2E-001 Fixed/, `Traceability review: ${recorded}; Break-it: abc1234 src/browser.ts — share the jar`))
  const records = run({
    specs: jarsTests().slice(0, 1),
    sources: { 'jars.spec.ts': source },
    priv: {
      ...priv(register),
      reviewBody: (row) => row.commit === 'abc1234' ? testBodyHash(source.replace("toHaveTitle('x')", "toHaveTitle('old')"), 6) : recorded,
    },
  })
  expect(testRec(records, 6).judgment).toMatchObject({
    changedSinceReview: false, breakItCurrent: false, needs: expect.arrayContaining(['break-it']),
  })
})

test('reports a failure across repeated Playwright results even when the first run passed', () => {
  const results = {
    suites: [{ file: 'jars.spec.ts', specs: [{
      file: 'jars.spec.ts', line: 6, title: 'T-E-008 cookies do not cross',
      tests: [
        { status: 'expected', results: [{ status: 'passed' }] },
        { status: 'unexpected', results: [{ status: 'failed' }] },
        { status: 'expected', results: [{ status: 'passed' }] },
      ],
    }] }],
  }
  expect(parseResults(JSON.stringify(results)).get('jars.spec.ts › T-E-008 cookies do not cross')).toBe('failed (2/3 passed)')
  const suite = results.suites[0]
  const [spec] = suite.specs
  suite.specs = spec.tests.map((test) => ({ ...spec, tests: [test] }))
  expect(parseResults(JSON.stringify(results)).get('jars.spec.ts › T-E-008 cookies do not cross')).toBe('failed (2/3 passed)')
})
