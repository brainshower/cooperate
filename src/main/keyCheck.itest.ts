import { it, expect } from 'vitest'
import { KEY_CHECKS, checkKey } from './keyCheck'

// Deliberately invalid input only. Never reads credentials or writes a store.
const liveTest = process.env.CATE_LIVE_KEY_CHECK === '1' ? it.concurrent : it.skip
liveTest.each(Object.keys(KEY_CHECKS))('phase17 T-A-002 %s rejects a deliberately invalid key at its real endpoint', async id => {
  const result = await checkKey(id, 'phase17-deliberately-invalid-key-do-not-save', `live-${id}`, 0)
  expect(result.result, `${id}: ${result.result}`).toBe('rejected')
})
