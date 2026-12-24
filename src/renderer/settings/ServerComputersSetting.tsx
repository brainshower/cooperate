// =============================================================================
// Settings › General › Server: "Computers that can connect" (Remote Works Like
// Local REQ-035 AC3, AC4; REQ-019's screen; Build Spec C-51): the computers
// whose key this one holds, by name and the day each was added, each with
// Remove and a confirm naming it. Removed, a computer has to sign in again to
// connect. Shown on the server's own screen only.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { useT } from '../i18n'
import type { ServerComputer } from '../../shared/serverComputers'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { SecondaryButton, SettingRow } from './SettingsComponents'

/** The day a computer was added (`YYYY-MM-DD`), as the locale writes a short date ("14 Dec 2026"). */
export function addedDate(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  if (!year || !month || !date) return day
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(year, month - 1, date))
}

export function ServerComputersSetting() {
  const t = useT()
  const [computers, setComputers] = useState<ServerComputer[] | null>(null)
  const [cantRead, setCantRead] = useState(false)
  const [removing, setRemoving] = useState<ServerComputer | null>(null)

  const read = useCallback(async () => {
    const answer = await window.electronAPI.serverComputers?.().catch(() => null)
    if (answer?.ok) { setComputers(answer.computers); setCantRead(false) }
    else { setComputers([]); setCantRead(true) }
  }, [])
  useEffect(() => { void read() }, [read])

  const remove = async (computer: ServerComputer) => {
    setRemoving(null)
    await window.electronAPI.serverRemoveComputer(computer.id).catch(() => false)
    await read()
  }

  const label = t('settings:general.computers.label')
  const description = t('settings:general.computers.description')
  return (
    <SettingRow stacked label={label} description={description}>
      <div data-server-computers className="mt-3 w-full overflow-hidden rounded-[10px] border border-subtle">
        {computers?.length ? computers.map(computer => (
          <div key={computer.id} data-server-computer className="flex items-center justify-between gap-[14px] border-b border-subtle bg-surface-1 px-4 py-3 last:border-b-0">
            <span className="min-w-0 truncate text-[14px] leading-[21px]">
              <span className="font-medium text-primary">{computer.name}</span>
              <span className="text-muted"> {t('settings:general.computers.added', { date: addedDate(computer.added) })}</span>
            </span>
            <SecondaryButton size="small" dataBtn="remove-computer" onClick={() => setRemoving(computer)}>{t('settings:general.computers.remove')}</SecondaryButton>
          </div>
        )) : computers && (
          <p data-server-computers-empty className="px-4 py-3 text-[13px] leading-[19.5px] text-muted">
            {cantRead ? t('settings:general.computers.cantRead') : t('settings:general.computers.empty')}
          </p>
        )}
      </div>
      {removing && (
        <ConfirmDialog
          title={t('settings:general.computers.confirmTitle', { computer: removing.name })}
          confirmLabel={t('settings:general.computers.remove')}
          onCancel={() => setRemoving(null)}
          onConfirm={() => { void remove(removing) }}
        >
          {t('settings:general.computers.confirmBody')}
        </ConfirmDialog>
      )}
    </SettingRow>
  )
}
