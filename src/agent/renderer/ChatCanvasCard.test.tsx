import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { CodingMessage, ToolMessage } from './codingStore'

const nav = vi.hoisted(() => ({ go: vi.fn(() => Promise.resolve()) }))
vi.mock(import('./activityNavigation'), async original => ({ ...(await original<typeof import('./activityNavigation')>()), goToCanvasTarget: nav.go }))
const ops = vi.hoisted(() => ({ board: vi.fn(() => Promise.resolve({ ok: true })), map: vi.fn(() => Promise.resolve({ ok: true })) }))
vi.mock(import('../../renderer/kanban/boardStore'), async original => ({ ...(await original<typeof import('../../renderer/kanban/boardStore')>()), dispatchBoardOperation: ops.board }))
vi.mock(import('../../renderer/map/mapStore'), async original => ({ ...(await original<typeof import('../../renderer/map/mapStore')>()), dispatchMapOperation: ops.map }))

import { CanvasGroup, CanvasIndexContext, CanvasToolCard } from './ChatCanvasCard'
import { buildCanvasIndex, canvasResource } from './canvasActivity'
import { ActivityNavigationProvider } from './activityNavigation'
import { WorkRunLiveContext } from './SearchParts'
import { MessageRow } from './ChatMessageRow'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); nav.go.mockClear(); ops.board.mockClear(); ops.map.mockClear() })
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); useInterruptStore.setState({ pending: [], resolvedIds: [], resolved: [] }) })

const BOARD = { id: 'brd_c58668', name: 'Jev Non-Coding LLM Research to-do', columns: [
  { id: 'to-do', name: 'To-do', order: 0 }, { id: 'in-flight', name: 'In-flight', order: 1 }, { id: 'done', name: 'Done', order: 2, terminal: true }] }
const MAP = { id: 'map_7c21de', name: 'Non-coding LLM uses' }
const card = (id: string, title: string, status = 'to-do', extra: Record<string, unknown> = {}) => ({ id, title, status, description: '', comments: [], ...extra })
const ref = (id: string, title: string, path: string[] = []) => ({ id, title, path })
let n = 0
function tool(name: string, args: Record<string, unknown>, result?: unknown, status: ToolMessage['status'] = 'success', extra: Partial<ToolMessage> = {}): ToolMessage {
  n++
  return { type: 'tool', id: `m${n}`, toolCallId: `c${n}`, name, args, status, ...(result === undefined ? {} : { result: JSON.stringify(result) }), ...extra }
}
function render(node: ReactNode, messages: CodingMessage[], live = false) {
  act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws">
    <CanvasIndexContext.Provider value={buildCanvasIndex(messages)}>
      <WorkRunLiveContext.Provider value={live}>{node}</WorkRunLiveContext.Provider>
    </CanvasIndexContext.Provider>
  </ActivityNavigationProvider>))
}
const show = (msg: ToolMessage, earlier: CodingMessage[] = [], live = false) => render(<CanvasToolCard msg={msg} />, [...earlier, msg], live)
const click = (el: Element | null | undefined, init: MouseEventInit = {}) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const $ = (selector: string) => host.querySelector(selector)
const $$ = (selector: string) => [...host.querySelectorAll(selector)]
const text = (selector: string) => $(selector)?.textContent

const moveMsg = () => tool('board_move', { card: 'crd_9b02f1', column: 'Done' }, { ok: true, board: BOARD,
  card: card('crd_9b02f1', 'Summarize findings in Notes.md', 'done', { description: 'Pull the key points into one page.', assignee: 'agent:pi', comments: [{ text: 'a', author: 'agent:pi', timestamp: '' }, { text: 'b', author: 'agent:pi', timestamp: '' }] }),
  moves: [{ card: 'crd_9b02f1', from: 'in-flight', to: 'done' }] })

describe('board card rows', () => {
  it('Moved card: the row names the card and its new column; opened, the card then a highlighted from → to line', () => {
    show(moveMsg())
    expect(text('.activity-verb')).toBe('Moved card')
    expect(text('[data-activity-subject]')).toBe('“Summarize findings in Notes.md”')
    expect($('[data-activity-meta] [data-canvas-place="column"]')!.textContent).toBe('Done')
    // Folded once the work is done.
    expect($('[data-canvas-detail]')).toBeNull()
    click($('.activity-chevron'))
    expect(text('[data-canvas-card-title]')).toBe('Summarize findings in Notes.md')
    expect($('[data-canvas-card]')!.textContent).toContain('Pull the key points into one page.')
    expect($('[data-canvas-jump]')!.textContent).toBe('Show on board')
    const moved = $('[data-canvas-moved]')!
    expect(moved.textContent).toBe('Moved fromIn-flight→Done')
    const [from, to] = [...moved.querySelectorAll('[data-canvas-place]')]
    expect(from.getAttribute('data-tone')).toBe('flight')
    expect(from.classList.contains('canvas-place-to')).toBe(false)
    expect(to.getAttribute('data-tone')).toBe('done')
    expect(to.classList.contains('canvas-place-to')).toBe(true)
    // No board drawing, no position in column.
    expect(host.textContent).not.toMatch(/top of column|position/i)
    expect($('.mini, [data-canvas-board]')).toBeNull()
  })

  it('clicking the card or the row name jumps to that card on its board', () => {
    show(moveMsg())
    click($('[data-activity-subject]'))
    expect(nav.go).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: 'ws' }), { kind: 'board', id: BOARD.id, cardId: 'crd_9b02f1' })
    click($('.activity-chevron'))
    click($('[data-canvas-card]'))
    expect(nav.go).toHaveBeenCalledTimes(2)
  })

  it('writes start open while Pi works; reads stay folded', () => {
    show(moveMsg(), [], true)
    expect($('[data-canvas-detail="move"]')).not.toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    const read = tool('board_read', { card: 'crd_1' }, { card: card('crd_1', 'Collect pricing', 'in-flight', { comments: [{ text: 'Latest note', author: 'agent:pi', timestamp: '' }] }), board: BOARD })
    show(read, [], true)
    expect($('[data-canvas-detail]')).toBeNull()
    click($('.activity-chevron'))
    expect(text('[data-canvas-card-title]')).toBe('Collect pricing')
    expect(text('[data-canvas-quote]')).toContain('Latest note')
  })

  it('Added card shows the card with its column and assignee', () => {
    show(tool('board_add', { board: BOARD.id, title: 'Compare eval harnesses' }, { ok: true, board: BOARD, card: card('crd_4e1a90', 'Compare eval harnesses', 'to-do', { description: 'Look at three harnesses.' }) }))
    expect($('.activity-row')!.textContent).toBe('Added card“Compare eval harnesses”To-do')
    click($('.activity-chevron'))
    const preview = $('[data-canvas-card]')!
    expect(preview.querySelector('[data-canvas-place]')!.textContent).toBe('To-do')
    expect(preview.textContent).toContain('Unassigned')
  })

  it('Edited card shows the old value struck through above the new one', () => {
    show(tool('board_edit', { card: 'crd_1', title: 'Draft interview questions for Jev' }, { ok: true, board: BOARD, card: card('crd_1', 'Draft interview questions for Jev'), previous: { title: 'Draft interview questions' } }))
    expect(text('[data-activity-meta]')).toBe('title')
    click($('.activity-chevron'))
    const field = $('[data-canvas-diff-field="title"]')!
    expect(field.querySelector('[data-canvas-was]')!.textContent).toBe('Draft interview questions')
    expect(field.querySelector('[data-canvas-now]')!.textContent).toBe('Draft interview questions for Jev')
  })

  it('Commented on shows the comment as a quote', () => {
    show(tool('board_comment', { card: 'crd_1', text: 'Two providers bill per character.' }, { ok: true, board: BOARD,
      card: card('crd_1', 'Collect pricing', 'in-flight', { comments: [{ text: 'Two providers bill per character.', author: 'agent:pi', timestamp: '' }] }) }))
    expect(text('[data-activity-meta]')).toBe('1st comment')
    click($('.activity-chevron'))
    expect(text('[data-canvas-quote]')).toBe('Two providers bill per character.pi')
  })

  it('one-line changes have no expand arrow; right-click offers the raw output', () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    const msg = tool('board_link', { card: 'crd_w', waitsFor: 'crd_p' }, { ok: true, board: BOARD, card: card('crd_w', 'Write cost summary'), other: { id: 'crd_p', title: 'Collect pricing' } })
    show(msg)
    expect($('.activity-row')!.textContent).toBe('Linked“Collect pricing” must finish before “Write cost summary”')
    expect($('button.activity-chevron')).toBeNull()
    act(() => { $('.activity-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 })) })
    click(document.querySelector('[data-copy-raw]'))
    expect(writeText).toHaveBeenCalledWith(msg.result)
  })

  it('a blocked card shows who it waits on as an attention pill', () => {
    show(tool('board_set_blocked', { card: 'crd_1', blockedOn: 'human' }, { ok: true, board: BOARD, card: card('crd_1', 'Run the eval') }))
    expect($('[data-canvas-pill]')!.getAttribute('data-tone')).toBe('warn')
    expect(text('[data-canvas-pill]')).toBe('Waiting on you')
  })

  it('Archived card offers Restore, which restores the card and says so', async () => {
    show(tool('board_archive', { card: 'crd_1' }, { ok: true, board: BOARD, card: card('crd_1', 'Try local models') }))
    click($('[data-canvas-restore]'))
    expect(ops.board).toHaveBeenCalledWith({ workspaceId: 'ws', operation: 'restore', args: { card: 'crd_1' } })
    await act(async () => { await Promise.resolve() })
    expect(text('[data-canvas-restored]')).toBe('Restored')
  })

  it('the to-do board row says Created when it was created', () => {
    show(tool('todo_board', {}, { ok: true, board: { id: BOARD.id, name: BOARD.name, path: '.cooperate/boards/todo' }, scope: 'chat', created: true, message: 'Created…' }))
    expect($('.activity-row')!.textContent).toBe(`Created to-do board${BOARD.name}This chat`)
    expect($('button.activity-chevron')).toBeNull()
    expect(host.textContent).not.toContain('{')
  })

  it('while running, the row uses the running verb', () => {
    show(tool('board_move', { card: 'crd_1', column: 'done' }, undefined, 'running'))
    expect(text('.activity-verb')).toBe('Moving card')
  })
})

describe('joins', () => {
  const join = () => tool('board_join', { board: 'Q4 Content Calendar', narrative: 'I would like to add three research cards.' }, { interruptId: 'int_1' })
  it('waits for you, then says Approved or Declined', () => {
    useInterruptStore.setState({ pending: [{ id: 'int_1', state: 'pending' } as never], resolvedIds: [] })
    show(join())
    expect(text('[data-canvas-pill]')).toBe('Waiting for you')
    expect($('[data-canvas-pill]')!.getAttribute('data-tone')).toBe('warn')
    click($('.activity-chevron'))
    expect(host.textContent).toContain("The agent's reason")
    expect(text('[data-canvas-quote]')).toBe('I would like to add three research cards.')
    expect(host.textContent).toContain('Review request')
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['int_1'], resolved: [{ id: 'int_1', state: 'answered', resolution: 'accept' } as never] }))
    expect(text('[data-canvas-pill]')).toBe('Approved')
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['int_1'], resolved: [{ id: 'int_1', state: 'declined', resolution: 'decline' } as never] }))
    expect(text('[data-canvas-pill]')).toBe('Declined')
  })
})

describe('failures', () => {
  it('a refusal reads as a plain sentence; the host text stays under Raw output', () => {
    show(tool('board_show', { board: 'Q4 Content Calendar' }, undefined, 'error', { error: '{"ok":false,"code":"not-participant","message":"Request access with board_join."}' }))
    expect($('.activity-row')!.hasAttribute('data-activity-failed')).toBe(true)
    expect(text('.activity-verb')).toBe("Couldn't read board")
    expect(text('[data-activity-meta]')).toBe('Private')
    click($('.activity-chevron'))
    expect(text('[data-canvas-failure="not-participant"]')).toBe('This is private. The agent needs your approval to use it.')
    expect($('[data-search-raw]')).toBeNull()
    click($('[data-search-raw-toggle]'))
    expect(text('[data-search-raw]')).toContain('board_join')
  })
  it('a card held by another agent offers to show the card', () => {
    const add = tool('board_add', { board: BOARD.id, title: 'x' }, { ok: true, board: BOARD, card: card('crd_1', 'Run the eval') })
    show(tool('board_move', { card: 'crd_1', column: 'done' }, undefined, 'error', { error: '{"ok":false,"code":"not-card-holder","message":"x"}' }), [add])
    expect(text('[data-activity-subject]')).toBe('“Run the eval”')
    click($('.activity-chevron'))
    click([...host.querySelectorAll('[data-canvas-failure] button')].find(button => button.textContent === 'Show card'))
    expect(nav.go).toHaveBeenLastCalledWith(expect.anything(), { kind: 'board', id: BOARD.id, cardId: 'crd_1' })
  })
})

describe('map card rows', () => {
  const mapMove = (from: unknown, to: unknown) => tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, applied: 1, marker: 'm',
    changes: [{ op: 'move', node: ref('nod_c', 'Competitive scans'), from, to, sameParent: false }] })

  it('a map move stacks From under / Now under, with the destination highlighted', () => {
    show(mapMove(ref('p', 'Planning'), ref('r', 'Research')))
    expect($('.activity-row')!.textContent).toBe('Moved card“Competitive scans”underResearch')
    click($('.activity-chevron'))
    const moved = $('[data-canvas-moved]')!
    expect(moved.classList.contains('canvas-moved-stack')).toBe(true)
    expect(moved.textContent).toBe('From underPlanning→ Now underResearch')
    const chips = [...moved.querySelectorAll('[data-canvas-place="parent"]')]
    expect(chips.map(chip => chip.classList.contains('canvas-place-to'))).toStrictEqual([false, true])
    expect($('[data-canvas-jump]')!.textContent).toBe('Show on map')
    click($('[data-canvas-card]'))
    expect(nav.go).toHaveBeenLastCalledWith(expect.anything(), { kind: 'map', id: MAP.id, nodeId: 'nod_c' })
  })

  it('the top level shows an arrow-to-line icon and "Top of map"', () => {
    show(mapMove(ref('w', 'Writing'), null))
    click($('.activity-chevron'))
    expect(text('[data-canvas-moved]')).toBe('From underWriting→ Now atTop of map')
    const top = $('[data-canvas-moved] [data-canvas-place="top"]')!
    expect(top.classList.contains('canvas-place-to')).toBe(true)
    expect(top.querySelector('svg')).not.toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    show(mapMove(null, ref('r', 'Research')))
    click($('.activity-chevron'))
    expect(text('[data-canvas-moved]')).toBe('FromTop of map→ Now underResearch')
  })

  it('long parent titles keep their full text on hover; a repeated title shows its path', () => {
    const long = 'How non-engineering teams at mid-size companies actually use LLM assistants day to day, and where they get stuck'
    show(mapMove(ref('a', 'Questions before the offsite'), ref('b', long)))
    const meta = $('[data-activity-meta] [data-canvas-place="parent"]')!
    expect(meta.getAttribute('title')).toBe(long)
    expect(meta.closest('.canvas-meta-place')).not.toBeNull()
    click($('.activity-chevron'))
    expect($('[data-canvas-moved] .canvas-place-to')!.getAttribute('title')).toBe(long)
    act(() => root.unmount()); root = createRoot(host)
    // Two cards share a title, so the chips show where each one is.
    const read = tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [
      { id: 'r', title: 'Research', parent: null }, { id: 'ri', title: 'Interviews', parent: 'r' }, { id: 'i1', title: 'Interviews with the support team', parent: 'ri' },
      { id: 'w', title: 'Writing', parent: null }, { id: 'wd', title: 'Drafts', parent: 'w' }, { id: 'i2', title: 'Interviews with the support team', parent: 'wd' }] })
    show(mapMove(ref('i1', 'Interviews with the support team', ['Research', 'Interviews']), ref('i2', 'Interviews with the support team', ['Writing', 'Drafts'])), [read])
    click($('.activity-chevron'))
    const [from, to] = $$('[data-canvas-moved] [data-canvas-place="parent"]')
    expect(from.textContent).toBe('Research › … › Interviews with the support team')
    expect(from.querySelector('b')!.textContent).toBe('Interviews with the support team')
    expect(to.getAttribute('title')).toBe('Writing › Drafts › Interviews with the support team')
  })

  it('several changes in one call fold into "Updated map", one child row per change', () => {
    show(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, applied: 4, marker: 'm', changes: [
      { op: 'add', node: ref('a', 'Grant proposals'), parent: ref('w', 'Writing') },
      { op: 'add', node: ref('b', 'Literature triage'), parent: ref('r', 'Research') },
      { op: 'edit', node: ref('c', 'Marketing copy'), previous: { title: 'Ads' }, title: 'Marketing copy' },
      { op: 'archive', node: ref('d', 'Meeting agendas'), parent: ref('p', 'Planning') }] }))
    expect($('.activity-row')!.textContent).toBe('Updated map4 changes in one step2 added · 1 edited · 1 archived')
    expect($('[data-canvas-fold]')).toBeNull()
    click($('.activity-chevron'))
    const kids = [...host.querySelectorAll('[data-canvas-fold] .activity-row')].map(row => row.textContent)
    expect(kids).toStrictEqual(['Added card“Grant proposals”underWriting', 'Added card“Literature triage”underResearch', 'Edited card“Marketing copy”title', 'Archived card“Meeting agendas”Restore'])
  })

  it('a map search shows the query and cards with their path; clicking one jumps to it', () => {
    show(tool('map_search', { map: MAP.id, query: 'interview' }, { ok: true, map: MAP, nodes: [{ id: 'i', title: 'Interview synthesis', parent: null }] }))
    click($('.activity-chevron'))
    expect(text('[data-search-query]')).toBe('interview')
    expect(text('[data-canvas-hit-path]')).toBe(MAP.name)
    click($('[data-canvas-hit-title]'))
    expect(nav.go).toHaveBeenLastCalledWith(expect.anything(), { kind: 'map', id: MAP.id, nodeId: 'i' })
  })

  it('saving a map to a workspace folder shows the old and new folder', () => {
    const create = tool('map_create', { name: MAP.name }, { ok: true, map: { ...MAP, path: '.cooperate/maps/llm' } })
    show(tool('map_relocate', { map: MAP.id, path: 'docs/research/maps/llm' }, { ok: true, map: { ...MAP, path: 'docs/research/maps/llm', class: 'project-tree' } }), [create], true)
    expect($('.activity-row')!.textContent).toBe(`Saved map to workspace folder${MAP.name}docs/research/maps`)
    expect(text('[data-canvas-moved]')).toBe('Moved from.cooperate/maps/llm→docs/research/maps/llm')
    expect(host.textContent).toContain('Out of .cooperate, so it can be committed with your code.')
  })
})

describe('which board, which map', () => {
  const groupOf = (messages: ToolMessage[]) => {
    const index = buildCanvasIndex(messages)
    render(<CanvasGroup resource={canvasResource(messages[0], index)!} messages={messages} live={false}
      renderMessage={msg => <div key={msg.id}><CanvasToolCard msg={msg} /></div>} />, messages)
  }
  it('card changes sit indented under a header naming their board, which links to it', () => {
    groupOf([
      tool('board_add', { board: BOARD.id, title: 'Check rate limits' }, { ok: true, board: BOARD, card: card('crd_1', 'Check rate limits') }),
      tool('board_move', { card: 'crd_2', column: 'done' }, { ok: true, board: BOARD, card: card('crd_2', 'Collect pricing', 'done') }),
    ])
    const header = $('[data-canvas-context="board"]')!
    expect(header.textContent).toBe(`Board${BOARD.name}`)
    expect($$('.canvas-group-children .activity-row').map(row => row.textContent)).toStrictEqual(['Added card“Check rate limits”To-do', 'Moved card“Collect pricing”Done'])
    click(header.querySelector('[data-canvas-context-name]'))
    expect(nav.go).toHaveBeenLastCalledWith(expect.anything(), { kind: 'board', id: BOARD.id })
  })
  it('a map header reads Map', () => {
    groupOf([tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, changes: [{ op: 'add', node: ref('a', 'Literature triage'), parent: ref('r', 'Research') }] })])
    expect(text('[data-canvas-context="map"]')).toBe(`Map${MAP.name}`)
  })
  it('three or more changes fold into "Updated board" with a count summary instead of a header', () => {
    groupOf([
      tool('board_add', { board: BOARD.id, title: 'a' }, { ok: true, board: BOARD, card: card('a', 'Draft questions') }),
      tool('board_add', { board: BOARD.id, title: 'b' }, { ok: true, board: BOARD, card: card('b', 'Compare harnesses') }),
      tool('board_move', { card: 'b', column: 'done' }, { ok: true, board: BOARD, card: card('b', 'Compare harnesses', 'done') }),
      tool('board_comment', { card: 'b', text: 'x' }, { ok: true, board: BOARD, card: card('b', 'Compare harnesses', 'done', { comments: [{ text: 'x', author: 'agent:pi', timestamp: '' }] }) }),
    ])
    expect($('[data-canvas-context]')).toBeNull()
    expect($('.activity-row')!.textContent).toBe(`Updated board${BOARD.name}2 added · 1 moved · 1 comment`)
    click($('.activity-chevron'))
    expect($$('[data-canvas-burst-children] .activity-row')).toHaveLength(4)
  })
})

test('MessageRow sends board and map calls to the board/map card', () => {
  render(<MessageRow msg={moveMsg()} isLast={false} />, [])
  expect($('[data-canvas-row]')).not.toBeNull()
  expect(host.textContent).not.toContain('"ok"')
})
