// One Tab stop per sidebar list: inside a list ([data-nav-row] rows under the
// container), only the row you were last on is in the Tab order, so Tab moves
// between sections and the arrow keys (rowFocus.ts) move within one. Rows
// must not set their own tabIndex; this sets it.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const ROW = '[data-nav-row]'

function rowsIn(box: HTMLElement): HTMLElement[] {
  // A nested list (search results hold the chat list) keeps its own rows.
  return [...box.querySelectorAll<HTMLElement>(ROW)].filter(row => row.closest('[data-nav-rows]') === box)
}

export function useRovingRows(ref: RefObject<HTMLElement | null>): void {
  const current = useRef<HTMLElement | null>(null)
  // After every render: keep the remembered row (else the first) as the stop.
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const rows = rowsIn(box)
    const keep = current.current && rows.includes(current.current) ? current.current : rows[0]
    for (const row of rows) row.tabIndex = row === keep ? 0 : -1
  })
  useEffect(() => {
    const box = ref.current
    if (!box) return
    const onFocus = (event: FocusEvent) => {
      const row = (event.target as HTMLElement | null)?.closest?.(ROW) as HTMLElement | null
      if (!row || row.closest('[data-nav-rows]') !== box) return
      current.current = row
      for (const other of rowsIn(box)) other.tabIndex = other === row ? 0 : -1
    }
    box.addEventListener('focusin', onFocus)
    return () => box.removeEventListener('focusin', onFocus)
  }, [ref])
}
