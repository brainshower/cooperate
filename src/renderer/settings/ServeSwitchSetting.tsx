// =============================================================================
// Settings › General › Server: "Let other computers connect to this one through
// {{appName}}" (Always-On Server REQ-029; Build Spec C-11a; boards
// Settings-Serve-After, -More-After, -Off-After). On by default. This computer's
// own setting (side D): saved here, read by main with or without a window, and
// applied at once, with no confirm. Off: a hint says what that means now.
// On, on the server's own screen: when other computers can't reach it over SSH
// (Remote Login off on a Mac, no SSH server on Linux, or it can't be checked), a
// line says so, with the Mac's button to that setting (Remote Works Like Local
// REQ-035 AC1, AC2, AC4; Build Spec C-51).
// =============================================================================

import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import type { RemoteLoginView } from '../../shared/serverComputers'
import { SecondaryButton, SettingRow, Toggle } from './SettingsComponents'
import { SettingDisclosure } from './SettingDisclosure'

/** What the Remote Login line says, or null when other computers can reach this one. */
type LineKey = 'remoteLoginOffDarwin' | 'remoteLoginUnknown' | 'sshServerOffLinux'

function remoteLoginLine(state: RemoteLoginView): { key: LineKey; button: boolean } | null {
  if (!state) return null
  if (state.platform === 'darwin') {
    if (state.remoteLogin === 'on') return null
    return { key: state.remoteLogin === 'off' ? 'remoteLoginOffDarwin' : 'remoteLoginUnknown', button: true }
  }
  // Linux: the instruction only; there is no setting to open (AC2).
  return state.sshServer === 'listening' ? null : { key: 'sshServerOffLinux', button: false }
}

function RemoteLoginLine() {
  const t = useT()
  const [state, setState] = useState<RemoteLoginView>(null)
  useEffect(() => {
    let live = true
    void window.electronAPI.serverRemoteLogin?.().then(next => { if (live) setState(next) }).catch(() => {})
    return () => { live = false }
  }, [])
  const line = remoteLoginLine(state)
  if (!line) return null
  return (
    <span data-remote-login={line.key} className="flex flex-col items-start gap-2">
      <span className="block text-[13px] leading-[19.5px] text-status-waiting">{t(`settings:general.serve.${line.key}`)}</span>
      {line.button && (
        <SecondaryButton size="small" dataBtn="open-remote-login" onClick={() => { void window.electronAPI.serverOpenRemoteLogin?.() }}>
          {t('settings:general.serve.openRemoteLoginDarwin')}
        </SecondaryButton>
      )}
    </span>
  )
}

/** `ownScreen`: this is the server's own screen, not a screen joined to another (REQ-035 AC4). */
export function ServeSwitchSetting({ ownScreen = true }: { ownScreen?: boolean } = {}) {
  const t = useT()
  const on = useSettingsStore((s) => s.acceptConnections) !== false
  const setSetting = useSettingsStore((s) => s.setSetting)
  const label = t('settings:general.serve.label')
  const description = t('settings:general.serve.description')
  return (
    <SettingRow
      anchor="let-other-computers-connect"
      label={label}
      description={description}
      descriptionContent={<>{description}<SettingDisclosure summary={t('settings:general.serve.more')} lines={[
        t('settings:general.serve.moreConnect'),
        t('settings:general.serve.moreSame'),
        t('settings:general.serve.moreKeepsRunning'),
        t('settings:general.serve.moreAwake'),
        t('settings:general.serve.moreOff'),
      ]} /></>}
      hint={!on
        ? <span data-serve-off-hint className="block text-[13px] leading-[19.5px] text-secondary">{t('settings:general.serve.offHint')}</span>
        : ownScreen && <RemoteLoginLine />}
    >
      <Toggle data-testid="accept-connections" label={label} checked={on} onChange={(v) => setSetting('acceptConnections', v)} />
    </SettingRow>
  )
}
