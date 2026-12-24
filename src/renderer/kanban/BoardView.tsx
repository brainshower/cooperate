import { firstUnreadIndex } from '../../shared/readMarks'
import { useState } from 'react'
import ContextMenu from '../shared/ContextMenu'
import Caret from '../shared/Caret'
import type { DragEvent } from 'react'
import type { Actor, Interrupt } from '../../shared/types'
import type { BoardColumn, BoardOperationRequest, BoardSnapshot, CardSummary } from '../../shared/boards'
import { handoffDirection } from '../shared/PendingStrip'
import CardFace from './CardFace'
import ColumnHeader from './ColumnHeader'
import { BarEdge, CardComposerInput, EmptyColumnOutline, InsertionBar, composerIndex, pendingAdds, useCardComposer, type CardComposer } from './CardInsertion'
import { columnPosition } from './presentation'
import { useBoardAutoScroll } from './useBoardAutoScroll'
import { inertWhen } from '../shared/useFillingPane'
import { useT } from '../i18n'

let draggedCardId: string | null = null

export type BoardAction = (request: Omit<BoardOperationRequest, 'workspaceId'>) => void
export interface BoardViewProps {
  snapshot: BoardSnapshot; actors: Actor[]; now: number; writable: boolean; canAssign: boolean; human: boolean
  selected?: string | null; readMarks?: Record<string, number>; archived: boolean; pending: Interrupt[]; onOpen: (card: string) => void; onAction: BoardAction
  /** Narrow Panels REQ-003, REQ-005: no room for a pane beside the board; a pane covers it. */
  narrow?: boolean; covered?: boolean
}
export function CardColumn({ column, cards, view, composer, lane, showHeader = true, archived = false }: {
  column: BoardColumn; cards: CardSummary[]; view: BoardViewProps; composer: CardComposer; lane?: string | null; showHeader?: boolean; archived?: boolean
}) {
  const t = useT()
  const [insert, setInsert] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ card: CardSummary; x: number; y: number; submenu?: 'assign' | 'move' } | null>(null)
  const { snapshot, actors, onAction } = view
  const columnCards = snapshot.columns.find(entry => entry.column.id === column.id)?.cards ?? []
  // Board Inline Add REQ-005 AC 4, REQ-006: a card can be added here only where it would stay.
  const canAdd = view.writable && !archived && (lane === undefined || lane === null || view.canAssign) && !composer.dragging
  const target = composer.target && composer.target.column === column.id && composer.target.lane === lane ? composer.target : null
  const composerAt = target ? composerIndex(cards, target) : null
  const open = (index: number) => composer.open({ column: column.id, lane, before: cards[index]?.id ?? null, after: cards[index - 1]?.id ?? null, fallback: index })
  function commit(title: string, close: boolean) {
    const at = composerAt ?? cards.length
    const pending = target ? pendingAdds(target, columnCards.length) : 0
    onAction({ operation: 'add', args: { board: snapshot.board.id, column: column.id, title, position: columnPosition(cards, columnCards, at) + pending, ...(lane ? { assign: lane } : {}) } })
    if (close) composer.close(); else composer.committed(at + 1, columnCards.length + pending + 1)
  }
  const bar = (index: number, edge: BarEdge) => canAdd && composerAt !== index && <InsertionBar edge={edge} onOpen={() => open(index)}
    label={cards.length === 0 ? t('boards:board.insertion.addTo', { column: column.name }) : index === 0 ? t('boards:board.insertion.addBefore', { card: cards[0].title, column: column.name }) : t('boards:board.insertion.addAfter', { card: cards[index - 1].title, column: column.name })} />
  const composerRow = <CardComposerInput key="card-composer" column={column.name} composer={composer} onCommit={commit} />
  function position(event: DragEvent): number {
    const faces = [...event.currentTarget.querySelectorAll<HTMLElement>(':scope > [data-card-row]')]
    return faces.findIndex(face => event.clientY < face.getBoundingClientRect().top + face.getBoundingClientRect().height / 2) === -1 ? faces.length : faces.findIndex(face => event.clientY < face.getBoundingClientRect().top + face.getBoundingClientRect().height / 2)
  }
  function drop(event: DragEvent) {
    if (!view.writable || archived) return
    event.preventDefault(); event.stopPropagation(); setInsert(null)
    const id = event.dataTransfer.getData('text/plain')
    const source = [...snapshot.columns.flatMap(entry => entry.cards), ...snapshot.archived].find(card => card.id === id)
    if (!source || (lane !== undefined && source.assignee !== lane && !view.canAssign)) return
    // Positions are indexes in the destination after removing the dragged card.
    const at = columnPosition(cards, columnCards, position(event), id)
    draggedCardId = null
    if (source.archived_at) {
      onAction({ operation: 'restore', args: { card: id } })
    } else if (source.status !== column.id) {
      onAction({ operation: 'move', args: { card: id, column: column.id, position: at } })
    } else if (lane === undefined || source.assignee === lane) {
      onAction({ operation: 'move', args: { card: id, position: at } })
    }
    if (lane !== undefined && source.assignee !== lane && view.canAssign) onAction({ operation: 'assign', args: { card: id, actor: lane } })
  }
  return <section aria-label={column.name} className={`flex flex-col gap-2 ${view.narrow && showHeader ? 'w-[264px] shrink-0' : 'min-w-[150px] flex-1'}`}>
    {showHeader && <ColumnHeader column={column} count={cards.length} />}
    <div data-board-column-panel className={`relative flex ${view.narrow && !showHeader ? 'min-h-[64px]' : 'min-h-[90px]'} flex-[1_0_auto] flex-col gap-2 rounded-lg bg-surface-1 p-2`}
      onDragOver={event => {
        if (!view.writable || archived) return
        const id = draggedCardId ?? event.dataTransfer.getData('text/plain')
        const source = [...snapshot.columns.flatMap(entry => entry.cards), ...snapshot.archived].find(card => card.id === id)
        if (lane !== undefined && source && source.assignee !== lane && !view.canAssign) {
          event.dataTransfer.dropEffect = 'none'; setInsert(null); return
        }
        event.preventDefault(); event.stopPropagation(); setInsert(position(event))
      }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInsert(null) }} onDrop={drop}>
      {cards.length === 0 && composerAt === null && canAdd && (lane === undefined
        ? <EmptyColumnOutline label={t('boards:board.insertion.addTo', { column: column.name })} onOpen={() => open(0)} />
        : bar(0, BarEdge.Top))}
      {cards.flatMap((card, index) => [...(composerAt === index ? [composerRow] : []), <div key={card.id} data-card-row className="relative" onDragEnd={() => { draggedCardId = null; setInsert(null) }}>
        {bar(index, BarEdge.Above)}
        {index === cards.length - 1 && bar(cards.length, BarEdge.Below)}
        {insert === index && <div data-insert-line className="pointer-events-none absolute -top-1 left-0 right-0 border-t-2 border-[var(--panel-kanban)]" />}
        <CardFace handoffDirection={handoffDirection(snapshot.handoff, card.id)} card={card} actor={actors.find(actor => actor.id === card.assignee)} terminal={column.terminal} now={view.now} longRunningAfter={snapshot.board.long_running_after_minutes}
          onRename={title => onAction({ operation: 'edit', args: { card: card.id, title } })}
          pendingAsk={view.pending.some(record => record.state === 'pending' && (record.sourceCard === card.id || card.linked_interrupts.includes(record.id)))}
          selected={view.selected === card.id} unread={firstUnreadIndex(view.readMarks ?? {}, card.id, card.comment_count) !== null} writable={view.writable} onOpen={() => view.onOpen(card.id)} onDragStart={event => { event.stopPropagation(); draggedCardId = card.id; event.dataTransfer.setData('text/plain', card.id); event.dataTransfer.effectAllowed = 'move' }}
          onMenu={event => { event.preventDefault(); event.stopPropagation(); setMenu({ card, x: event.clientX, y: event.clientY }) }} />
      </div>])}
      {composerAt === cards.length && composerRow}
      {insert === cards.length && <div data-insert-line className="pointer-events-none border-t-2 border-[var(--panel-kanban)]" />}
    </div>
    {menu && view.writable && <ContextMenu x={menu.x} y={menu.y} minWidth={196} label={t('boards:board.cardMenu.label')} onClose={() => setMenu(null)} submenuHeader={menu.submenu && <div className="mb-[4px] flex h-[26px] items-center gap-[7px] border-b border-subtle px-[8px] text-[11px] tracking-[0.03em] text-muted"><button aria-label={t('boards:board.cardMenu.back')} onClick={() => setMenu({ ...menu, submenu: undefined })} style={{ height: 26, padding: 0 }}><Caret direction="left" strokeWidth={1.8} /></button>{menu.submenu === 'assign' ? t('boards:board.cardMenu.assignHeader') : t('boards:board.cardMenu.moveHeader')}</div>}>
      {menu.submenu === 'assign' ? <><button role="menuitem" onClick={() => { onAction({ operation: 'assign', args: { card: menu.card.id, actor: null } }); setMenu(null) }}>{t('boards:board.cardMenu.unassigned')}</button>{actors.map(actor => <button role="menuitem" key={actor.id} onClick={() => { onAction({ operation: 'assign', args: { card: menu.card.id, actor: actor.id } }); setMenu(null) }}>{actor.displayName}</button>)}</>
        : menu.submenu === 'move' ? snapshot.columns.map(entry => <button role="menuitem" key={entry.column.id} onClick={() => { onAction({ operation: 'move', args: { card: menu.card.id, column: entry.column.id, position: 'bottom' } }); setMenu(null) }}>{entry.column.name}</button>)
          : archived ? <><button role="menuitem" onClick={() => { onAction({ operation: 'restore', args: { card: menu.card.id } }); setMenu(null) }}>{t('boards:board.cardMenu.restore')}</button>{view.human && <button role="menuitem" onClick={() => { if (window.confirm(t('boards:board.cardMenu.deleteConfirm'))) onAction({ operation: 'delete', args: { card: menu.card.id } }); setMenu(null) }}>{t('boards:board.cardMenu.delete')}</button>}</>
            : <><button role="menuitem" onClick={() => { view.onOpen(menu.card.id); setMenu(null) }}>{t('boards:board.cardMenu.open')}<kbd>↵</kbd></button><button role="menuitem" disabled={!view.canAssign} onClick={() => setMenu({ ...menu, submenu: 'assign' })}>{t('boards:board.cardMenu.assign')}<Caret aria-label={t('boards:board.cardMenu.submenu')} aria-hidden={false} strokeWidth={1.7} /></button><button role="menuitem" onClick={() => setMenu({ ...menu, submenu: 'move' })}>{t('boards:board.cardMenu.move')}<Caret aria-label={t('boards:board.cardMenu.submenu')} aria-hidden={false} strokeWidth={1.7} /></button><button role="menuitem" onClick={() => { onAction({ operation: 'archive', args: { card: menu.card.id } }); setMenu(null) }}>{t('boards:board.cardMenu.archive')}</button></>}
    </ContextMenu>}
  </section>
}
export default function BoardView(props: BoardViewProps) {
  const t = useT()
  const autoScroll = useBoardAutoScroll(props.writable)
  const composer = useCardComposer(props.snapshot)
  return <div {...autoScroll} {...composer.dragHandlers} {...inertWhen(!!props.covered)} data-board-scroll data-fit-content className="min-h-0 min-w-0 flex-1 overflow-auto bg-[var(--canvas-bg)] p-3">
    <div data-board-columns className={`flex min-h-full items-stretch ${props.narrow ? 'gap-3' : 'gap-2.5'}`}>
    {[...props.snapshot.columns].sort((a, b) => a.column.order - b.column.order).map(entry => <CardColumn key={entry.column.id} column={entry.column} cards={entry.cards} view={props} composer={composer} />)}
    {props.archived && <CardColumn column={{ id: 'archived', name: t('boards:board.archivedColumn'), order: Infinity, terminal: true }} cards={props.snapshot.archived} view={props} composer={composer} archived />}
    </div>
  </div>
}
