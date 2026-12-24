import type { AppKey } from '../../../shared/i18n'
import type { GlobalSectionId, WorkspaceSectionId } from '../settingsSections'
export interface SettingEntry {
  screen: 'global' | 'workspace'
  section: GlobalSectionId | WorkspaceSectionId
  kind: 'row' | 'group'
  anchor: string
  group?: string
  labelKey: AppKey
  descriptionKey: AppKey
  keywordsKey?: AppKey
  needsFolder?: boolean
  gitOnly?: boolean
  localOnly?: boolean
  platforms?: Array<'mac' | 'windows' | 'linux'>
}
