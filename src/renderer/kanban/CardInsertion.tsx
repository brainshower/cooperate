import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import type { BoardSnapshot, CardSummary } from '../../shared/boards'
import { useT } from '../i18n'

/**
 * Board Inline Add (board-inline-add): where a new card is
 * typed. The composer is anchored to the card BELOW its gap (`before`; null = the end of the
 * cell), so a card added there appears above it and the composer stays just below the new card
 * (REQ-002 AC 3) without waiting for the new card's id. If that card leaves the cell, the card
 * that was above the gap (`after`) places it, then the gap's index (`fallback`) (REQ-006 AC 4).
 */
export interface ComposerTarget {
  column: string; lane?: string | null; before: string | null; after: string | null; fallback: number
  /** How many cards the column should hold once every add sent from here has arrived. */
  expected?: number
}
/**
 * Adds sent from this composer that the board has not shown yet. A second Return before the first
 * card arrives must go below it, not take the same position (which would put it above).
 */
export function pendingAdds(target: ComposerTarget, columnLength: number): number {
  return Math.max(0, (target.expected ?? columnLength) - columnLength)
}
export interface CardComposer {
  target: ComposerTarget | null; draft: string; dragging: boolean
  open: (target: ComposerTarget) => void; close: () => void; setDraft: (draft: string) => void
  /** After a commit: the composer keeps its anchor; only the fallback index moves down. */
  committed: (fallback: number, expected: number) => void
  /** Spread on the board's scroll container: no bar or outline shows while a card is dragged (REQ-006 AC 3). */
  dragHandlers: { onDragStartCapture: () => void; onDragEndCapture: () => void; onDropCapture: () => void }
}

/** The gap the composer is in, among the cards shown in its cell. */
export function composerIndex(cards: CardSummary[], target: ComposerTarget): number {
  if (target.before === null) return cards.length
  const below = cards.findIndex(card => card.id === target.before)
  if (below >= 0) return below
  const above = target.after === null ? -1 : cards.findIndex(card => card.id === target.after)
  return above >= 0 ? above + 1 : Math.min(target.fallback, cards.length)
}

export function useCardComposer(snapshot: BoardSnapshot): CardComposer {
  const [target, setTarget] = useState<ComposerTarget | null>(null)
  const [draft, setDraft] = useState('')
  const [dragging, setDragging] = useState(false)
  const pending = useRef<ReturnType<typeof setTimeout>>()
  // A drag that ends before the deferred start must not leave the bars hidden.
  const stop = () => { clearTimeout(pending.current); setDragging(false) }
  useEffect(() => () => clearTimeout(pending.current), [])
  const columnGone = !!target && !snapshot.columns.some(entry => entry.column.id === target.column)
  // REQ-008 AC 2: a deleted column takes its composer with it.
  useEffect(() => { if (columnGone) { setTarget(null); setDraft('') } }, [columnGone])
  return {
    target: columnGone ? null : target, draft, dragging,
    open: next => setTarget(next),
    close: () => { setTarget(null); setDraft('') },
    setDraft,
    committed: (fallback, expected) => { setDraft(''); setTarget(current => current && { ...current, fallback, expected }) },
    // Deferred: removing the bars inside the dragged card's own row during dragstart makes
    // Chromium cancel the drag before it begins.
    dragHandlers: { onDragStartCapture: () => { clearTimeout(pending.current); pending.current = setTimeout(() => setDragging(true), 0) }, onDragEndCapture: stop, onDropCapture: stop }
  }
}

/** Keys on a bar or outline open it; they must not reach the panel, which opens the selected card on Enter (REQ-007 AC 2). */
function keepKeys(event: KeyboardEvent) { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }
/**
 * Opens on the press as well as the click: closing an empty composer elsewhere in the column on
 * blur would shift the cards before the click lands (REQ-002 AC 10). preventDefault also keeps the
 * focus, and so the text, in an open composer that is being moved (REQ-002 AC 8).
 */
function pressHandlers(open: () => void) {
  return { onMouseDown: (event: MouseEvent) => { if (event.button !== 0) return; event.preventDefault(); open() }, onClick: open, onKeyDown: keepKeys }
}

function Plus({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
}

/** Which gap of a card row a bar sits in: above it, below it (the last card), or the top of an empty swimlane cell. */
export const BarEdge = { Above: 'above', Below: 'below', Top: 'top' } as const
export type BarEdge = typeof BarEdge[keyof typeof BarEdge]

/** REQ-001: invisible in its 8 px gap until hovered or focused; absolutely placed, so it adds no height. */
export function InsertionBar({ label, edge, onOpen }: { label: string; edge: BarEdge; onOpen: () => void }) {
  // An empty swimlane cell's bar answers to the whole cell, with its line drawn in the top gap.
  const place = edge === BarEdge.Above ? '-top-2 h-2' : edge === BarEdge.Below ? '-bottom-2 h-2' : 'inset-0'
  return <button type="button" data-card-insertion={edge} aria-label={label} {...pressHandlers(onOpen)}
    className={`absolute left-0 right-0 z-[1] flex flex-col text-[var(--panel-kanban)] opacity-0 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--panel-kanban)] ${place}`}>
    <span className="flex h-2 w-full shrink-0 items-center gap-[6px]"><span className="h-[2px] flex-1 rounded-full bg-current" /><Plus size={9} /><span className="h-[2px] flex-1 rounded-full bg-current" /></span>
  </button>
}

/**
 * REQ-004: an empty column's faint card outline. The button fills the whole empty column body,
 * and the outline sits at the top, exactly where the first card will be (AC 7): the column body's
 * own padding above it, a one-line card's height.
 */
export function EmptyColumnOutline({ label, onOpen }: { label: string; onOpen: () => void }) {
  return <button type="button" data-card-outline aria-label={label} {...pressHandlers(onOpen)}
    className="group -m-2 flex flex-1 cursor-text flex-col items-stretch justify-start p-2 text-left focus-visible:outline-none">
    <span className="flex h-[37px] shrink-0 items-center justify-center rounded-[7px] border border-dashed border-strong text-muted group-hover:border-[var(--panel-kanban)] group-hover:bg-[color-mix(in_srgb,var(--panel-kanban)_6%,transparent)] group-hover:text-[var(--panel-kanban)] group-focus-visible:border-[var(--panel-kanban)] group-focus-visible:bg-[color-mix(in_srgb,var(--panel-kanban)_6%,transparent)] group-focus-visible:text-[var(--panel-kanban)]"><Plus size={10} /></span>
  </button>
}

/** REQ-002: card-shaped, the height of a one-line card face. */
export function CardComposerInput({ column, composer, onCommit }: { column: string; composer: CardComposer; onCommit: (title: string, close: boolean) => void }) {
  const t = useT()
  return <div data-card-composer><input autoFocus aria-label={t('boards:board.column.newCard', { column })} value={composer.draft}
    className="block w-full min-w-0 rounded-[7px] border border-[var(--focus-blue)] bg-surface-2 px-[10px] py-[9px] text-[12.5px] leading-[1.35] text-primary caret-[var(--panel-kanban)] outline-none"
    onChange={event => composer.setDraft(event.target.value)}
    onBlur={event => { if (event.currentTarget.isConnected && !composer.draft.trim()) composer.close() }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        // REQ-002 AC 5: this Esc closes only the composer; the panel's next Esc does what it did.
        event.preventDefault(); event.stopPropagation()
        event.currentTarget.closest<HTMLElement>('[data-panel-key-scope]')?.focus({ preventScroll: true }); composer.close()
      } else if (event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation()
        const title = composer.draft.trim()
        if (title) onCommit(title, event.metaKey || event.ctrlKey)
      }
    }} /></div>
}
