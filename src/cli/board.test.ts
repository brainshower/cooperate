// Board CLI — arguments, temporary creation and formatted results.
// NO-TRACE: Existing formatting checks include cases outside the board plan.
// Test Plans: phase-5-multi-agent-research §4.1, map-panel §4.1.19, provisional-boards §2
import { describe, expect, it, test } from 'vitest'
import { buildRequest, formatHuman, parseCli, UsageError } from './workspaceCli'

function request(args: string[]) {
  const parsed = parseCli(['board', ...args])
  return buildRequest(parsed.positionals, parsed.flags)
}

describe('T-U-5.1.23 board CLI contracts', () => {
  it.each([
    [['create', 'Plan', '--columns', 'A,B,C', '--at', 'docs/plan', '--visibility', 'workspace'], 'create', { name: 'Plan', columns: ['A', 'B', 'C'], at: 'docs/plan', visibility: 'workspace' }],
    [['create', 'Plan', '--template', 'todo'], 'create', { name: 'Plan', template: 'todo' }],
    [['create', 'Plan'], 'create', { name: 'Plan' }],
    [['list', '--archived'], 'list', { archived: true }],
    [['show', 'Plan', '--column', 'To-do', '--json'], 'show', { board: 'Plan', column: 'To-do' }],
    [['open', 'docs/plan'], 'open', { path: 'docs/plan' }],
    [['add', 'Plan', 'Read X', '--column', 'To-do', '--assign', 'agent:x:1', '--position', '2', '--description', 'Details'], 'add', { board: 'Plan', title: 'Read X', column: 'To-do', assign: 'agent:x:1', position: 2, description: 'Details' }],
    [['edit', 'crd_1', '--title', 'New', '--description', 'Body'], 'edit', { card: 'crd_1', title: 'New', description: 'Body' }],
    [['move', 'crd_1', 'Done', '--position', 'top'], 'move', { card: 'crd_1', column: 'Done', position: 'top' }],
    [['reorder', 'crd_1', '--position', 'bottom'], 'reorder', { card: 'crd_1', position: 'bottom' }],
    [['assign', 'crd_1', 'none'], 'assign', { card: 'crd_1', actor: null }],
    [['comment', 'crd_1', 'Found this'], 'comment', { card: 'crd_1', text: 'Found this' }],
    [['link', 'crd_1', '--blocks', 'crd_2'], 'link', { card: 'crd_1', blocks: 'crd_2' }],
    [['unlink', 'crd_1', '--waits-for', 'crd_2'], 'unlink', { card: 'crd_1', waitsFor: 'crd_2' }],
    [['set-blocked', 'crd_1', 'none'], 'setBlocked', { card: 'crd_1', blockedOn: null }],
    [['archive', 'crd_1'], 'archive', { card: 'crd_1' }],
    [['restore', 'crd_1'], 'restore', { card: 'crd_1' }],
    [['delete', 'crd_1'], 'delete', { card: 'crd_1' }],
    [['next', 'Plan', '--column', 'Todo'], 'next', { board: 'Plan', column: 'Todo' }],
    [['relocate', 'Plan', 'docs/plan'], 'relocate', { board: 'Plan', path: 'docs/plan' }],
    [['invite', 'Plan', 'agent:a:1'], 'invite', { board: 'Plan', actor: 'agent:a:1' }],
    [['remove', 'Plan', 'agent:a:1'], 'remove', { board: 'Plan', actor: 'agent:a:1' }],
    [['join', 'Plan', '--narrative', 'Assigned in chat'], 'join', { board: 'Plan', narrative: 'Assigned in chat' }],
    [['rename', 'Plan', 'Better plan'], 'rename', { board: 'Plan', name: 'Better plan' }],
    [['column', 'add', 'Plan', 'Review', '--after', 'inflight', '--wip', '3', '--terminal'], 'columnAdd', { board: 'Plan', name: 'Review', after: 'inflight', wip: 3, terminal: true }],
    [['column', 'rename', 'Plan', 'todo', 'Ready'], 'columnRename', { board: 'Plan', column: 'todo', name: 'Ready' }],
    [['column', 'reorder', 'Plan', '--columns', 'done,todo'], 'columnReorder', { board: 'Plan', columns: ['done', 'todo'] }],
    [['column', 'remove', 'Plan', 'todo'], 'columnRemove', { board: 'Plan', column: 'todo' }],
    [['settings', 'Plan', '--stalled-after', '7', '--long-running-after', '90', '--visibility', 'private', '--unarchive'], 'settings', { board: 'Plan', stalledAfter: 7, longRunningAfter: 90, visibility: 'private', unarchive: true }],
    [['archive-board', 'Plan'], 'archiveBoard', { board: 'Plan' }],
    [['delete-board', 'Plan'], 'deleteBoard', { board: 'Plan' }],
  ] as Array<[string[], string, Record<string, unknown>]>)('maps %j', (args, method, expected) => {
    expect(request(args)).toStrictEqual({ method: `cate.board.${method}`, args: expected })
  })

  it.each([
    ['create', 'Plan', '--columns', 'A,B', '--template', 'todo'],
    ['create', 'Plan', '--wat', 'x'], ['reorder', 'crd_1'],
    ['move', 'crd_1', 'Done', '--position', '0'],
    ['link', 'crd_1', '--blocks', 'crd_2', '--waits-for', 'crd_3'],
    ['edit', 'crd_1', '--priority', 'urgent'], ['settings', 'Plan', '--stalled-after', '-1'],
    ['template', 'list'],
  ])('rejects invalid usage %j', (...args) => expect(() => request(args)).toThrow(UsageError))
})

test('T-U-5.1.24 board text projection includes identity and all prescribed card figures', () => {
  const output = formatHuman('cate.board.show', {
    board: { name: 'Plan', owner: 'agent:a:1', class: 'scratch' },
    columns: [{ column: { name: 'Done', terminal: true }, cards: [{
      order: 'a1', title: 'Read X', assignee: 'agent:a:1', waits_for: ['crd_2'], comment_count: 1,
      work_started_at: '2026-09-14T10:00:00Z', entered_column_at: '2026-09-14T10:10:00Z', updated_at: '2026-09-14T10:10:00Z',
    }] }],
  })
  for (const text of ['Plan', 'agent:a:1', 'scratch', 'Done', 'a1', 'Read X', '10m', 'waits-for: 1', 'comments: 1']) expect(output).toContain(text)
})

test('T-U-5.1.52/53 cooperate ask carries --narrative and --card without changing Phase 4 reason mapping', () => {
  const parsed = parseCli(['ask', 'Which source?', '--narrative', 'Two archives disagree.', '--card', 'card_ab12cd'])
  expect(buildRequest(parsed.positionals, parsed.flags)).toMatchObject({ method: 'cate.ask.create', args: {
    narrative: 'Two archives disagree.', cardId: 'card_ab12cd', reason: 'disambiguate-input',
  } })
})
test('T-U-5.1.57 relocate explains resulting class, visibility and folder', () => {
  expect(formatHuman('cate.board.relocate', { board: { name: 'Plan', class: 'project-tree', visibility: 'workspace', path: 'docs/plan' } }))
    .toBe('Board Plan is now a project-tree board, visible to every agent in the workspace. Folder: docs/plan')
})

test('T-U-5B.1.82 board option tables omit removed fields', () => {
  // REQ-055: each formerly valid option is now a usage error.
  for (const field of ['priority', 'tags']) {
    expect(() => request(['add', 'Plan', 'Title', `--${field}`, 'value'])).toThrow()
    expect(() => request(['edit', 'crd_123456', `--${field}`, 'value'])).toThrow()
  }
})

test('board CLI requires a safe timestamp and non-negative comment index', () => {
  expect(request(['uncomment', 'example', '--index', '0', '--timestamp', '2026-09-17T12:00:00Z'])).toStrictEqual({ method: 'cate.board.uncomment', args: { card: 'example', index: 0, timestamp: '2026-09-17T12:00:00Z' } })
  expect(() => request(['uncomment', 'example', '--index', '-1', '--timestamp', 'stamp'])).toThrow('index must be a non-negative integer')
  expect(() => request(['uncomment', 'example', '--index', '0'])).toThrow('timestamp')
})

test('T-U-034 column reorder parses the ordered permutation and requires --columns', () => {
  expect(request(['column', 'reorder', 'Plan', '--columns', 'done,todo'])).toStrictEqual({ method: 'cate.board.columnReorder', args: { board: 'Plan', columns: ['done', 'todo'] } })
  expect(() => request(['column', 'reorder', 'Plan'])).toThrow()
})

// Requirement: REQ-001: When an agent supplies --temporary, the CLI shall request a temporary board.
test('T-U-12.9.01 board create accepts an explicit temporary lifetime', () => {
  expect(request(['create', 'Plan', '--temporary'])).toMatchObject({ args: { name: 'Plan', temporary: true } })
})
