import { hasSharedAnswer } from '../../shared/interruptPresentation'
import { useState } from 'react'
import type { Interrupt } from '../../shared/types'
import { useInterruptStore } from './interruptStore'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'
import { ItemControlRequestRow } from './ExtensionRequestRows'

export function ParticipationRequest({ interrupt }: { interrupt: Interrupt }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const applied = interrupt.joinApproval?.applied === true
  const [error, setError] = useState('')
  async function respond(resolution: 'accept' | 'decline') {
    setBusy(true)
    setError('')
    try {
      await window.electronAPI.interruptRespond({ id: interrupt.id, resolution })
    } catch (reason) {
      setError(shownText(reason instanceof Error ? reason.message : String(reason)))
    } finally {
      setBusy(false)
    }
  }
  return <div data-participation-request={interrupt.id} className="shrink-0 border-b border-subtle bg-surface-2 px-3 py-2 text-xs text-primary">
    <p><Trans ns="context" i18nKey="interrupts.participation.request" components={{ actor: <span style={{ color: interrupt.actor.color }}>{interrupt.actor.displayName}</span> }} /></p>
    {interrupt.narrative && <p className="mt-1 whitespace-pre-wrap text-secondary">{interrupt.narrative}</p>}
    {applied && <p role="status" className="mt-1 text-secondary">{t('context:interrupts.participation.applied')}</p>}
    {error && <p role="alert" className="mt-1 text-[var(--activity-orange)]">{error}</p>}
    <div className="mt-2 flex justify-end gap-2">
      <button disabled={busy || applied || !interrupt.affordances.decline} className="rounded border border-subtle px-2 py-1" onClick={() => { void respond('decline') }}>{t('context:interrupts.participation.decline')}</button>
      <button disabled={busy || !interrupt.affordances.accept} className="rounded border border-subtle px-2 py-1" onClick={() => { void respond('accept') }}>{applied ? t('context:interrupts.participation.finishApproval') : t('context:interrupts.participation.approve')}</button>
    </div>
  </div>
}

/** The pending requests to take part in one board, one map or one extension's item. */
export default function ParticipationRequests({ workspaceId, mapId, boardId, itemId }: { workspaceId: string; mapId?: string; boardId?: string; itemId?: string }) {
  const pending = useInterruptStore(state => state.pending)
  const resolvedIds = useInterruptStore(state => state.resolvedIds)
  // An extension item's request always shows in its frame (Extensions REQ-041.2); boards and maps keep their rule.
  const requests = pending.filter(record => (itemId ? true : !hasSharedAnswer(record)) && record.workspaceId === workspaceId && record.reason === 'join-request'
    && record.state === 'pending' && !record.mergedInto && !resolvedIds.includes(record.id)
    && (itemId ? 'itemId' in record.payload && record.payload.itemId === itemId
      : mapId ? 'mapId' in record.payload && record.payload.mapId === mapId : !!boardId && 'boardId' in record.payload && record.payload.boardId === boardId))
  return <>{requests.map(record => 'itemId' in record.payload
    ? <div key={record.id} className="shrink-0 border-b border-subtle bg-surface-2"><ItemControlRequestRow record={record} request={record.payload} inFrame /></div>
    : <ParticipationRequest key={record.id} interrupt={record} />)}</>
}
