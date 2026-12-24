// @vitest-environment jsdom
// Interface size: the window zoom stays within 50-200 % in 10 % steps, reads as a
// percentage, and the Bigger / Smaller actions do nothing at the ends of the range.
import { afterEach, expect, vi, test } from 'vitest'

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: {
    release: vi.fn(), setPendingTransfer: vi.fn(), setPendingRestore: vi.fn(), dispose: vi.fn(),
    disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false),
  },
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import { applyUiScale } from './uiScale'
import { scalePercent, stepScale } from './scale'
import { runAction } from './runAction'
import { useSettingsStore } from '../stores/settingsStore'

const previousScale = useSettingsStore.getState().uiScale
afterEach(() => {
  vi.unstubAllGlobals()
  useSettingsStore.setState({ uiScale: previousScale })
})

test('phase17 T-U-049 interface scale clamps and snaps in tenths', () => {
  const apply = vi.fn()
  vi.stubGlobal('electronAPI', { setUiScale: apply })
  for (const scale of [.2, .56, 1.23, 3, NaN]) applyUiScale(scale)
  expect(apply.mock.calls.map(call => call[0])).toEqual([.5, .6, 1.2, 2, 1])
})

test('phase17 T-U-049 interface scale reads as a whole percentage', () => {
  expect([.5, .9, 1, 1.1, 1.5, 2].map(scalePercent)).toEqual(['50%', '90%', '100%', '110%', '150%', '200%'])
  expect(scalePercent(1.2000000000000002)).toBe('120%')
})

test('phase17 T-U-049 Bigger at 200% and Smaller at 50% change nothing', async () => {
  vi.stubGlobal('electronAPI', { settingsSet: vi.fn().mockResolvedValue(undefined) })
  expect(stepScale(2, 1)).toBe(2)
  expect(stepScale(.5, -1)).toBe(.5)
  expect(stepScale(1, 1)).toBe(1.1)
  expect(stepScale(1, -1)).toBe(.9)

  useSettingsStore.setState({ uiScale: 2 })
  await runAction('interfaceBigger')
  expect(useSettingsStore.getState().uiScale).toBe(2)
  await runAction('interfaceSmaller')
  expect(useSettingsStore.getState().uiScale).toBe(1.9)

  useSettingsStore.setState({ uiScale: .5 })
  await runAction('interfaceSmaller')
  expect(useSettingsStore.getState().uiScale).toBe(.5)
  await runAction('interfaceBigger')
  expect(useSettingsStore.getState().uiScale).toBe(.6)
  await runAction('interfaceReset')
  expect(useSettingsStore.getState().uiScale).toBe(1)
})
