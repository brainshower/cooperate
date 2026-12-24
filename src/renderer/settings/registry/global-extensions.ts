import type { SettingEntry } from './types'
export const globalExtensions = [
  {
    screen: 'global',
    section: 'extensions',
    kind: 'group',
    anchor: 'extensions',
    labelKey: 'settings:sections.extensions',
    descriptionKey: 'settings:intros.extensions',
  },
] as const satisfies readonly SettingEntry[]
