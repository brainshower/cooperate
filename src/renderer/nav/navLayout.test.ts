import { describe, expect, it } from 'vitest'
import { resizeAtDivider } from './navLayout'

describe(resizeAtDivider, () => {
  const mins = [120, 72, 72]
  it('moves space between the two regions beside the divider only', () => {
    expect(resizeAtDivider([400, 200, 200], 2, 50, mins)).toStrictEqual([400, 250, 150])
    expect(resizeAtDivider([400, 200, 200], 1, -100, mins)).toStrictEqual([300, 300, 200])
  })
  it('stops at the minimum of either region', () => {
    expect(resizeAtDivider([400, 200, 200], 2, 500, mins)).toStrictEqual([400, 328, 72])
    expect(resizeAtDivider([400, 200, 200], 1, -1000, mins)).toStrictEqual([120, 480, 200])
  })
  it('does not move when a region is already below its minimum on the side it would shrink', () => {
    expect(resizeAtDivider([100, 200], 1, -30, [120, 72])).toStrictEqual([100, 200])
  })
  it('ignores a divider that does not exist', () => {
    expect(resizeAtDivider([400, 200], 0, 50, mins)).toStrictEqual([400, 200])
    expect(resizeAtDivider([400, 200], 2, 50, mins)).toStrictEqual([400, 200])
  })
  it('keeps the total height', () => {
    const after = resizeAtDivider([333, 217, 150], 2, 41, mins)
    expect(after.reduce((a, b) => a + b, 0)).toBe(700)
  })
})
