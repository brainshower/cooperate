// Test Plan: phase-3b-pi-runtime §4.3
import { expect, vi, test } from 'vitest'
import { knownThinkingLevels } from './modelDiscovery'

test('T-U-3b.3.09 drops unknown thinking levels and logs them at info', () => {
  const info = vi.fn()
  expect(knownThinkingLevels(['off', 'future', 'max'], info)).toStrictEqual(['off', 'max'])
  expect(info).toHaveBeenCalledExactlyOnceWith('Ignoring unknown Pi thinking level: future')
})
