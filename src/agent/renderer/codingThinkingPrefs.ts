import type { CodingThinkingLevel } from '../../shared/types'
import { useSettingsStore } from '../../renderer/stores/settingsStore'

export function saveDefaultThinkingLevel(level: CodingThinkingLevel): void {
  useSettingsStore.getState().setSetting('agentDefaultThinkingLevel', level)
}
