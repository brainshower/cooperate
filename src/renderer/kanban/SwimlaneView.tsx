import type { BoardViewProps } from './BoardView'
import { CardColumn } from './BoardView'
import { ActorDot } from './ActorDot'
import ColumnHeader from './ColumnHeader'
import { useCardComposer } from './CardInsertion'
import { useBoardAutoScroll } from './useBoardAutoScroll'
import { inertWhen } from '../shared/useFillingPane'
import { useT } from '../i18n'

export default function SwimlaneView(props: BoardViewProps) {
  const t = useT()
  const autoScroll = useBoardAutoScroll(props.writable)
  const composer = useCardComposer(props.snapshot)
  const columns = [...props.snapshot.columns].sort((a, b) => a.column.order - b.column.order)
  const lanes = [...props.snapshot.board.participants, null]
  const narrow = !!props.narrow
  // Narrow: the grid is as wide as its columns, so each lane's name row can stay in view; the
  // name is as wide as the visible board (100cqw, the scroll area's inner width).
  return <div data-board-scroll data-fit-content {...autoScroll} {...composer.dragHandlers} {...inertWhen(!!props.covered)} style={narrow ? { containerType: 'inline-size' } : undefined} className="min-h-0 min-w-0 flex-1 overflow-auto bg-[var(--canvas-bg)] p-3">
    <div className={`grid items-stretch ${narrow ? 'w-max gap-x-3' : 'min-h-full'}`} style={narrow ? { gridTemplateColumns: `repeat(${columns.length}, 248px)` } : { gridTemplateColumns: `132px repeat(${columns.length}, minmax(0, 1fr))`, minWidth: 132 + columns.length * 170 }}>
      {!narrow && <div className="sticky left-0 z-10 border border-subtle bg-surface-1 p-2" />}
      {columns.map(entry => <div key={entry.column.id} className={narrow ? 'px-1 pb-1 pt-0.5' : 'border border-subtle bg-surface-1 p-2'}><ColumnHeader column={entry.column} count={entry.cards.length} /></div>)}
      {lanes.map(lane => {
        const actor = props.actors.find(actor => actor.id === lane)
        const count = columns.filter(entry => !entry.column.terminal).flatMap(entry => entry.cards).filter(card => card.assignee === lane).length
        return <div key={lane ?? 'unassigned'} className="contents">
          <div data-lane-name className={`sticky z-10 flex gap-1.5 text-[11px] text-secondary ${narrow ? 'left-0 col-span-full mt-3 w-[100cqw] items-center justify-self-start border-t border-subtle px-1 pb-2 pt-3' : 'left-0 min-h-[90px] items-start border border-subtle bg-surface-1 p-2'}`}><ActorDot actor={actor} /><span>{actor?.displayName ?? lane ?? t('boards:board.swimlane.unassigned')}</span><span className="text-muted">{count}</span></div>
          {columns.map(entry => <div key={entry.column.id} className={narrow ? 'flex' : 'flex min-h-[90px] border border-subtle bg-surface-1 p-1'}><CardColumn column={entry.column} cards={entry.cards.filter(card => card.assignee === lane)} lane={lane} view={props} composer={composer} showHeader={false} /></div>)}
        </div>
      })}
    </div>
    <div className={narrow ? 'mt-6' : 'contents'}>{props.archived && <CardColumn column={{ id: 'archived', name: t('boards:board.archivedColumn'), order: Infinity, terminal: true }} cards={props.snapshot.archived} view={props} composer={composer} archived />}</div>
  </div>
}
