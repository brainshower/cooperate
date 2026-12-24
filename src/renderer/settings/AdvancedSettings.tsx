import { OptimizationCaptureSettings } from './OptimizationCaptureSettings'
import { SettingsGroup } from './SettingsGroup'
import { useT } from '../i18n'
import { useEffect, useState } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { chooseTerritory, useTerritoryPolicy } from '../canvas/worktree/territoryPolicy'
import { SettingRow, Toggle, SecondaryButton } from './SettingsComponents'
import { useServedSettings } from './SideMark'
import { ServerSettingsFile } from './ServerSettingsFile'
export function AdvancedSettings() {
  const t = useT()
  const store = useSettingsStore()
  const territory = useTerritoryPolicy()
  const [initialGpu, setInitialGpu] = useState<boolean>()
  useEffect(() => {
    void window.electronAPI.settingsLaunchGpu?.().then(setInitialGpu)
  }, [])
  const served = useServedSettings()
  // Q-25 (Option A): while a joined workspace is in front, its server's settings.json
  // too, edited here on this screen (GAP-B6: never a panel of the shared layout).
  const [serverJsonOpen, setServerJsonOpen] = useState(false)
  useEffect(() => { if (!served?.reachable) setServerJsonOpen(false) }, [served?.reachable, served?.workspaceId])
  const openJson = async () => {
    const file = await window.electronAPI.settingsOpenInEditor()
    const workspaceId = useAppStore.getState().selectedWorkspaceId
    // This computer's file isn't the joined workspace's: a panel there would join
    // the server's layout, which can't open it (GAP-B6). It opens in this computer's app.
    if (served) { void window.electronAPI.shellOpenPath(file); return }
    useUIStore.getState().closeSettings()
    if (workspaceId) openFileAsPanel(workspaceId, file, undefined, undefined, undefined, { thisComputer: true })
    else void window.electronAPI.shellShowInFolder(file)
  }
  return (
    <div>
      <OptimizationCaptureSettings />
      <h4 className="settings-subheading">{t('settings:advanced.groups.worktrees')}</h4>
      <p className="max-w-[620px] mb-2.5 text-[13px] leading-[19.5px] text-secondary">
        {t('settings:advanced.groups.worktreesIntro')}
      </p>
      <SettingsGroup>
        <SettingRow
          label={t('settings:advanced.closePanels.label')}
          description={t('settings:advanced.closePanels.description')}
        >
          <Toggle
            label={t('settings:advanced.closePanels.label')}
            checked={store.closeWorktreePanelsOnDelete}
            onChange={(v) => store.setSetting('closeWorktreePanelsOnDelete', v)}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:advanced.territories.label')}
          description={t('settings:advanced.territories.description')}
          hint={
            territory.autoDisabled ? (
              // One line of the row's secondary text when the default was
              // auto-disabled; copy confirmed at build (no design exists).
              <span data-territory-auto-disabled className="text-xs text-muted">
                {t('settings:advanced.territories.autoDisabled')}
              </span>
            ) : undefined
          }
        >
          <Toggle
            label={t('settings:advanced.territories.label')}
            checked={territory.enabled}
            onChange={(v) => chooseTerritory(v)}
          />
        </SettingRow>
      </SettingsGroup>

      <h4 className="settings-subheading">{t('settings:advanced.groups.display')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:advanced.gpuText.label')}
          description={t('settings:advanced.gpuText.description')}
          hint={
            initialGpu !== undefined && store.disableGpuRasterization !== initialGpu ? (
              <p className="text-[13px] leading-[19.5px] text-status-waiting">
                {t('settings:advanced.gpuText.restartHint')}
              </p>
            ) : undefined
          }
        >
          <Toggle
            label={t('settings:advanced.gpuText.label')}
            checked={store.disableGpuRasterization}
            onChange={(v) => store.setSetting('disableGpuRasterization', v)}
          />
        </SettingRow>
      </SettingsGroup>

      <h4 className="settings-subheading">{t('settings:advanced.groups.file')}</h4>
      <SettingsGroup>
        <SettingRow
          stacked={serverJsonOpen}
          label={t('settings:advanced.openJson.label')}
          description={served ? t('settings:serverSide.openJsonDescription', { server: served.serverName }) : t('settings:advanced.openJson.description')}
        >
          <div className="flex flex-wrap gap-2.5">
            <SecondaryButton size="regular" onClick={() => void openJson()}>
              {t('settings:window.openJson.label')}
            </SecondaryButton>
            {served && (
              <SecondaryButton size="regular" disabled={!served.reachable || serverJsonOpen} onClick={() => setServerJsonOpen(true)}>
                <span data-open-server-json>{t('settings:serverSide.openServerJson', { server: served.serverName })}</span>
              </SecondaryButton>
            )}
          </div>
          {served && serverJsonOpen && (
            <ServerSettingsFile workspaceId={served.workspaceId} serverName={served.serverName} onClose={() => setServerJsonOpen(false)} />
          )}
        </SettingRow>
      </SettingsGroup>
    </div>
  )
}
