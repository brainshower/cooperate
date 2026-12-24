// Test Plan: ui-performance §4.6.2
import { expect, test } from 'vitest'
import { statusGlow } from './statusGlow'
// REQ-024: the zoom compensation lives in CSS. The design contract (Pi Agent
// Panel Build Spec §C-3 / §B.5) is unchanged: rim / blur / spread in world px
// divided by the zoom, so the on-screen size is constant.
test('T-U-069 returns calc(<n>px / var(--zoom, 1)) lengths, takes no zoom argument, and omits idle/closed', () => {
  expect(statusGlow).toHaveLength(1)
  expect(statusGlow('needs-input')).toBe('0 0 0 calc(1.5px / var(--zoom, 1)) color-mix(in srgb, var(--status-needs-input) 85%, transparent), 0 0 calc(34px / var(--zoom, 1)) calc(10px / var(--zoom, 1)) color-mix(in srgb, var(--status-needs-input) 42%, transparent)')
  expect(statusGlow('idle')).toBe('')
  expect(statusGlow('closed')).toBe('')
})

test('T-U-069 verifies each token, strength and length against the design contract', () => {
  for (const [state, token, rim, alpha, blur, spread, glow] of [
    ['working', 'working', 1, 40, 22, 3, 20], ['waiting-on-sub-agents', 'waiting', 1, 45, 24, 4, 22],
    ['failed', 'failed', 1.5, 80, 30, 8, 34], ['needs-input', 'needs-input', 1.5, 85, 34, 10, 42],
  ] as const) expect(statusGlow(state)).toBe(`0 0 0 calc(${rim}px / var(--zoom, 1)) color-mix(in srgb, var(--status-${token}) ${alpha}%, transparent), 0 0 calc(${blur}px / var(--zoom, 1)) calc(${spread}px / var(--zoom, 1)) color-mix(in srgb, var(--status-${token}) ${glow}%, transparent)`)
})
