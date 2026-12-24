import { expect, test } from 'vitest'
import { affectsAgentAttention, requiresAttention } from './attention'
import type { InterruptReason } from './types'
test.each<InterruptReason>(['inform', 'stalled', 'human-took-over'])('%s never requests attention', reason => {
  expect(requiresAttention({ reason })).toBe(false)
  expect(affectsAgentAttention({ reason })).toBe(false)
})
test.each<InterruptReason>(['authorize', 'disambiguate-goal', 'disambiguate-input', 'acquire', 'escalate', 'join-request', 'claim-return-request'])('%s retains attention', reason => {
  expect(requiresAttention({ reason })).toBe(true)
  expect(affectsAgentAttention({ reason })).toBe(true)
})
test('a comment reply belongs to the resource, without blocking the author', () => {
  expect(requiresAttention({ reason: 'comment-reply' })).toBe(true)
  expect(affectsAgentAttention({ reason: 'comment-reply' })).toBe(false)
})
