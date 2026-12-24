// REQ-033 T-U-095 (policy half): the terrace's default / explicit-choice / WebGL2 rules.
import { expect, test } from 'vitest'
import { resolveTerritoryPolicy } from './territoryPolicy'

test('T-U-095 never-set + no WebGL2 → off (auto-disabled); explicit on + no WebGL2 → on (CPU); WebGL2 back → the default applies; a choice stays distinguishable', () => {
  expect(resolveTerritoryPolicy(true, 'default', false)).toStrictEqual({ enabled: false, autoDisabled: true })
  expect(resolveTerritoryPolicy(true, 'on', false)).toStrictEqual({ enabled: true, autoDisabled: false })
  expect(resolveTerritoryPolicy(false, 'off', false)).toStrictEqual({ enabled: false, autoDisabled: false })
  expect(resolveTerritoryPolicy(true, 'default', true)).toStrictEqual({ enabled: true, autoDisabled: false })
  expect(resolveTerritoryPolicy(false, 'off', true)).toStrictEqual({ enabled: false, autoDisabled: false })
  // the auto-disable is derived, never written: a 'default' choice survives it
  expect(resolveTerritoryPolicy(true, 'default', false).autoDisabled && resolveTerritoryPolicy(true, 'default', true).enabled).toBe(true)
})

test('T-U-095 a terrace switched off before the choice was recorded is an explicit off, never shown as auto-disabled', () => {
  // settings saved before this work: showWorktreeTerritory false, no worktreeTerritoryChoice (reads as 'default')
  expect(resolveTerritoryPolicy(false, 'default', false)).toStrictEqual({ enabled: false, autoDisabled: false })
  expect(resolveTerritoryPolicy(false, 'default', true)).toStrictEqual({ enabled: false, autoDisabled: false })
  // the true default is unchanged
  expect(resolveTerritoryPolicy(true, 'default', false)).toStrictEqual({ enabled: false, autoDisabled: true })
})
