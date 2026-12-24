import type { SettingEntry } from './types'
export const workspaceAppearance = [
  {
    screen: 'workspace',
    section: 'appearance',
    kind: 'row',
    anchor: 'grid-style',
    labelKey: 'workspaceConfig:appearance.grid.label',
    descriptionKey: 'workspaceConfig:appearance.grid.description',
  },
  {
    screen: 'workspace',
    section: 'appearance',
    kind: 'row',
    anchor: 'background-image',
    labelKey: 'workspaceConfig:appearance.image.label',
    descriptionKey: 'workspaceConfig:appearance.image.description',
  },
  {
    screen: 'workspace',
    section: 'appearance',
    kind: 'row',
    anchor: 'image-opacity',
    labelKey: 'workspaceConfig:appearance.opacity.label',
    descriptionKey: 'workspaceConfig:appearance.opacity.description',
  },
] as const satisfies readonly SettingEntry[]
