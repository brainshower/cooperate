import { describe, expect, it, test } from 'vitest'
import { planCitations } from './e2e-trace-check.mjs'

test('preserves case references after a keyed plan section', () => {
  const citations = planCitations('extension-sources §4.6, T-E-013 and T-E-014, map-panel §4.2')
  expect(citations.map(({ cite, tail }) => [cite, tail])).toEqual([
    ['extension-sources', ' §4.6, T-E-013 and T-E-014'],
    ['map-panel', ' §4.2'],
  ])
})
import { convertLint, summarizeConversion } from './e2e-codemod.mjs'

const convert = (source, kind) => convertLint(source, { kind, file: 'e2e/board.spec.ts' })
const roundTrip = (source, kind) => {
  const result = convert(source, kind)
  expect(convert(result.source, kind)).toMatchObject({ source: result.source, changed: 0 })
  return result
}

describe('mechanical lint conversions', () => {
  it('applies the strict equality suggestion and preserves unrelated calls', () => {
    const source = 'test("a", () => { expect(x).toEqual(y); unrelated.toEqual(z) })'
    expect(roundTrip(source, 'strict-equality')).toMatchObject({
      source: 'test("a", () => { expect(x).toStrictEqual(y); unrelated.toEqual(z) })', changed: 1, remaining: [],
    })
  })

  it('removes action timeouts and keeps other options and the assertion timeout', () => {
    const source = "await page.getByTestId('card').click({ timeout: 2000, force: true })\nawait card.press('Enter', { timeout: 1000 })\nawait expect(card).toBeVisible({ timeout: 2500 })"
    const result = roundTrip(source, 'action-timeouts')
    expect(result).toMatchObject({ changed: 2, remaining: [] })
    expect(result.source).toContain("click({ force: true })")
    expect(result.source).toContain("press('Enter')")
    expect(result.source).toContain('toBeVisible({ timeout: 2500 })')
  })

  it('reports an action timeout when its deletion would drop a comment', () => {
    const source = 'await card.click({ /* note */ timeout: 1000 })'
    expect(roundTrip(source, 'action-timeouts')).toMatchObject({ source, changed: 0, remaining: [expect.objectContaining({ line: 1 })] })
  })

  it('uses a fixture constant for literal and arithmetic timeouts', () => {
    const source = "import { test } from '@playwright/test'\ntest.setTimeout(5 * 1000)\nawait expect(card).toBeVisible({ timeout: 5_000 })"
    const result = roundTrip(source, 'named-timeouts')
    expect(result).toMatchObject({ changed: 2, remaining: [], timeouts: [['E2E_TIMEOUT_5000_MS', 5000]] })
    expect(result.source).toContain("import { E2E_TIMEOUT_5000_MS } from './fixtures/timeouts'")
    expect(result.source.match(/E2E_TIMEOUT_5000_MS/g)).toHaveLength(3)
  })

  it('moves setup calls into beforeEach and reports mutable declarations for review', () => {
    const source = "import { test } from '@playwright/test'\nlet shared = makeState()\nprepareState()\ntest('test', () => { expect(shared).toBeDefined() })"
    const result = roundTrip(source, 'setup-hooks')
    expect(result).toMatchObject({ changed: 1, remaining: [expect.objectContaining({ line: 2 })] })
    expect(result.source).toContain('test.beforeEach(() => {\n  prepareState()\n})')
  })

  it('counts changes without exposing source text in the dry-run summary', () => {
    const original = 'expect(actual).toEqual(expected)'
    const result = convert(original, 'strict-equality')
    expect(summarizeConversion({ kind: 'strict-equality', dryRun: true, changes: [result] })).toEqual({
      kind: 'strict-equality', dryRun: true, files: 1, edits: 1, remaining: [],
    })
  })
})

describe('plan key conversion', () => {
  it('converts wrapped citations and plan metadata while preserving unrelated prose', async () => {
    const { convertPlanKeys } = await import('./e2e-codemod.mjs')
    const plans = new Map([['board-ui', '/plans/Board Test Plan.md'], ['map-ui', '/plans/Map Test Plan.md']])
    const source = [
      '// Board — Phase 1 (REQ-001)',
      '// Test Plans: docs/Board Test Plan.md §5,',
      '// and docs/Map Test Plan.md §4',
      '// The prose still names the Board Test Plan.md',
      "test('T-E-001 board', { annotation: { type: 'plan', description: 'Board Test Plan.md' } }, async () => {})",
    ].join('\n')
    const first = convertPlanKeys(source, { file: 'e2e/board.spec.ts', plans })
    expect(first.changed).toBe(2)
    expect(first.remaining).toEqual([])
    expect(first.source).toContain('// Test Plans: board-ui §5, map-ui §4')
    expect(first.source).toContain("description: 'board-ui'")
    expect(first.source).toContain('// The prose still names the Board Test Plan.md')
    expect(convertPlanKeys(first.source, { file: 'e2e/board.spec.ts', plans })).toMatchObject({ source: first.source, changed: 0 })
  })

  it('leaves unresolved citations for review instead of deriving a key', async () => {
    const { convertPlanKeys } = await import('./e2e-codemod.mjs')
    const source = '// Test Plan: docs/Unknown Test Plan.md §5'
    const result = convertPlanKeys(source, { file: 'e2e/board.spec.ts', plans: new Map() })
    expect(result).toMatchObject({ source, changed: 0, remaining: [expect.objectContaining({ line: 1 })] })
  })
})

test('moves typed and literal mutable initialization into a hook while preserving types', () => {
  const original = "import { test } from '@playwright/test'\nlet rows: string[] = []\nlet count = 0\ntest('checks records', () => { expect(rows).toHaveLength(count) })"
  const result = roundTrip(original, 'setup-hooks')
  expect(result.changed).toBe(2)
  expect(result.source).toContain('let rows: string[]\ntest.beforeEach(() => {\n  rows = []\n})')
  expect(result.source).toContain('let count: number\ntest.beforeEach(() => {\n  count = 0\n})')
  expect(result.remaining).toEqual([])
})

test('keeps an unrelated lint disable out of a single-rule dry-run report', () => {
  const original = "// eslint-disable-next-line playwright/no-wait-for-timeout -- deliberate fixture pause\nawait page.waitForTimeout(50)\nexpect(actual).toEqual(expected)"
  expect(roundTrip(original, 'strict-equality').remaining).toEqual([])
})
