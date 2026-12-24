import { EditButton } from '../shared/InlineTitle'
import { NeedsYouPill } from '../panels/NeedsYouPill'
import { useRef, useState } from 'react'
import { Clock } from '@phosphor-icons/react'
import DockResizeHandle from '../docking/DockResizeHandle'
import EditableBody from '../shared/EditableBody'
import CreatedLine from '../shared/CreatedLine'
import { DETAIL_MIN_WIDTH } from '../shared/pane'
import { usePaneWidth } from '../shared/usePaneWidth'
import type { FollowLink } from '../shared/MarkdownContent'
import type { BoardDetailResult } from '../../shared/boardBridge'
import type { BoardRecord } from '../../shared/boards'
import type { Actor, Interrupt, InterruptReason, InterruptState } from '../../shared/types'
import type { AppKey } from '../../shared/i18n'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import { ActorDot } from './ActorDot'
import { cardTiming, duration, elapsedMinutes } from './presentation'
import type { BoardAction } from './BoardView'
import Chip from '../shared/Chip'
import Caret from '../shared/Caret'
import CloseMark from '../shared/CloseMark'
import PanelButton from '../shared/PanelButton'
import CommentComposer from '../shared/CommentComposer'
import CardComments, { type CommentFocus } from '../shared/CardComments'

// Interrupt reasons and states are shown as words: keys here, text at render.
const reasonKeys: Record<InterruptReason, AppKey> = {
  'comment-reply': 'boards:card.detail.interrupt.reason.commentReply',
  authorize: 'boards:card.detail.interrupt.reason.authorize',
  question: 'boards:card.detail.interrupt.reason.disambiguateInput',
  'disambiguate-goal': 'boards:card.detail.interrupt.reason.disambiguateGoal',
  'disambiguate-input': 'boards:card.detail.interrupt.reason.disambiguateInput',
  acquire: 'boards:card.detail.interrupt.reason.acquire',
  inform: 'boards:card.detail.interrupt.reason.inform',
  escalate: 'boards:card.detail.interrupt.reason.escalate',
  stalled: 'boards:card.detail.interrupt.reason.stalled',
  'human-took-over': 'boards:card.detail.interrupt.reason.humanTookOver',
  'join-request': 'boards:card.detail.interrupt.reason.joinRequest',
  'claim-return-request': 'boards:card.detail.interrupt.reason.claimReturnRequest',
}
// A pending record listed as resolved has been answered here but not yet broadcast.
const stateKeys: Record<InterruptState, AppKey> = {
  pending: 'boards:card.detail.interrupt.state.resolved',
  answered: 'boards:card.detail.interrupt.state.answered',
  declined: 'boards:card.detail.interrupt.state.declined',
  cancelled: 'boards:card.detail.interrupt.state.cancelled',
  expired: 'boards:card.detail.interrupt.state.expired',
  replied: 'boards:card.detail.interrupt.state.replied',
}

export default function CardDetailPane({ changed, changedSections = [], detail, board, actors, pending, resolvedIds, now, writable, canAssign, human, onAction, onClose, fill = false, firstUnreadIndex, focusComment, onLink }: {
  changed?: boolean; changedSections?: string[]; detail: BoardDetailResult; board: BoardRecord; actors: Actor[]; pending: Interrupt[]; resolvedIds: string[]; now: number
  firstUnreadIndex?: number | null; onLink?: FollowLink
  /** A comment to bring into view, e.g. from a search result. */
  focusComment?: CommentFocus
  writable: boolean; canAssign: boolean; human: boolean; onAction: BoardAction; onClose: () => void
  /** Cover the board instead of standing beside it (a narrow panel). */
  fill?: boolean
}) {
  const sectionMark = (section: string) => ({ 'data-changed-section': changedSections.includes(section) ? section : undefined, style: { borderWidth: 1, borderStyle: 'solid', borderColor: changedSections.includes(section) ? 'var(--border-subtle)' : 'transparent', borderLeftWidth: 2, borderLeftColor: changedSections.includes(section) ? 'var(--panel-kanban)' : 'transparent', borderRadius: 6, padding: '7px 9px', background: changedSections.includes(section) ? 'var(--surface-2)' : undefined } })
  const { card } = detail
  const t = useT()
  const reasonText = (reason: InterruptReason) => reasonKeys[reason] ? t(reasonKeys[reason]) : reason
  const titleInput = useRef<HTMLInputElement>(null)
  const pane = useRef<HTMLElement | null>(null)
  const [comment, setComment] = useState('')
  const [clockOpen, setClockOpen] = useState(false)
  const [width, setWidth] = useState(DETAIL_MIN_WIDTH)
  const { paneRef, drawn, dragged } = usePaneWidth(pane, width)
  const column = board.columns.find(column => column.id === card.status)
  const linked = new Map(detail.interrupts.map(record => [record.id, record]))
  for (const record of pending) if (card.linked_interrupts.includes(record.id)) linked.set(record.id, record)
  const records = [...linked.values()]
  const waiting = records.filter(record => record.state === 'pending' && !resolvedIds.includes(record.id))
  const resolved = records.filter(record => record.state !== 'pending' || resolvedIds.includes(record.id))
  const timing = cardTiming(card, board.columns, detail.history, now)
  const elapsed = elapsedMinutes(card, !!column?.terminal, now)
  return <aside ref={paneRef} tabIndex={-1} aria-label={t('boards:card.detail.label')} data-handoff-accent={changed || undefined} style={fill ? undefined : { width: drawn, minWidth: DETAIL_MIN_WIDTH }} className={`flex overflow-hidden bg-surface-1 text-xs text-primary ${fill ? 'absolute inset-0 z-30' : 'shrink-0 border-l border-subtle'}`}>{!fill && <DockResizeHandle variant="pane" direction="horizontal" onResize={delta => setWidth(value => dragged(value, delta))} />}
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
    <div data-pane-head className="shrink-0 border-b border-subtle px-[12px] py-[11px]">
      <div data-pane-row="identity" className="flex items-start gap-2"><div className="min-w-0 flex-1"><div className="mb-[6px] truncate text-[9px] tracking-[0.05em] text-muted">{board.name} / {column?.name ?? t('boards:card.detail.unknownColumn')}</div><div className="flex items-center gap-1">
            <input ref={titleInput} key={`${card.id}-title-${card.title}`}
              aria-label={t('boards:card.detail.title')} defaultValue={card.title} readOnly={!writable}
              className="min-w-0 flex-1 rounded bg-surface-1 text-[13px] leading-[1.35] text-primary focus:ring-1 focus:ring-[var(--focus-blue)]"
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
                event.preventDefault()
                event.stopPropagation()
                if (event.key === 'Escape') event.currentTarget.value = card.title
                pane.current?.focus()
              }}
              onBlur={event => {
                const title = event.target.value.trim()
                event.target.value = title || card.title
                if (writable && title && title !== card.title) onAction({ operation: 'edit', args: { card: card.id, title } })
              }} />
            {writable && <EditButton label={t('boards:shared.editTitle')} onEdit={() => { titleInput.current?.focus(); titleInput.current?.select() }} />}
          </div>
<CreatedLine created={card.created_at} updated={card.updated_at} /></div><button aria-label={t('boards:card.detail.close')} className="ml-auto" onClick={onClose}><CloseMark size={12} /></button></div>
      <div data-pane-row="state" className="mt-[8px] flex flex-wrap items-center gap-2 py-2">
        {(card.assignee || canAssign) && <details className="relative"><summary aria-label={t('boards:card.detail.assignee')} className="flex h-[22px] cursor-pointer list-none items-center gap-[6px] rounded-[6px] border border-subtle bg-surface-2 px-[7px] text-[10.5px] text-secondary" aria-disabled={!canAssign}>{card.assignee ? actors.find(actor => actor.id === card.assignee)?.displayName ?? card.assignee : t('boards:card.detail.assign')}<Caret direction="down" size={8} /></summary>{canAssign && <div className="absolute left-0 top-full z-20 min-w-full rounded-[6px] border border-subtle bg-surface-2 p-1">{[{ id: '', displayName: t('boards:card.detail.unassigned') }, ...actors].map(actor => <button type="button" key={actor.id} className="block w-full whitespace-nowrap px-2 py-1 text-left text-[10.5px] text-secondary" onClick={event => { onAction({ operation: 'assign', args: { card: card.id, actor: actor.id || null } }); event.currentTarget.closest('details')?.removeAttribute('open') }}>{actor.displayName}</button>)}</div>}</details>}
        <Chip disabled style={waiting.length ? { color: 'var(--status-needs-input)', background: 'transparent', borderColor: 'color-mix(in srgb, var(--status-needs-input) 35%, transparent)' } : undefined}>{column?.name ?? t('boards:card.detail.unknownColumn')}</Chip>
        <Chip aria-label={t('boards:card.detail.showTiming')} aria-expanded={clockOpen} leading={<Clock size={10} />} trailing={<Caret direction={clockOpen ? 'down' : 'right'} size={8} strokeWidth={1.8} />} style={elapsed !== null && elapsed >= board.long_running_after_minutes ? { color: 'var(--activity-orange)' } : undefined} onClick={() => setClockOpen(!clockOpen)}>{elapsed === null ? t('boards:card.detail.timingChip') : duration(elapsed)}</Chip>
        {writable && <PanelButton variant="outline" accent="var(--panel-kanban)" style={{ height: 22, borderRadius: 6, padding: '0 9px', borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }} className="h-[22px] rounded-[6px] px-[9px] text-[10.5px] text-secondary" onClick={() => onAction({ operation: card.archived_at ? 'restore' : 'archive', args: { card: card.id } })}>{card.archived_at ? t('boards:card.detail.restore') : t('boards:card.detail.archive')}</PanelButton>}
      </div>
      <div data-pane-row="time">{clockOpen && <div aria-label={t('boards:card.detail.timing.label')} className="text-[10px] leading-[1.6] tabular-nums tracking-[0.01em] text-muted"><Trans ns="boards" i18nKey="card.detail.timing.inFlight" values={{ duration: duration(timing.inflight) }} components={{ value: <span className="text-secondary" /> }} /><span className="opacity-50"> · </span><Trans ns="boards" i18nKey="card.detail.timing.blocked" values={{ duration: duration(timing.blocked) }} components={{ value: <span style={{ color: 'var(--status-needs-input)' }} /> }} /><span className="opacity-50"> · </span><Trans ns="boards" i18nKey="card.detail.timing.elapsed" values={{ duration: elapsed === null ? '—' : duration(elapsed) }} components={{ value: <span style={{ color: 'var(--activity-orange)' }} /> }} /><span className="opacity-50"> · </span><Trans ns="boards" i18nKey="card.detail.timing.blocks" count={card.blocks.length} components={{ value: <span className="text-secondary" /> }} />{resolved.map(record => <button key={record.id} className="ml-1 inline-flex rounded-[4px] border border-subtle px-[4px] text-[9px] text-muted" onClick={() => { void revealInterrupt(record.id, record) }}>{t('boards:card.detail.interrupt.resolved', { reason: reasonText(record.reason), state: stateKeys[record.state] ? t(stateKeys[record.state]) : record.state })}</button>)}</div>}</div>

      </div><div data-pane-sections className="min-h-0 flex-1 overflow-y-auto"><div className="flex flex-col gap-3 p-3">
      {waiting.map(record => <div key={record.id} className="flex flex-col gap-2 rounded-md border bg-surface-3 p-3" style={{ borderColor: 'var(--status-needs-input)' }}>
        <div className="flex items-center gap-1" style={{ color: 'var(--status-needs-input)' }}><NeedsYouPill onClick={() => { void revealInterrupt(record.id, record) }} /><span>{t('boards:card.detail.interrupt.waiting', { reason: reasonText(record.reason) })}</span><span className="ml-auto">{duration((now - record.createdAt) / 60000)}</span></div>
        <p className="whitespace-pre-wrap text-secondary">{record.narrative ?? (record.source === 'terminal-hook' ? t('context:interrupts.needsInput.summary.terminalPermission') : 'message' in record.payload ? record.payload.message : '')}</p>
        <div className="flex items-center gap-1.5"><ActorDot actor={actors.find(actor => actor.id === record.actor.id)} /><span>{actors.find(actor => actor.id === record.actor.id)?.displayName ?? record.actor.id}</span><button className="ml-auto rounded border px-2 py-1" style={{ color: 'var(--status-needs-input)', borderColor: 'var(--status-needs-input)' }} onClick={() => { void revealInterrupt(record.id, record) }}>{t('boards:card.detail.interrupt.answer')}</button></div>
      </div>)}
      {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
      <section aria-label={t('boards:card.detail.body')} {...sectionMark('body')}><EditableBody accent="var(--panel-kanban)" text={card.description} writable={writable} onLink={onLink} onCommit={description => { if (description !== card.description) onAction({ operation: 'edit', args: { card: card.id, description } }) }} /></section>
      {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
      {(card.blocks.length > 0 || card.waits_for.length > 0) && <section aria-label={t('boards:card.detail.related.label')}><h3 className="text-[9px] tracking-[0.07em] text-muted">{t('boards:card.detail.related.heading', { count: card.blocks.length + card.waits_for.length })}</h3><div {...sectionMark('related')}>{card.blocks.length > 0 && <p>{t('boards:card.detail.related.blocks', { count: card.blocks.length })}</p>}{card.waits_for.length > 0 && <p>{t('boards:card.detail.related.waitsFor', { count: card.waits_for.length })}</p>}</div></section>}
      {/* eslint-disable-next-line i18next/no-literal-string -- section ID */}
      <section aria-label={t('boards:card.detail.comments.label')}><h3 className="mb-2 text-[9px] tracking-[0.07em] text-muted">{t('boards:card.detail.comments.heading', { count: card.comments.length })}</h3>{card.comments.length > 0 && <div {...sectionMark('comments')}><CardComments accent="var(--panel-kanban)" comments={card.comments} actors={actors} writable={writable} onDelete={(index, timestamp, author, text) => onAction({ operation: 'uncomment', args: { card: card.id, index, timestamp, author, text } })} firstUnreadIndex={firstUnreadIndex} onLink={onLink} focus={focusComment} /></div>}</section>
    </div></div>
    {human && <CommentComposer value={comment} onChange={setComment} accent="var(--panel-kanban)" onCancel={() => { setComment(''); pane.current?.focus() }} onSubmit={() => { if (comment.trim()) { onAction({ operation: 'comment', args: { card: card.id, text: comment.trim() } }); setComment('') } }} />}
  </div></aside>
}
