import { expect, test } from 'vitest'
import { headerText, stoppedReason } from './answers'
import type { Interrupt } from '../../shared/types'
test.each([[['Joe'], 'Joe is asking'], [['Joe', 'Ann'], 'Joe and Ann are asking'], [['Joe', 'Ann', 'Sal'], 'Joe and 2 others are asking']])('T-U-072 header names %j', (names, expected) => {
  expect(headerText(names as string[])).toBe(expected)
})
test('T-U-076 stopped reasons distinguish timeout and stop without inventing a timeout', () => {
  const record = { actor: { displayName: 'Joe' }, resolution: 'timeout', timeoutMs: 120000 } as Interrupt
  expect(stoppedReason(record)).toBe('No answer within 2 minutes, so Joe carried on without them.')
  expect(stoppedReason({ ...record, resolution: 'cancel', cancelledBy: 'stop' })).toBe('Joe was stopped.')
  expect(stoppedReason({ ...record, resolution: 'accept' })).toBeUndefined()
})
