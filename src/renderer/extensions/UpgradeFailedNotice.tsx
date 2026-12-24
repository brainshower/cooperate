// =============================================================================
// The notice for an item whose upgrade failed (Build Spec C-15, REQ-035): what
// couldn't be updated, that nothing was changed, Ask the agent to fix and
// Dismiss. Mounted once per window, bottom-right, newest at the bottom of a
// stack that grows upward. A notice stays until one of its buttons is pressed.
// Each failure is shown once: the main process is told as soon as it is on
// screen, so it does not come back after a restart.
// =============================================================================

import { Warning } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { UpgradeFailureNotice } from '../../shared/extensionData'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { useT } from '../i18n'
import { deliverToBuildChat, upgradeFixMessage } from './askAgentToFixExtension'
import { useExtensionsStore } from '../stores/extensionsStore'

// The notice's own buttons (Build Spec C-15, Board 10): 32px tall, the type and padding the board
// draws, and Dismiss as the outlined card button. The focus ring is the one every button has.
const FOCUS = 'focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]'
export const FIX = `inline-flex h-8 items-center rounded-[7px] bg-primary-fill px-[12px] py-[7px] text-[12px] font-semibold text-inverse hover:bg-primary-fill-hover hover:opacity-90 ${FOCUS}`
export const DISMISS = `inline-flex h-8 items-center rounded-[7px] border border-strong bg-transparent px-[11px] py-[6px] text-[12px] text-primary hover:bg-surface-2 ${FOCUS}`

/** One notice per item per failed version. */
const keyOf = (notice: UpgradeFailureNotice) => `${notice.workspaceId}:${notice.itemId}:${notice.version}`

export function UpgradeFailedNotice({ notice, onFix, onDismiss }: { notice: UpgradeFailureNotice; onFix: () => void; onDismiss: () => void }) {
  const t = useT()
  return <div role="alert" data-upgrade-failed-notice={notice.itemId}
    className="pointer-events-auto flex w-[345px] max-w-[calc(100vw-32px)] gap-3 rounded-[10px] border border-strong bg-surface-1 p-[14px] text-[12.5px] leading-[18.75px] shadow-[0_16px_40px_var(--shadow-node)]">
    <Warning size={20} aria-hidden className="shrink-0 text-[var(--status-failed)]" />
    <div className="flex min-w-0 flex-col gap-[10px]">
      <p className="font-semibold text-primary">{t('extensions:notice.title', { item: notice.itemName, name: notice.extensionName })}</p>
      <p className="text-secondary">{t('extensions:notice.line', { records: notice.recordPlural })}</p>
      <div className="flex gap-2">
        <button type="button" data-upgrade-notice-fix className={FIX} onClick={onFix}>{t('extensions:notice.fix')}</button>
        <button type="button" data-upgrade-notice-dismiss className={DISMISS} onClick={onDismiss}>{t('extensions:notice.dismiss')}</button>
      </div>
    </div>
  </div>
}

/** The window's stack of failed-upgrade notices for the workspace it shows. */
export function UpgradeFailedNoticeHost({ workspaceId }: { workspaceId?: string | null }) {
  const t = useT()
  const [notices, setNotices] = useState<UpgradeFailureNotice[]>([])

  useEffect(() => {
    if (!workspaceId) return
    let live = true
    const show = (incoming: UpgradeFailureNotice[]) => {
      if (!live) return
      const mine = incoming.filter(notice => notice.workspaceId === workspaceId)
      if (!mine.length) return
      setNotices(current => {
        const known = new Set(current.map(keyOf))
        const fresh = mine.filter(notice => !known.has(keyOf(notice)) && known.add(keyOf(notice)))
        return fresh.length ? [...current, ...fresh] : current
      })
      // On screen now: not shown again, in this window, another or after a restart.
      for (const notice of mine) { try { window.electronAPI.extensionUpgradeNoticeShown(workspaceId, notice.itemId) } catch { /* shown here all the same */ } }
    }
    void window.electronAPI.extensionUpgradeFailures?.(workspaceId).then(show).catch(() => undefined)
    const off = window.electronAPI.onExtensionUpgradeFailed?.(notice => show([notice]))
    return () => { live = false; off?.() }
  }, [workspaceId])

  // Another workspace's failures are not this window's to show.
  const shown = notices.filter(notice => notice.workspaceId === workspaceId)
  if (!shown.length) return null
  const remove = (notice: UpgradeFailureNotice) => setNotices(current => current.filter(other => keyOf(other) !== keyOf(notice)))
  const fix = (notice: UpgradeFailureNotice) => {
    remove(notice)
    const buildChat = useExtensionsStore.getState().installed.find(extension => extension.id === notice.extensionId)?.buildChat ?? null
    void deliverToBuildChat({ workspaceId: notice.workspaceId, name: notice.extensionName, buildChat }, upgradeFixMessage(notice)).then(sent => {
      if (sent) return
      const lead = t('extensions:menu.failed.fixLead')
      const what = t('extensions:menu.failed.fixFailed')
      showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
      // The message never went: the notice comes back so it can be tried again.
      setNotices(current => current.some(other => keyOf(other) === keyOf(notice)) ? current : [...current, notice])
    })
  }
  return createPortal(
    <div data-upgrade-failed-notices className="pointer-events-none fixed bottom-4 right-4 z-[100005] flex flex-col gap-2">
      {shown.map(notice => <UpgradeFailedNotice key={keyOf(notice)} notice={notice} onFix={() => fix(notice)} onDismiss={() => remove(notice)} />)}
    </div>,
    document.body,
  )
}
