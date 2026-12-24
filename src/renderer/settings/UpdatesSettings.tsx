import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow, Toggle } from './SettingsComponents'

export function UpdatesSettings() {
  const t = useT()
  const store = useSettingsStore()

  return (
    <>
      <SettingRow
        label={t('settings:general.updates.beta.label')}
        description={t('settings:general.updates.beta.description')}
      >
        <Toggle
          label={t('settings:general.updates.beta.label')}
          checked={store.betaUpdatesEnabled}
          onChange={(v) => store.setSetting('betaUpdatesEnabled', v)}
        />
      </SettingRow>
    </>
  )
}
