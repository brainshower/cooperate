import { UpdatedIndicator } from '../shared/UpdatedIndicator'
import { useCallback, useRef, useState } from 'react'
import { UserPlus } from '@phosphor-icons/react'
import type { Actor } from '../../shared/types'
import { ownerHistory, type OwnerEvent } from '../../shared/ownerHistory'
import { useOwnerPresentation } from './useOwnerPresentation'
import { TeamPauseControl } from '../sidebar/TeamPauseControl'
import { panelAlertInterrupts, useInterruptStore } from '../interrupts/interruptStore'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import { NeedsYouPill } from '../panels/NeedsYouPill'
import { useNarrowHeader } from './PanelHeader'
import { OwnerDot } from './OwnerDot'
import { HeaderIconButton } from './HeaderIconButton'
import { OwnerCard, ownerAccent } from './OwnerCard'
import { useT } from '../i18n'
export interface RecordOwnerProps {
  workspaceId: string; panelId: string; kind: 'board' | 'map'; actors: Actor[]
  record: { id?: string; owner: string; created_by: string; created_at: string; participants: string[]; visibility: string }
  incoming?: import('../../shared/handoff').HandoffBatch; history: OwnerEvent[]; pendingActors?: string[]; canManage: boolean; assigned?: Record<string, number>
  titleStrip?: 'compact' | 'standard'
  onInvite: (id: string) => Promise<unknown>; onRemove: (id: string) => Promise<unknown>
}
export function OwnerZone(props: RecordOwnerProps) {
  const t = useT()
  const { actors, worked, invited, presentation: existing, live } = useOwnerPresentation(props)
  const { titleStrip } = props
  const presentation = titleStrip && !existing.dot ? { ...existing, dot: actors.find(actor => actor.id === props.record.owner) ?? null } : existing
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const pending = useInterruptStore(state => state.pending)
  const waiting = panelAlertInterrupts(pending, props.workspaceId, props.panelId)
  const narrow = useNarrowHeader()
  return <span className="contents" style={ownerAccent(props.kind)}>
    {!titleStrip && waiting.length > 0 && <NeedsYouPill panelId={props.panelId} header narrow={narrow} onClick={() => { void revealInterrupt(waiting[0].id) }} />}
    {!titleStrip && <UpdatedIndicator workspaceId={props.workspaceId} panelId={props.panelId} resourceId={props.record.id} kind={props.kind} incoming={props.incoming} />}
    {!titleStrip && presentation.dot?.kind === 'agent' && <TeamPauseControl workspaceId={props.workspaceId} actorId={presentation.dot.id} ownerHeader />}
    {/* C-4's internal 3px dot margin is already included in C-6's 9px visual gap. */}
    <span ref={trigger} data-title-mark={titleStrip ? true : undefined} className={titleStrip ? 'inline-flex shrink-0' : presentation.dot ? '-ml-[3px] inline-flex' : 'contents'}>{presentation.dot ? <OwnerDot titleStrip={titleStrip} actor={presentation.dot} parent={presentation.parentDot} actors={actors} open={open} onClick={() => setOpen(!open)} /> : <HeaderIconButton label={t('context:owner.invite.button')} aria-pressed={open} onMouseDown={event => { if (titleStrip) event.stopPropagation() }} onClick={event => { if (titleStrip) event.stopPropagation(); setOpen(!open) }}><UserPlus size={14} /></HeaderIconButton>}</span>
    {titleStrip && presentation.dot?.kind === 'agent' && <TeamPauseControl workspaceId={props.workspaceId} actorId={presentation.dot.id} ownerHeader titleStrip />}
    {open && <OwnerCard titleTrigger={titleStrip ? trigger : undefined} accent={ownerAccent(props.kind)} trigger={trigger.current} onClose={close} data={{ actors, presentation, owner: props.record.owner || actors.find(a => a.kind === 'human')?.id || '', creator: props.record.created_by, createdAt: props.record.created_at, participants: props.record.participants, visibility: props.record.visibility, worked, invited, history: ownerHistory(props.history, actors), grants: live.ownerGrants?.[props.record.owner], canManage: props.canManage, assigned: props.assigned, onInvite: props.onInvite, onRemove: props.onRemove }} />}
  </span>
}
