import { SettingsGroup } from './SettingsGroup'
import { useT } from '../i18n'
import {
  detectShortcutPlatform,
  platformKeyLabel,
  resolveShortcuts,
} from '../../shared/shortcutPlatform'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow, Toggle, Stepper } from './SettingsComponents'

export function CanvasSettings() {
  const t = useT()
  const store = useSettingsStore()
  const platform = detectShortcutPlatform()
  const bypassKey = t(
    platform === 'darwin'
      ? 'settings:canvas.snapToGrid.bypassKeyMac'
      : 'settings:canvas.snapToGrid.bypassKeyOther'
  )
  // The picker opens for the New Terminal shortcut, so name the person's own binding.
  const newPanelKey = platformKeyLabel(
    resolveShortcuts(store.customShortcuts, platform).newTerminal,
    platform
  )
  const placementDescription = newPanelKey
    ? t('settings:canvas.placementPicker.description', { shortcut: newPanelKey })
    : t('settings:canvas.placementPicker.descriptionNoShortcut')
  return <SettingsGroup>
    <SettingRow anchor="zoom-speed" label={t('settings:canvas.zoomSpeed.label')} description={t('settings:canvas.zoomSpeed.description')}>
      <Stepper label={t('settings:canvas.zoomSpeed.label')} unit="×" value={store.zoomSpeed} onChange={value => store.setSetting('zoomSpeed', value)} min={0.5} max={3.0} step={0.1} />
    </SettingRow>
    <SettingRow anchor="snap-to-grid" label={t('settings:canvas.snapToGrid.label')} description={t('settings:canvas.snapToGrid.description', { key: bypassKey })}>
      <Toggle label={t('settings:canvas.snapToGrid.label')} checked={store.snapToGrid} onChange={value => store.setSetting('snapToGrid', value)} />
    </SettingRow>
    <SettingRow anchor="auto-focus-largest-visible-panel" label={t('settings:canvas.autoFocus.label')} description={t('settings:canvas.autoFocus.description')}>
      <Toggle label={t('settings:canvas.autoFocus.label')} checked={store.autoFocusLargestVisibleNode} onChange={value => store.setSetting('autoFocusLargestVisibleNode', value)} />
    </SettingRow>
    <SettingRow anchor="recommend-where-new-panels-go" label={t('settings:canvas.placementPicker.label')} description={placementDescription}>
      <Toggle label={t('settings:canvas.placementPicker.label')} checked={store.placementPicker} onChange={value => store.setSetting('placementPicker', value)} />
    </SettingRow>
  </SettingsGroup>
}
