// Test Plan: phase-3b-pi-runtime §4.1
import { describe, expect, it } from 'vitest'
import { requireHarnessNode } from './harness'

describe('Pi harness invariants', () => {
  it('T-U-3b.1.36 fails an old CI Node and gives local runs the same skip reason', () => {
    expect(() => requireHarnessNode('22.18.0', true)).toThrow('Node >= 22.19.0')
    expect(requireHarnessNode('22.18.0', false)).toContain('Node >= 22.19.0')
    expect(requireHarnessNode('22.19.0', true)).toBeUndefined()
  })
})
