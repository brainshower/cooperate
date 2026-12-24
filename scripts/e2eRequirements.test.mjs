import { describe, expect, it, test } from 'vitest'
import { draftRequirements, requirementSection } from './e2e-requirements.mjs'

const plan = [
  '# Browser Test Plan',
  '### REQ-002 cases',
  '| Test ID | File | Acceptance criterion | Description |',
  '|---|---|---|---|',
  '| T-E-001 | e2e/browser.spec.ts | AC2 | Cookie isolation |',
  '| T-E-002 | e2e/browser.spec.ts | | Restart |',
].join('\n')
const requirements = [
  '## REQ-002 — Isolate cookies',
  'The browser isolates each workspace.',
  '**Acceptance criteria**',
  '- **AC1:** Given a workspace, when a browser opens, then its cookies are loaded.',
  '- **AC2:** Given two workspaces, when either sets a cookie, then the browser keeps the jars separate.',
  '## REQ-003 — Preserve history',
  '- AC1: The browser shall preserve history.',
].join('\n')

describe('drafts from acceptance criteria', () => {
  it('selects the referenced acceptance criterion and marks text as a draft', () => {
    expect(draftRequirements('T-E-001', plan, requirements)).toMatchObject({
      drafts: [{
        status: 'draft', requirement: 'REQ-002', criterion: 'AC2',
        statement: 'REQ-002: When either sets a cookie, the app shall ensure that the browser keeps the jars separate.',
      }],
    })
  })

  it('reports ambiguity rather than picking between unrelated criteria', () => {
    expect(draftRequirements('T-E-002', plan, requirements)).toMatchObject({
      drafts: [], needs: expect.stringMatching(/criterion/i),
    })
  })

  it('returns only the requirement text from its own document section', () => {
    const text = requirementSection(requirements, 'REQ-002')
    expect(text).toContain('keeps the jars separate')
    expect(text).not.toContain('REQ-003')
    expect(requirementSection('| REQ-009 | A supported behavior |\n| REQ-010 | Another behavior |', 'REQ-009'))
      .toBe('| REQ-009 | A supported behavior |')
    expect(requirementSection(requirements, 'REQ-999')).toBeNull()
  })
})

test('expands numbered c-ranges and includes continuation lines in their drafts', () => {
  const plan = '#### REQ-060 test\n| T-E-009 | board.spec.ts | reload, show an error and Retry (c1–c3) |'
  const text = '## REQ-060 — Restore\n**Acceptance criteria.**\n\n1. Given a restored board, then the board waits\n   for registration.\n2. Given a load failure, then the board shows the error.\n3. Given Retry, then the board reloads.\n'
  expect(draftRequirements('T-E-009', plan, text).drafts.map((draft) => draft.statement)).toStrictEqual([
    'REQ-060: When the stated condition applies (a restored board), the app shall ensure that the board waits for registration.',
    'REQ-060: When the stated condition applies (a load failure), the app shall ensure that the board shows the error.',
    'REQ-060: When the stated condition applies (Retry), the app shall ensure that the board reloads.',
  ])
})

test('extracts drafts exclusively from status file rows', async () => {
  const { draftStatusRows } = await import('./e2e-requirements.mjs')
  expect(draftStatusRows([
    { file: 'e2e/board.spec.ts', tests: [{ test: 'e2e/board.spec.ts:5', title: 'restores' }] },
    { family: 'board', tests: 1 },
    { summary: true, tests: 1 },
  ])).toMatchObject([{ test: 'e2e/board.spec.ts:5', drafts: [] }])
})

test('returns one draft per convertible criterion and identifies the criterion that needs a hand-written statement', () => {
  const plan = '#### REQ-060 test\n| T-E-009 | board.spec.ts | c1–c3 |'
  const text = '## REQ-060 — Restore\n- AC1: The board shall load.\n- AC2: Given a saved board, when it opens, then it shall wait and it shall retry.\n- AC3: The board shall show its content.'
  const result = draftRequirements('T-E-009', plan, text)
  expect(result.drafts.map(({ criterion, statement }) => [criterion, statement])).toStrictEqual([
    ['AC1', 'REQ-060: The board shall load.'],
    ['AC3', 'REQ-060: The board shall show its content.'],
  ])
  expect(result.needs).toMatch(/REQ-060 AC2/)
})
