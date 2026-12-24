// Unit test plans — finding the Test Plan case behind a unit test's case ID
// NO-TRACE: review tooling with no Test Plan; specified by the Unit Test Review Plan §8.1 (A.5)
// and .agents/skills/unit-tests/references/standard.md §4–§5.
import { describe, expect, it } from 'vitest'
import { PLAN_LINE_SHAPE } from './eslint-rules/unit-test-calls.mjs'
import { contentHash } from './e2eStatus.mjs'
import {
  caseIndex, currentRequirementHashes, designGapsFile, formatRecords, gapSection, headerPathKeys, planLine, planTextReader, requirementContext, resolveCase,
  statementIds, statementRecords, subPhasePlan, withPlanLine,
} from './unitPlans.mjs'
import { bodyHash, buildRecord } from './unitStatus.mjs'

const LOCK_STORE = `# Lock Store Test Plan
## 4. Unit tests
#### 4.1.1. REQ-001 tests (see Spec §6.1.1)
| ID | File | Behavior | Kind |
|---|---|---|---|
| T-U-23.1.01 | \`src/main/lock.test.ts\` | A held lock is refused | Negative |
| **T-U-030** | \`src/main/lock.test.ts\` | An empty name is refused | Negative |
#### 4.1.2. Panel
| T-U-031 | \`src/renderer/LockPanel.test.tsx\` | Shows the holder | Positive | REQ-004 |
## 5. Traceability
### 5.2 Test → Requirement
| Test | Requirement |
|---|---|
| T-U-23.1.01 | REQ-001, REQ-002 |
`
const LOCK_UI = `# Lock UI Test Plan
#### 3.2. REQ-010 tests
| T-U-030 | \`src/renderer/LockPanel.test.tsx\` | Shows the refusal | Positive |
| T-U-044 | \`src/renderer/Other.test.tsx\` | Something else | Positive |
`
const index = caseIndex(new Map([['lock-store', LOCK_STORE], ['lock-ui', LOCK_UI]]))

describe(caseIndex, () => {
  it('reads each case row with its plan, section, requirements and cells', () => {
    expect(index.get('T-U-23.1.01')).toStrictEqual([{
      key: 'lock-store', section: '4.1.1', requirements: ['REQ-001', 'REQ-002'],
      cells: ['`src/main/lock.test.ts`', 'A held lock is refused', 'Negative'],
    }])
  })

  it('takes requirements from the row before the section heading, and reads a bold ID', () => {
    expect(index.get('T-U-031')[0].requirements).toStrictEqual(['REQ-004'])
    expect(index.get('T-U-030').map((entry) => [entry.key, entry.requirements])).toStrictEqual([['lock-store', ['REQ-001']], ['lock-ui', ['REQ-010']]])
  })

  it('reads a checklist item as the case when the plan has no table row for it', () => {
    const plan = `#### 4.1. REQ-001 tests
- [x] **T-I-25.1.01** Opening a quick chat saves its record. — \`src/main/chats.test.ts\`
- [ ] T-U-25.1.02 — An empty chat is not saved
## 9. Progress
- [x] T-U-030 — done
`
    const listed = caseIndex(new Map([['lock-store', LOCK_STORE], ['chats', plan]]))
    expect(listed.get('T-I-25.1.01')).toStrictEqual([{ key: 'chats', section: '4.1', requirements: ['REQ-001'], cells: ['Opening a quick chat saves its record. — `src/main/chats.test.ts`'] }])
    expect(listed.get('T-U-25.1.02')[0].cells).toStrictEqual(['An empty chat is not saved'])
    expect(listed.get('T-U-030').map((entry) => entry.key)).toStrictEqual(['lock-store', 'chats'])
    expect(caseIndex(new Map([['lock-store', `${LOCK_STORE}## 9. Progress\n- [x] T-U-030 — done\n`]])).get('T-U-030')).toStrictEqual(index.get('T-U-030').slice(0, 1))
  })

  it('reads only its own pair from a Test → Requirement table that lists two pairs a line', () => {
    const plan = `#### 4.3.4. REQ-018 tests
| T-U-026 | \`src/main/banner.test.ts\` | A shown banner closes | Positive |
## 7. Test → Requirement
| Test | Requirement | Test | Requirement |
|---|---|---|---|
| T-U-026 | REQ-018 | T-I-049 | REQ-022 |
`
    expect(caseIndex(new Map([['panels', plan]])).get('T-U-026')[0].requirements).toStrictEqual(['REQ-018'])
  })

  it('reads a run of sub-items in a requirements cell as each sub-item', () => {
    const plan = `#### 4.1. Clicked files
| T-U-023 | \`src/main/clicked.test.ts\` | A clicked file opens | REQ-008.1–3, .5 | Positive |
| T-U-024 | \`src/main/clicked.test.ts\` | Needs a click | REQ-008.4 | Negative |
| T-U-025 | \`src/main/clicked.test.ts\` | Both | REQ-001, REQ-009.2-3 | Negative |
`
    const links = caseIndex(new Map([['links', plan]]))
    expect(links.get('T-U-023')[0].requirements).toStrictEqual(['REQ-008.1', 'REQ-008.2', 'REQ-008.3', 'REQ-008.5'])
    expect(links.get('T-U-024')[0].requirements).toStrictEqual(['REQ-008.4'])
    expect(links.get('T-U-025')[0].requirements).toStrictEqual(['REQ-001', 'REQ-009.2', 'REQ-009.3'])
  })

  it('ignores header rows and rows whose first cell is not a case ID', () => {
    expect([...index.keys()].sort()).toStrictEqual(['T-U-030', 'T-U-031', 'T-U-044', 'T-U-23.1.01'])
  })
})

describe(resolveCase, () => {
  it('resolves a phase-qualified ID that one plan defines', () => {
    expect(resolveCase('T-U-23.1.01', 'src/elsewhere.test.ts', index)).toMatchObject({ key: 'lock-store', section: '4.1.1' })
  })

  it('resolves a short ID through the plan row that names this file', () => {
    expect(resolveCase('T-U-030', 'src/renderer/LockPanel.test.tsx', index)).toMatchObject({ key: 'lock-ui', section: '3.2' })
  })

  it('resolves a short ID through a plan the header already names', () => {
    expect(resolveCase('T-U-030', 'src/x.test.ts', index, { headerKeys: ['lock-store'] })).toMatchObject({ key: 'lock-store' })
    expect(resolveCase('T-U-030', 'src/x.test.ts', index, { headerKeys: ['other', 'lock-ui'] })).toMatchObject({ key: 'lock-ui' })
  })

  it('lists the candidates when nothing positive picks one, even when only one plan defines a short ID', () => {
    expect(resolveCase('T-U-030', 'src/x.test.ts', index)).toStrictEqual({ candidates: ['lock-store', 'lock-ui'] })
    expect(resolveCase('T-U-044', 'src/x.test.ts', index)).toStrictEqual({ candidates: ['lock-ui'] })
  })

  it('takes a plan only when its row names the whole path (or cate/ and the path), not the base name or the end of it', () => {
    const named = caseIndex(new Map([
      ['a', '#### 1.1. x\n| T-U-050 | `Panel.test.tsx` | shows | Positive |\n| T-U-051 | `src/main/lock.test.ts` | x | Positive |'],
      ['b', '#### 2.1. y\n| T-U-050 | `src/other/View.test.tsx` | shows | Positive |\n| T-U-051 | `src/other.test.ts` | x | Positive |'],
    ]))
    expect(resolveCase('T-U-050', 'src/renderer/Panel.test.tsx', named)).toStrictEqual({ candidates: ['a', 'b'] })
    expect(resolveCase('T-U-051', 'main/lock.test.ts', named)).toStrictEqual({ candidates: ['a', 'b'] })
    expect(resolveCase('T-U-051', 'src/main/lock.test.ts', named)).toMatchObject({ key: 'a' })
    expect(resolveCase('T-U-050', 'src/other/View.test.tsx', caseIndex(new Map([['a', '| T-U-050 | `cate/src/other/View.test.tsx` | x |'], ['b', '| T-U-050 | y |']])))).toMatchObject({ key: 'a' })
  })

  it('reports an ID that no plan defines', () => {
    expect(resolveCase('T-U-23.9.99', 'src/x.test.ts', index)).toStrictEqual({ missing: true })
  })
})

describe(headerPathKeys, () => {
  const plans = new Map([['lock-store', '/repo/docs/development/locks/Lock Store Test Plan.md'], ['lock-ui', '/repo/docs/development/ui/Lock UI Test Plan.md']])

  it('finds the plans an old-style header names by path', () => {
    expect(headerPathKeys('// Locks — x\n// Test Plan: docs/development/locks/Lock Store Test Plan.md §4.1\nimport x', plans)).toStrictEqual(['lock-store'])
    expect(headerPathKeys('// Test Plan §4.1.1: docs/development/ui/Lock UI Test Plan.md\n', plans)).toStrictEqual(['lock-ui'])
  })

  it('reads only the header, and nothing when it names no plan file', () => {
    expect(headerPathKeys('// Locks — x\nimport x\n// see Lock UI Test Plan.md', plans)).toStrictEqual([])
  })
})

describe(planLine, () => {
  it('writes one plan and section in the standard shape', () => {
    const line = planLine([{ key: 'lock-store', section: '4.1.1' }])
    expect(line).toBe('Test Plan: lock-store §4.1.1')
    expect(line).toMatch(PLAN_LINE_SHAPE)
  })

  it('lists each section once, in plan order, and several plans as Test Plans', () => {
    const line = planLine([{ key: 'lock-ui', section: '3.2' }, { key: 'lock-store', section: '4.1.2' }, { key: 'lock-store', section: '4.1.1' }, { key: 'lock-ui', section: '3.2' }])
    expect(line).toBe('Test Plans: lock-ui §3.2, lock-store §4.1.1, lock-store §4.1.2')
    expect(line).toMatch(PLAN_LINE_SHAPE)
  })

  it('names the common parent section when one plan has more than two and they share one below the top level', () => {
    expect(planLine([{ key: 'a', section: '4.1.1' }, { key: 'a', section: '4.1.2' }, { key: 'a', section: '4.1.10' }])).toBe('Test Plan: a §4.1')
    expect(planLine([{ key: 'a', section: '4.1' }, { key: 'a', section: '5.2' }, { key: 'a', section: '6' }])).toBe('Test Plan: a §4.1, a §5.2, a §6')
    expect(planLine([{ key: 'a', section: '4.3.4' }, { key: 'a', section: '4.3.5' }, { key: 'a', section: '4.6.2' }])).toBe('Test Plan: a §4.3.4, a §4.3.5, a §4.6.2')
  })
})

describe(requirementContext, () => {
  const texts = { 'lock-store|REQ-001': 'REQ-001 The lock store refuses a held lock.', 'lock-store|REQ-002': 'REQ-002 It names the holder.' }
  const requirementText = (key, id) => texts[`${key}|${id}`] ?? null

  it('gathers each case the test proves, with its plan row and the requirements and their hashes', () => {
    const carrier = { line: 4, title: 'T-U-23.1.01 refuses', id: 'T-U-23.1.01', covers: ['T-U-030'], statement: null }
    const context = requirementContext(carrier, 'src/main/lock.test.ts', index, { requirementText })
    expect(context.cases).toStrictEqual([
      { id: 'T-U-23.1.01', plan: 'lock-store', section: '4.1.1', row: ['`src/main/lock.test.ts`', 'A held lock is refused', 'Negative'] },
      { id: 'T-U-030', plan: 'lock-store', section: '4.1.1', row: ['`src/main/lock.test.ts`', 'An empty name is refused', 'Negative'] },
    ])
    expect(context.requirements.map(({ id, plan, text }) => [id, plan, text])).toStrictEqual([
      ['REQ-001', 'lock-store', 'REQ-001 The lock store refuses a held lock.'],
      ['REQ-002', 'lock-store', 'REQ-002 It names the holder.'],
    ])
    expect(context.requirements[0].hash).toMatch(/^[0-9a-f]{12}$/)
    expect(context).toMatchObject({ file: 'src/main/lock.test.ts', line: 4, title: 'T-U-23.1.01 refuses', statement: null })
  })

  it('passes on what it could not resolve for the reviewer: candidates, a missing case, a missing requirement', () => {
    const carrier = { line: 2, title: 'refuses', id: null, covers: ['T-U-044', 'T-U-23.9.99'], statement: null }
    const context = requirementContext(carrier, 'src/x.test.ts', index, { requirementText })
    expect(context.cases).toStrictEqual([
      { id: 'T-U-044', candidates: ['lock-ui'] },
      { id: 'T-U-23.9.99', missing: true },
    ])
    expect(context.requirements).toStrictEqual([])
    const unknown = requirementContext({ ...carrier, covers: ['T-U-031'] }, 'src/renderer/LockPanel.test.tsx', index, { requirementText })
    expect(unknown.requirements).toStrictEqual([{ id: 'REQ-004', plan: 'lock-store', missing: true }])
  })
})

describe('requirementContext for a numbered criterion of a requirement', () => {
  const plan = `#### 4.1. Clicked files
| T-U-024 | \`src/main/clicked.test.ts\` | Needs a click | REQ-008.2, .7 | Negative |
`
  const links = caseIndex(new Map([['links', plan]]))
  const section = `### REQ-008 — A file outside the workspace opens too

The workspace limits what agents may read.

**Acceptance criteria.**

1. A click on a link to a file outside the workspace opens it.
2. Nothing is allowed without the user's click: a call from a panel
   without one is refused.
3. A folder opens in the file manager.`
  const requirementText = (key, id) => (key === 'links' && id === 'REQ-008' ? section : null)
  const carrier = { line: 3, title: 'T-U-024 needs a click', id: 'T-U-024', covers: [], statement: null }

  it('gives the requirement\'s heading and that criterion when the sub-item has no section of its own', () => {
    const [criterion] = requirementContext(carrier, 'src/main/clicked.test.ts', links, { requirementText }).requirements
    expect(criterion).toMatchObject({ id: 'REQ-008.2', plan: 'links',
      text: '### REQ-008 — A file outside the workspace opens too\n2. Nothing is allowed without the user\'s click: a call from a panel without one is refused.' })
    expect(criterion.hash).toMatch(/^[0-9a-f]{12}$/)
  })

  it('reports a criterion number the requirement doesn\'t have as missing', () => {
    const [, absent] = requirementContext(carrier, 'src/main/clicked.test.ts', links, { requirementText }).requirements
    expect(absent).toStrictEqual({ id: 'REQ-008.7', plan: 'links', missing: true })
  })
})

describe('a requirement of another sub-phase, cited as S<n> REQ-…', () => {
  const plan = `#### 4.3. Joined terminals
| T-U-23.3.35 | \`src/main/ipc/terminal.test.ts\` | A restored joined terminal starts as this screen's person (S2 REQ-006 AC2) | Positive | REQ-010 |
`
  const fixes = caseIndex(new Map([['fixes', plan]]))
  const texts = { 'server|REQ-006': '### REQ-006 — Terminals start as a person', 'fixes|REQ-010': '### REQ-010 — Fixes', 'fixes|REQ-006': '### REQ-006 — A model list' }
  const requirementText = (key, id) => texts[`${key}|${id}`] ?? null
  const carrier = { line: 5, title: 'T-U-23.3.35 restored', id: 'T-U-23.3.35', covers: [], statement: null }

  it('keeps the sub-phase on the requirement it reads from a row', () => {
    expect(fixes.get('T-U-23.3.35')[0].requirements).toStrictEqual(['S2 REQ-006', 'REQ-010'])
  })

  it('reads the requirement from the named sub-phase\'s plan, not the row\'s own', () => {
    const otherPlan = (key, n) => (key === 'fixes' && n === 2 ? 'server' : null)
    const context = requirementContext(carrier, 'src/main/ipc/terminal.test.ts', fixes, { requirementText, otherPlan })
    expect(context.requirements.map(({ id, plan, text }) => [id, plan, text])).toStrictEqual([
      ['REQ-006', 'server', '### REQ-006 — Terminals start as a person'],
      ['REQ-010', 'fixes', '### REQ-010 — Fixes'],
    ])
  })

  it('reports the citation as missing when the sub-phase has no plan', () => {
    const context = requirementContext(carrier, 'src/main/ipc/terminal.test.ts', fixes, { requirementText, otherPlan: () => null })
    expect(context.requirements[0]).toStrictEqual({ id: 'S2 REQ-006', plan: 'fixes', missing: true })
  })
})

const hash12 = (text) => contentHash(text).slice(0, 12)

describe('design-gap statements, confirmed against the Design Gaps entry the plan row cites', () => {
  const GAPS = `# Server — Design Gap Register
### DGAP-038: the primary button label is 3.58 : 1
Noted.
### DGAP-039: the trust dialog's folder line is 3.47 : 1
Make it text-secondary.
#### Verifier assessment
Measured 5.53 : 1.
### DGAP-040 — the palette's selected row
## DGAP-041, DGAP-042 fix — a later round (2026-12-16)
- DGAP-039 re-measured.
`
  const plan = `#### 4.12. Design gap regressions (no REQ: Design Gaps DGAP-039, DGAP-040)
| T-I-23.2.51 | \`src/renderer/Trust.test.tsx\` | The path reads (DGAP-039) | Positive |
| T-I-23.2.53 | \`src/renderer/Mixed.test.tsx\` | The list (REQ-004; DGAP-040) | Positive |
`
  const gapIndex = caseIndex(new Map([['server', plan]]))
  const requirementText = (gaps) => (key, id) => (key !== 'server' ? null
    : id.startsWith('DGAP-') ? gapSection(gaps, id) : id === 'REQ-004' ? '### REQ-004 — The list' : null)
  const entry = "### DGAP-039: the trust dialog's folder line is 3.47 : 1\nMake it text-secondary.\n#### Verifier assessment\nMeasured 5.53 : 1."
  const carrier = { line: 7, title: 'T-I-23.2.51 the path reads', id: 'T-I-23.2.51', covers: [], statement: 'Requirement: DGAP-039: The trust dialog\'s path shall read at least 4.5 : 1.' }

  it('reads an entry from its heading to the next heading of its level, not a heading that only mentions it', () => {
    expect(gapSection(GAPS, 'DGAP-039')).toBe(entry)
    expect(gapSection(GAPS, 'DGAP-041')).toBeNull()
    expect(gapSection(GAPS, 'DGAP-040')).toBe("### DGAP-040 — the palette's selected row")
  })

  it('lists the design gap a row cites with its entry and hash, after the row\'s requirements', () => {
    const context = requirementContext(carrier, 'src/renderer/Trust.test.tsx', gapIndex, { requirementText: requirementText(GAPS) })
    expect(context.requirements).toStrictEqual([{ id: 'DGAP-039', plan: 'server', hash: hash12(entry), text: entry }])
    const mixed = requirementContext({ ...carrier, id: 'T-I-23.2.53' }, 'src/renderer/Mixed.test.tsx', gapIndex, { requirementText: requirementText(GAPS) })
    expect(mixed.requirements.map(({ id }) => id)).toStrictEqual(['REQ-004', 'DGAP-040'])
  })

  it('gives a confirmed design-gap statement a record whose hash changes when the entry does', () => {
    const records = statementRecords(carrier, 'src/renderer/Trust.test.tsx', gapIndex, { requirementText: requirementText(GAPS) })
    expect(records).toStrictEqual([{ line: 7, id: 'DGAP-039', hash: hash12(entry) }])
    const changed = statementRecords(carrier, 'src/renderer/Trust.test.tsx', gapIndex, { requirementText: requirementText(GAPS.replace('Measured 5.53', 'Measured 5.60')) })
    expect(changed[0].hash).not.toBe(records[0].hash)
  })
})

describe(designGapsFile, () => {
  const gaps = '---\ntype: design_gaps\n---\n# Gaps'
  const folder = (files) => ({ list: () => Object.keys(files), read: (file) => files[file.split('/').pop()] })

  it('takes the plan\'s sibling Design Gaps document', () => {
    const files = { 'Server Test Plan.md': '', 'Server Design Gaps.md': gaps, 'Other Design Gaps.md': gaps }
    expect(designGapsFile('/d/server/Server Test Plan.md', folder(files))).toBe('/d/server/Server Design Gaps.md')
  })

  it('else the one design_gaps document in the plan\'s folder, and none when there are two or none', () => {
    expect(designGapsFile('/d/p/Plan.md', folder({ 'Plan.md': '', 'Phase 12.2 Design Gaps.md': gaps, 'Notes.md': '# n' }))).toBe('/d/p/Phase 12.2 Design Gaps.md')
    expect(designGapsFile('/d/p/Plan.md', folder({ 'Plan.md': '', 'A Design Gaps.md': gaps, 'B Design Gaps.md': gaps }))).toBeNull()
    expect(designGapsFile('/d/p/Plan.md', folder({ 'Plan.md': '', 'Notes Design Gaps.md': '# not a register' }))).toBeNull()
  })
})

describe(planTextReader, () => {
  it('reads a REQ from the plan\'s Requirements and a DGAP from its Design Gaps', () => {
    const files = { '/d/s/Server Design Gaps.md': '---\ntype: design_gaps\n---\n### DGAP-039: the path\nFix.\n### DGAP-040: other', '/d/s/Server Test Plan.md': '' }
    const read = planTextReader({
      plans: new Map([['server', '/d/s/Server Test Plan.md']]),
      readRequirements: () => '### REQ-008 — Terminals\nText.\n### REQ-009 — Other',
      readFile: (file) => files[file] ?? null, listDir: () => Object.keys(files).map((file) => file.split('/').pop()),
    })
    expect(read('server', 'REQ-008')).toBe('### REQ-008 — Terminals\nText.')
    expect(read('server', 'DGAP-039')).toBe('### DGAP-039: the path\nFix.')
    expect(read('server', 'DGAP-041')).toBeNull()
    expect(read('other', 'REQ-008')).toBeNull()
  })
})

describe(statementIds, () => {
  it('reads the IDs the statement names before its text, not IDs in the text', () => {
    expect(statementIds('Requirement: REQ-001, DGAP-039: When REQ-002 holds, the app shall go.')).toStrictEqual(['REQ-001', 'DGAP-039'])
    expect(statementIds('Requirement (draft): INV-3: The store shall hold.')).toStrictEqual(['INV-3'])
    expect(statementIds('Requirement: The store shall hold.')).toStrictEqual([])
    expect(statementIds(null)).toStrictEqual([])
  })
})

describe('records for a statement and their stale check, in a file whose plans both define REQ-008', () => {
  const server = `#### 4.1. Terminals
| T-U-23.2.10 | \`src/main/ipc/terminal.test.ts\` | Attaches | Positive | REQ-008 |
`
  const fixes = `#### 4.3. Joined terminals
| T-U-23.3.35 | \`src/main/ipc/terminal.test.ts\` | A restored joined terminal | Positive | REQ-008, REQ-010 |
`
  const plans = caseIndex(new Map([['server', server], ['fixes', fixes]]))
  const SERVER_REQ = '### REQ-008 — A terminal attaches'
  const FIXES_REQ = '### REQ-008 — A restored terminal starts as the person'
  const texts = (changes = {}) => {
    const all = { 'server|REQ-008': SERVER_REQ, 'fixes|REQ-008': FIXES_REQ, 'fixes|REQ-010': '### REQ-010 — Fixes', ...changes }
    return (key, id) => all[`${key}|${id}`] ?? null
  }
  const file = 'src/main/ipc/terminal.test.ts'
  const source = `// Terminals — the terminal IPC
// Test Plans: server §4.1, fixes §4.3
import { it } from 'vitest'

// Requirement: REQ-008: When a joined terminal is restored, the terminal shall start as the person.
it('T-U-23.3.35 a restored joined terminal starts as the person', () => {})
`
  const headerKeys = ['server', 'fixes']
  const row = { verdict: 'Conforms', review: { batch: '1', commit: 'abc1234', hash: bodyHash(source, file) }, breakIts: 0, mutations: [], findings: [],
    requirements: [{ line: 6, id: 'REQ-008', hash: hash12(FIXES_REQ) }] }
  const review = (requirementText) => buildRecord({
    file, lane: 'unit', source, row,
    requirementHashes: currentRequirementHashes({ file, source, records: row.requirements, index: plans, headerKeys, requirementText }),
  }).review

  it('gives records for the IDs the statement names only, from its case\'s plan', () => {
    const [carrier] = [{ line: 6, title: 'T-U-23.3.35 a restored joined terminal starts as the person', id: 'T-U-23.3.35', covers: [],
      statement: 'Requirement: REQ-008: When a joined terminal is restored, the terminal shall start as the person.' }]
    expect(statementRecords(carrier, file, plans, { headerKeys, requirementText: texts() })).toStrictEqual([{ line: 6, id: 'REQ-008', hash: hash12(FIXES_REQ) }])
  })

  it('gives no record for an ID the statement names but its case\'s row doesn\'t cite', () => {
    const carrier = { line: 6, title: 'T-U-23.2.10 attaches', id: 'T-U-23.2.10', covers: [], statement: 'Requirement: REQ-008, REQ-010: When a terminal attaches, the app shall show it.' }
    expect(statementRecords(carrier, file, plans, { headerKeys, requirementText: texts() })).toStrictEqual([
      { line: 6, id: 'REQ-008', hash: hash12(SERVER_REQ) },
      { line: 6, id: 'REQ-010', problem: 'not cited by the row of its case (server)' },
    ])
  })

  it('flags the record when the case\'s own plan changes the requirement, not when the other plan does', () => {
    expect(review(texts())).toStrictEqual([])
    expect(review(texts({ 'fixes|REQ-008': `${FIXES_REQ}, amended` }))).toStrictEqual(['REQ-008 text changed since line 6 was confirmed'])
    expect(review(texts({ 'server|REQ-008': `${SERVER_REQ}, amended` }))).toStrictEqual([])
  })

  it('falls back to the one header plan that defines the ID when no test sits on the record\'s line', () => {
    const moved = [{ line: 40, id: 'REQ-010', hash: 'aaaaaaaaaaaa' }, { line: 41, id: 'REQ-008', hash: 'aaaaaaaaaaaa' }]
    expect(currentRequirementHashes({ file, source, records: moved, index: plans, headerKeys, requirementText: texts() }))
      .toStrictEqual(new Map([['40|REQ-010', hash12('### REQ-010 — Fixes')]]))
  })
})

describe(formatRecords, () => {
  it('prints one register record per named ID, and what it could not resolve apart', () => {
    expect(formatRecords('src/a.test.ts', [{ line: 6, id: 'REQ-008', hash: 'aaaaaaaaaaaa' }, { line: 9, id: 'DGAP-039', hash: 'bbbbbbbbbbbb' }, { line: 12, id: 'REQ-099', problem: 'not in the case\'s plan' }]))
      .toStrictEqual({
        records: ['Requirement: src/a.test.ts:6 REQ-008 aaaaaaaaaaaa', 'Requirement: src/a.test.ts:9 DGAP-039 bbbbbbbbbbbb'],
        problems: ['src/a.test.ts:12 REQ-099: not in the case\'s plan'],
      })
  })
})

describe(subPhasePlan, () => {
  const plans = new Map([
    ['fixes', '/d/phase-23-remote/subphase-3-always-on-fixes/Fixes Test Plan.md'],
    ['server', '/d/phase-23-remote/subphase-2-always-on-server/Server Test Plan.md'],
    ['elsewhere', '/d/phase-24-other/subphase-2-other/Other Test Plan.md'],
  ])

  it('finds the plan of a sibling sub-phase by its number', () => {
    expect(subPhasePlan(plans, 'fixes', 2)).toBe('server')
  })

  it('finds nothing for a sub-phase with no plan, or a plan outside a sub-phase folder', () => {
    expect(subPhasePlan(plans, 'fixes', 9)).toBeNull()
    expect(subPhasePlan(new Map([['flat', '/d/locks/Lock Test Plan.md']]), 'flat', 2)).toBeNull()
  })
})

describe(withPlanLine, () => {
  const LINE = 'Test Plan: lock-store §4.1.1'

  it('adds the plan line at the end of the header, or at the top after directives when there is no header', () => {
    expect(withPlanLine('// Locks — x\n// NO-TRACE: y\nimport a', LINE)).toStrictEqual({ source: '// Locks — x\n// NO-TRACE: y\n// Test Plan: lock-store §4.1.1\nimport a', action: 'insert' })
    expect(withPlanLine('// Locks — the store that\n// decides who holds a lock.\nimport a', LINE)).toStrictEqual({ source: '// Locks — the store that\n// decides who holds a lock.\n// Test Plan: lock-store §4.1.1\nimport a', action: 'insert' })
    expect(withPlanLine('import a', LINE)).toStrictEqual({ source: '// Test Plan: lock-store §4.1.1\nimport a', action: 'insert' })
    expect(withPlanLine('// @vitest-environment jsdom\nimport a', LINE)).toStrictEqual({ source: '// @vitest-environment jsdom\n// Test Plan: lock-store §4.1.1\nimport a', action: 'insert' })
    expect(withPlanLine('/* eslint-disable x */\n// Locks — x\nimport a', LINE)).toStrictEqual({ source: '/* eslint-disable x */\n// Locks — x\n// Test Plan: lock-store §4.1.1\nimport a', action: 'insert' })
  })

  it.each(['// docs/development/locks/Lock Store Test Plan.md', '//   docs/development/locks/Lock Store Test Plan.md.'])('replaces an old-style citation whose plan path is on the next line: "%s"', (path) => {
    expect(withPlanLine(`// Locks — x\n// Test Plan §4.1.1:\n${path}\nimport a`, LINE)).toStrictEqual({ source: '// Locks — x\n// Test Plan: lock-store §4.1.1\nimport a', action: 'replace' })
  })

  it.each([
    '// Test Plan: docs/development/locks/Lock Store Test Plan.md §4.1.1',
    '// Test Plan §4.1.1: docs/development/locks/Lock Store Test Plan.md',
    '// Test Plan §4.1.3:',
    '// Test Plan: docs/development/locks/Lock Store Test Plan.md §4.3, §11.2.',
  ])('replaces the old-style line "%s", which holds only the plan citation', (old) => {
    expect(withPlanLine(`// Locks — x\n${old}\nimport a`, LINE)).toStrictEqual({ source: '// Locks — x\n// Test Plan: lock-store §4.1.1\nimport a', action: 'replace' })
  })

  it('leaves a plan line with prose, a wrapped one, a plan cited in prose or a different standard one for the reviewer', () => {
    expect(withPlanLine("// Locks — x\n// Test Plan §4.11, T-U-23.2.34: this computer's proxy\nimport a", LINE)).toStrictEqual({ problem: 'the plan line holds more than the citation: edit it by hand' })
    expect(withPlanLine('// Locks — x\n// Test Plan: docs/development/locks/\n//   Lock Store Test Plan.md §4.1\nimport a', LINE)).toStrictEqual({ problem: 'the plan line holds more than the citation: edit it by hand' })
    expect(withPlanLine("// Locks — x\n// Test Plan §4.1.1:\n//   the store's cases in docs/development/locks/Lock Store Test Plan.md\nimport a", LINE)).toStrictEqual({ problem: 'the plan line holds more than the citation: edit it by hand' })
    expect(withPlanLine('// Locks — x (Lock Store Test Plan.md\n// §4.1). Test Plan: docs/locks/Lock Store Test Plan.md\nimport a', LINE)).toStrictEqual({ problem: 'the header cites a plan in its prose: edit it by hand' })
    expect(withPlanLine('// Locks — x\n// Test Plan: lock-ui §3.2\nimport a', LINE)).toStrictEqual({ problem: 'the header names lock-ui §3.2; the cases resolve to lock-store §4.1.1' })
  })

  it('changes nothing when the header already has the line', () => {
    expect(withPlanLine(`// Locks — x\n// ${LINE}\nimport a`, LINE)).toStrictEqual({ source: `// Locks — x\n// ${LINE}\nimport a`, action: 'same' })
  })
})
