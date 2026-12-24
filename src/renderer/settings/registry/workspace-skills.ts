import type { SettingEntry } from './types'
export const workspaceSkills = [
  {
    screen: 'workspace',
    section: 'skills',
    kind: 'row',
    anchor: 'skills',
    labelKey: 'workspaceConfig:sections.skills',
    descriptionKey: 'workspaceConfig:intros.skills',
    needsFolder: true,
  },
] as const satisfies readonly SettingEntry[]
