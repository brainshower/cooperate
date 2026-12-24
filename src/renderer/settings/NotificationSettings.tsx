import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow, Toggle } from './SettingsComponents'

export function NotificationSettings() {
  const t = useT()
  const store = useSettingsStore()

  return (
    <div>
      <SettingRow
        label={t('settings:general.notifications.enable.label')}
        description={t('settings:general.notifications.enable.description')}
      >
        <Toggle label={t('settings:general.notifications.enable.label')}
          checked={store.notificationsEnabled}
          onChange={(v) => store.setSetting('notificationsEnabled', v)}
        />
      </SettingRow>

      <SettingRow
        label={t('settings:general.notifications.onlyUnfocused.label')}
        description={t('settings:general.notifications.onlyUnfocused.description')}
      >
        <Toggle label={t('settings:general.notifications.onlyUnfocused.label')}
          checked={store.notifyOnlyWhenUnfocused}
          onChange={(v) => store.setSetting('notifyOnlyWhenUnfocused', v)}
        />
      </SettingRow>
    </div>
  )
}
