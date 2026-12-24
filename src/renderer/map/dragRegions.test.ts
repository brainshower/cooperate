import { expect, test } from 'vitest'
import { classifyDragRegion } from './dragRegions'
const columns = [0, 266, 532].map(left => ({ header: { left, right: left + 250, top: 10, bottom: 40 }, rows: [{ left, right: left + 250, top: 45, bottom: 80 }] }))
test('band gaps and outer thirds reorder; only central thirds demote', () => {
  for (const x of [-10, 10, 240, 258, 280, 780, 800]) expect(classifyDragRegion(x, 25, columns)?.kind).toBe('band-gap')
  expect(classifyDragRegion(125, 25, columns)).toStrictEqual({ kind: 'band-body', column: 0 })
  expect(classifyDragRegion(391, 25, columns)).toStrictEqual({ kind: 'band-body', column: 1 })
  expect(classifyDragRegion(258, 25, columns)).toStrictEqual({ kind: 'band-gap', slot: 1, ambiguous: false })
})
test('rotation occurs at the header boundary with gap/body semantics below', () => {
  expect(classifyDragRegion(20, 40, columns)?.kind).toBe('band-gap')
  expect(classifyDragRegion(20, 42, columns)).toStrictEqual({ kind: 'column-gap', column: 0, row: 0 })
  expect(classifyDragRegion(20, 50, columns)).toStrictEqual({ kind: 'column-body', column: 0, row: 0 })
  expect(classifyDragRegion(20, 90, columns)).toStrictEqual({ kind: 'column-gap', column: 0, row: 1 })
  expect(classifyDragRegion(258, 50, columns)).toBeNull()
})
test('detects an equidistant ambiguous promotion slot', () => {
  // A header with a narrower vertical extent leaves its center in the band gap.
  const data = columns.map((column, index) => index === 1 ? { ...column, header: { ...column.header, bottom: 20 } } : column)
  expect(classifyDragRegion(391, 30, data)).toStrictEqual({ kind: 'band-gap', slot: 1, ambiguous: true })
})
