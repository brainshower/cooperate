import { useCallback, useEffect, useState } from 'react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { SEARCH_PROVIDERS } from '../../shared/search/providers'
import { Segmented, SettingRow } from './SettingsComponents'
import { useServedSettings } from './SideMark'

export function SearchSettings() {
  const t = useT()
  const provider = useSettingsStore((state) => state.searchProvider)
  // A joined workspace's keys are its server's (Always-On Server Q-3).
  const workspaceId = useServedSettings()?.workspaceId
  const [keys, setKeys] = useState<Record<string, boolean>>({})
  const refresh = useCallback(async () => {
    const statuses = await Promise.all(
      SEARCH_PROVIDERS.map((item) => window.electronAPI.searchKeyStatus(item.id, workspaceId))
    )
    setKeys(Object.fromEntries(statuses.map((status) => [status.providerId, status.stored])))
  }, [workspaceId])
  useEffect(() => {
    void refresh()
    return window.electronAPI.onAuthChanged(() => void refresh())
  }, [refresh])
  const hasKey = Object.values(keys).some(Boolean)
  return (
    <SettingRow
      anchor="web-search-provider"
      label={t('settings:ai.webSearch.provider.label')}
      description={t('settings:ai.webSearch.provider.description')}
    >
      <Segmented
        label={t('settings:ai.webSearch.provider.label')}
        value={provider}
        onChange={(value) => useSettingsStore.getState().setSetting('searchProvider', value)}
        options={SEARCH_PROVIDERS.map((item) => ({
          value: item.id,
          label: item.label,
          disabled: hasKey && !keys[item.id],
        }))}
      />
    </SettingRow>
  )
}
