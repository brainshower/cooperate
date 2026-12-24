import InlineTitle, { useFaceClick } from '../shared/InlineTitle'
import { useState } from 'react'
import { useInterruptStore } from '../interrupts/interruptStore'
import { NeedsYouPill } from '../panels/NeedsYouPill'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import type { HandoffDirection } from '../shared/PendingStrip'
import type { DragEvent } from 'react'
import { Chat, Clock } from '@phosphor-icons/react'
import type { Actor } from '../../shared/types'
import type { CardSummary } from '../../shared/boards'
import { ActorDot, useActorPresentation } from './ActorDot'
import { duration, elapsedMinutes } from './presentation'
import { useT } from '../i18n'

export interface CardFaceProps {
  card: CardSummary; actor?: Actor; terminal?: boolean; now: number; longRunningAfter: number
  handoffDirection?: HandoffDirection; selected?: boolean; unread?: boolean; writable: boolean; pendingAsk?: boolean; onOpen: () => void
  onRename?: (value: string) => void
  onMenu?: (event: React.MouseEvent) => void; onDragStart?: (event: DragEvent) => void
}
export default function CardFace({ card, actor, terminal = false, now, longRunningAfter, writable, pendingAsk, selected, unread, handoffDirection, onOpen, onRename, onMenu, onDragStart }: CardFaceProps) {
  const [editing, setEditing] = useState(false)
  const openAfterClick = useFaceClick(onOpen)
  const t = useT()
  const pending = useInterruptStore(state => state.pending)
  const questions = pending.filter(record => record.state === 'pending' && (record.sourceCard === card.id || card.linked_interrupts.includes(record.id)))
  const changed = !!handoffDirection
  const presentation = useActorPresentation(actor)
  const blocked = card.blocked_on === 'human' || pendingAsk
  const surface = `var(--surface-${blocked ? 3 : 2})`
  const background = selected ? `color-mix(in srgb, var(--focus-blue) 15%, ${surface})` : surface
  // Inset shadows start inside the 3px assignee border; the first covers 1px of the muted stripe.
  const handoffShadow = handoffDirection === 'outgoing'
    ? `inset 1px 0 0 ${background}, inset 3px 0 0 var(--text-muted)`
    : changed ? 'inset 2px 0 0 var(--panel-kanban)' : undefined
  const elapsed = elapsedMinutes(card, terminal, now)
  const idle = card.stalledIdleMinutes
  const stalled = !terminal && !blocked && idle !== undefined
  const showNeedsYou = blocked && (!questions.length || questions.some(record => record.seenAt == null))
  const hasMetadata = showNeedsYou || !!card.assignee || elapsed !== null || stalled
  return <article tabIndex={0} role="button" aria-label={card.title} aria-pressed={!!selected} data-handoff-accent={changed || undefined} data-handoff-direction={handoffDirection ?? undefined} data-selected={!!selected} data-card-id={card.id} draggable={writable && !editing}
    onClick={event => writable && (event.target as HTMLElement).closest('[data-card-title]') ? openAfterClick(event) : onOpen()}
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.stopPropagation(); onOpen() } }}
    onContextMenu={writable ? onMenu : undefined} onDragStart={writable ? onDragStart : undefined}
    className={`kanban-card group flex cursor-pointer flex-col gap-[7px] rounded-[7px] border border-subtle px-[10px] py-[9px] hover:border-strong hover:shadow-node ${blocked ? 'bg-surface-3' : 'bg-surface-2'} ${selected ? 'ring-1 ring-[var(--focus-blue)]' : ''}`}
    style={{ background: selected ? background : undefined, borderTopColor: selected ? 'var(--focus-blue)' : undefined, borderRightColor: selected ? 'var(--focus-blue)' : undefined, borderBottomColor: selected ? 'var(--focus-blue)' : undefined, boxShadow: handoffShadow, borderLeftWidth: 3, borderLeftColor: blocked ? 'var(--status-needs-input)' : presentation.fill, opacity: terminal ? 0.62 : 1 }} data-testid={card.id == null ? undefined : 'card-id-' + String(card.id)}>
    <div className="flex items-start gap-2"><InlineTitle title={card.title} className="line-clamp-2 min-w-0 text-[12.5px] leading-[1.35] text-primary"
      editing={editing} setEditing={setEditing} onCommit={writable ? onRename : undefined} /><span data-hint-gutter className="flex w-4 shrink-0 justify-end">{card.comment_count > 0 && <Chat data-thread-marker aria-label={unread ? t('boards:card.face.unreadComments') : t('boards:card.face.comments')} className={unread ? 'text-[var(--panel-kanban)]' : 'text-muted'} size={10} weight={unread ? 'fill' : 'regular'} />}</span></div>
    {hasMetadata && <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted">
      {showNeedsYou && <NeedsYouPill panelId={questions[0]?.askerPanelId ?? questions[0]?.surfaceId} onClick={event => { event.stopPropagation(); const id = questions[0]?.id ?? card.linked_interrupts[0]; if (id) void revealInterrupt(id); else onOpen() }} />}
      {card.assignee && <span className="inline-flex items-center gap-1">{actor && <ActorDot actor={actor} />}{actor?.displayName ?? card.assignee}</span>}
      {elapsed !== null && <span aria-label={t('boards:card.face.elapsed')} className={`inline-flex items-center gap-1 text-[10px] ${elapsed > longRunningAfter ? 'text-[var(--activity-orange)]' : 'text-muted'}`}><Clock size={10} />{duration(elapsed)}</span>}
      {stalled && <span className="text-muted">{t('boards:card.face.noActivity', { minutes: idle })}</span>}
    </div>}
  </article>
}
