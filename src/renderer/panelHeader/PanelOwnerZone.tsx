import { useCallback, useRef, useState } from 'react'
import { ownerPresentation } from '../../shared/ownerPresentation'
import { ownerHistory } from '../../shared/ownerHistory'
import { useOwnerStore } from '../stores/ownerStore'
import { useAppStore } from '../stores/appStore'
import { panelAlertInterrupts, useInterruptStore } from '../interrupts/interruptStore'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import { NeedsYouPill } from '../panels/NeedsYouPill'
import { TeamPauseControl } from '../sidebar/TeamPauseControl'
import { OwnerDot } from './OwnerDot'
import { OwnerCard } from './OwnerCard'
import { useT } from '../i18n'
import { useNarrowHeader } from './PanelHeader'

/** Claims, writes and actor identities share one workspace push, even with the card closed. */
export function PanelOwnerZone({ workspaceId, panelId, agentId, readOnly = false, titleStrip, attention = false }: { workspaceId: string; panelId: string; agentId?: string; readOnly?: boolean; titleStrip?: 'compact' | 'standard'; attention?: boolean }) {
  const live = useOwnerStore(workspaceId)
  const panel = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId])
  const attribution = live.panelAttributions?.[panelId]
  const data = attribution?.ok ? attribution : undefined
  const actors = [...new Map([...(data?.actors ?? []), ...(live.ownerActors ?? [])].map(actor => [actor.id, actor])).values()]
  const owner = agentId ?? (data ? data.owner : panel?.owner)
  const creator = agentId ?? data?.creatorActorId ?? panel?.creatorActorId
  const history = data?.history ?? []
  const worked = history.flatMap(row => [row.actorId, ...(row.delegatedFrom ? [row.delegatedFrom] : []), ...(row.previousOwner ? [row.previousOwner] : []), ...(row.nextOwner ? [row.nextOwner] : [])])
  const presentation = ownerPresentation({ kind: 'panel', actors, owner, creator, worked })
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const pending = useInterruptStore(state => state.pending)
  const waiting = panelAlertInterrupts(pending, workspaceId, panelId)
  const narrow = useNarrowHeader()
  if (attention) return <TitleNeedsYou workspaceId={workspaceId} panelId={panelId} ownedByAgent={!!agentId || presentation.dot?.kind === 'agent'} />
  return <>
    {!titleStrip && !agentId && waiting.length > 0 && <NeedsYouPill panelId={panelId} header narrow={narrow} onClick={() => { void revealInterrupt(waiting[0].id) }} />}
    {!titleStrip && !readOnly && presentation.dot?.kind === 'agent' && <TeamPauseControl workspaceId={workspaceId} actorId={presentation.dot.id} ownerHeader />}
    {presentation.dot && <span ref={trigger} data-title-mark={titleStrip ? true : undefined} className={titleStrip ? 'inline-flex shrink-0' : '-ml-[3px] inline-flex'}><OwnerDot titleStrip={titleStrip} actor={presentation.dot} parent={presentation.parentDot} actors={actors} open={open} onClick={() => setOpen(!open)} /></span>}
    {titleStrip && panel?.type !== 'cateAgent' && !readOnly && presentation.dot?.kind === 'agent' && <TeamPauseControl workspaceId={workspaceId} actorId={presentation.dot.id} ownerHeader titleStrip />}
    {open && presentation.dot && <OwnerCard titleTrigger={titleStrip ? trigger : undefined} trigger={trigger.current} onClose={close} data={{ actors, presentation, owner: owner ?? actors.find(actor => actor.kind === 'human')?.id ?? '', creator, worked, history: ownerHistory(history, actors), grants: owner ? live.ownerGrants?.[owner] : undefined }} />}
  </>
}

export function TitleNeedsYou({ workspaceId, panelId, ownedByAgent }: { workspaceId: string; panelId: string; ownedByAgent: boolean }) {
  const t = useT()
  const narrow = useNarrowHeader()
  // A reply belongs to the person reading the resource, even when an agent owns it.
  const waiting = useInterruptStore(state => panelAlertInterrupts(state.pending, workspaceId, panelId)
    .find(record => !ownedByAgent || record.reason === 'comment-reply' || (record.source === 'external-tool' && record.payload && ('toolQuestion' in record.payload || ('toolApproval' in record.payload && record.payload.toolApproval.callerKind === 'terminal')))))
  if (!waiting) return null
  const approval = waiting.payload && 'toolApproval' in waiting.payload ? waiting.payload.toolApproval : undefined
  const label = approval?.variant === 'journal' && approval.callerKind === 'terminal'
    ? t('externalTools:review.wantsAction', { name: waiting.actor.displayName, action: t('externalTools:journal.action') })
    : undefined
  return <span data-title-mark className="inline-flex shrink-0" onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <NeedsYouPill panelId={panelId} header label={label} narrow={!!label && narrow} onClick={() => { void revealInterrupt(waiting.id) }} />
  </span>
}
