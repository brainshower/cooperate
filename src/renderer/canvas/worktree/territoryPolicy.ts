// =============================================================================
// territoryPolicy — is the terrace enabled, and was it auto-disabled?
// REQ-033 (OQ-01): default + no WebGL2 → off (auto-disabled, never stored);
// explicit choice → honoured (an explicit "on" without WebGL2 renders on the CPU).
// =============================================================================

import { useSyncExternalStore } from 'react'
import { useSettingsStore } from '../../stores/settingsStore'
import type { AppSettings } from '../../../shared/types'
import { subscribeWebGL2, webgl2Available } from './territoryCapability'

export interface TerritoryPolicy {
  enabled: boolean
  /** True only when the default was overridden because WebGL2 is unavailable. */
  autoDisabled: boolean
}

export function resolveTerritoryPolicy(
  setting: boolean,
  choice: AppSettings['worktreeTerritoryChoice'],
  webgl2: boolean,
): TerritoryPolicy {
  // Only a terrace that would otherwise be ON is auto-disabled. A stored `false`
  // with no recorded choice is a setting saved before the choice existed — the
  // user's own explicit off — and must never read as auto-disabled (GAP-010).
  if (!webgl2 && choice === 'default' && setting) return { enabled: false, autoDisabled: true }
  return { enabled: setting, autoDisabled: false }
}

export function useTerritoryPolicy(): TerritoryPolicy {
  const setting = useSettingsStore((s) => s.showWorktreeTerritory)
  const choice = useSettingsStore((s) => s.worktreeTerritoryChoice ?? 'default')
  const webgl2 = useSyncExternalStore(subscribeWebGL2, webgl2Available, webgl2Available)
  return resolveTerritoryPolicy(setting, choice, webgl2)
}

/** The Settings toggle's write: the value AND the fact that it was chosen. */
export function chooseTerritory(value: boolean): void {
  const store = useSettingsStore.getState()
  store.setSetting('showWorktreeTerritory', value)
  store.setSetting('worktreeTerritoryChoice', value ? 'on' : 'off')
}
