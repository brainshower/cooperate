import { it, expect } from 'vitest'
import { sourceOffset, preciseFunctionCount, streamingRenderCounts } from './streaming.mjs'

it('converts zero-based line and column to UTF-16 offsets, preserving CRLF widths', () => {
  expect(sourceOffset('abc\ndef\nghi', 0, 2)).toBe(2)
  expect(sourceOffset('abc\ndef\nghi', 2, 1)).toBe(9)
  expect(sourceOffset('😀\r\nrender()', 1, 3)).toBe(7)
})

const fn = (startOffset, endOffset, count) => ({ ranges: [{ startOffset, endOffset, count }] })
const coverage = { result: [
  { scriptId: 'unrelated', functions: [fn(0, 500, 999)] },
  { scriptId: 'renderer', functions: [fn(0, 500, 1), fn(100, 200, 400), fn(120, 140, 17), fn(200, 250, 0)] },
] }

it('selects the exact script and smallest enclosing function instead of the bundle wrapper', () => {
  expect(preciseFunctionCount(coverage, { scriptId: 'renderer', offset: 100 })).toBe(400)
  expect(preciseFunctionCount(coverage, { scriptId: 'renderer', offset: 120 })).toBe(17)
  // An end offset is exclusive; a start offset is inclusive. Zero is valid.
  expect(preciseFunctionCount(coverage, { scriptId: 'renderer', offset: 200 })).toBe(0)
})

it('rejects a missing target instead of reporting a fabricated zero count', () => {
  expect(() => preciseFunctionCount(coverage, { scriptId: 'missing', offset: 100 })).toThrow(/did not include/)
  expect(() => preciseFunctionCount(coverage, { scriptId: 'renderer', offset: 500 })).toThrow(/did not include/)
  expect(() => preciseFunctionCount(null, { scriptId: 'renderer', offset: 100 })).toThrow(/did not include/)
})

it('counts an omitted completion function as zero only after identifying its streaming range', () => {
  const target = { scriptId: 'renderer', offset: 100 }
  // V8 can report other functions (including the enclosing bundle), but omit
  // the memoized parser because it was not called since takePreciseCoverage.
  const completion = { result: [{ scriptId: 'renderer', functions: [fn(0, 500, 7), fn(200, 250, 2)] }] }
  expect(streamingRenderCounts(coverage, completion, target)).toMatchObject({ streamingRenders: 400, completionRenders: 0, completionFunctionPresent: false })
  expect(streamingRenderCounts(coverage, { result: [] }, target)).toMatchObject({ streamingRenders: 400, completionRenders: 0 })
})

it('requires valid streaming evidence and completion coverage rather than treating collector failures as zero', () => {
  const target = { scriptId: 'renderer', offset: 100 }
  expect(() => streamingRenderCounts({ result: [] }, { result: [] }, target)).toThrow(/streaming/i)
  expect(() => streamingRenderCounts(coverage, null, target)).toThrow(/completion/i)
  const completion = { result: [{ scriptId: 'renderer', functions: [fn(100, 200, 1)] }] }
  expect(streamingRenderCounts(coverage, completion, target)).toMatchObject({ streamingRenders: 400, completionRenders: 1, completionFunctionPresent: true })
})
