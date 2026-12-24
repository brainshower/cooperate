import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import KanbanPanel from './KanbanPanel'
import { ResourceTitleAttention, ResourceTitleOwner } from '../panelHeader/ResourceTitleOwner'
import { PanelHost } from './PanelHost'
import { payload, detail, card } from '../kanban/fixtures.test-support'
import { useBoardStore } from '../kanban/boardStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { requestResourceRevealConfirmed } from '../shared/resourceReveal'
const app = vi.hoisted(() => ({ updatePanelTitle: vi.fn(), createKanban: vi.fn(), workspaces: [] }))
vi.mock('../stores/appStore', () => ({ useAppStore: Object.assign((selector: (state: typeof app) => unknown) => selector(app), { getState: () => app, setState: vi.fn() }) }))
vi.mock('../interrupts/NeedsInputSection', () => ({ revealInterrupt: vi.fn() }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
HTMLElement.prototype.scrollIntoView ??= () => {}
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useBoardStore.setState({ workspaces: { ws: payload() } })
  window.electronAPI = { boardState: vi.fn().mockResolvedValue(payload()), onBoardState: vi.fn(() => () => {}), boardDetail: vi.fn().mockResolvedValue(detail()), boardOp: vi.fn().mockResolvedValue({ ok: true }) } as never
})
afterEach(() => { act(() => root.unmount()); host.remove(); useInterruptStore.setState({ pending: [], resolvedIds: [] }) })
async function render(element: React.ReactNode) {
  const resource = { kind: 'board', id: 'board:one' } as const
  await act(async () => {
    root.render(<><div data-window-title>
      <ResourceTitleOwner workspaceId="ws" panelId="panel" resource={resource} titleStrip="standard" />
      <ResourceTitleAttention workspaceId="ws" panelId="panel" resource={resource} />
    </div>{element}</>)
    await Promise.resolve()
  })
}
it('confirms a card after its rendered face has been selected and scrolled into view', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const face = host.querySelector<HTMLElement>('[data-board-scroll] [data-card-id]')!
  const id = face.dataset.cardId!
  const scroll = vi.spyOn(face, 'scrollIntoView')
  let result!: Promise<boolean>
  await act(async () => { result = requestResourceRevealConfirmed('panel', id); await Promise.resolve() })
  await expect(result).resolves.toBe(true)
  expect(face.dataset.selected).toBe('true')
  expect(scroll).toHaveBeenCalled()
  scroll.mockRestore()
})
it('a card added since the board was last shown is revealed once the panel has loaded, not refused against the old copy', async () => {
  // The store still holds the board as a closed panel last saw it; the card was added since.
  useBoardStore.setState({ workspaces: { ws: payload([card({ id: 'old' })]) } })
  let load!: (state: ReturnType<typeof payload>) => void
  vi.mocked(window.electronAPI.boardState).mockReturnValue(new Promise(resolve => { load = resolve }) as never)
  const result = requestResourceRevealConfirmed('panel', 'added')
  let settled = false
  void result.then(() => { settled = true })
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  await act(async () => { await Promise.resolve() })
  expect(settled).toBe(false)
  await act(async () => { load(payload([card({ id: 'old' }), card({ id: 'added', title: 'Added', order: 'a1' })])); await new Promise(resolve => setTimeout(resolve, 0)) })
  await expect(result).resolves.toBe(true)
  expect(host.querySelector<HTMLElement>('[data-card-id="added"]')?.dataset.selected).toBe('true')
})
it('a card that is not on the loaded board is still refused', async () => {
  const result = requestResourceRevealConfirmed('panel', 'gone')
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await expect(result).resolves.toBe(false)
})
function click(element: Element) { act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true }))) }
it('T-U-5.1.39 opens in detached PanelHost and shows identity, settings, thresholds and layout controls', async () => {
  await render(<PanelHost allowCanvas={false} panelId="panel" workspaceId="ws" panels={{ panel: { id: 'panel', type: 'kanban', title: 'Board', boardId: 'board:one', isDirty: false, creatorActorId: 'human:one', owner: null } }} />)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  expect(host.querySelector('section[aria-label="Board"]')).not.toBeNull()
  expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Alice'); expect(host.textContent).not.toContain('scratch')
  click(host.querySelector('[aria-label="Board settings"]')!)
  expect(host.querySelector('[data-settings-sheet]')).not.toBeNull(); expect(host.textContent).toContain('.cooperate/boards/research'); expect(host.textContent).toContain('Scratch · not in git')
  expect(host.querySelector<HTMLInputElement>('[aria-label="Stalled after"]')?.value).toBe('5'); expect(host.querySelector<HTMLInputElement>('[aria-label="Long-running after"]')?.value).toBe('60')
  click([...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Swimlanes')!)
  expect(host.querySelector('.grid')).not.toBeNull()
})
it('T-U-5.1.45 human is writable even outside participants, workspace reader is read-only', async () => {
  const state = payload(); state.boards[0] = { ...state.boards[0], board: { ...state.boards[0].board, visibility: 'workspace', participants: ['agent:one'] } }
  useBoardStore.setState({ workspaces: { ws: state } }); vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />); expect(host.querySelector('[data-card-insertion]')).not.toBeNull()
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" viewerActorId="agent:reader" />); expect(host.querySelector('[data-card-insertion], [data-card-outline]')).toBeNull(); expect(host.querySelector('article')?.draggable).toBe(false)
})

function changeSearch(value: string) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Search cards"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}
function searchResult(title: string, keyboard = false) {
  click(host.querySelector('button[aria-label="Search cards"]')!)
  const input = changeSearch(title)
  if (keyboard) act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  else click(host.querySelector('[role="option"]')!)
}
it.each([false, true])('search omits empty assignment and preserves real identities (archived: %s)', async archived => {
  const data = payload([null, 'agent:one', 'human:one', 'agent:missing'].map((assignee, index) => card({
    id: `result-${index}`, title: `Result ${index}`, assignee,
    archived_at: archived ? '2026-09-14T10:00:00Z' : null,
  })))
  useBoardStore.setState({ workspaces: { ws: data } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(data)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  click(host.querySelector('button[aria-label="Search cards"]')!)
  changeSearch('Result')
  if (archived) click([...host.querySelectorAll('button')].find(button => button.textContent === 'Show')!)
  expect([...host.querySelectorAll('[role="option"]')].map(option => option.textContent)).toStrictEqual([
    'Result 0To-do', 'Result 1To-do · Alice', 'Result 2To-do · Matt', 'Result 3To-do · agent:missing',
  ])
})
for (const layout of ['Columns', 'Swimlanes']) {
  it(`search reveals after closing details and repeats selection in ${layout}`, async () => {
    await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
    if (layout === 'Swimlanes') click([...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === layout)!)
    const board = host.querySelector<HTMLElement>('section[aria-label="Board"]')!
    const face = host.querySelector<HTMLElement>('[data-board-scroll] [data-card-id]')!
    await act(async () => { click(face); await Promise.resolve() })
    expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function(this: HTMLElement) {
      expect(this).toBe(face)
      expect(host.querySelector('[aria-label="Card details"]')).toBeNull()
      expect(host.querySelector('[role="listbox"]')).toBeNull()
    })
    const focus = vi.spyOn(board, 'focus')
    searchResult('Read X')
    expect(face.dataset.selected).toBe('true')
    expect(document.activeElement).toBe(board)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(scroll).toHaveBeenCalled()
    scroll.mockClear()
    searchResult('Read X', true)
    expect(scroll).toHaveBeenCalled()
    expect(document.activeElement).toBe(board)
    scroll.mockRestore()
    await act(async () => { board.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve() })
    expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
  })
  it(`search reveals archived cards in ${layout}`, async () => {
    const data = payload([card({ id: 'old', title: 'Archived destination', archived_at: '2026-09-14T10:00:00Z' })])
    useBoardStore.setState({ workspaces: { ws: data } }); vi.mocked(window.electronAPI.boardState).mockResolvedValue(data)
    await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
    if (layout === 'Swimlanes') click([...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === layout)!)
    click(host.querySelector('button[aria-label="Search cards"]')!)
    changeSearch('Archived destination')
    click([...host.querySelectorAll('button')].find(button => button.textContent === 'Show')!)
    // A result remains available even if the user hides the archived column again.
    click([...host.querySelectorAll('button')].find(button => button.textContent === 'Archived')!)
    expect(host.querySelector('[data-card-id="old"]')).toBeNull()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function(this: HTMLElement) { expect(this.dataset.cardId).toBe('old') })
    click(host.querySelector('[role="option"]')!)
    expect(host.querySelector('[data-board-scroll] [data-card-id="old"]')?.getAttribute('data-selected')).toBe('true')
    expect(scroll).toHaveBeenCalled()
    expect(document.activeElement).toBe(host.querySelector('section[aria-label="Board"]'))
  })
}

it('T-I-011: pushed owner, participants and recorded writes reach the dot and card within 1 second', async () => {
  vi.useFakeTimers()
  try {
    const state = payload()
    state.boards[0].board = { ...state.boards[0].board, owner: 'human:one', created_by: 'human:one', participants: ['human:one'] }
    useBoardStore.setState({ workspaces: { ws: state } })
    vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
    await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
    expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Matt')
    const push = vi.mocked(window.electronAPI.onBoardState).mock.calls[0][0]
    const started = Date.now()
    await act(async () => push({ ...state, boards: [{ ...state.boards[0], history: [{ actor: 'agent:one', action: 'column-reordered', ts: new Date().toISOString() }] }] }))
    expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Matt')
    await act(async () => push({ ...state, boards: [{ ...state.boards[0], board: { ...state.boards[0].board, owner: 'agent:one', participants: ['human:one', 'agent:one'] } }] }))
    expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Alice')
    click(host.querySelector('[data-owner-dot]')!)
    expect(host.querySelector('[data-owner-section="Contributors"]')?.textContent).toContain('Alice')
    expect(Date.now() - started).toBeLessThanOrEqual(1000)
  } finally { vi.useRealTimers() }
})

it('T-I-021: board title controls keep the shipped order and search still reveals the matching card', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const controls = host.querySelector('[data-title-controls]')!
  expect(host.querySelector('[data-panel-header]')).toBeNull()
  expect([...controls.querySelectorAll('button:not([data-title-overflow-only] button)')].map(button => button.getAttribute('aria-label') ?? button.textContent)).toStrictEqual([
    'Columns', 'Swimlanes', 'Archived', 'Search cards', 'Board settings',
  ])
  click(controls.querySelector('button[aria-label="Search cards"]')!)
  changeSearch('Read')
  const result = host.querySelector('[role="listbox"] [role="option"]')!
  expect(result.textContent).toContain('Read')
  click(result)
  expect(host.querySelector('[data-board-scroll] [data-selected="true"]')?.textContent).toContain('Read')
})
it('T-I-038 / T-I-039: Kanban sheet and card exclude each other; Escape stays inside the panel; empty space closes detail', async () => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const face = host.querySelector('[data-card-id]')!, gear = host.querySelector('[aria-label="Board settings"]')!
  await act(async () => click(face))
  expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
  click(gear)
  expect(host.querySelector('[aria-label="Card details"]')).toBeNull(); expect(host.querySelector('[data-settings-sheet]')).not.toBeNull()
  await act(async () => click(face))
  expect(host.querySelector('[data-settings-sheet]')).toBeNull(); expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
  act(() => host.querySelector('[data-board-scroll]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  expect(host.querySelector('[aria-label="Card details"]')).toBeNull()
  click(gear)
  const escaped = vi.fn(); document.addEventListener('keydown', escaped)
  const panel = host.querySelector<HTMLElement>('[data-panel-key-scope]')!; panel.focus()
  act(() => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(host.querySelector('[data-settings-sheet]')).toBeNull(); expect(document.activeElement).toBe(panel); expect(escaped).not.toHaveBeenCalled()
  document.removeEventListener('keydown', escaped)
})

it('T-I-044 / T-I-045: settings labels, storage relocation and archive use the board operations', async () => {
  window.electronAPI.openFolderDialog = vi.fn().mockResolvedValue('/project/board')
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  click(host.querySelector('[aria-label="Board settings"]')!)
  for (const label of ['Board settings', 'Board name', 'Column name To-do', 'Stalled after', 'Search cards']) expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull()
  expect(host.querySelector('[data-settings-sheet]')?.textContent).toContain('.cooperate/boards/research')
  expect(host.querySelector('[aria-label="Storage"] svg')).not.toBeNull()
  await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === 'Move to project…')!.click())
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'relocate', args: { board: 'board:one', path: '/project/board' } })
  await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === 'Archive board')!.click())
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'archiveBoard', args: { board: 'board:one' } })
  vi.restoreAllMocks()
})
it.each(['close', 'gear', 'card'])('T-I-049: closing staged column order via %s discards without writing', async exit => {
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const gear = host.querySelector('[aria-label="Board settings"]')!; click(gear)
  act(() => host.querySelector('[data-column-row]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })))
  expect(host.textContent).toContain('Save order')
  await act(async () => click(exit === 'close' ? host.querySelector('[aria-label="Close board settings"]')! : exit === 'gear' ? gear : host.querySelector('[data-card-id]')!))
  expect(host.querySelector('[data-settings-sheet]')).toBeNull(); expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
  click(gear)
  expect([...host.querySelectorAll('[data-column-row]')].map(el => el.getAttribute('data-column-row'))).toStrictEqual(['todo', 'flight', 'done'])
  expect(host.textContent).not.toContain('Save order')
})

it('incoming board changes keep Review and Mark seen while a real question retains its badge', async () => {
  app.workspaces = [{ id: 'ws', panels: { panel: { id: 'panel', type: 'kanban', boardId: 'board:one' } } } as never]
  const state = payload()
  state.boards[0].board.owner = 'human:one'
  const arrival = { id: 'board-changes', workspaceId: 'ws', surfaceId: 'panel', actor: { id: 'agent:one', displayName: 'Alice', kind: 'agent' as const, color: '#5AC8B8' }, source: 'ask_user' as const, reason: 'inform' as const, blocking: false, reversibility: 'reversible' as const, tier: 'passive' as const, affordances: {}, payload: { message: 'Changes ready', boardId: 'board:one', handoffCursor: 'cursor-1' }, createdAt: 1, state: 'pending' as const }
  const question = { ...arrival, id: 'board-question', reason: 'disambiguate-input' as const, blocking: true, tier: 'active' as const, affordances: { accept: true }, payload: { questions: [{ text: 'Which source?' }] } }
  useInterruptStore.setState({ pending: [arrival] })
  state.boards[0].handoff = { incoming: { id: 'changes', cursor: 'cursor-1', actor: 'agent:one', count: 1, items: [{ id: 'card-hidden-id', title: 'Read X', verb: 'edited' }] } }
  useBoardStore.setState({ workspaces: { ws: state } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const strip = host.querySelector('[data-pending-strip="incoming"]')!
  expect(strip).not.toBeNull()
  expect(host.querySelector('[aria-label="Needs You"]')).toBeNull()
  act(() => useInterruptStore.setState({ pending: [arrival, question] }))
  expect(host.querySelector('[aria-label="Needs You"]')).not.toBeNull()
  await act(async () => click([...strip.querySelectorAll('button')].find(button => button.textContent === 'Review')!))
  expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'seen', args: { board: 'board:one', id: 'cursor-1' } })
  vi.mocked(window.electronAPI.boardOp).mockClear()
  await act(async () => click([...strip.querySelectorAll('button')].find(button => button.textContent === 'Mark seen')!))
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'seen', args: { board: 'board:one', id: 'cursor-1' } })
  expect(host.querySelector('[aria-label="Needs You"]')).not.toBeNull()
})

it('T-I-042: pending changes remain below the board and release can choose a replacement owner', async () => {
  app.workspaces = [{ id: 'ws', panels: { panel: { id: 'panel', type: 'kanban', boardId: 'board:one' } } } as never]
  const state = payload()
  useInterruptStore.setState({ pending: [{ id: 'board-pending', workspaceId: 'ws', surfaceId: 'panel', actor: { id: 'agent:one', displayName: 'Alice', kind: 'agent', color: '#5AC8B8' }, source: 'notify', reason: 'inform', blocking: false, reversibility: 'reversible', tier: 'passive', affordances: {}, payload: { message: 'Review pending work', boardId: 'board:one', handoffCursor: 'cursor-1' }, createdAt: 1, state: 'pending' }] })
  state.boards[0].handoff = { outgoing: { id: 'changes', cursor: 'cursor-1', actor: 'agent:one', count: 1, items: [{ id: 'card-hidden-id', title: 'Read X', verb: 'edited' }] } }
  useBoardStore.setState({ workspaces: { ws: state } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
  vi.mocked(window.electronAPI.boardOp).mockResolvedValueOnce({ ok: false, code: 'owner-required', message: 'Previous owner stopped' } as never)
  window.electronAPI.teamSpawnOptions = vi.fn().mockResolvedValue({ roles: [{ name: 'Researcher', host: 'pi', model: 'test/model' }], models: [], defaultModel: 'test/model' })
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  const panel = host.querySelector('section[aria-label="Board"]')!
  const header = panel.querySelector('[data-title-controls]')!
  expect(header.querySelectorAll('[aria-label="Needs You"]')).toHaveLength(0)
  const strip = panel.querySelector('[data-pending-strip="outgoing"]')!
  expect(strip).not.toBeNull()
  expect(strip.parentElement).toBe(panel)
  expect(panel.lastElementChild).toBe(strip)
  expect(header.contains(strip)).toBe(false)
  expect(strip.textContent).toContain('1 changes since Alice last looked')
  click(strip.querySelector('[aria-label="Expand outgoing changes"]')!)
  expect(strip.querySelector('[data-pending-change="card-hidden-id"]')?.textContent).toContain('Read X')
  await act(async () => click([...strip.querySelectorAll('button')].find(button => button.textContent === 'Review')!))
  expect([...host.querySelectorAll<HTMLInputElement>('[aria-label="Card details"] input')].map(input => input.value)).toContain('Read X')
  click([...strip.querySelectorAll('button')].find(button => button.textContent === 'Release')!)
  expect(strip.querySelector('[aria-label="Release note"]')).not.toBeNull()
  await act(async () => click([...strip.querySelectorAll('button')].find(button => button.textContent === 'Send')!))
  expect(window.electronAPI.boardOp).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'release', args: { board: 'board:one', note: undefined } })
  const row = panel.querySelector('form[aria-label="Choose release owner"]')!
  expect(row).not.toBeNull()
  expect(row.nextElementSibling).toBe(strip)
  expect(row.parentElement).toBe(panel)
  expect(header.contains(row)).toBe(false)
  expect(row.textContent).toContain("This board's previous owner is no longer running")
  expect(window.electronAPI.teamSpawnOptions).toHaveBeenCalledWith({ workspaceId: 'ws' })
  expect(row.querySelector<HTMLSelectElement>('[aria-label="Owner role"]')?.value).toBe('Researcher')
  expect(row.querySelector<HTMLSelectElement>('[aria-label="Owner model"]')?.value).toBe('test/model')
  await act(async () => click(row.querySelector('button[type="submit"]')!))
  expect(window.electronAPI.boardOp).toHaveBeenLastCalledWith({ workspaceId: 'ws', operation: 'release', args: { board: 'board:one', note: undefined, role: 'Researcher', model: 'test/model' } })
  expect(panel.querySelector('[aria-label="Choose release owner"]')).toBeNull()
  expect(panel.querySelector('[data-pending-strip="outgoing"]')).toBe(strip)
})


it('inspection, search and comment read markers preserve board ownership without takeover or content writes', async () => {
  const state = payload()
  state.boards[0].board = { ...state.boards[0].board, owner: 'agent:one', participants: ['agent:one'] }
  useBoardStore.setState({ workspaces: { ws: state } })
  vi.mocked(window.electronAPI.boardState).mockResolvedValue(state)
  vi.mocked(window.electronAPI.boardDetail).mockResolvedValue(detail({ comments: [{ text: 'Source checked', author: 'agent:one', timestamp: '2026-09-14T10:00:00Z' }] }))
  window.electronAPI.panelTakeOver = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI.boardReadMarks = vi.fn().mockResolvedValue({})
  window.electronAPI.boardMarkRead = vi.fn().mockResolvedValue(undefined)
  await render(<KanbanPanel workspaceId="ws" panelId="panel" boardId="board:one" />)
  await act(async () => click(host.querySelector('[data-card-id]')!))
  expect(host.querySelector('[aria-label="Card details"]')).not.toBeNull()
  expect(window.electronAPI.boardMarkRead).toHaveBeenCalledWith({ workspaceId: 'ws', boardId: 'board:one', card: 'card-hidden-id', index: 0 })
  searchResult('Read X', true)
  expect(host.querySelector('[data-card-id]')?.getAttribute('data-selected')).toBe('true')
  click(host.querySelector('[aria-label="Board settings"]')!)
  expect(host.querySelector('[data-settings-sheet]')).not.toBeNull()
  expect(window.electronAPI.panelTakeOver).not.toHaveBeenCalled()
  expect(window.electronAPI.boardOp).not.toHaveBeenCalled()
  expect(useBoardStore.getState().workspaces.ws.boards[0].board).toMatchObject({ owner: 'agent:one', participants: ['agent:one'] })
  expect(host.querySelector('[data-owner-dot]')?.getAttribute('aria-label')).toBe('Owner: Alice')
})
