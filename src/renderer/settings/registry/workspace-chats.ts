import type { SettingEntry } from './types'
export const workspaceChats = [
  {
    screen: 'workspace',
    section: 'chats',
    kind: 'row',
    anchor: 'agents-can-search-past-chats',
    labelKey: 'workspaceConfig:chats.agentSearch.label',
    descriptionKey: 'workspaceConfig:chats.agentSearch.description',
  },
] as const satisfies readonly SettingEntry[]
