import { expect, test } from 'vitest'
import { buildSections } from './handles'
test('T-U-004/005: assigns stable unique handles and exact line offsets', () => {
  const inputs = [
    { kind: 'page' as const, number: 12, text: 'one\ntwo' },
    { kind: 'slide' as const, number: 3, text: 'three' },
    { kind: 'sheet' as const, name: 'Budget', text: 'four' },
    { kind: 'heading' as const, name: 'Quarterly Plan', text: 'five' },
    { kind: 'heading' as const, name: 'Quarterly Plan', text: 'six' },
  ]
  const result = buildSections(inputs)
  expect(result.sections.map((s) => s.section)).toStrictEqual([
    'p12',
    'slide-3',
    'sheet:Budget',
    'h:quarterly-plan',
    'h:quarterly-plan-2',
  ])
  expect(result.sections.map((s) => [s.startLine, s.endLine])).toStrictEqual([
    [1, 2],
    [3, 3],
    [4, 4],
    [5, 5],
    [6, 6],
  ])
  expect(result.sections.map((s) => s.label)).toStrictEqual([
    'p. 12',
    'Slide 3',
    'Sheet: Budget',
    '§ Quarterly Plan',
    '§ Quarterly Plan',
  ])
  expect(buildSections(inputs)).toStrictEqual(result)
})
