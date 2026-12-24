import { BRAND } from '../../shared/brand'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import CardFace from './CardFace'
import BoardView, { type BoardViewProps } from './BoardView'
import SwimlaneView from './SwimlaneView'
import CardDetailPane from './CardDetailPane'
import KanbanPanel from '../panels/KanbanPanel'
import { useBoardStore } from './boardStore'
import { actors, board, card, detail, now, payload, snapshot } from './fixtures.test-support'
const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app }) }))
const reveal = vi.hoisted(() => vi.fn())
vi.mock('../interrupts/NeedsInputSection', () => ({ revealInterrupt: reveal }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); vi.clearAllMocks() })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
function render(element: React.ReactNode) { act(() => root.render(element)) }
function click(element: Element | null) { expect(element).not.toBeNull(); act(() => element!.dispatchEvent(new MouseEvent('click', { bubbles: true }))) }
function change(input: HTMLInputElement | HTMLTextAreaElement, value: string) { act(() => { Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) }) }
function props(overrides: Partial<BoardViewProps> = {}): BoardViewProps { return { snapshot: snapshot(), actors, now, writable: true, canAssign: true, human: true, archived: false, pending: [], onOpen: vi.fn(), onAction: vi.fn(), ...overrides } }
function drag(target: Element, type: string, id: string, y = 0) { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(event, { dataTransfer: { value: { getData: () => id, setData: vi.fn() } }, clientY: { value: y } }); act(() => target.dispatchEvent(event)) }

describe('card faces', () => {
  it('T-U-054 the pill reveals its linked question without opening the card or swallowing native keyboard activation', () => {
    const open = vi.fn()
    render(<CardFace card={card({ blocked_on: 'human', linked_interrupts: ['question'] })} now={now} writable longRunningAfter={60} onOpen={open} />)
    const pill = host.querySelector('.needs-you-pill')!
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => pill.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
    click(pill)
    expect(reveal).toHaveBeenCalledExactlyOnceWith('question')
    expect(open).not.toHaveBeenCalled()
    act(() => host.querySelector('article')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(open).toHaveBeenCalledOnce()
  })
  it('T-U-5.1.41 has only the six specified face fields; zero counts and unset clock are absent, id never appears', () => {
    const open = vi.fn()
    const base = { card: card(), now, writable: true, longRunningAfter: 60, onOpen: open }
    render(<CardFace {...base} />)
    expect(host.textContent).toBe('Read X'); expect(host.textContent).not.toContain('card-hidden-id')
    render(<CardFace {...base} card={card({ assignee: 'agent:one', work_started_at: '2026-09-14T09:00:00Z', comment_count: 3, waits_for: ['a', 'b'], last_activity_at: new Date(now).toISOString() })} actor={actors[1]} />)
    // REQ-054 removes waits-for and numeric comment counts.
    expect(host.textContent).toContain('Alice1h 10m'); expect(host.querySelector('[aria-label="Elapsed"]')?.className).toContain('activity-orange')
    expect(host.querySelectorAll('button')).toHaveLength(0); click(host.querySelector('article')); expect(open).toHaveBeenCalledOnce()
  })
  it('omits empty metadata while preserving timers, attention and assigned identities', () => {
    const base = { now, writable: true, longRunningAfter: 60, onOpen: vi.fn() }
    render(<CardFace {...base} card={card()} />)
    expect(host.querySelector('article')?.children).toHaveLength(1)
    render(<CardFace {...base} card={card({ work_started_at: '2026-09-14T10:00:00Z' })} />)
    expect(host.textContent).toBe('Read X10m')
    render(<CardFace {...base} card={card({ blocked_on: 'human' })} />)
    expect(host.textContent).toBe('Read XNeeds You')
    for (const actor of actors) {
      render(<CardFace {...base} card={card({ assignee: actor.id })} actor={actor} />)
      expect(host.textContent).toBe(`Read X${actor.displayName}`)
    }
    render(<CardFace {...base} card={card({ assignee: 'agent:missing' })} />)
    expect(host.textContent).toBe('Read Xagent:missing')
    render(<CardFace {...base} terminal card={card({ archived_at: new Date(now).toISOString() })} />)
    expect(host.querySelector('article')?.children).toHaveLength(1)
  })
  it('T-U-055 T-U-5.1.42 handles working, stalled, blocked, and terminal frozen states', () => {
    const base = { now, writable: true, longRunningAfter: 60, onOpen: vi.fn(), actor: actors[1] }
    // REQ-041 / D-117: the face reads the store-computed stalledIdleMinutes.
    render(<CardFace {...base} card={card({ assignee: 'agent:one', work_started_at: '2026-09-14T10:00:00Z', last_activity_at: '2026-09-14T10:03:00Z', stalledIdleMinutes: 7 })} />)
    expect(host.textContent).toContain('no activity 7m'); expect(host.textContent).toContain('10m')
    render(<CardFace {...base} card={card({ blocked_on: 'human' })} />)
    expect(host.textContent).toContain('Needs You'); expect(host.querySelector('article')?.className).toContain('bg-surface-3')
    const expected = document.createElement('span'); expected.style.color = 'var(--status-needs-input)'; expect(host.querySelector('article')?.style.borderLeftColor).toBe(expected.style.color)
    render(<CardFace {...base} terminal card={card({ work_started_at: '2026-09-14T09:00:00Z', entered_column_at: '2026-09-14T09:20:00Z' })} />)
    expect(host.textContent).toContain('20m'); expect(host.querySelector('article')?.style.opacity).toBe('0.62')
  })
})
test('T-U-5.1.40 orders columns, warns on WIP, Enter adds unassigned and Escape does nothing', () => {
  const p = props({ snapshot: snapshot([card({ status: 'flight' }), card({ id: 'c2', status: 'flight' })]) })
  render(<BoardView {...p} />)
  expect([...host.querySelectorAll('section')].map(section => section.getAttribute('aria-label'))).toStrictEqual(['To-do', 'In-flight', 'Done'])
  expect(host.textContent).toContain('2 / 1')
  click(host.querySelector('[aria-label="Add a card to To-do"]'))
  const input = host.querySelector('input')!; change(input, 'New research')
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'add', args: { board: board.id, column: 'todo', title: 'New research', position: 1 } })
  act(() => host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(p.onAction).toHaveBeenCalledTimes(1); expect(host.querySelector('input')).toBeNull()
})
test('opens a title once on single click and edits in place on double click', () => {
  vi.useFakeTimers()
  try {
    const p = props()
    render(<BoardView {...p} />)
    const face = host.querySelector('article')!
    const title = [...face.querySelectorAll('span')].find(span => span.textContent === 'Read X')!
    const press = (detail: number) => act(() => title.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })))
    press(1)
    act(() => vi.advanceTimersByTime(500))
    expect(p.onOpen).toHaveBeenCalledOnce()
    press(1)
    press(2)
    act(() => title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    act(() => vi.advanceTimersByTime(500))
    expect(p.onOpen).toHaveBeenCalledOnce()
    const field = face.querySelector('input')!
    expect(field).toBeTruthy()
    expect(document.activeElement).toBe(field)
    expect(field.selectionEnd).toBe(field.value.length)
    expect(face.draggable).toBe(false)
    change(field, '  Revised  ')
    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))
    expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'edit', args: { card: 'card-hidden-id', title: 'Revised' } })
    expect(face.draggable).toBe(true)
    click(face.querySelector('[aria-label="Edit title"]'))
    change(face.querySelector('input')!, '  ')
    act(() => face.querySelector('input')!.blur())
    expect(p.onAction).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

test('T-U-5.1.43 performs one move/reorder at drop position, has the four context actions and no editing outside the title', () => {
  const p = props({ snapshot: snapshot([card(), card({ id: 'c2', title: 'Second' })]) }); render(<BoardView {...p} />)
  const well = host.querySelector('section[aria-label="Done"] > div:last-child')!
  drag(well, 'dragover', 'card-hidden-id'); expect(host.querySelector('[data-insert-line]')).not.toBeNull()
  drag(well, 'drop', 'card-hidden-id'); expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'move', args: { card: 'card-hidden-id', column: 'done', position: 1 } })
  drag(host.querySelector('section[aria-label="To-do"] > div:last-child')!, 'drop', 'c2', -1)
  expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'move', args: { card: 'c2', position: 1 } }); expect(p.onAction).toHaveBeenCalledTimes(2)
  const face = host.querySelector('article')!; act(() => face.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.childNodes[0].textContent)).toStrictEqual(['Open', 'Assign to…', 'Move to…', 'Archive'])
  act(() => face.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))); expect(host.querySelector('input')).toBeNull()
  expect(face.className).toContain('hover:border-strong')
})
test('T-U-5.1.45 reader has the same cards without mutation controls', () => {
  render(<BoardView {...props({ writable: false, canAssign: false, human: false })} />)
  expect(host.querySelector('article')?.draggable).toBe(false); expect(host.querySelector('button')).toBeNull()
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))); expect(document.querySelector('[role="menu"]')).toBeNull()
})
test('T-U-5.1.46 grids participants then Unassigned; vertical assign only owner/human, horizontal move for participants', () => {
  const p = props({ snapshot: snapshot([card({ assignee: 'agent:one' })]) }); render(<SwimlaneView {...p} />)
  expect((host.querySelector('.grid') as HTMLElement).style.gridTemplateColumns).toBe('132px repeat(3, minmax(0, 1fr))')
  const wells = host.querySelectorAll('section[aria-label="To-do"] > div')
  drag(wells[0], 'drop', 'card-hidden-id'); expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'assign', args: { card: 'card-hidden-id', actor: 'human:one' } })
  const participant = props({ ...p, canAssign: false, human: false, onAction: vi.fn() }); render(<SwimlaneView {...participant} />)
  drag(host.querySelectorAll('section[aria-label="To-do"] > div')[0], 'drop', 'card-hidden-id'); expect(participant.onAction).not.toHaveBeenCalled()
  drag(host.querySelectorAll('section[aria-label="Done"] > div')[1], 'drop', 'card-hidden-id'); expect(participant.onAction).toHaveBeenLastCalledWith({ operation: 'move', args: { card: 'card-hidden-id', column: 'done', position: 1 } })
  expect(host.querySelectorAll('.sticky')).toHaveLength(4)
})
test('T-U-5.1.49 archives are opt-in without add/drop; Restore and human-confirmed Delete', () => {
  const archived = card({ archived_at: new Date(now).toISOString() }); const p = props({ snapshot: snapshot([archived]) })
  render(<BoardView {...p} />); expect(host.querySelector('article')).toBeNull()
  render(<BoardView {...p} archived />)
  expect([...host.querySelectorAll('section[aria-label="Archived"] button')].map(button => button.getAttribute('aria-label'))).toStrictEqual(['Edit title'])
  drag(host.querySelector('section[aria-label="Archived"] > div:last-child')!, 'drop', 'x'); expect(p.onAction).not.toHaveBeenCalled()
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.childNodes[0].textContent)).toStrictEqual(['Restore', 'Delete'])
  vi.spyOn(window, 'confirm').mockReturnValue(false); click(document.querySelectorAll('[role="menuitem"]')[1]); expect(p.onAction).not.toHaveBeenCalled()
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))); click(document.querySelector('[role="menuitem"]')); expect(p.onAction).toHaveBeenCalledWith({ operation: 'restore', args: { card: archived.id } })
})
test('T-U-118 T-U-5.1.47-48 detail docks, edits fields, orders comments, submits human comments and reveals linked Interrupts', () => {
  const record = { id: 'ask', state: 'pending', reason: 'acquire', narrative: 'Full account', actor: actors[1], workspaceId: 'ws', source: 'cate-ask', blocking: true, reversibility: 'reversible', tier: 'active', affordances: {}, createdAt: now - 120000, payload: { message: '' } } as Interrupt
  const data = detail({ linked_interrupts: ['ask'], comments: [{ text: 'Later', author: 'agent:one', timestamp: '2026-09-14T10:02:00Z' }, { text: 'Earlier', author: 'human:one', timestamp: '2026-09-14T10:01:00Z' }] }); data.interrupts = [record]
  const p = { detail: data, board, actors, pending: [record], resolvedIds: [] as string[], now, writable: true, canAssign: true, human: true, onAction: vi.fn(), onClose: vi.fn() }
  render(<CardDetailPane {...p} />)
  const pill = host.querySelector('.needs-you-pill')!
  expect(pill).not.toBeNull()
  const alertRow = pill.closest('[data-needs-you-pill]')!.parentElement!
  expect(alertRow.textContent).toContain('· acquire')
  expect(alertRow.parentElement?.getAttribute('style')).toContain('var(--status-needs-input)')
  const answer = [...host.querySelectorAll('button')].find(button => button.textContent === 'Answer')!
  expect(answer.getAttribute('style')).toContain('var(--status-needs-input)')
  expect(pill.textContent).toBe('Needs You'); expect(host.textContent!.match(/needs you/gi)).toHaveLength(1)
  const columnChip = () => [...host.querySelectorAll('[data-pane-row="state"] button')].find(button => button.textContent === 'To-do')!
  expect(columnChip().getAttribute('style')).toContain('color: var(--status-needs-input)')
  // REQ-028 timing is collapsed until requested.
  click(host.querySelector('[aria-label="Show timing"]'))
  const blocked = [...host.querySelectorAll('[aria-label="Timing"] span')].find(span => span.previousSibling?.textContent?.trim() === 'Blocked')!
  expect(blocked.getAttribute('style')).toContain('var(--status-needs-input)')
  expect(host.querySelector('[aria-label="In this column"]')).toBeNull()
  expect(host.querySelector('[aria-label="Timing"]')?.textContent).toContain('In-flight')
  expect(host.querySelector('aside')).not.toBeNull(); // REQ-006 uses append-stream indices, never a timestamp resort.
  expect(host.textContent!.indexOf('Later')).toBeLessThan(host.textContent!.indexOf('Earlier')); expect(host.querySelector('[data-pane-sections]')!.textContent).toContain('Full account')
  // REQ-028/056 removes storage identity from the pane.
  expect(host.textContent).not.toContain(data.card.filename); expect(host.textContent).not.toContain(data.card.id)
  click([...host.querySelectorAll('button')].find(button => button.textContent === 'Answer')!); expect(reveal).toHaveBeenCalledWith('ask', record)
  click(host.querySelector('button[aria-label="Edit title"]'))
  const title = host.querySelector<HTMLInputElement>('[aria-label="Title"]')!
  expect(document.activeElement).toBe(title)
  change(title, 'Revised title')
  act(() => title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'edit', args: { card: data.card.id, title: 'Revised title' } })
  const input = host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')!; change(input, 'Human finding'); act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'comment', args: { card: data.card.id, text: 'Human finding' } })
  const resolved = { ...record, state: 'answered' as const }; render(<CardDetailPane {...p} detail={{ ...data, interrupts: [resolved] }} pending={[]} resolvedIds={['ask']} />)
  expect(host.textContent).not.toContain('Needs You'); expect(columnChip().getAttribute('style') ?? '').not.toContain('var(--status-needs-input)'); click([...host.querySelectorAll('button')].find(button => button.textContent === 'acquire · answered')!); expect(reveal).toHaveBeenLastCalledWith('ask', resolved)
})
test('T-U-5.1.48 description, tags, priority and assignee edits dispatch fields; participant assignee is disabled', () => {
  const data = detail()
  const p = { detail: data, board, actors, pending: [], resolvedIds: [], now, writable: true, canAssign: true, human: true, onAction: vi.fn(), onClose: vi.fn() }
  render(<CardDetailPane {...p} />)
  // REQ-029/055: description is click-to-edit; priority and tags are removed.
  expect(host.querySelector('[aria-label="Priority"]')).toBeNull(); expect(host.querySelector('[aria-label="Tags"]')).toBeNull()
  click(host.querySelector('[data-body-preview]'))
  const description = host.querySelector<HTMLTextAreaElement>('[aria-label="Description"]')!
  change(description, 'New description')
  act(() => description.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })))
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'edit', args: { card: data.card.id, description: 'New description' } })
  click([...host.querySelectorAll('details button')].find(button => button.textContent === actors.find(actor => actor.id === 'agent:one')?.displayName)!)
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'assign', args: { card: data.card.id, actor: 'agent:one' } })
  render(<CardDetailPane {...p} canAssign={false} human={false} />); expect(host.querySelector('[aria-label="Assignee"]')).toBeNull(); expect(host.querySelector('form')).toBeNull()
})
test('T-U-5.1.43 portal menu actions keep the canvas focus by stopping synthetic pointer propagation', () => {
  const canvasClick = vi.fn()
  const p = props()
  render(<div onClick={canvasClick}><BoardView {...p} /></div>)
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  click([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Archive')!)
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'archive', args: { card: 'card-hidden-id' } })
  expect(canvasClick).not.toHaveBeenCalled()
})
test('T-U-5.1.46 swimlane drop maps visible neighbours to global ordering and suppresses forbidden lane indicators', () => {
  const cards = [card({ id: 'b1', assignee: 'human:one' }), card({ id: 'a1', assignee: 'agent:one' }), card({ id: 'b2', assignee: 'human:one' }), card({ id: 'a2', assignee: 'agent:one' })]
  const p = props({ snapshot: snapshot(cards) }); render(<SwimlaneView {...p} />)
  const wells = host.querySelectorAll('section[aria-label="To-do"] > div')
  drag(wells[1], 'drop', 'a1', 500)
  expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { card: 'a1', position: 4 } })
  render(<SwimlaneView {...p} canAssign={false} human={false} />)
  drag(host.querySelectorAll('section[aria-label="To-do"] > div')[0], 'dragover', 'a1')
  expect(host.querySelector('[data-insert-line]')).toBeNull()
})

const paneProps = () => ({ detail: detail(), board, actors, pending: [], resolvedIds: [], now, writable: true, canAssign: true, human: true, onAction: vi.fn(), onClose: vi.fn() })
test('details show Assign… only when permitted and keep assigned identities after assignment', () => {
  const p = paneProps()
  render(<CardDetailPane {...p} />)
  expect(host.querySelector('[aria-label="Assignee"]')?.textContent).toBe('Assign…')
  click(host.querySelector('[aria-label="Assignee"]'))
  expect(host.querySelector('details')?.hasAttribute('open')).toBe(true)
  click([...host.querySelectorAll('details button')].find(button => button.textContent === 'Alice')!)
  expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'assign', args: { card: p.detail.card.id, actor: 'agent:one' } })
  render(<CardDetailPane {...p} detail={detail({ assignee: 'agent:one' })} />)
  expect(host.querySelector('[aria-label="Assignee"]')?.textContent).toBe('Alice')
  click(host.querySelector('[aria-label="Assignee"]'))
  click([...host.querySelectorAll('details button')].find(button => button.textContent === 'Unassigned')!)
  expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'assign', args: { card: p.detail.card.id, actor: null } })
  render(<CardDetailPane {...p} />)
  expect(host.querySelector('[aria-label="Assignee"]')?.textContent).toBe('Assign…')
  render(<CardDetailPane {...p} canAssign={false} />)
  expect(host.querySelector('[aria-label="Assignee"]')).toBeNull()
  for (const assignee of ['agent:one', 'human:one', 'agent:missing']) {
    render(<CardDetailPane {...p} detail={detail({ assignee })} canAssign={false} />)
    expect(host.querySelector('[aria-label="Assignee"]')?.textContent).toBe(actors.find(actor => actor.id === assignee)?.displayName ?? assignee)
    expect(host.querySelector('[aria-label="Assignee"]')?.getAttribute('aria-disabled')).toBe('true')
  }
})
test('T-U-5B.1.42 T-U-5B.1.43 T-U-5B.1.44 T-U-5B.1.45 T-U-5B.1.46 T-U-5B.1.47 T-U-5B.1.84 pane identity, state and collapsed clock have no storage or removed fields', () => {
  const p = paneProps(); render(<CardDetailPane {...p} />)
  expect([...host.querySelectorAll('[data-pane-row]')].map(row => row.getAttribute('data-pane-row'))).toStrictEqual(['identity', 'state', 'time'])
  expect(host.querySelector('[data-pane-row="state"]')?.textContent).toContain('Archive')
  expect(host.querySelector('[data-pane-row="state"]')?.className).toContain('mt-[8px]')
  expect([...host.querySelectorAll('button')].find(button => button.textContent === 'Archive')?.className).not.toContain('ml-auto')
  expect(host.querySelector('[aria-label="Title"]')?.className).toContain('text-[13px]')
  expect(host.querySelector('[data-pane-row="identity"] .truncate')?.className).toContain('text-[9px] tracking-[0.05em]')
  expect(host.querySelector('[aria-label="Timing"]')).toBeNull()
  expect(host.querySelector('[aria-label="Priority"], [aria-label="Tags"]')).toBeNull()
  expect(host.textContent).not.toContain(p.detail.card.filename); expect(host.textContent).not.toContain(p.detail.card.id)
  expect(host.textContent).toContain('COMMENTS'); expect(host.textContent).not.toContain('Description')
  click(host.querySelector('[aria-label="Show timing"]')); expect(host.querySelector('[aria-label="Timing"]')).not.toBeNull()
  render(<div />); render(<CardDetailPane {...p} />); expect(host.querySelector('[aria-label="Timing"]')).toBeNull()
})
test('T-U-5B.1.48 T-U-5B.1.49 T-U-5B.1.50 click edits body, link follows without editing, command Enter commits', () => {
  const p = paneProps(); p.detail.card.description = 'Read [source](https://example.com)'; const onLink = vi.fn()
  render(<CardDetailPane {...p} onLink={onLink} />)
  click(host.querySelector('a')); expect(onLink).toHaveBeenCalledOnce(); expect(host.querySelector('[aria-label="Description"]')).toBeNull()
  expect(host.querySelector('a')?.title).toBe('example.com'); expect(host.querySelector('a')?.target).toBe('')
  click(host.querySelector('[data-body-preview]')); const input = host.querySelector<HTMLTextAreaElement>('[aria-label="Description"]')!
  expect(document.activeElement).toBe(input); expect(input.selectionStart).toBe(0)
  change(input, 'Changed markdown'); act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'edit', args: { card: p.detail.card.id, description: 'Changed markdown' } }); expect(host.querySelector('[aria-label="Description"]')).toBeNull()
})
test.each(['metaKey', 'ctrlKey'] as const)('T-U-5B.1.50 %s Enter submits one trimmed comment and clears the draft', modifier => {
  const p = paneProps(); const bubbled = vi.fn()
  render(<div onKeyDown={bubbled}><CardDetailPane {...p} /></div>)
  const input = host.querySelector<HTMLTextAreaElement>('[aria-label="Comment"]')!
  change(input, '  A new comment\nsecond line  ')
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(p.onAction).not.toHaveBeenCalled(); expect(input.value).toBe('  A new comment\nsecond line  ')
  bubbled.mockClear()
  const submit = () => act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [modifier]: true, bubbles: true, cancelable: true })))
  submit()
  expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'comment', args: { card: p.detail.card.id, text: 'A new comment\nsecond line' } })
  expect(input.value).toBe(''); expect(bubbled).not.toHaveBeenCalled()
  change(input, '   '); submit(); expect(p.onAction).toHaveBeenCalledTimes(1)
})
test('T-U-5B.1.51 T-U-5B.1.52 T-U-5B.1.53 measured rendered overflow fades, expands once and resets on reopen', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(250)
  const p = paneProps(); render(<CardDetailPane {...p} />)
  expect(host.querySelector('[data-body-fade]')).not.toBeNull()
  click([...host.querySelectorAll('button')].find(button => button.textContent === 'Show more')!)
  expect(host.querySelector('[data-body-fade]')).toBeNull(); expect(host.textContent).not.toContain('collapse')
  render(<div />); render(<CardDetailPane {...p} />); expect(host.querySelector('[data-body-fade]')).not.toBeNull()
})
test('T-U-5B.1.55 T-U-5B.1.56 T-U-5B.1.57 T-U-5B.1.58 first unread gets the divider and scroll target; second open lands newest', () => {
  const scroll = vi.fn(); HTMLElement.prototype.scrollIntoView = scroll
  const p = paneProps(); p.detail.card.comments = [0, 1, 2].map(index => ({ author: 'human:one', timestamp: board.created_at, text: `comment ${index}` }))
  render(<CardDetailPane {...p} firstUnreadIndex={1} />)
  expect(scroll.mock.instances[0]).toBe(host.querySelector('[data-comment-index="1"]'))
  expect(host.querySelector('[data-unread-divider]')?.nextElementSibling).toBe(host.querySelector('[data-comment-index="1"]'))
  render(<div />); scroll.mockClear(); render(<CardDetailPane {...p} firstUnreadIndex={null} />)
  expect(host.querySelector('[data-unread-divider]')).toBeNull(); expect(scroll.mock.instances[0]).toBe(host.querySelector('[data-comment-index="2"]'))
})
test('T-U-5B.1.59 T-U-5B.1.60 left edge resize changes width and clamps at 340', () => {
  render(<CardDetailPane {...paneProps()} />)
  const handle = host.querySelector('.cursor-col-resize')!
  act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 400 })); document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 })); document.dispatchEvent(new MouseEvent('mouseup')) })
  expect(host.querySelector('aside')?.style.width).toBe('440px')
  act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 300 })); document.dispatchEvent(new MouseEvent('mousemove', { clientX: 800 })); document.dispatchEvent(new MouseEvent('mouseup')) })
  expect(host.querySelector('aside')?.style.width).toBe('340px')
})
test('T-U-5B.1.71 T-U-5B.1.72 three consecutive composer commits keep input focused until Escape', () => {
  const p = props(); render(<BoardView {...p} />); click(host.querySelector('[aria-label="Add a card after Read X in To-do"]'))
  const input = host.querySelector('input')!
  for (const title of ['First', 'Second', 'Third']) { change(input, title); act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))); expect(host.querySelector('input')).toBe(input); expect(input.value).toBe('') }
  expect(p.onAction).toHaveBeenCalledTimes(3)
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); expect(host.querySelector('input')).toBeNull(); expect(p.onAction).toHaveBeenCalledTimes(3)
})
test('T-U-5B.1.74 T-U-5B.1.75 T-U-5B.1.76 hint gutter has one count-free unread thread marker and no waits-for mark', () => {
  render(<CardFace card={card({ comment_count: 8, waits_for: ['a', 'b'] })} now={now} longRunningAfter={60} writable onOpen={vi.fn()} handoffDirection="incoming" unread />)
  expect(host.querySelector('[data-hint-gutter]')?.children).toHaveLength(1)
  expect(host.querySelector('[aria-label="Unread comments"]')).not.toBeNull(); expect(host.textContent).not.toMatch(/8|2/)
  expect(host.querySelector('[data-hint-gutter]')?.className).toContain('justify-end')
})
test('T-U-5B.1.77 T-U-5B.1.78 menu is fixed outside transformed canvas with aligned accelerator and submenu hints', () => {
  render(<div style={{ transform: 'scale(.25)' }}><BoardView {...props()} /></div>)
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  const menu = document.querySelector('[role="menu"]')!
  expect(menu.parentElement).toBe(document.body); expect(menu.className).toContain('fixed'); expect(menu.className).toContain('text-left')
  expect([...menu.querySelectorAll('kbd')].map(key => key.textContent)).toStrictEqual(['↵'])
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => [item.querySelector('kbd')?.textContent ?? null, item.querySelector('[aria-label="Submenu"] path')?.getAttribute('d') ?? null])).toStrictEqual([['↵', null], [null, 'M6 4l4 4-4 4'], [null, 'M6 4l4 4-4 4'], [null, null]])
  render(<div />)
  render(<BoardView {...props({ archived: true, snapshot: snapshot([card({ archived_at: new Date(now).toISOString() })]) })} />)
  act(() => host.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  const archivedMenu = document.querySelector('[role="menu"]')!
  expect([...archivedMenu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toStrictEqual(['Restore', 'Delete'])
  expect(archivedMenu.querySelectorAll('kbd')).toHaveLength(0)
  expect(archivedMenu.querySelectorAll('[aria-label="Submenu"]')).toHaveLength(0)
})

test('T-U-5B.1.90 Escape reverts one field without writing, then closes the pane from the resulting focus', async () => {
  const originalAPI = window.electronAPI
  const originalWorkspaces = useBoardStore.getState().workspaces
  const boardOp = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp } as never
  useBoardStore.setState({ workspaces: { ws: payload() } })
  const escape = async () => { await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }) }
  try {
    await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
    for (const label of ['Title', 'Comment']) {
      await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      const pane = host.querySelector('aside')!
      const field = pane.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
      act(() => field.focus()); change(field, 'Uncommitted draft')
      await escape()
      expect(field.value).toBe(label === 'Title' ? 'Read X' : '')
      expect(document.activeElement).not.toBe(field)
      expect(host.querySelector('section[aria-label="Board"]')!.contains(document.activeElement)).toBe(true)
      expect(host.querySelector('aside')).toBe(pane)
      expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe(card().id)
      expect(boardOp).not.toHaveBeenCalled()
      await escape()
      expect(host.querySelector('aside')).toBeNull()
      expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe(card().id)
      expect(boardOp).not.toHaveBeenCalled()
    }
  } finally {
    render(<div />)
    window.electronAPI = originalAPI
    useBoardStore.setState({ workspaces: originalWorkspaces })
  }
})

test('T-U-5B.1.91 Escape from body and column drafts retains panel focus for the next rung without writing', async () => {
  const originalAPI = window.electronAPI
  const originalWorkspaces = useBoardStore.getState().workspaces
  const boardOp = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp } as never
  useBoardStore.setState({ workspaces: { ws: payload() } })
  const escape = async () => { await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }) }
  try {
    await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
    for (const surface of ['body', 'column']) {
      await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      const pane = host.querySelector('aside')!
      const selector = surface === 'body' ? '[aria-label="Description"]' : '[aria-label="New card in To-do"]'
      const startEditing = () => click(host.querySelector(surface === 'body' ? '[data-body-preview]' : '[aria-label="Add a card after Read X in To-do"]'))
      startEditing()
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
      expect(document.activeElement).toBe(field)
      change(field, 'Uncommitted draft')
      await escape()
      expect(host.querySelector(selector)).toBeNull()
      expect(host.querySelector('section[aria-label="Board"]')!.contains(document.activeElement)).toBe(true)
      expect(host.querySelector('aside')).toBe(pane)
      expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe(card().id)
      expect(boardOp).not.toHaveBeenCalled()
      await escape()
      expect(host.querySelector('aside')).toBeNull()
      expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')).toBe(card().id)
      expect(boardOp).not.toHaveBeenCalled()
      // Reopen the surface to verify the discarded draft did not survive.
      await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      startEditing()
      expect(host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!.value).toBe(surface === 'body' ? detail().card.description : '')
      await escape()
      await escape()
      expect(boardOp).not.toHaveBeenCalled()
    }
  } finally {
    render(<div />)
    window.electronAPI = originalAPI
    useBoardStore.setState({ workspaces: originalWorkspaces })
  }
})

test.each(['incoming', 'outgoing'] as const)('T-U-5B.3.42 T-U-5B.3.43 T-U-5B.3.44 %s marks clear without hiding card conversations in both board layouts and pane', direction => {
  const data = snapshot([card({ comment_count: 1 })])
  data.handoff = { [direction]: { id: 'batch', cursor: 'cursor', actor: 'pi', count: 1, items: [{ id: 'card-hidden-id', title: 'Read X', verb: 'commented' }] } }
  for (const View of [BoardView, SwimlaneView]) {
    render(<View {...props({ snapshot: data })} />)
    expect(host.querySelector('article')!.hasAttribute('data-handoff-accent')).toBe(true)
    expect(host.querySelector('article')!.getAttribute('data-handoff-direction')).toBe(direction)
    expect(host.querySelector<HTMLElement>('article')!.style.boxShadow).toBe(direction === 'outgoing' ? 'inset 1px 0 0 var(--surface-2), inset 3px 0 0 var(--text-muted)' : 'inset 2px 0 0 var(--panel-kanban)')
    expect(host.querySelector('article')!.textContent).not.toMatch(/commented|moved|new/)
    render(<View {...props({ snapshot: { ...data, handoff: {} } })} />)
    expect(host.querySelector('article')!.hasAttribute('data-handoff-accent')).toBe(false)
    expect(host.querySelector('[data-thread-marker]')!.getAttribute('class')).toContain('text-[var(--panel-kanban)]')
  }
  const pane = { detail: detail({ comments: [{ author: 'human:one', timestamp: '2026-09-17T12:00:00Z', text: 'Changed comment' }] }), board, actors, pending: [], resolvedIds: [], now, writable: true, canAssign: true, human: true, onAction: vi.fn(), onClose: vi.fn() }
  render(<CardDetailPane {...pane} changed />); expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(true)
  for (const section of ['body', 'comments']) {
    render(<CardDetailPane {...pane} changed changedSections={['identity', 'state', section]} />)
    expect(host.querySelector(`[data-changed-section="${section}"]`)).toBeTruthy()
    expect(host.querySelectorAll('[data-changed-section]')).toHaveLength(1)
    expect(host.querySelector('[data-changed-section="identity"], [data-changed-section="state"]')).toBeNull()
  }
  render(<CardDetailPane {...pane} changed={false} />); expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(false)
})
test('board Review opens touched cards, marks the complete batch seen, and release retries inline owner selection', async () => {
  const data = payload([card({ comment_count: 1 }), card({ id: 'second', title: 'Second' })])
  data.boards[0].handoff = {
    incoming: { id: 'in', cursor: 'in-cursor', actor: 'agent:one', count: 2, items: [{ id: 'card-hidden-id', title: 'Read X', verb: 'commented' }, { id: 'second', title: 'Second', verb: 'added' }] },
    outgoing: { id: 'out', cursor: 'out-cursor', actor: 'agent:one', count: 1, items: [{ id: 'second', title: 'Second', verb: 'edited' }] },
  }
  const boardOp = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(data), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn(async ({ card: id }) => detail({ id, title: id === 'second' ? 'Second' : 'Read X' })), boardOp, teamSpawnOptions: vi.fn().mockResolvedValue({ roles: [{ name: 'researcher' }], models: [{ provider: 'test', id: 'model', label: 'Test model' }] }) } as never
  useBoardStore.setState({ workspaces: { ws: data } })
  await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
  const button = (label: string, scope: Element = host) => [...scope.querySelectorAll('button')].find(item => item.textContent === label)!
  await act(async () => button('Review', host.querySelector('[data-pending-strip="incoming"]')!).click())
  expect(host.querySelector<HTMLInputElement>('[aria-label="Title"]')!.value).toBe('Read X'); expect(boardOp).not.toHaveBeenCalled()
  await act(async () => button('Review', host.querySelector('[data-pending-strip="incoming"]')!).click())
  expect(host.querySelector<HTMLInputElement>('[aria-label="Title"]')!.value).toBe('Second'); expect(boardOp).toHaveBeenLastCalledWith({ workspaceId: 'ws', operation: 'seen', args: { board: board.id, id: 'in-cursor' } })
  boardOp.mockResolvedValueOnce({ ok: false, code: 'owner-required', message: 'Choose a role and model for the new owner' })
  click(button('Release')); change(host.querySelector('[aria-label="Release note"]')!, 'Check this')
  await act(async () => button('Send').click())
  expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(host.querySelector('[aria-label="Choose release owner"]')).not.toBeNull()
  for (const [label, value] of [['Owner role', 'researcher'], ['Owner model', 'test/model']]) act(() => { const select = host.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!; select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(async () => host.querySelector('[aria-label="Choose release owner"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(boardOp).toHaveBeenLastCalledWith({ workspaceId: 'ws', operation: 'release', args: { board: board.id, note: 'Check this', role: 'researcher', model: 'test/model' } })
  expect(host.querySelector('[aria-label="Choose release owner"]')).toBeNull()
})
test('unread scrolling stays beneath the fixed head and composer', () => {
  const p = paneProps(); p.detail.card.comments = [{ author: 'human:one', timestamp: board.created_at, text: 'Unread finding' }]
  const scroll = vi.fn(); HTMLElement.prototype.scrollIntoView = scroll
  render(<CardDetailPane {...p} firstUnreadIndex={0} />)
  const head = host.querySelector('[data-pane-head]')!, sections = host.querySelector('[data-pane-sections]')!
  expect(head.contains(host.querySelector('[aria-label="Title"]'))).toBe(true)
  expect(sections.contains(scroll.mock.instances[0])).toBe(true)
  const composer = host.querySelector('textarea[aria-label="Comment"]')
  expect(composer).not.toBeNull()
  expect(sections.contains(composer)).toBe(false)
  expect(host.querySelector('.cursor-col-resize svg')?.getAttribute('width')).toBe('4')
  expect([...host.querySelectorAll('button')].find(button => button.textContent === 'Post')).toBeTruthy()
})
test('comments carry panel scale, counts and accent', () => {
  const p = paneProps(); p.detail.card.comments = [{ author: 'human:one', timestamp: board.created_at, text: 'Finding' }]
  render(<CardDetailPane {...p} firstUnreadIndex={0} />)
  expect(host.querySelector('[aria-label="Comments"] h3')?.textContent).toBe('COMMENTS (1)')
  const comment = host.querySelector<HTMLElement>('[data-comment-index="0"]')!
  expect(comment.className).not.toContain('border-l')
  expect(comment.lastElementChild?.className).toContain('text-[11.5px]')
  expect(host.querySelector<HTMLElement>('[data-unread-divider]')?.style.color).toBe('var(--panel-kanban)')
})
test('marks only changed sections with a padded border, preserving alignment and face accents', () => {
  const p = paneProps(); p.detail.card.comments = [{ author: 'human:one', timestamp: board.created_at, text: 'Finding' }]
  render(<CardDetailPane {...p} changed changedSections={['comments']} />)
  const aside = host.querySelector<HTMLElement>('aside')!
  const mark = host.querySelector<HTMLElement>('[data-changed-section="comments"]')!
  expect(aside.style.boxShadow).toBe('')
  expect(mark.style.boxShadow).toBe('')
  expect(mark.style.borderLeftWidth).toBe('2px')
  expect(mark.style.paddingLeft).toBe('9px')
  expect(mark.style.background).toBe('var(--surface-2)')
  expect(host.querySelector<HTMLElement>('[aria-label="Body"]')!.style.paddingLeft).toBe(mark.style.paddingLeft)
  expect(host.querySelectorAll('[data-changed-section]')).toHaveLength(1)
  render(<CardDetailPane {...p} />)
  expect(host.querySelector('[data-changed-section]')).toBeNull()
  expect(host.querySelector<HTMLElement>('aside')!.style.boxShadow).toBe('')
})

test('board Created line precedes actions, comments heading stays outside and delete dispatches safely', () => {
  const p = paneProps(); p.detail.card.comments = [{ author: 'system:cate', text: 'System comment', timestamp: '2026-09-17T12:00:00Z' }]
  render(<CardDetailPane {...p} changedSections={['comments']} />)
  expect(host.querySelector('[data-created-line]')?.textContent).toContain('Created')
  expect(host.querySelector('[data-changed-section="comments"] h3')).toBeNull()
  click(host.querySelector(`[aria-label="Delete comment by ${BRAND.name}"]`))
  expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'uncomment', args: { card: p.detail.card.id, index: 0, timestamp: '2026-09-17T12:00:00Z', author: 'system:cate', text: 'System comment' } })
})
test('resolved asks are chips on the expanded workflow timing line', () => {
  const p = paneProps()
  const record = { id: 'resolved', state: 'answered', reason: 'disambiguate-input', actor: actors[1], payload: {} } as unknown as Interrupt
  p.detail.card.linked_interrupts = ['resolved']; p.detail.interrupts = [record]
  render(<CardDetailPane {...p} />); click(host.querySelector('[aria-label="Show timing"]'))
  const chip = host.querySelector('[aria-label="Timing"] button')!
  expect(chip.textContent).toContain('disambiguate-input')
  expect(chip.className).toContain('rounded-[4px]'); expect(chip.className).toContain('px-[4px]')
  expect(host.querySelector('[aria-label="Timing"]')?.textContent).not.toContain('Created')
  click(chip); expect(reveal).toHaveBeenCalledWith('resolved', record)
})

test.each([false, true])('board empty comments omit the content wrapper even when changed=%s', changed => {
  const p = paneProps(); p.detail.card.comments = []
  render(<CardDetailPane {...p} changed={changed} changedSections={changed ? ['comments'] : []} />)
  const section = host.querySelector('section[aria-label="Comments"]')!
  expect(section.textContent).toBe('COMMENTS (0)')
  expect(section.children).toHaveLength(1)
  expect(host.querySelector('[data-changed-section="comments"], [data-comment-index]')).toBeNull()
  expect(host.querySelector('[aria-label="Comment"]')).not.toBeNull()
  expect(host.querySelector('aside')!.hasAttribute('data-handoff-accent')).toBe(changed)
})


test.each([
  { blocked: false, pendingAsk: false, selected: false },
  { blocked: true, pendingAsk: false, selected: false },
  { blocked: false, pendingAsk: true, selected: false },
  { blocked: false, pendingAsk: false, selected: true },
  { blocked: true, pendingAsk: false, selected: true },
])('outgoing handoff edge keeps a card-coloured strip before the muted bar: %j', ({ blocked, pendingAsk, selected }) => {
  const surface = `var(--surface-${blocked || pendingAsk ? 3 : 2})`
  const background = selected ? `color-mix(in srgb, var(--focus-blue) 15%, ${surface})` : surface
  const base = { card: card({ blocked_on: blocked ? 'human' : undefined }), now, writable: true, longRunningAfter: 60, onOpen: vi.fn(), pendingAsk, selected }
  for (const direction of ['outgoing', 'incoming', 'both', null] as const) {
    render(<CardFace {...base} handoffDirection={direction} />)
    const face = host.querySelector<HTMLElement>('article')!
    expect(face.style.borderLeftWidth).toBe('3px')
    expect(face.style.boxShadow).toBe(direction === 'outgoing'
      ? `inset 1px 0 0 ${background}, inset 3px 0 0 var(--text-muted)`
      : direction ? 'inset 2px 0 0 var(--panel-kanban)' : '')
    if (selected) expect(face.style.background).toBe(background)
  }
})

test('T-U-5B.1.92 REQ-058 empty board space clears the selection and closes the card pane', async () => {
  const originalAPI = window.electronAPI
  const originalWorkspaces = useBoardStore.getState().workspaces
  const boardOp = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp } as never
  useBoardStore.setState({ workspaces: { ws: payload() } })
  try {
    await act(async () => root.render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />))
    await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(host.querySelector('[data-selected="true"]')).not.toBeNull()
    expect(host.querySelector('aside')).not.toBeNull()
    await act(async () => host.querySelector('[data-board-scroll]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(host.querySelector('[data-selected="true"]')).toBeNull()
    expect(host.querySelector('aside')).toBeNull()
    expect(boardOp).not.toHaveBeenCalled()
    await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await act(async () => host.querySelector('article')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(host.querySelector('[data-selected="true"]')).not.toBeNull()
  } finally {
    render(<div />)
    window.electronAPI = originalAPI
    useBoardStore.setState({ workspaces: originalWorkspaces })
  }
})
