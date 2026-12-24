// The overview activity line crosses to a window as a message beside its fixed
// English; the tool-row pieces come from the resources.
import { expect, test } from 'vitest'
import { describeToolActivity, shownActivity, shownFailureText, toolActivity, toolActivityMessage, waitingActivityRef } from './agentActivity'
import { cateActivityTemplates } from './agentActivityTemplates'
import { englishText, i18n, messageText } from './i18n'

test('a tool activity carries the message its English was made from, with only the parameters that message uses', () => {
  const read = toolActivityMessage('read', { path: '/work/a.md' }, '/work')
  expect(read).toStrictEqual({ activity: 'Reading a.md', activityKind: 'file', activityRef: { key: 'overview:activity.tool.read', params: { file: 'a.md' } } })
  expect(messageText(read.activityRef)).toBe('Reading a.md')
  expect(toolActivity('read', { path: '/work/a.md' }, '/work')).toStrictEqual({ activity: 'Reading a.md', activityKind: 'file' })
  expect(toolActivityMessage('unknown', { text: 'SECRET' }).activityRef).toStrictEqual({ key: 'overview:activity.tool.other', params: { tool: 'unknown' } })
  expect(toolActivityMessage('board_add', { board: 'Roadmap', text: 'SECRET' }).activityRef).toStrictEqual({ key: 'overview:activity.tool.board.update', params: { name: 'Roadmap' } })
  expect(toolActivityMessage('terminal_press', { key: 'Enter' })).toMatchObject({ activity: 'Pressing Enter', activityRef: { params: { keyName: 'Enter' } } })
  expect(toolActivityMessage('ask_user', { question: 'SECRET' })).toMatchObject({ activity: 'Waiting for your answer', activityRef: { params: {} } })
  // show_target: a file by its name; any other target is an id, never shown.
  expect(toolActivityMessage('show_target', { kind: 'file', id: '/work/docs/plan.md' })).toMatchObject({ activity: 'Showing plan.md', activityRef: { key: 'overview:activity.tool.showFile', params: { file: 'plan.md' } } })
  expect(toolActivityMessage('show_target', { kind: 'board', id: 'brd_SECRET' })).toMatchObject({ activity: 'Showing a panel', activityRef: { key: 'overview:activity.tool.show' } })
})

test('arguments are data: text that looks like a placeholder or a nested key is shown as typed', () => {
  expect(toolActivity('bash', { command: 'echo {{file}} $t(common:ok)' }).activity).toBe('Running echo {{file}} $t(common:ok)')
  expect(toolActivity('grep', { pattern: 7 }).activity).toBe('Searching for "7"')
})

test('the waiting line reads the same for every count', () => {
  expect([0, 1, 2].map(n => englishText(waitingActivityRef(n)))).toStrictEqual(['Waiting on 0 sub-agents', 'Waiting on 1 sub-agents', 'Waiting on 2 sub-agents'])
  expect(englishText(waitingActivityRef(1, 'a'))).toBe('Waiting on 1 sub-agents · a')
})

test('every table entry points at resources that exist, and each tool reads as it did', () => {
  for (const [name, entry] of Object.entries(cateActivityTemplates)) for (const key of [entry.template, entry.runningVerb, entry.doneVerb]) expect(i18n.exists(key), `${name}: ${key}`).toBe(true)
  const row = (name: string) => { const entry = cateActivityTemplates[name]; return [messageText({ key: entry.runningVerb }), messageText({ key: entry.doneVerb })] }
  expect(row('browser_close')).toStrictEqual(['Closing browser', 'Closed browser'])
  expect(row('board_comment')).toStrictEqual(['Commenting on', 'Commented on'])
  expect(row('lock_list')).toStrictEqual(['Listing', 'Listed locks'])
  expect(row('spawn_agent')).toStrictEqual(['Starting', 'Started'])
  expect(row('agent_wait')).toStrictEqual(['Waiting on', 'Heard from'])
  expect(toolActivity('browser_open', { url: 'https://example.com/a' }).activity).toBe('Browsing example.com')
  expect(toolActivity('board_edit').activity).toBe('Updating board')
  expect(toolActivity('todo_board').activity).toBe('Opening to-do board')
  expect(toolActivity('close_panel', { name: 'Notes' }).activity).toBe('Closing Notes')
  expect(toolActivity('terminal_type', { text: 'npm test' }).activity).toBe('Typing npm test')
})

test('row counts keep their wording for one, many and none', () => {
  const matches = (n: number) => describeToolActivity('grep', { pattern: 'x' }, { matches: Array(n).fill('m') }).meta
  expect([0, 1, 2].map(matches)).toStrictEqual(['0 matchs', '1 match', '2 matchs'])
  const changes = (n: number) => describeToolActivity('map_apply', {}, { changes: Array(n).fill({}) }).meta
  expect([0, 1, 3].map(changes)).toStrictEqual(['0 changes', '1 change', '3 changes'])
  const files = (n: number) => describeToolActivity('review_coding_agent', {}, { review: { files: Array(n).fill('f') } }).meta
  expect([0, 1, 2].map(files)).toStrictEqual(['0 changed files', '1 changed file', '2 changed files'])
  const agents = (n: number) => describeToolActivity('wait_for_coding_agents', { runIds: Array(n).fill('r') }, {}).subject
  expect([0, 1, 2].map(agents)).toStrictEqual(['0 coding agents', '1 coding agent', '2 coding agents'])
  expect(describeToolActivity('wait_for_coding_agents', { timeoutSeconds: 30 }, { timedOut: true }).meta).toBe('no change after 30s')
  expect(describeToolActivity('wait_for_coding_agents', {}, { runs: [{ id: 'a' }, { id: 'b' }], changedRunIds: ['a', 'b'] }).meta).toBe('2 changed state')
  expect(describeToolActivity('bash', { command: 'false' }, { exitCode: 2 })).toMatchObject({ runningVerb: 'Running', doneVerb: 'Ran', meta: 'exit 2' })
  expect(describeToolActivity('read', { path: 'a.ts', offset: 12 }).meta).toBe('L12')
  expect(describeToolActivity('read', { path: 'a.ts', offset: 12, limit: 4 }).meta).toBe('L12–15')
})

test('a workspace search gives its file count with and without the scope, so no card parses the text', () => {
  const search = (paths: string[], cursor?: string) => describeToolActivity('workspace_search', { query: 'q' }, { hits: paths.map(path => ({ path })), ...(cursor ? { cursor } : {}) })
  expect(search(['a'])).toMatchObject({ meta: 'workspace · 1 file', metaDetail: '1 file' })
  expect(search(['a', 'b'])).toMatchObject({ meta: 'workspace · 2 files', metaDetail: '2 files' })
  expect(search([])).toMatchObject({ meta: 'workspace · 0 files', metaDetail: '0 files' })
  expect(search(['a'], 'next')).toMatchObject({ meta: 'workspace · 1+ files', metaDetail: '1+ files' })
})

test('fallback subjects and joined subjects read as before', () => {
  expect(describeToolActivity('terminal_list').subject).toBe('Canvas terminals')
  expect(describeToolActivity('terminal_press', { key: 'Enter' }).subject).toBe('Canvas terminal · Enter')
  expect(describeToolActivity('board_add', { board: 'Roadmap', title: 'Ship' }).subject).toBe('Roadmap · Ship')
  expect(describeToolActivity('browser_click').subject).toBe('Browser page')
  expect(describeToolActivity('set_goal').subject).toBe('the goal')
  expect(describeToolActivity('ask_user').subject).toBe('the user')
  expect(describeToolActivity('stop_coding_agent').subject).toBe('coding agents')
  expect(describeToolActivity('board_list')).toMatchObject({ doneVerb: 'Listed', subject: 'boards' })
  expect(describeToolActivity('write', {})).toMatchObject({ runningVerb: 'Writing', doneVerb: 'Wrote', subject: 'file' })
})

test('a window shows the message when there is one and the text as it came otherwise', () => {
  expect(shownActivity({ activity: 'Reading a.md', activityRef: { key: 'overview:activity.thinking' } })).toBe('Thinking')
  expect(shownActivity({ activity: 'Which folder?' })).toBe('Which folder?')
  expect(shownActivity({ activity: null })).toBeNull()
  expect(shownActivity(undefined)).toBeNull()
  expect(shownFailureText({ source: 'turn-error', text: 'boom' })).toBe('boom')
  expect(shownFailureText({ source: 'turn-error', text: 'Agent failed', textRef: { key: 'overview:activity.failed' } })).toBe('Agent failed')
})

test('board and map summaries: the to-do verb follows created, columns read by name, map changes count events', () => {
  const board = { id: 'brd_1', name: 'Research to-do', columns: [{ id: 'to-do', name: 'To-do' }, { id: 'in-flight', name: 'In flight' }] }
  expect(describeToolActivity('todo_board', {}, { ok: true, board, created: true })).toMatchObject({ doneVerb: 'Created to-do board', subject: 'Research to-do' })
  expect(describeToolActivity('todo_board', {}, { ok: true, board, created: false })).toMatchObject({ doneVerb: 'Opened to-do board', runningVerb: 'Opening to-do board' })
  expect(describeToolActivity('board_move', { card: 'crd_1', column: 'in-flight' }, { ok: true, board, card: { id: 'crd_1', title: 'X', status: 'in-flight' } }).meta).toBe('In flight')
  expect(describeToolActivity('map_changes', { map: 'm' }, { ok: true, map: { id: 'm', name: 'Map' }, events: [{}, {}] }).meta).toBe('2 changes')
})
