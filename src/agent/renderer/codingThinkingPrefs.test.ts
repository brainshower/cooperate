// Test Plan: phase-3b-pi-runtime §4.1
import { beforeEach, describe, expect, it, vi } from 'vitest'

const setSetting = vi.hoisted(() => vi.fn())
vi.mock('../../renderer/stores/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ setSetting }) },
}))

import { saveDefaultThinkingLevel } from './codingThinkingPrefs'

describe(saveDefaultThinkingLevel, () => {
  beforeEach(() => vi.clearAllMocks())

  it('T-U-3b.1.32 persists a thinking level selected in any composer', () => {
    saveDefaultThinkingLevel('high')
    expect(setSetting).toHaveBeenCalledWith('agentDefaultThinkingLevel', 'high')
  })
})
