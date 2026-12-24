// =============================================================================
// A sheet added to a connected workbook that looks like the one a source uses
// (REQ-031 criterion 9, board 19). Once the user has refreshed, the panel asks
// in the change notice's place: Switch to it, Keep using the sheet in use, or
// Discuss with the agent, laid out like the shipped two-button notice
// (UpgradeFailedNotice). A Switch whose tests fail leaves the item where it was
// and the failure notice says why, until Dismiss. The offer and its failure come
// from the item's source rows, so every open panel of the item agrees.
// =============================================================================

import { Warning } from '@phosphor-icons/react'
import { useState } from 'react'
import { messageWords, type ItemSourceRow } from '../../../shared/extensionData'
import { useT } from '../../i18n'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { noticeText } from '../../ui/noticeText'
import { deliverToBuildChat, type BuildChatTarget } from '../askAgentToFixExtension'
import { DISMISS, FIX } from '../UpgradeFailedNotice'

type Offer = NonNullable<ItemSourceRow['lookAlike']>
type Translate = (key: string, params?: Record<string, unknown>) => string

const CARD = 'absolute bottom-3 left-1/2 z-10 flex w-[345px] max-w-[calc(100%-24px)] -translate-x-1/2 gap-3 rounded-[10px] border border-strong bg-surface-1 p-[14px] text-[12.5px] leading-[1.45] text-primary shadow-[0_16px_40px_var(--shadow-node)]'
const BUSY = 'disabled:opacity-60'
const label = (text: string) => <span className="truncate">{text}</span>

/** The check's reason, without the full stop the line adds itself. */
const reasonOf = (offer: Offer, t: Translate) => offer.failure ? messageWords(offer.failure, t).trim().replace(/[.\s]+$/, '') : ''

/** What Discuss with the agent sends, as the user's own message: the item, the sheet in use, the
 *  new sheet, why a switch failed, and every look-alike sheet in the workbook. */
export function lookAlikeDiscussMessage(row: ItemSourceRow, offer: Offer, item: { id: string; name: string }, t: Translate): string {
  const reason = reasonOf(offer, t)
  return t('extensions:lookAlike.discussRequest', {
    item: item.name, source: row.title, file: (row.path ?? '').split(/[\\/]/).pop() || row.title, current: offer.current, sheet: offer.sheet,
    failure: reason ? t('extensions:lookAlike.discussFailure', { sheet: offer.sheet, reason }) : '',
    sheets: new Intl.ListFormat(undefined, { type: 'conjunction' }).format(offer.sheets), itemId: item.id, sourceId: row.id,
  })
}

export function LookAlikeNotice({ rows, workspaceId, item, chat, hidden }: {
  rows: ItemSourceRow[]; workspaceId: string; item: { id: string; name: string }
  /** The extension's chat with the agent, as "Ask the agent to fix" reaches it. */
  chat: BuildChatTarget
  /** The change notice or Undo is in this place now: this waits for it. */
  hidden?: boolean
}) {
  const t = useT() as Translate
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const row = rows.find(candidate => candidate.lookAlike && candidate.state === 'connected')
  const offer = row?.lookAlike
  if (!row || !offer || hidden) return null

  const answer = async (action: 'switchToLookAlikeSheet' | 'keepSheet') => {
    setBusy(true)
    setError('')
    try {
      const reply = await window.electronAPI.extensionItemAction({ action, workspaceId, itemId: item.id, sourceId: row.id, sheet: offer.sheet }) as { ok: boolean; message?: string; reason?: unknown } | null
      // A Switch whose tests failed comes back on the row, with its reason; anything else is said here.
      if (!reply?.ok && !reply?.reason) setError(reply?.message || t('extensions:lookAlike.failed'))
    } catch { setError(t('extensions:lookAlike.failed')) }
    finally { setBusy(false) }
  }
  const discuss = () => {
    void deliverToBuildChat(chat, lookAlikeDiscussMessage(row, offer, item, t)).then(sent => {
      if (sent) return
      const lead = t('extensions:menu.failed.fixLead')
      const what = t('extensions:menu.failed.fixFailed')
      showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
    })
  }
  const discussButton = (style: string) => <button type="button" data-look-alike-discuss className={`${style} max-w-full`} onClick={discuss}>{label(t('extensions:lookAlike.discuss'))}</button>

  if (offer.failure) {
    return <div role="status" data-look-alike-failed={row.id} className={`${CARD} items-start`}>
      <Warning size={20} aria-hidden className="shrink-0 text-[var(--status-failed)]" />
      <div className="flex min-w-0 flex-col gap-[10px]">
        <p className="font-semibold text-primary">{t('extensions:lookAlike.failedTitle', { sheet: offer.sheet })}</p>
        <p className="text-secondary">{error || t('extensions:lookAlike.failedLine', { reason: reasonOf(offer, t), name: item.name, current: offer.current })}</p>
        <div className="flex flex-wrap gap-2">
          {discussButton(FIX)}
          <button type="button" data-look-alike-dismiss className={`${DISMISS} ${BUSY} max-w-full`} disabled={busy} onClick={() => void answer('keepSheet')}>{label(t('extensions:lookAlike.dismiss'))}</button>
        </div>
      </div>
    </div>
  }
  return <div role="status" data-look-alike-notice={row.id} className={`${CARD} flex-col`}>
    <span>{error || t('extensions:lookAlike.offer', { sheet: offer.sheet, current: offer.current })}</span>
    <div className="flex flex-wrap gap-2">
      <button type="button" data-look-alike-switch className={`${FIX} ${BUSY} max-w-full`} disabled={busy} onClick={() => void answer('switchToLookAlikeSheet')}>{label(t('extensions:lookAlike.switch'))}</button>
      <button type="button" data-look-alike-keep className={`${DISMISS} ${BUSY} max-w-full`} disabled={busy} onClick={() => void answer('keepSheet')}>{label(t('extensions:lookAlike.keep', { current: offer.current }))}</button>
      {discussButton(DISMISS)}
    </div>
  </div>
}
