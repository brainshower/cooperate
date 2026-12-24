// =============================================================================
// Settings › General › Server: the machine's own sleep setting (Always-On Server
// REQ-011 AC2, AC3; Build Spec C-11). The same choice as the once-only offer,
// made later: Turn off sleep… while the computer sleeps; Turn sleep back on…
// only while it doesn't because this app turned sleep off (it restores the
// minutes it had before); no button when it never sleeps by the person's own
// choice, or where the setting can't be changed (Linux before its round). A
// button, not a toggle: the setting belongs to the computer, may change outside
// the app, and each change asks for the password.
//
// Its text is one sentence with "More about sleep" (Build Spec C-11a). While the
// server switch is off (`servingOn` false) the row isn't shown (REQ-011 AC6),
// except one line when this app had turned sleep off, with Turn sleep back on…
// in the row's place (Matt, 2026-12-08, answer 5; board
// Settings-Serve-Off-SleepChanged-After).
// =============================================================================

import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { SecondaryButton, SettingRow } from './SettingsComponents'
import { SettingDisclosure } from './SettingDisclosure'
import { showTransientNotice } from '../ui/transientNoticeStore'
import type { SleepChange, SleepSettingState } from '../../shared/sleepSetting'

export function KeepAwakeSetting({ servingOn = true }: { servingOn?: boolean }) {
  const t = useT()
  const [state, setState] = useState<SleepSettingState | null>(null)
  const reading = state?.reading ?? null
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void window.electronAPI.getSleepSetting().then(next => { if (active) setState(next) })
    return () => { active = false }
  }, [])
  const change = (run: () => Promise<SleepChange>) => {
    setBusy(true)
    void run()
      .then(result => {
        if (!result.ok) {
          const text = t('server:sleepOffer.failed')
          showTransientNotice({ state: 'error', lead: text, text })
        }
        return window.electronAPI.getSleepSetting()
      })
      .then(setState)
      .finally(() => setBusy(false))
  }
  const status = reading === null
    ? null
    : reading.state === 'sleeps'
      ? t('settings:general.keepAwake.statusSleeps', { count: reading.minutes })
      : reading.state === 'never'
        ? t('settings:general.keepAwake.statusNever')
        : t('settings:general.keepAwake.unavailable')
  const turnBackOn = () => change(() => window.electronAPI.turnSleepBackOn())
  const madeByApp = reading?.state === 'never' && state?.madeByApp === true
  if (!servingOn) {
    if (!madeByApp) return null
    return (
      <div data-sleep-changed className="flex items-center justify-between gap-8 py-3">
        <span className="max-w-[560px] text-[13px] leading-[19.5px] text-secondary">{t('settings:general.keepAwake.changedWhileOff')}</span>
        <div className="flex-none">
          <SecondaryButton onClick={turnBackOn} disabled={busy}>{t('settings:general.keepAwake.turnBackOn')}</SecondaryButton>
        </div>
      </div>
    )
  }
  const short = t('settings:general.keepAwake.short')
  return (
    <SettingRow
      anchor="keep-awake"
      label={t('settings:general.keepAwake.label')}
      description={short}
      descriptionContent={<>{short}<SettingDisclosure summary={t('settings:general.keepAwake.more')} lines={[
        t('settings:general.keepAwake.moreServing'),
        t('settings:general.keepAwake.moreQuit'),
        t('settings:general.keepAwake.moreChange'),
        t('settings:general.keepAwake.morePassword'),
      ]} /></>}
      hint={status && <span data-keep-awake-status={reading?.state} className="block text-[13px] leading-[19.5px] text-secondary">{status}</span>}
    >
      {reading?.state === 'sleeps' && (
        <SecondaryButton onClick={() => change(() => window.electronAPI.turnOffSleep())} disabled={busy}>{t('settings:general.keepAwake.turnOff')}</SecondaryButton>
      )}
      {madeByApp && (
        <SecondaryButton onClick={turnBackOn} disabled={busy}>{t('settings:general.keepAwake.turnBackOn')}</SecondaryButton>
      )}
    </SettingRow>
  )
}
