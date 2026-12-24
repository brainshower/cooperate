export interface DragRect { left: number; right: number; top: number; bottom: number }
export interface DragColumn { header: DragRect; rows: DragRect[] }
export type DragRegion =
  | { kind: 'band-gap'; slot: number; ambiguous: boolean }
  | { kind: 'band-body'; column: number }
  | { kind: 'column-gap'; column: number; row: number }
  | { kind: 'column-body'; column: number; row: number }

/** The cursor's region chooses the axis: slot in the band, indent below it. */
export function classifyDragRegion(x: number, y: number, columns: DragColumn[]): DragRegion | null {
  if (!columns.length) return null
  const top = Math.min(...columns.map(column => column.header.top))
  const bottom = Math.max(...columns.map(column => column.header.bottom))
  if (y >= top && y <= bottom) {
    const body = columns.findIndex(({ header }) => y >= header.top && y <= header.bottom &&
      x >= header.left + (header.right - header.left) / 3 &&
      x <= header.right - (header.right - header.left) / 3)
    if (body >= 0) return { kind: 'band-body', column: body }
    const slots = [columns[0].header.left - 8, ...columns.slice(1).map((column, index) =>
      (columns[index].header.right + column.header.left) / 2), columns.at(-1)!.header.right + 8]
    const distances = slots.map(slot => Math.abs(x - slot))
    const nearest = Math.min(...distances)
    return { kind: 'band-gap', slot: distances.indexOf(nearest), ambiguous: distances.filter(distance => Math.abs(distance - nearest) < 0.5).length > 1 }
  }
  if (y < top) return null
  const column = columns.findIndex(({ header }) => x >= header.left && x <= header.right)
  if (column < 0) return null
  const rows = columns[column].rows
  const body = rows.findIndex(rect => y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right)
  if (body >= 0) return { kind: 'column-body', column, row: body }
  const next = rows.findIndex(rect => y < rect.top)
  return { kind: 'column-gap', column, row: next < 0 ? rows.length : next }
}
