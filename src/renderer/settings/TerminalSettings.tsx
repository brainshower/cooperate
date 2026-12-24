import { SettingsGroup } from './SettingsGroup'
import { detectShortcutPlatform } from '../../shared/shortcutPlatform'
import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { SettingRow, Select, TextInput, Toggle, Stepper } from './SettingsComponents'
import { IS_MAC } from '../lib/platform'

export function TerminalSettings() {
  const t = useT()
  const store = useSettingsStore()
  const [customShell, setCustomShell] = useState(false)
  const [shellDraft, setShellDraft] = useState(store.defaultShellPath)
  // The typed path is kept locally and saved on blur, so a half-typed path is never applied.
  const pendingShell = useRef<string | null>(null)
  pendingShell.current = customShell ? shellDraft : null
  const saveShellDraft = () => {
    if (shellDraft !== store.defaultShellPath) store.setSetting('defaultShellPath', shellDraft)
  }

  // Closing Settings unmounts this screen; a typed path that was never blurred is saved then.
  useEffect(
    () => () => {
      const current = useSettingsStore.getState()
      const draft = pendingShell.current
      if (draft !== null && draft !== current.defaultShellPath)
        current.setSetting('defaultShellPath', draft)
    },
    []
  )

  return (
    <SettingsGroup>
      <SettingRow
        label={t('settings:terminal.shell.label')}
        description={t('settings:terminal.shell.description')}
      >
        <div className="flex flex-col gap-2">
          <Select
            value={customShell ? '__other__' : store.defaultShellPath}
            onChange={(v) => {
              setCustomShell(v === '__other__')
              setShellDraft(v === '__other__' ? store.defaultShellPath : v)
              if (v !== '__other__') store.setSetting('defaultShellPath', v)
            }}
            options={[
              { value: '', label: t('settings:terminal.shell.automatic') },
              ...[
                ...new Set([
                  ...(detectShortcutPlatform() === 'win32'
                    ? ['powershell.exe', 'pwsh.exe', 'cmd.exe']
                    : IS_MAC
                      ? ['/bin/zsh', '/bin/bash', '/usr/local/bin/fish']
                      : ['/bin/bash', '/bin/zsh', '/usr/bin/fish']),
                  ...(store.defaultShellPath ? [store.defaultShellPath] : []),
                ]),
              ].map((value) => ({ value, label: value })),
              { value: '__other__', label: t('settings:terminal.shell.other') },
            ]}
          />
          {customShell && (
            <TextInput
              value={shellDraft}
              onChange={setShellDraft}
              onBlur={saveShellDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              placeholder={t('settings:terminal.shell.placeholder')}
            />
          )}
        </div>
      </SettingRow>
      <SettingRow
        label={t('settings:terminal.scrollSpeed.label')}
        description={t('settings:terminal.scrollSpeed.description')}
      >
        <Stepper
          label={t('settings:terminal.scrollSpeed.label')}
          unit="×"
          value={store.terminalScrollSpeed}
          onChange={(v) => store.setSetting('terminalScrollSpeed', v)}
          min={0.25}
          max={3.0}
          step={0.25}
        />
      </SettingRow>
      <SettingRow
        label={t('settings:terminal.contrast.label')}
        description={t('settings:terminal.contrast.description')}
        hint={
          <span className="text-[13px] leading-[19.5px] text-muted">
            {store.terminalContrast <= 1
              ? t('settings:terminal.contrast.off')
              : t('settings:terminal.contrast.ratio', {
                  ratio: store.terminalContrast.toFixed(1),
                })}
          </span>
        }
      >
        <Select
          value={String(store.terminalContrast)}
          onChange={(value) => store.setSetting('terminalContrast', Number(value))}
          options={[...new Set([1, 3, 4.5, 7, store.terminalContrast])]
            .sort((a, b) => a - b)
            .map((value) => ({
              value: String(value),
              label:
                value === 1
                  ? t('settings:terminal.contrast.offOption')
                  : t('settings:terminal.contrast.ratioOption', {
                      ratio: value.toFixed(1),
                    }),
            }))}
        />
      </SettingRow>
      <SettingRow
        label={t('settings:terminal.cursorBlink.label')}
        description={t('settings:terminal.cursorBlink.description')}
      >
        <Toggle
          label={t('settings:terminal.cursorBlink.label')}
          checked={store.terminalCursorBlink}
          onChange={(v) => store.setSetting('terminalCursorBlink', v)}
        />
      </SettingRow>
      {IS_MAC && (
        <SettingRow
          label={t('settings:terminal.optionIsMeta.label')}
          description={t('settings:terminal.optionIsMeta.description')}
        >
          <Toggle
            label={t('settings:terminal.optionIsMeta.label')}
            checked={store.terminalOptionIsMeta}
            onChange={(v) => store.setSetting('terminalOptionIsMeta', v)}
          />
        </SettingRow>
      )}
      <SettingRow
        label={t('settings:terminal.autoSuspend.label')}
        description={t('settings:terminal.autoSuspend.description')}
      >
        <Toggle
          label={t('settings:terminal.autoSuspend.label')}
          checked={store.autoSuspendIdleTerminals}
          onChange={(v) => store.setSetting('autoSuspendIdleTerminals', v)}
        />
      </SettingRow>
    </SettingsGroup>
  )
}
