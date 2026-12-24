import type { SettingEntry } from './types'
export const workspaceVoice = [
  {
    screen: 'workspace',
    section: 'voice',
    kind: 'row',
    anchor: 'open-log',
    labelKey: 'workspaceConfig:voice.open',
    descriptionKey: 'workspaceConfig:voice.closes',
    needsFolder: true,
    localOnly: true,
  },
  {
    screen: 'workspace',
    section: 'voice',
    kind: 'row',
    anchor: 'keep-a-voice-log',
    labelKey: 'workspaceConfig:voice.log.label',
    descriptionKey: 'workspaceConfig:voice.log.description',
    needsFolder: true,
    localOnly: true,
  },
] as const satisfies readonly SettingEntry[]
