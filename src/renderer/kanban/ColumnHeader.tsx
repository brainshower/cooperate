import type { BoardColumn } from '../../shared/boards'
/** A column's name and count. Cards are added in the column itself (Board Inline Add REQ-003). */
export default function ColumnHeader({ column, count }: { column: BoardColumn; count: number }) {
  return <div className="flex items-center gap-1.5 px-0.5 text-[11px]"><span className="text-secondary">{column.name}</span>
    <span className={column.wip_limit !== undefined && count > column.wip_limit ? 'text-[var(--activity-orange)]' : 'text-muted'}>{column.wip_limit !== undefined ? `${count} / ${column.wip_limit}` : count}</span>
  </div>
}
