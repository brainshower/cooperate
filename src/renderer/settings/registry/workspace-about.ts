import type { SettingEntry } from './types'
export const workspaceAbout = [
  {
    screen: 'workspace',
    section: 'about',
    kind: 'row',
    anchor: 'workspace-description',
    labelKey: 'workspaceConfig:about.label',
    descriptionKey: 'workspaceConfig:about.description',
    keywordsKey: 'workspaceConfig:about.keywords',
    needsFolder: true,
  },
] as const satisfies readonly SettingEntry[]
