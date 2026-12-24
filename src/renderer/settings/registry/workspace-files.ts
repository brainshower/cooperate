import type { SettingEntry } from './types'
export const workspaceFiles = [
  {
    screen: 'workspace',
    section: 'files',
    kind: 'row',
    anchor: 'restore-defaults',
    labelKey: 'workspaceConfig:files.restore',
    descriptionKey: 'workspaceConfig:files.restoreDescription',
    needsFolder: true,
  },
  {
    screen: 'workspace',
    section: 'files',
    kind: 'row',
    anchor: 'excluded-folders-and-files',
    labelKey: 'workspaceConfig:files.excluded.label',
    descriptionKey: 'workspaceConfig:files.excluded.description',
    needsFolder: true,
  },
] as const satisfies readonly SettingEntry[]
