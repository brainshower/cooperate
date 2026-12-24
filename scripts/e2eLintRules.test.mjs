import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it, test } from 'vitest'
import caseId from './eslint-rules/e2e-case-id.mjs'
import purposeHeader from './eslint-rules/e2e-purpose-header.mjs'

const linter = new Linter()
const lint = (code, filename = 'e2e/sample.spec.ts') =>
  linter.verify(code, {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { e2e: { rules: { 'case-id': caseId, 'purpose-header': purposeHeader } } },
    rules: { 'e2e/case-id': 'warn', 'e2e/purpose-header': 'warn' },
  }, filename).map((message) => `${message.ruleId}: ${message.messageId}`)

const HEADER = [
  '// Board citations — Phase 5B.1 (REQ-032)',
  '// Test Plan: map-panel §4.1.13',
  '// Follows citation links in a real board card.',
  '',
].join('\n')
const withHeader = (body) => HEADER + body

describe('e2e/case-id', () => {
  it('accepts each ID shape in the grammar, in plain and template titles', () => {
    for (const title of ['T-E-006 x', 'T-E-123 x', 'T-E-2.3.01 x', 'T-E-5B.1.04 x', 'T-I-12.1.003 x', 'T-A-01 x', 'INV-04 x', 'AUX-voice.mic x']) {
      expect(lint(withHeader(`test('${title}', async () => {})`)), title).toStrictEqual([])
    }
    expect(lint(withHeader('test(`T-E-034 ${kind} release`, async () => {})'))).toStrictEqual([])
    expect(lint(withHeader("test.skip('T-E-008 skipped for now', async () => {})"))).toStrictEqual([])
  })

  it('flags a title with no ID, an ID with no behavior, and a template that starts with an expression', () => {
    expect(lint(withHeader("test('cookies do not cross', async () => {})"))).toStrictEqual(['e2e/case-id: missing'])
    expect(lint(withHeader("test('T-E-006', async () => {})"))).toStrictEqual(['e2e/case-id: shape'])
    expect(lint(withHeader('test(`${kind} T-E-034 release`, async () => {})'))).toStrictEqual(['e2e/case-id: missing'])
    expect(lint(withHeader("test.fixme('no id here', async () => {})"))).toStrictEqual(['e2e/case-id: missing'])
  })

  it('flags IDs outside the grammar: unit and manual layers, letter suffixes, two-part IDs', () => {
    for (const id of ['T-U-5B.1.61', 'T-M-001', 'T-E-012b', 'T-E-3.2']) {
      expect(lint(withHeader(`test('${id} something', async () => {})`)), id).toStrictEqual(['e2e/case-id: shape'])
    }
  })

  it('flags a second ID in the title: it belongs in a covers annotation', () => {
    expect(lint(withHeader("test('T-E-034 T-E-5B.3.01 release completes the handoff', async () => {})"))).toStrictEqual(['e2e/case-id: several'])
    expect(lint(withHeader("test('T-E-008 cookies do not cross', { annotation: { type: 'covers', description: 'T-E-009' } }, async () => {})"))).toStrictEqual([])
  })

  it('ignores describe, step, hooks, a skip with no title, and NO-TRACE files', () => {
    expect(lint(withHeader("test.describe('a group', () => {})\ntest.beforeEach(async () => {})\ntest.skip(process.platform !== 'darwin', 'macOS only')"))).toStrictEqual([])
    expect(lint(withHeader("test('T-E-001 x', async () => { await test.step('arrange the board', async () => {}) })"))).toStrictEqual([])
    expect(lint("// NO-TRACE: repro for the lost-focus bug\ntest('focus survives a reload', async () => {})")).toStrictEqual([])
  })
})

describe('e2e/purpose-header', () => {
  it('accepts a header with Phase, REQ and the Test Plan line, or a NO-TRACE line', () => {
    expect(lint(withHeader("import { test } from '@playwright/test'"))).toStrictEqual([])
    expect(lint("// NO-TRACE: contract test for the CLI envelope\nimport { test } from '@playwright/test'")).toStrictEqual([])
    expect(lint("// Skills — Phase 16, Phase 17 (REQ-004)\n// Test Plans: phase-a §4, phase-b §2\nimport { test } from '@playwright/test'")).toStrictEqual([])
  })

  it('accepts Plan sections in place of REQ ids, for a Plan that has none', () => {
    expect(lint("// Voice Models — speech chain — Phase 1 (Plan §3 Voice, §7.2)\n// Test Plan: voice-models §4.3\nimport { test } from '@playwright/test'")).toStrictEqual([])
    // A bare "Plan" with no section, or a § with no "Plan", is not a citation.
    expect(lint("// Voice Models — speech chain — Phase 1 (Plan)\n// Test Plan: docs/v Test Plan.md §4.3\nimport { test } from '@playwright/test'")).toStrictEqual(['e2e/purpose-header: incomplete'])
    expect(lint("// Voice Models — speech chain — Phase 1 (§3 Voice)\n// Test Plan: docs/v Test Plan.md §4.3\nimport { test } from '@playwright/test'")).toStrictEqual(['e2e/purpose-header: incomplete'])
  })

  it('flags a spec with no header, or a header missing a field', () => {
    expect(lint("import { test } from '@playwright/test'")).toStrictEqual(['e2e/purpose-header: missing'])
    expect(lint("// Board citations — Phase 5B.1 (REQ-032)\nimport { test } from '@playwright/test'")).toStrictEqual(['e2e/purpose-header: incomplete'])
    expect(lint("// Board citations (REQ-032)\n// Test Plan: docs/x.md §1\nimport { test } from '@playwright/test'")).toStrictEqual(['e2e/purpose-header: incomplete'])
  })

  it('reads only comments before the first line of code, and only checks spec files', () => {
    expect(lint("import { test } from '@playwright/test'\n" + HEADER)).toStrictEqual(['e2e/purpose-header: missing'])
    expect(lint("export const helper = 1", 'e2e/fixtures/helper.ts')).toStrictEqual([])
  })
})

describe('traceability header fields', () => {
  it('accepts a key with its section and rejects malformed keys', () => {
    expect(lint(HEADER)).toStrictEqual([])
    expect(lint(HEADER.replace(' §4.1.13', ''))).toStrictEqual([])
    expect(lint(HEADER.replace('map-panel', 'Map/Panel'))).toStrictEqual(['e2e/purpose-header: incomplete'])
    expect(lint(HEADER.replace('map-panel', 'docs/Map Panel Test Plan.md'))).toStrictEqual(['e2e/purpose-header: incomplete'])
    expect(lint(HEADER.replace('map-panel §4.1.13', 'map-panel §4.1.13, docs/Other Test Plan.md §2'))).toStrictEqual(['e2e/purpose-header: incomplete'])
    expect(lint(HEADER.replace('map-panel §4.1.13', 'map-panel §4.1.13,\n// and docs/Other Test Plan.md §2'))).toStrictEqual(['e2e/purpose-header: incomplete'])
  })

  it('requires the purpose before the plan citation', () => {
    const [purpose, citation, ...tail] = HEADER.split('\n')
    expect(lint([citation, purpose, ...tail].join('\n'))).toStrictEqual(['e2e/purpose-header: order'])
  })
})

describe('contributor issue trace', () => {
  it('accepts a linked issue in place of a plan for an untraced test', () => {
    const source = "// Focus — preserves selection — Phase 1 (REQ-001)\ntest('keeps focus', { annotation: { type: 'issue', description: 'https://example.invalid/issues/42' } }, async () => {})"
    expect(lint(source)).toStrictEqual([])
  })

  it('requires a valid issue URL on every untraced test', () => {
    const source = "// Focus — preserves selection — Phase 1 (REQ-001)\ntest('keeps focus', { annotation: [{ type: 'issue', description: '42' }] }, async () => {})"
    expect(lint(source)).toStrictEqual(expect.arrayContaining(['e2e/case-id: missing', 'e2e/purpose-header: incomplete']))
  })
})

test('offers an automatic header order fix that keeps a wrapped citation intact', () => {
  const config = {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { e2e: { rules: { 'purpose-header': purposeHeader } } },
    rules: { 'e2e/purpose-header': 'warn' },
  }
  const source = '// Test Plans: board §1,\n// and map §2\n// Canvas — Phase 1 (REQ-001)\n// Independent app copies.\n'
  const result = linter.verifyAndFix(source, config, 'e2e/example.spec.ts')
  expect(result).toMatchObject({
    fixed: true,
    messages: [],
    output: '// Canvas — Phase 1 (REQ-001)\n// Test Plans: board §1,\n// and map §2\n// Independent app copies.\n',
  })
})
