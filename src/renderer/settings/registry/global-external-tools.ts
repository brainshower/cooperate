import { BUILT_IN_TOOLS } from '../../../shared/externalTools/builtIns'
import type { SettingEntry } from './types'

export const globalExternalTools = [
  {
    screen: 'global',
    section: 'external-tools',
    kind: 'group',
    anchor: 'external-tools',
    labelKey: 'externalTools:section.title',
    descriptionKey: 'externalTools:section.intro',
    keywordsKey: 'externalTools:section.keywords',
  },
  {
    screen: 'global',
    section: 'external-tools',
    kind: 'group',
    anchor: 'built-in-tools',
    labelKey: 'externalTools:builtIn.title',
    descriptionKey: 'externalTools:builtIn.hint',
  },
  ...BUILT_IN_TOOLS.map(tool => ({
    screen: 'global' as const,
    section: 'external-tools' as const,
    kind: 'row' as const,
    anchor: tool.id,
    group: 'built-in-tools',
    labelKey: tool.name,
    descriptionKey: tool.summary,
  })),
] as const satisfies readonly SettingEntry[]

export const workspaceExternalTools = [
  {
    screen: 'workspace',
    section: 'external-tools',
    kind: 'group',
    anchor: 'workspace-external-tools',
    labelKey: 'externalTools:workspace.fromGlobal',
    descriptionKey: 'externalTools:workspace.intro',
    keywordsKey: 'externalTools:section.keywords',
    needsFolder: true,
  },
] as const satisfies readonly SettingEntry[]
