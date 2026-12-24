import { expect, it } from 'vitest'
import { cpuInterval } from './perfCpu.mjs'
it('uses only CPU accrued between fresh samples, excluding all pre-window CPU', () => {
  const a = { sampledAt: 1000, procs: [{ pid: 1, type: 'GPU', seconds: 100 }] }
  const b = { sampledAt: 1400, procs: [{ pid: 1, type: 'GPU', seconds: 100.1 }] }
  expect(cpuInterval(a, b).GPU).toBeCloseTo(25)
  expect(() => cpuInterval(b, b)).toThrow(/fresh/)
})
it('does not attribute a new or reset process lifetime to the interval', () => {
  const a = { sampledAt: 1000, procs: [{ pid: 1, type: 'GPU', seconds: 100 }] }
  const b = { sampledAt: 1400, procs: [{ pid: 1, type: 'GPU', seconds: 1 }, { pid: 2, type: 'Tab', seconds: 50 }] }
  expect(cpuInterval(a, b)).toStrictEqual({})
})
