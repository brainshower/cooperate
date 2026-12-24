// Unit test status — the checks and records behind `npm run test:unit:status`
// NO-TRACE: review tooling with no Test Plan; specified by the Unit Test Review Plan §6.2 and §6.4.
import { describe, expect, it } from 'vitest'
import {
  areaOf, baselineMarkdown, baselineRecords, bodyHash, buildRecord, caseIdIndex, testCarriers, diffBaseline, duplicateIds, formatTable,
  openFindings, parseArgs, parseRegister, parseResults, parseTsc, planProblems, smells, syncRegister,
} from './unitStatus.mjs'

const TEST = `// Locks — who may take a held lock
// Test Plan: lock-store §2.1
import { expect, it } from 'vitest'

// Requirement: REQ-012: When a second session asks, the lock store shall refuse it.
it('T-U-030 rejects a held lock', () => {
  expect(take('a')).toBe(false)
})
`

describe(parseArgs, () => {
  it('reads files, --all and the options', () => {
    expect(parseArgs(['src/a.test.ts', '--table', '--no-types', '--results', 'r.json', '--baseline', 'b.jsonl'])).toStrictEqual({
      ok: true, files: ['src/a.test.ts'], all: false, table: true, types: false, results: 'r.json', baseline: 'b.jsonl', syncRegister: false, writeBaseline: null,
    })
    expect(parseArgs(['--all', '--write-baseline', 'docs/baseline.jsonl'])).toMatchObject({ ok: true, writeBaseline: 'docs/baseline.jsonl' })
    expect(parseArgs(['--all', '--sync-register'])).toMatchObject({ ok: true, all: true, files: [], syncRegister: true, types: true })
  })

  it('refuses no selection, an unknown option and an option missing its value', () => {
    expect(parseArgs([])).toMatchObject({ ok: false, error: 'name one or more test files, or --all' })
    expect(parseArgs(['--fast', 'a.test.ts'])).toMatchObject({ ok: false, error: 'unknown option --fast' })
    expect(parseArgs(['a.test.ts', '--results'])).toMatchObject({ ok: false, error: '--results needs a file' })
  })
})

describe(bodyHash, () => {
  it('ignores ordinary comments, the header and layout', () => {
    const reworded = TEST.replace('// Locks — who may take a held lock', '// Locks — reworded')
      .replace('// Requirement:', '// Why: the store is shared.\n// Requirement:')
    const reflowed = TEST.replace("expect(take('a')).toBe(false)", "expect(take('a'))\n    .toBe(false)")
      .replace('the lock store shall refuse it.', '\n//   the lock store shall refuse it.')
    expect(bodyHash(reworded, 'a.test.ts')).toBe(bodyHash(TEST, 'a.test.ts'))
    expect(bodyHash(reflowed, 'a.test.ts')).toBe(bodyHash(TEST, 'a.test.ts'))
  })

  it('changes with the requirement statement and the Covers line, which the review confirmed', () => {
    expect(bodyHash(TEST.replace('REQ-012: When', 'REQ-013: When'), 'a.test.ts')).not.toBe(bodyHash(TEST, 'a.test.ts'))
    expect(bodyHash(TEST.replace('shall refuse it.', '\n//   shall refuse it with a reason.'), 'a.test.ts')).not.toBe(bodyHash(TEST, 'a.test.ts'))
    expect(bodyHash(TEST.replace('// Requirement:', '// Covers: T-U-031\n// Requirement:'), 'a.test.ts')).not.toBe(bodyHash(TEST, 'a.test.ts'))
  })

  it('changes with the code, and with an eslint-disable comment', () => {
    expect(bodyHash(TEST.replace('toBe(false)', 'toBe(true)'), 'a.test.ts')).not.toBe(bodyHash(TEST, 'a.test.ts'))
    const disabled = TEST.replace("  expect(take('a'))", "  // eslint-disable-next-line vitest/prefer-strict-equal -- reason\n  expect(take('a'))")
    expect(bodyHash(disabled, 'a.test.ts')).not.toBe(bodyHash(TEST, 'a.test.ts'))
  })

  it('is twelve hex characters', () => {
    expect(bodyHash(TEST, 'a.test.ts')).toMatch(/^[0-9a-f]{12}$/)
  })
})

describe(smells, () => {
  const file = 'src/main/serve/lock.test.ts'

  it('counts mocks of project modules but not of packages or the boundary list', () => {
    const source = [
      "vi.mock('electron')", "vi.mock('node:fs')", "vi.mock('../logger')", "vi.mock('@main/logger')",
      "vi.mock('../workspaceManager', () => ({}))", "vi.doMock('./joinChannel')", "vi.mock(import('../appStore'))",
    ].join('\n')
    expect(smells(source, file).projectMocks).toStrictEqual(['src/main/workspaceManager', 'src/main/serve/joinChannel', 'src/main/appStore'])
  })

  it('counts source-text reads, call assertions, sleeps, home paths, disables and draft requirements', () => {
    const source = [
      "readFileSync(new URL('./lock.ts', import.meta.url), 'utf8')",
      "import text from './lock.ts?raw'",
      'expect(spy).toHaveBeenCalledWith(1)', 'expect(spy).toHaveBeenCalled()', 'expect(spy).toBeCalledTimes(2)',
      'await new Promise((resolve) => setTimeout(resolve, 50))', 'await sleep(100)',
      'const home = os.homedir()', "path.join('~/', 'x')",
      '// eslint-disable-next-line vitest/expect-expect -- asserted in the helper',
      '// Requirement (draft): When x, the y shall z.',
    ].join('\n')
    expect(smells(source, file)).toMatchObject({ sourceTextReads: 2, callAssertions: 3, sleeps: 2, homePaths: 2, disables: 1, draftRequirements: 1 })
  })

  it('does not count what is only mentioned in a comment or a string', () => {
    const source = "// vi.mock('../workspaceManager') would be wrong here\nconst note = 'await sleep(100)'\n"
    expect(smells(source, file)).toMatchObject({ projectMocks: [], sleeps: 0 })
  })
})

describe(areaOf, () => {
  it('puts each file in its review area, the engine lane last', () => {
    expect(areaOf('src/main/serve/x.test.ts', 'unit')).toBe('Server and joining')
    expect(areaOf('src/runtime/y.test.ts', 'unit')).toBe('Server and joining')
    expect(areaOf('src/main/workspaceManager.test.ts', 'unit')).toBe('Workspace model')
    expect(areaOf('src/main/menu.test.ts', 'unit')).toBe('Rest of src/main')
    expect(areaOf('src/renderer/canvas/z.test.tsx', 'unit')).toBe('Renderer panels, canvas and shells')
    expect(areaOf('src/cli/workspaceCli.test.ts', 'unit')).toBe('Shared, preload, CLI and other src')
    expect(areaOf('e2e/fixtures/electronApp.test.ts', 'unit')).toBe('Scripts and fixtures')
    expect(areaOf('src/main/sources/engines/csv/x.test.ts', 'engines')).toBe('Engine suites')
  })
})

describe(parseResults, () => {
  const report = (testResults) => JSON.stringify({ testResults })
  const root = '/repo/cate'

  it('reads each file\'s outcome from a Vitest JSON report with absolute paths', () => {
    const results = parseResults(report([
      { name: '/repo/cate/src/a.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }, { status: 'skipped' }] },
      { name: '/repo/cate/src/b.test.ts', status: 'failed', assertionResults: [{ status: 'passed' }, { status: 'failed' }] },
    ]), root)
    expect(results.get('src/a.test.ts')).toStrictEqual({ passed: 1, failed: 0, skipped: 1, error: null })
    expect(results.get('src/b.test.ts')).toStrictEqual({ passed: 1, failed: 1, skipped: 0, error: null })
  })

  it('counts a file that failed before its tests ran as failed', () => {
    const results = parseResults(report([{ name: '/repo/cate/scripts/app-driver.test.mjs', status: 'failed', message: 'run npm run build first', assertionResults: [] }]), root)
    expect(results.get('scripts/app-driver.test.mjs')).toStrictEqual({ passed: 0, failed: 0, skipped: 0, error: 'run npm run build first' })
  })
})

const REGISTER = `# Unit Test Review Register

**Generated:** 2026-12-20

## 5. Files

### Server and joining

| File | Tests | Verdict | Review | Proof | Change made / findings |
|---|---|---|---|---|---|
| \`src/main/serve/lock.test.ts\` | 4 | Conforms | \`Review: 3 abc1234 0123456789ab\` | \`Break-it: abc1234 src/main/serve/lock.ts — held check removed — src/main/serve/lock.test.ts:12\`; \`Requirement: src/main/serve/lock.test.ts:6 REQ-012 aaaaaaaaaaaa\` | hand note |
| \`src/main/serve/gone.test.ts\` | 2 | Test fix applied | \`Review: 2 abc1234 111111111111\` | — | UNIT-004 |

## 6. Batch reports

### Batch 3 — Review — 2026-12-21

- **Scope:** server
`

describe(parseRegister, () => {
  it('reads each row\'s verdict and records, and the findings it names', () => {
    const rows = parseRegister(REGISTER)
    expect(rows.get('src/main/serve/lock.test.ts')).toStrictEqual({
      tests: '4', verdict: 'Conforms', review: { batch: '3', commit: 'abc1234', hash: '0123456789ab' },
      breakIts: 1, mutations: [], requirements: [{ line: 6, id: 'REQ-012', hash: 'aaaaaaaaaaaa' }], findings: [],
    })
    expect(rows.get('src/main/serve/gone.test.ts')).toMatchObject({ verdict: 'Test fix applied', findings: ['UNIT-004'] })
  })

  it('reads a design-gap record beside the requirement records', () => {
    const line = '| `src/a.test.tsx` | 1 | Conforms | — | `Requirement: src/a.test.tsx:9 DGAP-039 cccccccccccc`; `Requirement: src/a.test.tsx:20 REQ-004 dddddddddddd` | |'
    expect(parseRegister(REGISTER.replace('## 6. Batch reports', `${line}\n\n## 6. Batch reports`)).get('src/a.test.tsx').requirements).toStrictEqual([
      { line: 9, id: 'DGAP-039', hash: 'cccccccccccc' },
      { line: 20, id: 'REQ-004', hash: 'dddddddddddd' },
    ])
  })
})

describe(syncRegister, () => {
  const files = [
    { file: 'src/main/serve/lock.test.ts', area: 'Server and joining' },
    { file: 'src/main/serve/new.test.ts', area: 'Server and joining' },
    { file: 'src/main/ipc/a.test.ts', area: 'IPC' },
  ]

  it('adds a row for each new file in its area, keeps hand-edited rows, and marks gone files Removed', () => {
    const synced = syncRegister(REGISTER, files)
    expect(synced).toContain('| `src/main/serve/new.test.ts` | — | — | — | — | |')
    expect(synced).toContain('### IPC\n\n| File | Tests | Verdict | Review | Proof | Change made / findings |\n|---|---|---|---|---|---|\n| `src/main/ipc/a.test.ts` |')
    expect(synced).toContain('| hand note |')
    expect(synced).toContain('| `src/main/serve/gone.test.ts` | 2 | Removed |')
    expect(synced).toContain('## 6. Batch reports\n\n### Batch 3')
  })

  it('round-trips: syncing again changes nothing, and the parsed rows survive', () => {
    const once = syncRegister(REGISTER, files)
    expect(syncRegister(once, files)).toBe(once)
    expect(parseRegister(once).get('src/main/serve/lock.test.ts')).toStrictEqual(parseRegister(REGISTER).get('src/main/serve/lock.test.ts'))
  })
})

describe(planProblems, () => {
  const plans = new Map([['lock-store', 'Lock Store Test Plan.md']])
  const readPlan = () => '| T-U-030 | `src/main/serve/lock.test.ts` | rejects a held lock |\n| T-U-031 | … |'

  it('finds nothing when the header key exists and every case ID is in its plan', () => {
    expect(planProblems(TEST, { plans, readPlan })).toStrictEqual([])
  })

  it('reports an unknown plan key and a case ID its plans do not have', () => {
    const unknown = TEST.replace('lock-store §2.1', 'lock-ui §3')
    expect(planProblems(unknown, { plans, readPlan })).toStrictEqual(['plan key "lock-ui" is not in plan-keys.json'])
    const missingId = TEST.replace('T-U-030 rejects', 'T-U-099 rejects')
    expect(planProblems(missingId, { plans, readPlan })).toStrictEqual(['T-U-099 is not in the plan(s) the header names'])
  })

  it('reads the header after a block directive at the top of the file', () => {
    expect(planProblems(`/* eslint-disable vitest/expect-expect */\n${TEST}`.replace('lock-store §2.1', 'lock-ui §3'), { plans, readPlan })).toStrictEqual(['plan key "lock-ui" is not in plan-keys.json'])
  })

  it('leaves a plan line in another shape to the lint rule rather than reading a key out of it', () => {
    const oldStyle = TEST.replace('// Test Plan: lock-store §2.1', '// Test Plan: docs/development/Lock Store Test Plan.md §2.1, to be split')
    expect(planProblems(oldStyle, { plans, readPlan })).toStrictEqual([])
  })

  it('reads IDs on describes and in Covers comments too, and leaves untraced files alone', () => {
    const qualified = TEST.replace("it('T-U-030", "// Covers: T-U-23.1.05\nit('T-U-030")
    expect(planProblems(qualified, { plans, readPlan: () => '| T-U-030 | x |\n| T-U-23.1.05 | y |' })).toStrictEqual([])
    const covers = TEST.replace("it('T-U-030", "// Covers: T-U-099\nit('T-U-030")
    expect(planProblems(covers, { plans, readPlan })).toStrictEqual(['T-U-099 is not in the plan(s) the header names'])
    expect(planProblems("// X — y\n// NO-TRACE: helper\nit('works', () => {})", { plans, readPlan })).toStrictEqual([])
  })
})

describe('caseIdIndex and duplicateIds', () => {
  const header = (plan) => `// Locks — x\n// Test Plan: ${plan} §2\n`

  it('finds a phase-qualified ID used by two tests anywhere in the suite', () => {
    const index = caseIdIndex([
      { file: 'src/a.test.ts', source: `${header('lock-store')}it('T-U-23.1.05 refuses', () => {})` },
      { file: 'src/b.test.ts', source: `${header('lock-ui')}it('T-U-23.1.05 shows the refusal', () => {})` },
    ])
    expect(duplicateIds('src/a.test.ts', index)).toStrictEqual(['T-U-23.1.05 is also used at src/b.test.ts:3'])
  })

  it('compares short IDs only within the same plan key, or within a file with no plan line', () => {
    const index = caseIdIndex([
      { file: 'src/a.test.ts', source: `${header('lock-store')}it('T-U-030 refuses', () => {})` },
      { file: 'src/b.test.ts', source: `${header('lock-ui')}it('T-U-030 shows', () => {})` },
      { file: 'src/c.test.ts', source: `${header('lock-store')}it('T-U-030 again', () => {})` },
      { file: 'src/d.test.ts', source: "// X — y\n// NO-TRACE: z\nit('T-U-040 one', () => {})\nit('T-U-040 two', () => {})" },
    ])
    expect(duplicateIds('src/a.test.ts', index)).toStrictEqual(['T-U-030 is also used at src/c.test.ts:3'])
    expect(duplicateIds('src/b.test.ts', index)).toStrictEqual([])
    expect(duplicateIds('src/d.test.ts', index)).toStrictEqual(['T-U-040 is also used at src/d.test.ts:4', 'T-U-040 is also used at src/d.test.ts:3'])
  })

  it('compares a short ID across files that share any one plan key', () => {
    const index = caseIdIndex([
      { file: 'src/a.test.ts', source: "// Locks — x\n// Test Plans: lock-store §2, lock-ui §3\nit('T-U-030 refuses', () => {})" },
      { file: 'src/b.test.ts', source: `${header('lock-ui')}it('T-U-030 shows', () => {})` },
    ])
    expect(duplicateIds('src/b.test.ts', index)).toStrictEqual(['T-U-030 is also used at src/a.test.ts:3'])
  })

  it('does not count an ID cited on a Covers line as a repeat of the test that owns it', () => {
    const index = caseIdIndex([
      { file: 'src/a.test.ts', source: `${header('lock-store')}it('T-U-23.1.05 refuses', () => {})` },
      { file: 'src/b.test.ts', source: `${header('lock-store')}// Covers: T-U-23.1.05\nit('shows the refusal', () => {})` },
    ])
    expect(duplicateIds('src/a.test.ts', index)).toStrictEqual([])
    expect(duplicateIds('src/b.test.ts', index)).toStrictEqual([])
  })

  it('does not report a test as its own repeat when the header names two sections of one plan', () => {
    const index = caseIdIndex([{ file: 'src/a.test.ts', source: "// Locks — x\n// Test Plans: lock-store §2.1, lock-store §4.3\nit('T-U-030 refuses', () => {})" }])
    expect(duplicateIds('src/a.test.ts', index)).toStrictEqual([])
  })

  it('counts an ID on a describe once, and an it.each row set once', () => {
    const index = caseIdIndex([{ file: 'src/a.test.ts', source: `${header('lock-store')}describe('T-U-23.1.05 refuses', () => {\n  it('a', () => {})\n  it.each([1, 2])('b %s', () => {})\n})\nit.each([1, 2])('T-U-23.1.06 c %s', () => {})` }])
    expect(duplicateIds('src/a.test.ts', index)).toStrictEqual([])
  })
})

describe(testCarriers, () => {
  it('lists each test or describe that traces to a case, with its ID, Covers line and statement', () => {
    const source = `${TEST}
// Covers: T-U-031, T-U-032
it('T-U-033 shows the holder', () => {})

// Covers: T-U-030
// Requirement (draft): REQ-012: When asked, the lock panel shall
//   show the refusal.
describe('the panel', () => { it('a', () => {}) })
it('untraced', () => {})
`
    expect(testCarriers(source, 'a.test.ts')).toStrictEqual([
      { line: 6, title: 'T-U-030 rejects a held lock', id: 'T-U-030', covers: [], statement: 'Requirement: REQ-012: When a second session asks, the lock store shall refuse it.' },
      { line: 11, title: 'T-U-033 shows the holder', id: 'T-U-033', covers: ['T-U-031', 'T-U-032'], statement: null },
      { line: 16, title: 'the panel', id: null, covers: ['T-U-030'], statement: 'Requirement (draft): REQ-012: When asked, the lock panel shall show the refusal.' },
    ])
  })

  it('reads a phase-qualified ID on a Covers line whole', () => {
    expect(testCarriers("// Covers: T-U-23.2.12, T-U-030\nit('x', () => {})", 'a.test.ts')[0].covers).toStrictEqual(['T-U-23.2.12', 'T-U-030'])
  })

  it('does not take a comment block that a blank line separates from the test', () => {
    expect(testCarriers("// Covers: T-U-030\n\nit('x', () => {})", 'a.test.ts')).toStrictEqual([])
  })
})

describe(buildRecord, () => {
  const base = {
    file: 'src/main/serve/lock.test.ts', lane: 'unit', source: TEST, lint: [], typeChecked: true, typeErrors: [],
    results: null, row: undefined, planProblems: [], requirementHashes: new Map(),
  }
  const reviewed = (hash = bodyHash(TEST, base.file)) => ({ verdict: 'Conforms', review: { batch: '3', commit: 'abc1234', hash }, breakIts: 0, mutations: [], requirements: [], findings: [] })

  it('is ok when it lints, type-checks, passed and has a current review', () => {
    const record = buildRecord({ ...base, results: { passed: 1, failed: 0, skipped: 0, error: null }, row: reviewed() })
    expect(record).toMatchObject({ state: 'ok', fix: [], review: [], area: 'Server and joining' })
    expect(record.judgment).toMatchObject({ verdict: 'Conforms', reviewCurrent: true })
  })

  it('is fix when a case ID is used by another test', () => {
    expect(buildRecord({ ...base, duplicates: ['T-U-030 is also used at src/b.test.ts:3'] }).fix).toStrictEqual(['duplicate ID: T-U-030 is also used at src/b.test.ts:3'])
  })

  it('is fix for lint warnings, type errors, a file the type check never sees, and plan problems', () => {
    const lint = [{ ruleId: 'vitest/prefer-strict-equal', line: 7 }, { ruleId: 'vitest/prefer-strict-equal', line: 9 }]
    expect(buildRecord({ ...base, lint }).fix).toStrictEqual(['lint: vitest/prefer-strict-equal ×2'])
    expect(buildRecord({ ...base, typeErrors: ['7: TS2345 wrong type'] }).fix).toStrictEqual(['types: 7: TS2345 wrong type'])
    expect(buildRecord({ ...base, typeChecked: false }).fix).toStrictEqual(['types: not in the type-checked program'])
    expect(buildRecord({ ...base, planProblems: ['T-U-099 is not in the plan(s) the header names'] }).fix).toStrictEqual(['trace: T-U-099 is not in the plan(s) the header names'])
    expect(buildRecord({ ...base, lint }).state).toBe('fix')
  })

  it('is fix when the results show a failure or leave the file out', () => {
    expect(buildRecord({ ...base, results: { passed: 0, failed: 1, skipped: 0, error: null } }).fix).toStrictEqual(['tests: 1 failed'])
    expect(buildRecord({ ...base, results: { passed: 0, failed: 0, skipped: 0, error: 'boom' } }).fix).toStrictEqual(['tests: file failed: boom'])
    expect(buildRecord({ ...base, results: 'absent' }).fix).toStrictEqual(['tests: not in the results file'])
  })

  it('is review with no review record, a stale one, review flags, drafts or an open finding', () => {
    expect(buildRecord(base).review).toStrictEqual(['not reviewed'])
    expect(buildRecord({ ...base, row: reviewed('000000000000') }).review).toStrictEqual(['reviewed code changed since review 3'])
    const mocked = TEST.replace("import { expect, it } from 'vitest'", "import { expect, it, vi } from 'vitest'\nvi.mock('./workspaceManager')")
    expect(buildRecord({ ...base, source: mocked }).review).toStrictEqual(['not reviewed', 'project mocks: src/main/serve/workspaceManager'])
    expect(buildRecord({ ...base, row: { ...reviewed(), findings: ['UNIT-004'] }, openFindings: new Set(['UNIT-004']) }).review).toStrictEqual(['open finding UNIT-004'])
  })

  it('clears review flags with a current review, but not draft requirements', () => {
    const mocked = TEST.replace("import { expect, it } from 'vitest'", "import { expect, it, vi } from 'vitest'\nvi.mock('./workspaceManager')")
    expect(buildRecord({ ...base, source: mocked, row: reviewed(bodyHash(mocked, base.file)) }).state).toBe('ok')
    const draft = TEST.replace('// Requirement:', '// Requirement (draft):')
    expect(buildRecord({ ...base, source: draft, row: reviewed(bodyHash(draft, base.file)) }).review).toStrictEqual(['requirement statements still draft: 1'])
  })

  it('flags a confirmed requirement whose text changed since it was confirmed', () => {
    const row = { ...reviewed(), requirements: [{ line: 6, id: 'REQ-012', hash: 'aaaaaaaaaaaa' }] }
    expect(buildRecord({ ...base, row, requirementHashes: new Map([['6|REQ-012', 'aaaaaaaaaaaa']]) }).review).toStrictEqual([])
    expect(buildRecord({ ...base, row, requirementHashes: new Map([['6|REQ-012', 'bbbbbbbbbbbb']]) }).review).toStrictEqual(['REQ-012 text changed since line 6 was confirmed'])
  })

  it('checks each record against the hash for its own line, so one ID confirmed twice is checked twice', () => {
    const row = { ...reviewed(), requirements: [{ line: 6, id: 'REQ-012', hash: 'aaaaaaaaaaaa' }, { line: 9, id: 'REQ-012', hash: 'cccccccccccc' }] }
    const requirementHashes = new Map([['6|REQ-012', 'aaaaaaaaaaaa'], ['9|REQ-012', 'dddddddddddd']])
    expect(buildRecord({ ...base, row, requirementHashes }).review).toStrictEqual(['REQ-012 text changed since line 9 was confirmed'])
  })

  it('does not count a confirmed design-gap statement as a draft', () => {
    const gap = TEST.replace('// Requirement: REQ-012:', '// Requirement: DGAP-039:')
    expect(buildRecord({ ...base, source: gap, row: reviewed(bodyHash(gap, base.file)) }).review).toStrictEqual([])
  })
})

describe('formatTable and diffBaseline', () => {
  const record = (state, lint) => ({ file: 'src/a.test.ts', area: 'IPC', state, lint, fix: state === 'fix' ? ['lint: x ×1'] : [], review: [], smells: {} })

  it('prints one line per file with its state and what it needs', () => {
    expect(formatTable([record('fix', { x: 1 })])).toBe('STATE   FILE           NEEDS\nfix     src/a.test.ts  lint: x ×1\n')
  })

  it('lists what changed against the baseline, per rule', () => {
    const baseline = [{ file: 'src/a.test.ts', state: 'fix', lint: { x: 3, y: 1 } }]
    expect(diffBaseline([record('fix', { x: 1 })], baseline)).toStrictEqual([{ file: 'src/a.test.ts', state: 'fix → fix', lint: { x: '3 → 1', y: '1 → 0' } }])
  })
})

describe(openFindings, () => {
  it('lists the findings still Open or Decided', () => {
    const text = '## 4. Findings\n\n### UNIT-001 — a\n\n| Field | Value |\n|---|---|\n| Status | Open |\n\n### UNIT-002 — b\n\n| Status | Fixed |\n\n### UNIT-003 — c\n\n| Status | Decided |\n'
    expect([...openFindings(text)]).toStrictEqual(['UNIT-001', 'UNIT-003'])
  })
})

describe(parseTsc, () => {
  it('reads the errors per file and the files the check included', () => {
    const output = [
      "src/a.test.ts(7,3): error TS2345: Argument of type 'string' is not assignable.",
      '/repo/cate/src/a.test.ts', '/repo/cate/src/b.test.tsx', '/repo/cate/node_modules/typescript/lib/lib.d.ts',
    ].join('\n')
    const parsed = parseTsc(output, '/repo/cate')
    expect(parsed.errors.get('src/a.test.ts')).toStrictEqual(["7: TS2345 Argument of type 'string' is not assignable."])
    expect([...parsed.files]).toStrictEqual(['src/a.test.ts', 'src/b.test.tsx'])
  })
})

describe('baselineRecords and baselineMarkdown', () => {
  const records = [
    { file: 'src/main/ipc/b.test.ts', lane: 'unit', area: 'IPC', state: 'fix', hash: 'x', fix: [], review: [], lint: { y: 2, x: 1 }, smells: { projectMocks: ['src/main/a'], sleeps: 1 }, judgment: {} },
    { file: 'src/main/ipc/a.test.ts', lane: 'unit', area: 'IPC', state: 'review', hash: 'y', fix: [], review: [], lint: {}, smells: { projectMocks: [], sleeps: 0 }, judgment: {} },
  ]

  it('keeps per-file counts only, sorted by file, with rules sorted', () => {
    expect(baselineRecords(records)).toStrictEqual([
      { file: 'src/main/ipc/a.test.ts', area: 'IPC', state: 'review', lint: {}, smells: { projectMocks: 0, sleeps: 0 } },
      { file: 'src/main/ipc/b.test.ts', area: 'IPC', state: 'fix', lint: { x: 1, y: 2 }, smells: { projectMocks: 1, sleeps: 1 } },
    ])
  })

  it('summarizes states per area and warnings per rule', () => {
    const markdown = baselineMarkdown(baselineRecords(records), { commit: 'abc1234', date: '2026-12-20' })
    expect(markdown).toContain('| IPC | 2 | 1 | 1 | 0 | 3 |')
    expect(markdown).toContain('| y | 2 |\n| x | 1 |')
    expect(markdown).toContain('commit `abc1234`')
  })
})
