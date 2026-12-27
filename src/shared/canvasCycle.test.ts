// Canvas cycling — wrap and skip canvases visible in sibling windows
// Test Plan: one-workspace-per-window §1
import { expect, test } from 'vitest'
import { cycleCanvas } from './canvasCycle'

// Requirement: REQ-010 Cycling shall skip visible siblings, wrap and leave a window with no alternative unchanged.
test('T-U-23.4.302 cycle in tab order in both directions', () => {
  expect(cycleCanvas(['a','b','c'],'a',1,['b'])).toBe('c')
  expect(cycleCanvas(['a','b','c'],'a',-1,['c'])).toBe('b')
  expect(cycleCanvas(['a','b','c'],'c',1,[])).toBe('a')
  expect(cycleCanvas(['a','b'],'a',1,['b'])).toBeUndefined()
  expect(cycleCanvas(['a'],'a',-1,[])).toBeUndefined()
  expect(cycleCanvas([],undefined,1,[])).toBeUndefined()
})
