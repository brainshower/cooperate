import { BRAND } from '../../shared/brand'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Interrupt } from '../../shared/types'
import BoardView, { type BoardViewProps } from './BoardView'
import SwimlaneView from './SwimlaneView'
import CardComments from './CardComments'
import CardFace from './CardFace'
import CardDetailPane from './CardDetailPane'
import { actorColor, actorColorPresentation, NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { mergeThemeApp } from '../../shared/themeResolution'
import { getActiveTheme } from '../lib/themeManager'
import KanbanPanel from '../panels/KanbanPanel'
import { ResourceTitleOwner } from '../panelHeader/ResourceTitleOwner'
import { useBoardStore } from './boardStore'
import { actors, board, card, detail, now, payload, snapshot } from './fixtures.test-support'
const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), workspaces: [], setState: vi.fn() }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app, setState: app.setState }) }))
vi.mock('../interrupts/NeedsInputSection', () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useBoardStore.setState({ workspaces: { ws: payload() } })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()),
    boardOp: vi.fn().mockResolvedValue({ ok: true }), openFolderDialog: vi.fn().mockResolvedValue('/project/docs/plan') } as never
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
async function render(element: React.ReactNode) { await act(async () => { root.render(element); await Promise.resolve() }) }
async function click(element: Element | undefined | null) { expect(element).toBeTruthy(); await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve() }) }
function props(overrides: Partial<BoardViewProps> = {}): BoardViewProps { return { snapshot: snapshot(), actors, now, writable: true, canAssign: true, human: true, archived: false, pending: [], onOpen: vi.fn(), onAction: vi.fn(), ...overrides } }
function drop(target: Element, id: string) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperties(event, { dataTransfer: { value: { getData: () => id } }, clientY: { value: 500 } })
  act(() => target.dispatchEvent(event))
}
function menu(face: Element) { act(() => face.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))) }
it('T-U-5.1.40 WIP warning is orange and a drop into the over-limit column still dispatches', async () => {
  const p = props({ snapshot: snapshot([card({ id: 'one', status: 'flight' }), card({ id: 'two', status: 'flight' }), card({ id: 'source' })]) })
  await render(<BoardView {...p} />)
  const flight = host.querySelector('section[aria-label="In-flight"]')!
  const count = [...flight.querySelectorAll('span')].find(span => span.textContent === '2 / 1')!
  expect(count.className).toContain('activity-orange')
  drop(flight.querySelector(':scope > div:last-child')!, 'source')
  expect(p.onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'move', args: { card: 'source', column: 'flight', position: 3 } })
})
it('T-U-5.1.46 lanes retain participant order, count only active cards, end with Unassigned and preserve empty height', async () => {
  const p = props({ snapshot: snapshot([card({ id: 'a', assignee: 'agent:one' }), card({ id: 'done', assignee: 'agent:one', status: 'done' }), card({ id: 'u' })]) })
  p.snapshot.board = { ...board, participants: ['agent:one', 'human:one'] }
  await render(<SwimlaneView {...p} />)
  const labels = [...host.querySelectorAll<HTMLElement>('.sticky')].slice(1)
  expect(labels.map(label => label.textContent)).toStrictEqual(['Alice1', 'Matt0', 'Unassigned1'])
  for (const label of labels) expect(label.className).toContain('min-h-[90px]')
  expect(labels[1].querySelector('span[aria-hidden="true"]')).not.toBeNull()
})
it('T-U-5.1.49 accepted Delete dispatches only for a human; drag-out dispatches Restore', async () => {
  const archived = card({ archived_at: new Date(now).toISOString() }); const p = props({ snapshot: snapshot([archived]), archived: true })
  await render(<BoardView {...p} />)
  menu(host.querySelector('article')!); vi.spyOn(window, 'confirm').mockReturnValue(true)
  await click([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Delete'))
  expect(window.confirm).toHaveBeenCalledWith('Delete this card permanently?')
  expect(p.onAction).toHaveBeenCalledWith({ operation: 'delete', args: { card: archived.id } })
  await render(<BoardView {...p} human={false} />); menu(host.querySelector('article')!)
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toStrictEqual(['Restore'])
  drop(host.querySelector('section[aria-label="To-do"] > div:last-child')!, archived.id)
  expect(p.onAction).toHaveBeenLastCalledWith({ operation: 'restore', args: { card: archived.id } })
})
it('T-U-5.1.49 Archived toggle resets when its panel remounts and does not write a board setting', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  const toggle = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Archived')!
  expect(toggle().getAttribute('aria-pressed')).toBe('false'); await click(toggle()); expect(toggle().getAttribute('aria-pressed')).toBe('true')
  await render(<div />); await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  expect(toggle().getAttribute('aria-pressed')).toBe('false'); expect(window.electronAPI.boardOp).not.toHaveBeenCalled(); expect(app.setState).not.toHaveBeenCalled()
})
it.each([
  ['acquire', 'sourceCard'], ['acquire', 'linked_interrupts'],
  ['disambiguate-input', 'sourceCard'], ['disambiguate-input', 'linked_interrupts'],
] as const)('T-U-5.1.54 pending %s via %s tints the face until resolution without changing blocked_on', async (reason, link) => {
  const original = card({ linked_interrupts: link === 'linked_interrupts' ? ['ask'] : [] })
  const record: Interrupt = { id: 'ask', actor: actors[1], workspaceId: 'ws', source: 'ask_user', reason,
    ...(link === 'sourceCard' ? { sourceCard: original.id } : {}),
    blocking: true, reversibility: 'reversible', tier: 'timeSensitive', state: 'pending', createdAt: now, affordances: { accept: true },
    payload: reason === 'acquire' ? { site: 'archive.example', panelId: 'browser' } : { message: 'Which source should I use?' } }
  const p = props({ snapshot: snapshot([original, card({ id: 'unrelated', title: 'Unrelated' })]), pending: [record] }); await render(<BoardView {...p} />)
  const face = () => host.querySelector('article')!
  const awaitStyle = document.createElement('span').style; awaitStyle.color = 'var(--status-needs-input)'
  expect(face().textContent).toContain('Needs You'); expect(face().className).toContain('bg-surface-3')
  expect(face().style.borderLeftColor).toBe(awaitStyle.color)
  expect(host.querySelectorAll('article')[1].textContent).not.toContain('Needs You')
  expect(original.blocked_on).toBeNull(); expect(original.linked_interrupts).toStrictEqual(link === 'linked_interrupts' ? ['ask'] : [])
  await render(<BoardView {...p} pending={[{ ...record, state: 'answered' }]} />)
  expect(face().textContent).not.toContain('Needs You'); expect(face().className).toContain('bg-surface-2')
  expect(face().style.borderLeftColor).not.toBe(awaitStyle.color)
  await render(<BoardView {...p} pending={[]} />); expect(face().textContent).not.toContain('Needs You')
  expect(original.blocked_on).toBeNull(); expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
})
it('T-U-5.1.58 relocation settings use the project-folder label and confirm the selected folder without Save terminology', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  await click(host.querySelector('[aria-label="Board settings"]'))
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Move to project…')
  expect(button).toBeTruthy(); expect(host.textContent).not.toMatch(/\bSave\b/)
  vi.spyOn(window, 'confirm').mockReturnValue(true); await click(button)
  expect(window.confirm).toHaveBeenCalledWith('Move this board to /project/docs/plan?')
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'relocate', args: { board: board.id, path: '/project/docs/plan' } })
})

it('T-U-5.1.39 creator settings expose creation time and scratch warning; project boards expose their path', async () => {
  const panel = <>
    <div data-window-title>
      <ResourceTitleOwner workspaceId="ws" panelId="panel" resource={{ kind: 'board', id: board.id }} titleStrip="standard" />
    </div>
    <KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />
  </>
  await render(panel)
  await click(host.querySelector('[data-owner-dot]'))
  expect(host.textContent).toContain('Created by Alice')
  expect(host.textContent).toContain(`Created ${new Date(board.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`)
  await click(host.querySelector('[data-owner-dot]'))
  await click(host.querySelector('[aria-label="Board settings"]'))
  expect(host.textContent).toContain('Scratch · not in git')
  const project = payload(); project.boards[0].board = { ...board, class: 'project-tree', path: 'docs/plan' }
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(project)
  await render(<div />)
  act(() => useBoardStore.setState({ workspaces: { ws: project } }))
  await render(panel)
  expect(host.querySelector('[data-owner-dot]')).not.toBeNull(); expect(host.textContent).not.toContain('scratch')
  await click(host.querySelector('[aria-label="Board settings"]'))
  expect(host.textContent).toContain('docs/plan')
})
it('T-U-5.1.41/43 card bars use actor presentation or neutral color and the prescribed hover shadow', async () => {
  const normalize = (color: string) => { const node = document.createElement('span'); node.style.color = color; return node.style.color }
  for (const actor of [undefined, actors[1]]) {
    await render(<CardFace card={card({ assignee: actor?.id ?? null })} actor={actor} now={now} longRunningAfter={60} writable onOpen={vi.fn()} />)
    const face = host.querySelector('article')!
    expect(face.style.borderLeftColor).toBe(normalize(actorColorPresentation(actor ? actorColor(actor) : NEUTRAL_ACTOR_COLOR, mergeThemeApp(getActiveTheme())['surface-2']).fill))
    expect(face.className).toContain('hover:shadow-node'); expect(face.className).toContain('hover:border-strong')
  }
})
it('T-U-5.1.47/48 detail contents preserve order and pending blocks show reason, wait duration, narrative and actor', async () => {
  const record: Interrupt = { id: 'ask', actor: actors[1], workspaceId: 'ws', source: 'ask_user', reason: 'acquire',
    blocking: true, reversibility: 'reversible', tier: 'timeSensitive', state: 'pending', createdAt: now - 120000,
    narrative: 'The full acquisition narrative', affordances: { accept: true }, payload: { site: 'archive.example', panelId: 'browser' } }
  const result = detail({ linked_interrupts: ['ask'], comments: [{ author: 'human:one', timestamp: board.created_at, text: 'A recorded comment' }] }); result.interrupts = [record]
  await render(<CardDetailPane detail={result} board={board} actors={actors} pending={[record]} resolvedIds={[]} now={now} writable canAssign human onAction={vi.fn()} onClose={vi.fn()} />)
  const waiting = host.querySelector('.bg-surface-3')!
  expect(waiting.textContent).toContain('Needs You· acquire2m'); expect(waiting.textContent).toContain(record.narrative)
  expect(waiting.textContent).toContain('Alice'); expect(waiting.querySelector('span[aria-hidden="true"]')).toBeTruthy()
  // REQ-028/055: tags and storage identity removed; timing moves behind its chip.
  expect(host.querySelector('[aria-label="Tags"]')).toBeNull()
  expect(host.textContent).not.toContain(result.card.filename)
  expect(host.querySelector('[aria-label="Timing"]')).toBeNull()
  await click(host.querySelector('[aria-label="Show timing"]'))
  const ordered = [host.querySelector('[aria-label="Title"]'), waiting, host.querySelector('[data-body-preview]'), host.querySelector('[aria-label="Comments"]'), host.querySelector('[aria-label="Comment"]')]
  for (let i = 1; i < ordered.length; i++) expect(ordered[i - 1]!.compareDocumentPosition(ordered[i]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(host.querySelector('[aria-label="Timing"]')!.textContent).toContain('Blocks 0 cards')
})

it('T-U-5.2.24 worker exit comments render Cate with the neutral actor colour', () => {
  act(() => root.render(<CardComments actors={[]} comments={[{ author: 'system:cate', timestamp: '2026-09-14T00:00:00Z', text: 'Worker held this card for 2 min and exited (failed). Panels kept: none.' }]} />))
  expect(host.textContent).toContain(BRAND.name)
  expect(host.textContent).not.toContain('system:cate')
  const color = actorColorPresentation(NEUTRAL_ACTOR_COLOR, mergeThemeApp(getActiveTheme())['surface-2'])
  const expected = document.createElement('span'); expected.style.backgroundColor = color.fill
  expect(host.querySelector<HTMLElement>('[aria-hidden=true]')!.style.backgroundColor).toBe(expected.style.backgroundColor)
})

it('T-U-5B.1.33 T-U-5B.1.69 pane open computes unread before marking and panel owns focus', async () => {
  const result = detail({ comments: [{ author: 'human:one', timestamp: board.created_at, text: 'New finding' }] })
  vi.mocked(window.electronAPI.boardDetail).mockResolvedValue(result)
  window.electronAPI.boardReadMarks = vi.fn().mockResolvedValue({})
  window.electronAPI.boardMarkRead = vi.fn().mockResolvedValue(undefined)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  const panel = host.querySelector<HTMLElement>('section[aria-label="Board"]')!
  expect(panel.tabIndex).toBe(-1)
  act(() => panel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  expect(document.activeElement).toBe(panel)
  await click(host.querySelector('article'))
  expect(host.querySelector('[data-unread-divider]')?.textContent).toBe('new')
  expect(window.electronAPI.boardMarkRead).toHaveBeenCalledWith({ workspaceId: 'ws', boardId: board.id, card: result.card.id, index: 0 })
  // Opening the selected card again must not erase the current detail pane.
  await click(host.querySelector('article'))
  expect(host.querySelector('aside')).not.toBeNull()
  await click(host.querySelector('[aria-label="Close card details"]'))
  vi.mocked(window.electronAPI.boardReadMarks).mockResolvedValue({ [result.card.id]: 0 })
  await click(host.querySelector('article'))
  expect(host.querySelector('[data-unread-divider]')).toBeNull()
})
it('T-U-5B.1.79 the glyph vocabulary keeps comments, time, search, add and close in their prescribed positions', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  const search = host.querySelector('[data-title-controls] button[aria-label="Search cards"]')
  await click(search)
  expect(host.querySelector('input[aria-label="Search cards"]')).not.toBeNull()
  // Board Inline Add: the add glyph is the plus in each gap's bar; the column header has none.
  expect(host.querySelector('section[aria-label="To-do"] button[aria-label="Add a card after Read X in To-do"] svg')).not.toBeNull()
  await click(host.querySelector('article'))
  const pane = host.querySelector('aside')!
  expect(pane.querySelector('[aria-label="Close card details"] svg')).not.toBeNull()
  expect(pane.querySelector('[aria-label="Show timing"] svg')).not.toBeNull()
  expect(pane.querySelector('[aria-label="Comments"]')).not.toBeNull()
})

it('T-U-5B.1.67 keys outside a mounted panel preserve its selection and open pane', async () => {
  const data = payload(); data.boards[0] = snapshot([card(), card({ id: 'second', title: 'Second card', order: 'z' })])
  useBoardStore.setState({ workspaces: { ws: data } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(data)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId={board.id} />)
  await click(host.querySelector('article'))
  const selected = () => host.querySelector('[data-selected="true"]')?.getAttribute('data-card-id')
  const pane = host.querySelector('aside')!
  expect(pane).not.toBeNull(); expect(selected()).toBe(card().id)
  const outside = document.createElement('button'); host.appendChild(outside); outside.focus()
  try {
    for (const key of ['ArrowDown', 'Escape', '0']) {
      await act(async () => { outside.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
      expect(document.activeElement).toBe(outside)
      expect(selected()).toBe(card().id); expect(host.querySelector('aside')).toBe(pane)
    }
    // Positive control: the same key inside the panel really changes selection.
    await act(async () => { host.querySelector('section[aria-label="Board"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(selected()).toBe('second')
  } finally { outside.remove() }
})

// REQ-018/028 adds the second consumer to the existing face/pane coverage.
it('T-U-5B.2.72 map faces and panes use the shared attribution and comment primitives', async () => {
  const { default: MapView } = await import('../map/MapView')
  const { mapSnapshot, mapActors } = await import('../map/fixtures.test-support')
  const data = mapSnapshot(); data.actorCount = 2
  data.nodes[0].comments = [{ author: 'human:one', timestamp: data.map.created_at, text: 'Shared stream' }]
  await render(<MapView snapshot={data} actors={mapActors} writable sessionKey="prescribed" onAction={vi.fn()} onMarkRead={vi.fn()} />)
  // bfc9a3df moved creator attribution off the face into the detail pane.
  expect(host.querySelector('[data-node-face] [data-attribution]')).toBeNull()
  await click(host.querySelector('[data-node-face]'))
  expect(host.querySelector('aside [data-attribution] .rounded-full')).toBeTruthy()
  expect(host.querySelector('aside [aria-label="Comments"]')?.textContent).toContain('Matt')
  expect(host.querySelector('aside [aria-label="Comments"]')?.textContent).toContain('Shared stream')
  expect(host.querySelector('aside [aria-label="Comments"] .rounded-full')).toBeTruthy()
})
