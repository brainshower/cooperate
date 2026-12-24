// Board Inline Add — the bars in each gap, the empty column's card outline, the inline composer,
// the swimlane positions and where nothing can be added.
// Test Plan: board-inline-add §4.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BoardView, { type BoardViewProps } from './BoardView'
import SwimlaneView from './SwimlaneView'
import KanbanPanel from '../panels/KanbanPanel'
import { useBoardStore } from './boardStore'
import { actors, board, card, detail, now, payload, snapshot } from './fixtures.test-support'

const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app }) }))
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.scrollIntoView ??= () => {}

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); vi.clearAllMocks() })
afterEach(() => { act(() => root.unmount()); host.remove() })

const A = card({ id: 'a', title: 'Alpha', order: 'a1' })
const B = card({ id: 'b', title: 'Bravo', order: 'a2' })
const C = card({ id: 'c', title: 'Charlie', order: 'a3' })
const D = card({ id: 'd', title: 'Delta', order: 'a1', status: 'flight' })
const cards = [A, B, C, D]

function props(overrides: Partial<BoardViewProps> = {}): BoardViewProps {
  return { snapshot: snapshot(cards), actors, now, writable: true, canAssign: true, human: true, archived: false, pending: [], onOpen: vi.fn(), onAction: vi.fn(), ...overrides }
}
function render(element: React.ReactNode) { act(() => root.render(element)) }
const column = (name: string, index = 0) => host.querySelectorAll(`section[aria-label="${name}"]`)[index]
const bars = (scope: Element = host) => [...scope.querySelectorAll('[data-card-insertion]')]
const named = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const composer = () => host.querySelector<HTMLInputElement>('[data-card-composer] input')
function press(element: Element | null) { expect(element).not.toBeNull(); act(() => { element!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })); element!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
function type(value: string) {
  const input = composer()!
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
function key(target: Element, name: string, init: KeyboardEventInit = {}) { act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }))) }
/** The column body's children in order, as card ids and "composer". */
function order(name: string, index = 0) {
  const body = column(name, index).querySelector('[data-board-column-panel]')!
  return [...body.children].map(child => child.hasAttribute('data-card-composer') ? 'composer' : child.querySelector('[data-card-id]')?.getAttribute('data-card-id') ?? child.tagName.toLowerCase())
}
const added = (p: BoardViewProps) => vi.mocked(p.onAction).mock.calls.map(([request]) => request)

describe('bars and the composer (Columns)', () => {
  it('T-U-001 a column with n cards has n + 1 bars; an empty column has none', () => {
    render(<BoardView {...props()} />)
    expect(bars(column('To-do'))).toHaveLength(4)
    expect(bars(column('In-flight'))).toHaveLength(2)
    expect(bars(column('Done'))).toHaveLength(0)
    expect(column('Done').querySelectorAll('[data-card-outline]')).toHaveLength(1)
  })
  it('T-U-002 bars and the outline are named for their place; nothing is named "Add to …"', () => {
    render(<BoardView {...props()} />)
    expect(bars(column('To-do')).map(bar => bar.getAttribute('aria-label'))).toEqual([
      'Add a card before Alpha in To-do', 'Add a card after Alpha in To-do', 'Add a card after Bravo in To-do', 'Add a card after Charlie in To-do'])
    expect(column('Done').querySelector('[data-card-outline]')?.getAttribute('aria-label')).toBe('Add a card to Done')
    expect(host.querySelectorAll('[aria-label^="Add to "]')).toHaveLength(0)
  })
  it('T-U-003 a bar opens the focused composer in its own gap, in place of that bar', () => {
    render(<BoardView {...props()} />)
    press(named('Add a card after Alpha in To-do'))
    expect(composer()).toBe(document.activeElement)
    expect(composer()?.getAttribute('aria-label')).toBe('New card in To-do')
    expect(order('To-do')).toEqual(['a', 'composer', 'b', 'c'])
    expect(named('Add a card after Alpha in To-do')).toBeNull()
    expect(bars(column('To-do'))).toHaveLength(3)
  })
  it('T-U-004 Enter adds the trimmed title at that gap and keeps the composer open and empty', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Alpha in To-do')); type('  New  '); key(composer()!, 'Enter')
    expect(added(p)).toEqual([{ operation: 'add', args: { board: board.id, column: 'todo', title: 'New', position: 2 } }])
    expect(composer()?.value).toBe('')
    expect(composer()).toBe(document.activeElement)
  })
  it('T-U-005 the next Enter goes just below the card the last one added', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Alpha in To-do')); type('New'); key(composer()!, 'Enter')
    // The board's broadcast brings the new card in between Alpha and Bravo.
    const N = card({ id: 'n', title: 'New', order: 'a15' })
    render(<BoardView {...p} snapshot={snapshot([A, N, B, C, D])} />)
    expect(order('To-do')).toEqual(['a', 'n', 'composer', 'b', 'c'])
    type('Next'); key(composer()!, 'Enter')
    expect(added(p)[1]).toEqual({ operation: 'add', args: { board: board.id, column: 'todo', title: 'Next', position: 3 } })
  })
  it('T-U-027 Returns typed faster than the board updates keep the cards in typing order', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Alpha in To-do'))
    for (const title of ['One', 'Two']) { type(title); key(composer()!, 'Enter') }
    expect(added(p).map(request => (request.args as { position?: number }).position)).toEqual([2, 3])
    // Both arrive; the next one goes below them.
    render(<BoardView {...p} snapshot={snapshot([A, card({ id: 'o', title: 'One', order: 'a12' }), card({ id: 't', title: 'Two', order: 'a14' }), B, C, D])} />)
    expect(order('To-do')).toEqual(['a', 'o', 't', 'composer', 'b', 'c'])
    type('Three'); key(composer()!, 'Enter')
    expect((added(p)[2].args as { position?: number }).position).toBe(4)
  })
  it('T-U-006 the first bar adds at the top and the last at the bottom', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card before Alpha in To-do')); type('Top'); key(composer()!, 'Enter')
    press(named('Add a card after Charlie in To-do')); type('Bottom'); key(composer()!, 'Enter')
    expect(added(p).map(request => request.args)).toEqual([
      { board: board.id, column: 'todo', title: 'Top', position: 1 }, { board: board.id, column: 'todo', title: 'Bottom', position: 4 }])
  })
  it('T-U-007 ⌘Enter and Ctrl+Enter add and close', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Bravo in To-do')); type('One'); key(composer()!, 'Enter', { metaKey: true })
    expect(composer()).toBeNull()
    press(named('Add a card after Bravo in To-do')); type('Two'); key(composer()!, 'Enter', { ctrlKey: true })
    expect(composer()).toBeNull()
    expect(added(p).map(request => (request.args as { title?: string }).title)).toEqual(['One', 'Two'])
  })
  it('T-U-008 Esc closes without adding, and the panel never sees that Esc', () => {
    const p = props(); render(<BoardView {...p} />)
    const outside = vi.fn(); document.body.addEventListener('keydown', outside)
    press(named('Add a card after Bravo in To-do')); type('Draft'); key(composer()!, 'Escape')
    document.body.removeEventListener('keydown', outside)
    expect(composer()).toBeNull(); expect(p.onAction).not.toHaveBeenCalled(); expect(outside).not.toHaveBeenCalled()
  })
  it('T-U-009 Enter with a blank title adds nothing and stays open', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Bravo in To-do')); type('   '); key(composer()!, 'Enter')
    expect(p.onAction).not.toHaveBeenCalled(); expect(composer()).not.toBeNull()
  })
  it('T-U-010 leaving an empty composer closes it; leaving one with text keeps it', () => {
    render(<BoardView {...props()} />)
    press(named('Add a card after Bravo in To-do'))
    act(() => composer()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(composer()).toBeNull()
    press(named('Add a card after Bravo in To-do')); type('Keep me')
    act(() => composer()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(composer()?.value).toBe('Keep me')
  })
  it('T-U-011 there is one composer: another bar moves it there with its text', () => {
    render(<BoardView {...props()} />)
    press(named('Add a card after Alpha in To-do')); type('Moving')
    press(named('Add a card before Delta in In-flight'))
    expect(host.querySelectorAll('[data-card-composer]')).toHaveLength(1)
    expect(order('In-flight')).toEqual(['composer', 'd'])
    expect(composer()?.value).toBe('Moving')
  })
  it('T-U-012 column headers have no add button, in Columns and Swimlanes; the last bar adds at the bottom', () => {
    const p = props(); render(<BoardView {...p} />)
    expect(column('To-do').querySelector(':scope > div:first-child button')).toBeNull()
    render(<SwimlaneView {...p} />)
    expect(host.querySelectorAll('[aria-label^="Add to "]')).toHaveLength(0)
    render(<BoardView {...p} />)
    press(named('Add a card after Charlie in To-do')); type('Last'); key(composer()!, 'Enter')
    expect(added(p)[0].args).toMatchObject({ position: 4 })
  })
})

describe('empty columns', () => {
  it('T-U-013 the outline fills the empty body, becomes the composer in place, and the first card brings bars', () => {
    const p = props(); render(<BoardView {...p} />)
    const outline = column('Done').querySelector('[data-card-outline]')!
    expect(outline.className).toContain('flex-1'); expect(outline.className).toContain('justify-start')
    press(outline)
    expect(column('Done').querySelector('[data-card-outline]')).toBeNull()
    expect(order('Done')).toEqual(['composer'])
    type('First'); key(composer()!, 'Enter')
    expect(added(p)[0]).toEqual({ operation: 'add', args: { board: board.id, column: 'done', title: 'First', position: 1 } })
    render(<BoardView {...p} snapshot={snapshot([...cards, card({ id: 'f', title: 'First', status: 'done' })])} />)
    expect(order('Done')).toEqual(['f', 'composer'])
    key(composer()!, 'Escape')
    expect(bars(column('Done'))).toHaveLength(2)
  })
  it('T-U-026 Esc and leaving bring the outline back; read-only and Archived have none', () => {
    const p = props(); render(<BoardView {...p} />)
    press(column('Done').querySelector('[data-card-outline]')); key(composer()!, 'Escape')
    expect(column('Done').querySelector('[data-card-outline]')).not.toBeNull()
    press(column('Done').querySelector('[data-card-outline]')); act(() => composer()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(column('Done').querySelector('[data-card-outline]')).not.toBeNull()
    render(<BoardView {...props({ writable: false })} />)
    expect(host.querySelector('[data-card-outline]')).toBeNull()
    render(<BoardView {...props({ snapshot: snapshot([card({ id: 'z', archived_at: new Date(now).toISOString() })]) })} archived />)
    expect(column('Archived').querySelector('[data-card-outline], [data-card-insertion]')).toBeNull()
  })
})

describe('swimlanes', () => {
  // Lanes in order: Matt (human:one), Alice (agent:one), Unassigned.
  const lanes = [card({ id: 'm1', title: 'Matt one', order: 'a1', assignee: 'human:one' }), card({ id: 'u1', title: 'Loose', order: 'a2' }), card({ id: 'm2', title: 'Matt two', order: 'a3', assignee: 'human:one' })]
  const swim = (overrides: Partial<BoardViewProps> = {}) => props({ snapshot: snapshot(lanes), ...overrides })
  const MATT = 0, UNASSIGNED = 2
  it('T-U-014 a bar in a person\'s cell sends the column-wide position and assigns that person', () => {
    const p = swim(); render(<SwimlaneView {...p} />)
    press(column('To-do', MATT).querySelector('[aria-label="Add a card after Matt one in To-do"]')); type('Between'); key(composer()!, 'Enter', { metaKey: true })
    press(column('To-do', MATT).querySelector('[aria-label="Add a card after Matt two in To-do"]')); type('End'); key(composer()!, 'Enter', { metaKey: true })
    press(column('In-flight', MATT).querySelector('[data-card-insertion]')); type('Empty cell'); key(composer()!, 'Enter', { metaKey: true })
    expect(added(p).map(request => request.args)).toEqual([
      { board: board.id, column: 'todo', title: 'Between', position: 3, assign: 'human:one' },
      { board: board.id, column: 'todo', title: 'End', position: 4, assign: 'human:one' },
      { board: board.id, column: 'flight', title: 'Empty cell', position: 1, assign: 'human:one' }])
  })
  it('T-U-015 a bar in the Unassigned cell sends no assignee', () => {
    const p = swim(); render(<SwimlaneView {...p} />)
    press(column('To-do', UNASSIGNED).querySelector('[aria-label="Add a card before Loose in To-do"]')); type('Free'); key(composer()!, 'Enter')
    expect(added(p)[0]).toEqual({ operation: 'add', args: { board: board.id, column: 'todo', title: 'Free', position: 2 } })
  })
  it('T-U-016 without the right to assign, bars show only in the Unassigned lane', () => {
    render(<SwimlaneView {...swim({ canAssign: false })} />)
    expect(bars(column('To-do', MATT))).toHaveLength(0)
    expect(bars(column('To-do', 1))).toHaveLength(0)
    expect(bars(column('To-do', UNASSIGNED))).toHaveLength(2)
  })
  it('T-U-017 an empty cell has one bar and no outline; its card goes to the end of the column', () => {
    const p = swim(); render(<SwimlaneView {...p} />)
    const cell = column('To-do', 1)
    expect(cell.querySelector('[data-card-outline]')).toBeNull()
    expect(bars(cell).map(bar => bar.getAttribute('data-card-insertion'))).toEqual(['top'])
    // It answers anywhere in the empty cell, not only in the top gap.
    expect(bars(cell)[0].className).toContain('inset-0')
    press(bars(cell)[0]); type('Alice card'); key(composer()!, 'Enter')
    expect(added(p)[0]).toEqual({ operation: 'add', args: { board: board.id, column: 'todo', title: 'Alice card', position: 4, assign: 'agent:one' } })
  })
})

describe('where nothing can be added', () => {
  it('T-U-018 a read-only board and the Archived column have no bars', () => {
    render(<BoardView {...props({ writable: false, canAssign: false })} />)
    expect(bars()).toHaveLength(0)
    render(<BoardView {...props({ snapshot: snapshot([...cards, card({ id: 'z', title: 'Old', archived_at: new Date(now).toISOString() })]) })} archived />)
    expect(bars(column('Archived'))).toHaveLength(0)
  })
  it('T-U-019 while a card is dragged no bar or outline shows, the drop line does, and the drop is unchanged', async () => {
    const p = props(); render(<BoardView {...p} />)
    const face = host.querySelector('[data-card-id="c"]')!
    const transfer = { getData: () => 'c', setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    const fire = (target: Element, type: string, y = 0) => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(event, { dataTransfer: { value: transfer }, clientY: { value: y } }); act(() => target.dispatchEvent(event)) }
    fire(face, 'dragstart')
    // The bars stay through dragstart itself (the drag would be cancelled), then go.
    expect(bars().length).toBeGreaterThan(0)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(bars()).toHaveLength(0); expect(host.querySelector('[data-card-outline]')).toBeNull()
    const well = column('In-flight').querySelector('[data-board-column-panel]')!
    fire(well, 'dragover', -1); expect(host.querySelector('[data-insert-line]')).not.toBeNull()
    fire(well, 'drop', -1)
    expect(added(p)).toEqual([{ operation: 'move', args: { card: 'c', column: 'flight', position: 1 } }])
    expect(bars().length).toBeGreaterThan(0)
  })
  it('T-U-020 Enter or Space on a bar opens it and never reaches the panel', () => {
    const p = props(); render(<BoardView {...p} />)
    const outside = vi.fn(); document.body.addEventListener('keydown', outside)
    const bar = named('Add a card after Alpha in To-do')!
    key(bar, 'Enter'); key(bar, ' ')
    document.body.removeEventListener('keydown', outside)
    expect(outside).not.toHaveBeenCalled(); expect(p.onOpen).not.toHaveBeenCalled()
    press(bar); expect(composer()).not.toBeNull()
  })
  it('T-U-022 a composer whose column is deleted closes', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card before Delta in In-flight')); type('Orphan')
    const without = snapshot(cards); without.columns = without.columns.filter(entry => entry.column.id !== 'flight')
    render(<BoardView {...p} snapshot={without} />)
    expect(composer()).toBeNull()
    render(<BoardView {...p} />)
    expect(composer()).toBeNull()
  })
  it('T-U-024 the composer stays above the same card while the column changes, and takes its gap when that card leaves', () => {
    const p = props(); render(<BoardView {...p} />)
    press(named('Add a card after Alpha in To-do'))
    const X = card({ id: 'x', title: 'Xray', order: 'a0' })
    render(<BoardView {...p} snapshot={snapshot([X, A, B, D])} />)
    expect(order('To-do')).toEqual(['x', 'a', 'composer', 'b'])
    render(<BoardView {...p} snapshot={snapshot([X, A, C, D])} />)
    expect(order('To-do')).toEqual(['x', 'a', 'composer', 'c'])
  })
})

describe('in the board panel', () => {
  function mount(boardOp = vi.fn().mockResolvedValue({ ok: true })) {
    const state = payload([A, B, C])
    useBoardStore.setState({ workspaces: { ws: state } })
    window.electronAPI = { boardState: vi.fn().mockResolvedValue(state), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardReadMarks: vi.fn().mockResolvedValue({}), boardOp } as never
    return boardOp
  }
  it('T-U-021 a refused add shows the panel\'s error line and keeps the composer open', async () => {
    mount(vi.fn().mockResolvedValue({ ok: false, code: 'bad-args', message: 'Position must be between 1 and 3' }))
    await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
    press(named('Add a card after Alpha in To-do')); type('Late')
    await act(async () => { key(composer()!, 'Enter'); await Promise.resolve() })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Position must be between 1 and 3')
    expect(composer()).not.toBeNull()
    expect(host.querySelector('[data-card-id="late"]')).toBeNull()
  })
  it('T-U-023 keys typed in the composer stay in it; the selection does not move', async () => {
    mount()
    await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
    await act(async () => host.querySelector<HTMLElement>('[data-card-id="a"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe('a')
    press(named('Add a card after Bravo in To-do'))
    for (const name of ['ArrowRight', 'ArrowDown', 'ArrowUp', '0']) key(composer()!, name)
    expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe('a')
    expect(composer()).toBe(document.activeElement)
  })
})
