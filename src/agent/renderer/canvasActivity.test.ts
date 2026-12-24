import { beforeEach, describe, expect, it, test } from 'vitest'
import type { CodingMessage, ToolMessage } from './codingStore'
import { buildCanvasIndex, canvasResource, canvasView, changeSummary, parseFailure, resourceKey, type CanvasView } from './canvasActivity'
import { groupCanvasActivities, groupFileActivities } from './activityGrouping'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const BOARD = { id: 'brd_c58668', name: 'Jev Non-Coding LLM Research to-do', columns: [
  { id: 'to-do', name: 'To-do', order: 0 }, { id: 'in-flight', name: 'In-flight', order: 1 }, { id: 'done', name: 'Done', order: 2, terminal: true }] }
const OTHER_BOARD = { id: 'brd_0ther1', name: 'Q4 Content Calendar', columns: BOARD.columns }
const MAP = { id: 'map_7c21de', name: 'Non-coding LLM uses' }
const card = (id: string, title: string, status = 'to-do', extra: Record<string, unknown> = {}) => ({ id, title, status, description: '', comments: [], ...extra })

let n = 0
beforeEach(() => { n = 0 })
function tool(name: string, args: Record<string, unknown>, result?: unknown, status: ToolMessage['status'] = 'success', extra: Partial<ToolMessage> = {}): ToolMessage {
  n++
  return { type: 'tool', id: `m${n}`, toolCallId: `c${n}`, name, args, status, ...(result === undefined ? {} : { result: JSON.stringify(result) }), ...extra }
}
function view(msg: ToolMessage, earlier: CodingMessage[] = []): CanvasView {
  return canvasView(msg, buildCanvasIndex([...earlier, msg]))
}
const row = (v: CanvasView, i = 0) => v.rows[i]

describe('to-do board', () => {
  it('says it created the board when the result says created', () => {
    const v = view(tool('todo_board', {}, { ok: true, board: { id: BOARD.id, name: BOARD.name, path: `${TEST_PROJECT_DIR}/boards/todo` }, scope: 'chat', created: true, message: 'Created…' }))
    expect(row(v)).toMatchObject({ verb: 'Created to-do board', subject: BOARD.name, meta: { kind: 'text', text: 'This chat' }, cardLevel: false })
    expect(row(v).target).toStrictEqual({ kind: 'board', id: BOARD.id })
  })
  it('says opened, opened shared, held by you, or none shared', () => {
    expect(row(view(tool('todo_board', {}, { ok: true, board: BOARD, scope: 'chat', created: false }))).verb).toBe('Opened to-do board')
    expect(row(view(tool('todo_board', {}, { ok: true, board: { ...BOARD, name: 'Launch prep' }, scope: 'inherited', created: false })))).toMatchObject({
      verb: 'Opened shared to-do board', subject: 'Launch prep', meta: { kind: 'text', text: 'From the agent that started this one' } })
    expect(row(view(tool('todo_board', {}, { ok: true, board: BOARD, scope: 'chat', created: false, heldByHuman: { panelId: 'p' } }))).meta).toStrictEqual({ kind: 'pill', tone: 'muted', text: 'You have it open' })
    expect(row(view(tool('todo_board', {}, { ok: true, board: null, scope: 'inherited', created: false })))).toMatchObject({ verb: 'Checked for a to-do board', subject: 'none shared with this agent' })
  })
})

describe('board card changes', () => {
  it('Added card: the card in quotes, its column, and a card preview', () => {
    const v = view(tool('board_add', { board: BOARD.id, title: 'Compare eval harnesses' }, { ok: true, board: BOARD, card: card('crd_4e1a90', 'Compare eval harnesses', 'to-do', { description: 'Look at three.' }) }))
    expect(v.resource).toStrictEqual({ kind: 'board', id: BOARD.id, name: BOARD.name })
    expect(row(v)).toMatchObject({ verb: 'Added card', subject: '“Compare eval harnesses”', cardLevel: true, write: true, change: 'add',
      meta: { kind: 'place', place: { kind: 'column', column: { id: 'to-do', name: 'To-do', tone: 'todo' } } } })
    expect(row(v).body).toMatchObject({ kind: 'card', card: { title: 'Compare eval harnesses', description: 'Look at three.', place: { kind: 'column', column: { name: 'To-do' } } } })
    expect(row(v).target).toStrictEqual({ kind: 'board', id: BOARD.id, cardId: 'crd_4e1a90' })
  })

  it('Moved card: from and to columns from the host, by column name, with the card summary', () => {
    const v = view(tool('board_move', { card: 'crd_9b02f1', column: 'Done' }, { ok: true, board: BOARD, card: card('crd_9b02f1', 'Summarize findings', 'done'), moves: [{ card: 'crd_9b02f1', from: 'in-flight', to: 'done' }] }))
    expect(row(v)).toMatchObject({ verb: 'Moved card', subject: '“Summarize findings”', change: 'move', meta: { kind: 'place', place: { kind: 'column', column: { name: 'Done', tone: 'done' } } } })
    expect(row(v).body).toMatchObject({ kind: 'move', card: { title: 'Summarize findings', place: undefined },
      from: { kind: 'column', column: { name: 'In-flight', tone: 'flight' } }, to: { kind: 'column', column: { name: 'Done', tone: 'done' } } })
  })

  it('Moved card: takes the source column from the chat when the host does not say', () => {
    const add = tool('board_add', { board: BOARD.id, title: 'Collect pricing' }, { ok: true, board: BOARD, card: card('crd_aaaaaa', 'Collect pricing', 'in-flight') })
    const move = tool('board_move', { card: 'crd_aaaaaa', column: 'done' }, { ok: true, board: BOARD, card: card('crd_aaaaaa', 'Collect pricing', 'done') })
    expect(view(move, [add]).rows[0].body).toMatchObject({ from: { column: { name: 'In-flight' } }, to: { column: { name: 'Done' } } })
  })

  it('a move within one column is a one-line reorder', () => {
    const v = view(tool('board_reorder', { card: 'crd_1', position: 'top' }, { ok: true, board: BOARD, card: card('crd_1', 'Check rate limits'), moves: [{ card: 'crd_1', from: 'to-do', to: 'to-do' }] }))
    expect(row(v)).toMatchObject({ verb: 'Reordered card', subject: '“Check rate limits”', meta: { kind: 'place', place: { column: { name: 'To-do' } } } })
  })

  it('a group move says how many cards and where they went', () => {
    const v = view(tool('board_move', { cards: ['crd_1', 'crd_2', 'crd_3'], column: 'done' }, { ok: true, board: BOARD,
      cards: [card('crd_1', 'Set up folder', 'done'), card('crd_2', 'List models', 'done'), card('crd_3', 'Collect pricing', 'done')] }))
    expect(row(v)).toMatchObject({ verb: 'Moved 3 cards', subject: 'to Done' })
    expect(row(v).body).toMatchObject({ kind: 'changes', groups: [{ items: [{ text: 'Set up folder' }, { text: 'List models' }, { text: 'Collect pricing' }] }] })
  })

  it('Edited card: old and new for each field that changed', () => {
    const v = view(tool('board_edit', { card: 'crd_1', title: 'Draft interview questions for Jev', description: 'Ten questions.' },
      { ok: true, board: BOARD, card: card('crd_1', 'Draft interview questions for Jev'), previous: { title: 'Draft interview questions' } }))
    expect(row(v)).toMatchObject({ verb: 'Edited card', subject: '“Draft interview questions for Jev”', meta: { kind: 'text', text: 'title, description' } })
    expect(row(v).body).toMatchObject({ kind: 'edit', fields: [{ field: 'title', was: 'Draft interview questions', now: 'Draft interview questions for Jev' }, { field: 'description', now: 'Ten questions.' }] })
  })

  it('Commented on: the comment itself, and which comment it was', () => {
    const comments = [{ text: 'a', author: 'agent:pi', timestamp: '2026-11-03T10:00:00Z' }, { text: 'b', author: 'agent:pi', timestamp: '2026-11-03T10:01:00Z' },
      { text: 'Two providers bill per character.', author: 'agent:pi', timestamp: '2026-11-03T11:42:00Z' }]
    const v = view(tool('board_comment', { card: 'crd_1', text: 'Two providers bill per character.' }, { ok: true, board: BOARD, card: card('crd_1', 'Collect pricing', 'in-flight', { comments }) }))
    expect(row(v)).toMatchObject({ verb: 'Commented on', subject: '“Collect pricing”', meta: { kind: 'text', text: '3rd comment' }, change: 'comment' })
    expect(row(v).body).toMatchObject({ kind: 'comment', text: 'Two providers bill per character.', author: 'pi' })
  })

  it('one-line changes: link, unlink, assign, block, unblock, archive, restore', () => {
    const base = { ok: true, board: BOARD, card: card('crd_w', 'Write cost summary') }
    expect(row(view(tool('board_link', { card: 'crd_w', waitsFor: 'crd_p' }, { ...base, other: { id: 'crd_p', title: 'Collect pricing' } })))).toMatchObject({
      verb: 'Linked', subject: '“Collect pricing”', subjectRest: 'must finish before “Write cost summary”' })
    expect(row(view(tool('board_unlink', { card: 'crd_w', waitsFor: 'crd_p' }, { ...base, other: { id: 'crd_p', title: 'Collect pricing' } })))).toMatchObject({
      verb: 'Unlinked', subject: '“Write cost summary”', subjectRest: 'no longer waits on “Collect pricing”' })
    expect(row(view(tool('board_assign', { card: 'crd_w', actor: 'agent:research' }, { ...base, assignee: { id: 'agent:research', name: 'Research worker' } })))).toMatchObject({
      verb: 'Assigned', subject: '“Write cost summary”', subjectRest: 'Research worker' })
    expect(row(view(tool('board_set_blocked', { card: 'crd_w', blockedOn: 'human' }, base))).meta).toStrictEqual({ kind: 'pill', tone: 'warn', text: 'Waiting on you' })
    expect(row(view(tool('board_set_blocked', { card: 'crd_w', blockedOn: null }, base))).verb).toBe('Unblocked card')
    expect(row(view(tool('board_archive', { card: 'crd_w' }, base)))).toMatchObject({ verb: 'Archived card', meta: { kind: 'restore' } })
    expect(row(view(tool('board_restore', { card: 'crd_w' }, base)))).toMatchObject({ verb: 'Restored card', meta: { kind: 'place', place: { column: { name: 'To-do' } } } })
  })

  it('picked up, or nothing left to pick up', () => {
    expect(row(view(tool('board_next', { board: BOARD.id }, { card: card('crd_1', 'Run the eval', 'in-flight'), board: BOARD })))).toMatchObject({ verb: 'Picked up', subject: '“Run the eval”', meta: { kind: 'place' } })
    expect(row(view(tool('board_next', { board: BOARD.id }, { card: null, board: BOARD })))).toMatchObject({ verb: 'Checked for work', subject: 'nothing left to pick up' })
  })
})

test('one-line rows carry no body: reorder, link, archive, read board, read map, to-do', () => {
  const base = { ok: true, board: BOARD, card: card('crd_w', 'W') }
  for (const msg of [
    tool('board_reorder', { card: 'crd_w', position: 'top' }, { ...base, moves: [{ card: 'crd_w', from: 'to-do', to: 'to-do' }] }),
    tool('board_link', { card: 'crd_w', blocks: 'crd_x' }, { ...base, other: { id: 'crd_x', title: 'X' } }),
    tool('board_archive', { card: 'crd_w' }, base),
    tool('board_show', { board: BOARD.id }, { board: BOARD, columns: [] }),
    tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [] }),
    tool('todo_board', {}, { ok: true, board: BOARD, scope: 'chat', created: true }),
  ]) expect(view(msg).rows[0].body, msg.name).toBeUndefined()
})

describe('board reads, lists and joins', () => {
  it('Read board is one line with a card count; no board drawing', () => {
    const v = view(tool('board_show', { board: BOARD.id }, { board: BOARD, columns: [
      { column: BOARD.columns[0], cards: [card('a', 'A'), card('b', 'B')] }, { column: BOARD.columns[1], cards: [card('c', 'C')] },
      { column: { id: 'archived', name: 'Archived' }, cards: [card('z', 'Z')] }] }))
    expect(row(v)).toMatchObject({ verb: 'Read board', subject: BOARD.name, meta: { kind: 'text', text: '3 cards' }, cardLevel: false })
  })
  it('Read card: the card and its latest comment, under its board', () => {
    const comments = [{ text: 'first', author: 'agent:pi', timestamp: '' }, { text: 'Two providers bill per character.', author: 'agent:pi', timestamp: '' }]
    const v = view(tool('board_read', { card: 'crd_1' }, { card: card('crd_1', 'Collect pricing', 'in-flight', { comments }), board: BOARD }))
    expect(v.resource?.name).toBe(BOARD.name)
    expect(row(v)).toMatchObject({ verb: 'Read card', cardLevel: true, write: false, meta: { kind: 'text', text: '2 comments' } })
    expect(row(v).body).toMatchObject({ kind: 'cardRead', card: { title: 'Collect pricing' }, comment: { text: 'Two providers bill per character.', total: 2 } })
  })
  it('Checked changes: plain words grouped by who made them, with a count of yours', () => {
    const v = view(tool('board_changes', { board: BOARD.id }, { ok: true, board: BOARD, cursor: 'x', pending: 0, cards: [card('c1', 'List candidate models', 'done'), card('c2', 'Check rate limits')],
      events: [{ ts: '2026-11-03T10:58:00Z', actor: 'human:matt', action: 'card-moved', card: 'c1', from: 'in-flight', to: 'done' },
        { ts: '2026-11-03T11:05:00Z', actor: 'agent:research', action: 'card-created', card: 'c2', status: 'to-do' }] }))
    expect(row(v)).toMatchObject({ verb: 'Checked changes on', subject: BOARD.name, meta: { kind: 'text', text: '2 changes · 1 by you' } })
    expect(row(v).body).toMatchObject({ kind: 'changes', groups: [
      { actor: 'You', items: [{ op: 'move', text: 'Moved “List candidate models” to Done' }] },
      { actor: 'research', items: [{ op: 'add', text: 'Added “Check rate limits” to To-do' }] }] })
    expect(row(view(tool('board_history', { board: BOARD.id }, { events: [], board: BOARD }))).verb).toBe('Read history of')
  })
  it('lists boards by name and access', () => {
    const v = view(tool('board_list', {}, { boards: [{ ...BOARD, access: 'participant' }, { ...OTHER_BOARD, access: 'readable' }, { id: 'brd_x', name: 'Hiring', visibility: 'private', access: 'request-required' }] }))
    expect(row(v)).toMatchObject({ verb: 'Listed boards', subject: '3 boards' })
    expect(row(v).body).toStrictEqual({ kind: 'list', items: [{ name: BOARD.name, access: 'member' }, { name: OTHER_BOARD.name, access: 'readable' }, { name: 'Hiring', access: 'request' }] })
  })
  it('a join request carries Pi’s reason and the request id', () => {
    const v = view(tool('board_join', { board: OTHER_BOARD.name, narrative: 'I would like to add three cards.' }, { interruptId: 'int_1' }))
    expect(row(v)).toMatchObject({ verb: 'Asked to join', subject: OTHER_BOARD.name, body: { kind: 'join', narrative: 'I would like to add three cards.' } })
    expect(v.join).toStrictEqual({ interruptId: 'int_1' })
  })
  it('Created board says its visibility', () => {
    expect(row(view(tool('board_create', { name: 'Eval results' }, { ok: true, board: { ...BOARD, name: 'Eval results', visibility: 'private' } })))).toMatchObject({ verb: 'Created board', subject: 'Eval results', meta: { kind: 'text', text: 'Private' } })
  })
})

describe('map card changes', () => {
  const ref = (id: string, title: string, path: string[] = []) => ({ id, title, path })
  it('one change reads like the board version, with the parent in place of the column', () => {
    const v = view(tool('map_apply', { map: MAP.id, ops: [{ op: 'move', id: 'nod_c', parent: 'nod_r' }] }, { ok: true, applied: 1, marker: 'mark_1', map: MAP,
      changes: [{ op: 'move', node: ref('nod_c', 'Competitive scans', ['Planning']), from: ref('nod_p', 'Planning'), to: ref('nod_r', 'Research'), sameParent: false }] }))
    expect(v.fold).toBeUndefined()
    expect(row(v)).toMatchObject({ verb: 'Moved card', subject: '“Competitive scans”', cardLevel: true, meta: { kind: 'place', place: { kind: 'parent', parent: { title: 'Research' } } } })
    expect(row(v).body).toMatchObject({ kind: 'move', from: { kind: 'parent', parent: { title: 'Planning' } }, to: { kind: 'parent', parent: { title: 'Research' } } })
    expect(row(v).target).toStrictEqual({ kind: 'map', id: MAP.id, nodeId: 'nod_c' })
  })
  it('moves to and from the top of the map', () => {
    const out = view(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, changes: [{ op: 'move', node: ref('a', 'A'), from: ref('w', 'Writing'), to: null, sameParent: false }] }))
    expect(row(out).body).toMatchObject({ from: { kind: 'parent', parent: { title: 'Writing' } }, to: { kind: 'parent', parent: null } })
    const into = view(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, changes: [{ op: 'move', node: ref('a', 'A'), from: null, to: ref('r', 'Research'), sameParent: false }] }))
    expect(row(into).body).toMatchObject({ from: { kind: 'parent', parent: null }, to: { kind: 'parent', parent: { title: 'Research' } } })
  })
  it('several changes fold into "Updated map" with a row each and a count summary', () => {
    const v = view(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, applied: 6, marker: 'm', map: MAP, changes: [
      { op: 'add', node: ref('n1', 'Grant proposals', ['Writing']), parent: ref('w', 'Writing') },
      { op: 'add', node: ref('n2', 'Literature triage', ['Research']), parent: ref('r', 'Research') },
      { op: 'add', node: ref('n3', 'Interview synthesis'), parent: null },
      { op: 'edit', node: ref('n4', 'Marketing copy'), previous: { title: 'Ads' }, title: 'Marketing copy' },
      { op: 'comment', node: ref('n2', 'Literature triage'), text: 'Start with the 2025 survey papers.' },
      { op: 'link', node: ref('n3', 'Interview synthesis'), other: ref('n4', 'Marketing copy') },
      { op: 'unlink', node: ref('n5', 'Roadmaps'), other: ref('n6', 'Release notes') },
      { op: 'archive', node: ref('n7', 'Meeting agendas'), parent: ref('p', 'Planning') },
      { op: 'restore', node: ref('n8', 'Trip itineraries'), parent: ref('p', 'Planning') },
    ] }))
    expect(v.fold).toStrictEqual({ verb: 'Updated map', subject: '9 changes in one step', meta: '3 added · 1 edited · 1 comment · 4 more' })
    expect(v.rows.map(r => `${r.verb} ${r.subject}${r.subjectRest ? ` ${r.subjectRest}` : ''}`)).toStrictEqual([
      'Added card “Grant proposals”', 'Added card “Literature triage”', 'Added card “Interview synthesis”', 'Edited card “Marketing copy”',
      'Commented on “Literature triage”', 'Linked “Interview synthesis” to “Marketing copy”', 'Unlinked “Roadmaps” from “Release notes”',
      'Archived card “Meeting agendas”', 'Restored card “Trip itineraries”'])
    expect(v.rows[2].meta).toStrictEqual({ kind: 'place', place: { kind: 'parent', parent: null } })
    expect(v.rows[3].body).toMatchObject({ kind: 'edit', fields: [{ field: 'title', was: 'Ads', now: 'Marketing copy' }] })
  })
  it('a reorder under the same parent is one line', () => {
    const v = view(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, changes: [{ op: 'move', node: ref('a', 'Literature triage'), from: ref('r', 'Research'), to: ref('r', 'Research'), sameParent: true }] }))
    expect(row(v)).toMatchObject({ verb: 'Reordered card', meta: { place: { parent: { title: 'Research' } } } })
  })
  it('without host changes, uses the request and titles the chat already knows', () => {
    const read = tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [
      { id: 'nod_p', title: 'Planning', parent: null }, { id: 'nod_r', title: 'Research', parent: null }, { id: 'nod_c', title: 'Competitive scans', parent: 'nod_p' }] })
    const apply = tool('map_apply', { map: MAP.id, ops: [{ op: 'move', id: 'nod_c', parent: 'nod_r' }, { op: 'add', parent: null, title: 'New idea' }] }, { ok: true, applied: 2, marker: 'm' })
    const v = view(apply, [read])
    expect(v.resource).toStrictEqual({ kind: 'map', id: MAP.id, name: MAP.name })
    expect(v.rows[0]).toMatchObject({ verb: 'Moved card', subject: '“Competitive scans”', body: { from: { parent: { title: 'Planning' } }, to: { parent: { title: 'Research' } } } })
    expect(v.rows[1]).toMatchObject({ verb: 'Added card', subject: '“New idea”', meta: { place: { parent: null } } })
  })
  it('keeps a parent’s path for long or nested titles', () => {
    const v = view(tool('map_apply', { map: MAP.id, ops: [] }, { ok: true, map: MAP, changes: [{ op: 'move', node: ref('a', 'A'),
      from: ref('i1', 'Interviews with the support team', ['Research', 'Interviews']), to: ref('i2', 'Interviews with the support team', ['Writing', 'Drafts', 'Blog posts']), sameParent: false }] }))
    expect(row(v).body).toMatchObject({ from: { parent: { path: ['Research', 'Interviews'] } }, to: { parent: { path: ['Writing', 'Drafts', 'Blog posts'] } } })
  })
})

describe('map reads, searches and folders', () => {
  it('Read map is one line, naming the card when Pi read one', () => {
    expect(row(view(tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [{ id: 'a', title: 'A', parent: null }, { id: 'b', title: 'B', parent: 'a' }] })))).toMatchObject({
      verb: 'Read map', subject: MAP.name, meta: { kind: 'text', text: '2 cards' }, cardLevel: false })
    expect(row(view(tool('map_read', { map: MAP.id, id: 'r' }, { ok: true, map: MAP, node: { id: 'r', title: 'Research' }, nodes: [] }))).subject).toBe(`${MAP.name} › Research`)
  })
  it('Searched map lists cards with their path and marks archived ones', () => {
    const read = tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [{ id: 'r', title: 'Research', parent: null }] })
    const v = view(tool('map_search', { map: MAP.id, query: 'interview', archived: true }, { ok: true, map: MAP, nodes: [
      { id: 'i', title: 'Interview synthesis', parent: 'r' }, { id: 'j', title: 'Interview transcripts', parent: null, hidden: true }] }), [read])
    expect(row(v)).toMatchObject({ verb: 'Searched map', subject: '“interview”', cardLevel: true, meta: { kind: 'text', text: '2 cards' } })
    expect(row(v).body).toStrictEqual({ kind: 'mapSearch', query: 'interview', archived: true, hits: [
      { id: 'i', title: 'Interview synthesis', path: [MAP.name, 'Research'], archived: false }, { id: 'j', title: 'Interview transcripts', path: [MAP.name], archived: true }] })
  })
  it('moving a map out of .cooperate says it was saved to a workspace folder', () => {
    const create = tool('map_create', { name: MAP.name }, { ok: true, map: { ...MAP, path: `${TEST_PROJECT_DIR}/maps/non-coding-llm-uses`, visibility: 'private' } })
    const v = view(tool('map_relocate', { map: MAP.id, path: 'docs/research/maps/llm-uses' }, { ok: true, map: { ...MAP, path: 'docs/research/maps/llm-uses', class: 'project-tree' } }), [create])
    expect(row(v)).toMatchObject({ verb: 'Saved map to workspace folder', meta: { kind: 'text', text: 'docs/research/maps' },
      body: { kind: 'relocate', from: `${TEST_PROJECT_DIR}/maps/non-coding-llm-uses`, to: 'docs/research/maps/llm-uses', leftCate: true } })
    const again = tool('map_relocate', { map: MAP.id, path: 'docs/maps/llm-uses' }, { ok: true, map: { ...MAP, path: 'docs/maps/llm-uses', class: 'project-tree' } })
    expect(view(again, [create, tool('map_relocate', {}, { ok: true, map: { ...MAP, path: 'docs/research/maps/llm-uses' } })]).rows[0]).toMatchObject({ verb: 'Moved map folder' })
  })
  it('Checked changes on a map names cards and their new parents', () => {
    const read = tool('map_read', { map: MAP.id }, { ok: true, map: MAP, nodes: [{ id: 'w', title: 'Writing', parent: null }, { id: 'n', title: 'Board minutes', parent: 'w' }] })
    const v = view(tool('map_changes', { map: MAP.id }, { ok: true, map: MAP, cursor: 'c', pending: 0, nodes: [], events: [
      { ts: '', actor: 'human:me', action: 'node-created', node: 'n', parent: 'w' }, { ts: '', actor: 'human:me', action: 'node-edited', node: 'n', from: 'Ads', to: 'Marketing copy' }] }), [read])
    expect(row(v)).toMatchObject({ verb: 'Checked changes on', subject: MAP.name, meta: { text: '2 changes · 2 by you' } })
    expect(row(v).body).toMatchObject({ groups: [{ actor: 'You', items: [{ text: 'Added “Board minutes” under Writing' }, { text: 'Renamed “Ads” to “Marketing copy”' }] }] })
  })
})

describe('failures', () => {
  it('reads the refusal from the error text or the result, and says it plainly', () => {
    expect(parseFailure('Error: {"ok":false,"code":"not-participant","message":"Private board"}')).toStrictEqual({ code: 'not-participant', message: 'Private board' })
    const v = view(tool('board_show', { board: 'Q4 Content Calendar' }, undefined, 'error', { error: '{"ok":false,"code":"not-participant","message":"Request access with board_join."}' }))
    expect(row(v).verb).toBe("Couldn't read board")
    expect(v.failure).toMatchObject({ code: 'not-participant', reason: 'Private', sentence: 'This is private. The agent needs your approval to use it.' })
    const holder = view(tool('board_move', { card: 'crd_1', column: 'done' }, undefined, 'error', { error: '{"ok":false,"code":"not-card-holder","message":"x"}' }))
    expect(holder.failure).toMatchObject({ code: 'not-card-holder', cardId: 'crd_1', sentence: 'Only the agent working on this card can change it.' })
    const bad = view(tool('board_add', { board: BOARD.id, title: 'x' }, undefined, 'error', { error: '{"ok":false,"code":"bad-args","message":"Edges require two cards. Try again."}' }))
    expect(bad.failure).toMatchObject({ reason: 'Edges require two cards.', sentence: 'Edges require two cards.' })
  })
})

describe('grouping', () => {
  it('summarises bursts in up to three kinds, then "N more"', () => {
    expect(changeSummary(['add', 'add', 'add', 'move', 'move', 'comment'])).toBe('3 added · 2 moved · 1 comment')
    expect(changeSummary(['add', 'edit', 'move', 'comment', 'archive'])).toBe('1 added · 1 edited · 1 moved · 2 more')
  })
  it('keys a call by its board or map, from the result, the arguments, or what the chat knows', () => {
    const add = tool('board_add', { board: BOARD.id, title: 'x' }, { ok: true, board: BOARD, card: card('crd_1', 'x') })
    const comment = tool('board_comment', { card: 'crd_1', text: 'y' })
    const index = buildCanvasIndex([add, comment])
    expect(resourceKey(canvasResource(comment, index))).toBe(`board:${BOARD.id}`)
    expect(canvasResource(tool('board_list', {}, { boards: [] }), index)).toBeUndefined()
  })
  it('runs card changes on one board together, starts a new run when Pi switches, and leaves board-only rows alone', () => {
    const messages: CodingMessage[] = [
      tool('board_show', { board: BOARD.id }, { board: BOARD, columns: [] }),
      tool('board_add', { board: BOARD.id, title: 'a' }, { ok: true, board: BOARD, card: card('crd_a', 'a') }),
      tool('board_move', { card: 'crd_a', column: 'done' }, { ok: true, board: BOARD, card: card('crd_a', 'a', 'done') }),
      tool('map_apply', { map: MAP.id, ops: [{ op: 'add', parent: null, title: 'n' }] }, { ok: true, map: MAP, changes: [{ op: 'add', node: { id: 'n', title: 'n', path: [] }, parent: null }] }),
      tool('board_comment', { card: 'crd_q', text: 'hi' }, { ok: true, board: OTHER_BOARD, card: card('crd_q', 'q') }),
      tool('board_move', { card: 'crd_a', column: 'to-do' }, { ok: true, board: BOARD, card: card('crd_a', 'a') }),
      { type: 'assistant', id: 'say', text: 'Done.' } as CodingMessage,
      tool('board_show', { board: BOARD.id }, { board: BOARD, columns: [] }),
    ]
    const entries = groupCanvasActivities(groupFileActivities(messages), buildCanvasIndex(messages))
    expect(entries.map(entry => entry.canvas ? `${entry.canvas.name}: ${entry.messages.map(m => m.id).join(',')}` : entry.messages.map(m => m.id).join(','))).toStrictEqual([
      // The board read and the card changes are one run on the same board.
      `${BOARD.name}: m1,m2,m3`, `${MAP.name}: m4`, `${OTHER_BOARD.name}: m5`, `${BOARD.name}: m6`, 'say', 'm7'])
  })
})

describe('panelFailure', () => {
  it('reads host refusals, consent, Pi validation and plain text', async () => {
    const { panelFailure } = await import('./canvasActivity')
    expect(panelFailure('{"error":"browser-control-disabled: enable Browser → Control in Cate Global Settings → Terminal agents","method":"cate.browser.command"}'))
      .toStrictEqual({ kind: 'disabled', code: 'browser-control-disabled', message: 'enable Browser → Control in Cate Global Settings → Terminal agents' })
    expect(panelFailure('{"error":"consent-denied","method":"x"}')).toMatchObject({ kind: 'declined', code: 'consent-denied' })
    expect(panelFailure('Validation failed for tool "browser_navigate":\n - panelId: required').kind).toBe('invalid')
    expect(panelFailure('{"ok":false,"code":"lock-held-by-other","message":"Held by Research worker. Try later."}'))
      .toStrictEqual({ kind: 'other', code: 'lock-held-by-other', message: 'Held by Research worker.' })
    expect(panelFailure('webview-not-ready')).toStrictEqual({ kind: 'other', code: 'webview-not-ready', message: 'webview-not-ready' })
  })
})
