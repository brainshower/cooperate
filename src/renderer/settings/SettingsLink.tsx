import { useT } from '../i18n'
import { useUIStore } from '../stores/uiStore'
import type { GlobalSectionId, WorkspaceSectionId } from './settingsSections'
export function SettingsLink({
  section,
  anchor,
  workspaceId,
  children,
  button,
  className = '',
}: {
  section: GlobalSectionId | WorkspaceSectionId
  anchor?: string
  workspaceId?: string
  children?: React.ReactNode
  button?: boolean
  className?: string
}) {
  const t = useT()
  return (
    <button
      className={`${className} ${button ? 'inline-flex h-7 items-center px-2.5 rounded-[7px] bg-primary-fill text-inverse text-[12.5px] font-semibold' : 'text-link hover:underline'}`}
      onClick={() =>
        useUIStore
          .getState()
          .openSettings(
            workspaceId
              ? { screen: 'workspace', workspaceId, section: section as WorkspaceSectionId, anchor }
              : { screen: 'global', section: section as GlobalSectionId, anchor }
          )
      }
    >
      {children ?? t('settings:connections.setup')}
    </button>
  )
}
