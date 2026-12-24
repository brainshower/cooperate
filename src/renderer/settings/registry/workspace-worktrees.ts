import type { SettingEntry } from './types'
export const workspaceWorktrees = [
  {
    screen: 'workspace',
    section: 'worktrees',
    kind: 'row',
    anchor: 'linked-paths',
    labelKey: 'workspaceConfig:worktrees.links.label',
    descriptionKey: 'workspaceConfig:worktrees.links.description',
    needsFolder: true,
    gitOnly: true,
  },
] as const satisfies readonly SettingEntry[]
