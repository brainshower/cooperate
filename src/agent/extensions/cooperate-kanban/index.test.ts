// Test Plans: phase-5-multi-agent-research §4.1, map-panel §4.1.19
import { afterEach, expect, it, vi, test } from 'vitest'
import register, { boardLine, boardSection, resourceSection } from './index'
import { readFileSync } from 'node:fs'
const mapping = { board_create: 'create', board_list: 'list', board_show: 'show', board_read: 'readCard', board_changes: 'changes', board_history: 'history', board_add: 'add', board_edit: 'edit', board_move: 'move', board_reorder: 'reorder', board_assign: 'assign', board_comment: 'comment', board_link: 'link', board_unlink: 'unlink', board_set_blocked: 'setBlocked', board_archive: 'archive', board_restore: 'restore', board_next: 'next', board_join: 'join', todo_board: 'todo' }
function registered() { const tools: any[] = []; register({ registerTool: (tool: unknown) => tools.push(tool), on: () => {} } as never); return tools }
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
test('T-U-5.1.50 registers the prescribed board tools plus the Phase 5B.3 changes tool (REQ-056) with role and research-log guidance', () => {
  const tools = registered(); expect(tools.map(tool => tool.name)).toStrictEqual(Object.keys(mapping))
  expect(tools.find(tool => tool.name === 'board_add').description).toContain('Non-owner participants hold cards they add without assign')
  expect(tools.find(tool => tool.name === 'board_next').description).toContain('Claim')
  expect(tools.find(tool => tool.name === 'board_show').description).toContain('without claiming')
  expect(tools.find(tool => tool.name === 'board_assign').description).toContain('Never assign work to a peer')
  expect(tools.find(tool => tool.name === 'board_comment').description).toContain('research log')
  expect(tools.find(tool => tool.name === 'board_join').description).toContain('success does not grant membership')
  expect(tools.find(tool => tool.name === 'board_join').parameters.required).toStrictEqual(['board', 'narrative'])
  // Phase 12 D2: Pi drops promptGuidelines under --system-prompt; the guidance is the appended section.
  expect(tools.every(tool => tool.promptGuidelines === undefined)).toBe(true)
  const section = boardSection('line', false)
  expect(section).toContain('`board_next` claims the next unassigned card and `board_show` surveys without claiming; your role says which to use')
  expect(section).toContain('Never use `board_assign` to hand work to a peer')
  expect(section).toContain('Comments are the research log')
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  expect(source.match(/import[^\n]*pi-coding-agent[^\n]*/g)).toStrictEqual(["import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'"])
})
test.each(Object.entries(mapping))('%s calls its authenticated host operation and preserves coded results', async (name, operation) => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'test-token')
  const result = { ok: false, code: 'not-participant', message: 'Join first' }
  const fetcher = vi.fn(async (): Promise<{ json: () => Promise<{ result: unknown }> }> => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal; const args = { board: 'brd_123abc' }
  // A refusal is a failed call to Pi (thrown), carrying the same coded JSON as its text, naming the tool.
  await expect(registered().find(tool => tool.name === name).execute('tool', args, signal)).rejects.toThrow(JSON.stringify({ ...result, action: name }))
  expect(fetcher).toHaveBeenCalledWith('http://localhost:1234/invoke', expect.objectContaining({ headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `cate.board.${operation}`, args }), signal }))
  const ok = { ok: true, card: { id: 'crd_1' } }
  fetcher.mockImplementation(async () => ({ json: async () => ({ result: ok }) }))
  const value = await registered().find(tool => tool.name === name).execute('tool', args, signal)
  expect(value.details).toStrictEqual(ok); expect(JSON.parse(value.content[0].text)).toStrictEqual(ok)
})
test('reports unavailable host as a failed tool call', async () => {
  vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '')
  await expect(registered()[0].execute('tool', {})).rejects.toThrow('"code":"no-actor"')
})

test('T-U-5B.1.83 / T-U-5B.1.86 removes obsolete fields and registers detail/history', () => {
  const tools = registered(); expect(tools.map(t => t.name)).toContain('board_read'); expect(tools.map(t => t.name)).toContain('board_history')
  for (const tool of tools) { expect(tool.parameters.properties).not.toHaveProperty('priority'); expect(tool.parameters.properties).not.toHaveProperty('tags') }
})

function hooked(active: string[]) {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as never)
  return hooks.get('before_agent_start')!
}

test('T-U-12.D2.01 appends the Boards section only when a board tool is active, naming the to-do board the host reports', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'test-token')
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ json: async () => ({ result: { ok: true, scope: 'chat', board: { id: 'brd_abc123', name: 'Ada to-do' } } }) }))
  vi.stubGlobal('fetch', fetcher)
  await expect(hooked(['read', 'map_read'])({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  expect(fetcher).not.toHaveBeenCalled()
  const result = await hooked(['board_show'])({ systemPrompt: 'Base' })
  expect(result!.systemPrompt.startsWith('Base\n\n## Boards\n\nYour to-do board: Ada to-do (brd_abc123).')).toBe(true)
  // The section only reports; it never creates a board.
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toStrictEqual({ method: 'cate.board.todo', args: { create: false } })
  expect(result!.systemPrompt).toContain('Use it rather than `board_create` for your own tasks')
})

test('T-U-12.D5.01 names the board for each case and survives an unreachable host', async () => {
  expect(boardLine({ ok: true, scope: 'chat', board: null }, false)).toBe('You have no to-do board yet. `todo_board` creates it the first time you need one.')
  expect(boardLine({ ok: true, scope: 'inherited', board: { id: 'brd_1', name: 'Lead to-do' } }, true)).toBe('Your to-do board: Lead to-do (brd_1). It belongs to the agent that spawned you; cards you add are yours to move.')
  expect(boardLine({ ok: true, scope: 'inherited', board: null }, true)).toBe('The agent that spawned you has no to-do board. Do not create one.')
  expect(boardLine({ ok: true, scope: 'voice', board: { id: 'brd_2', name: 'Voice to-do' } }, false)).toContain('Every voice conversation in this workspace shares it.')
  expect(boardLine(null, false)).toBe('`todo_board` returns your to-do board, creating it the first time you need one.')
  expect(boardSection('x', true)).toContain('`todo_board` returns the board and never creates one')
  expect(boardSection('x', true)).not.toContain('creating it the first time')
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'test-token')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
  const result = await hooked(['todo_board'])({ systemPrompt: 'Base' })
  expect(result!.systemPrompt).toContain('`todo_board` returns your to-do board, creating it the first time you need one.')
  vi.stubEnv('COOPERATE_ALLOWED_TOOLS', '["board_*"]')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, scope: 'inherited', board: { id: 'brd_1', name: 'Lead to-do' } } }) })))
  expect((await hooked(['board_read', 'todo_board'])({ systemPrompt: 'Base' }))!.systemPrompt).toContain('Your to-do board: Lead to-do (brd_1). It belongs to the agent that spawned you')
})

test('T-U-12.2.R6.04 board_create takes a description, and the Boards section is followed by the boards and maps the host lists', async () => {
  const create = registered().find(tool => tool.name === 'board_create')
  expect(create.parameters.properties.description).toMatchObject({ type: 'string', maxLength: 500 })
  expect(create.description).toContain('description that says what it is for')
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'test-token')
  const items = [{ kind: 'board', id: 'brd_aaaaaa', name: 'Sources', description: 'Sources to verify' }, { kind: 'map', id: 'map_bbbbbb', name: 'Outline' }]
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => ({ json: async () => ({ result: JSON.parse(String(init.body)).method === 'cate.board.resources'
    ? { ok: true, items, total: 2 } : { ok: true, scope: 'chat', board: { id: 'brd_cccccc', name: 'Ada to-do' } } }) }))
  vi.stubGlobal('fetch', fetcher)
  const prompt = (await hooked(['board_show'])({ systemPrompt: 'Base' }))!.systemPrompt
  expect(prompt).toContain('Your to-do board: Ada to-do (brd_cccccc).')
  expect(prompt.endsWith('\n\n## Boards and maps\n\n- Board: Sources (brd_aaaaaa): Sources to verify\n- Map: Outline (map_bbbbbb)\n\nUse `board_list` or `map_list` for others.')).toBe(true)
  expect(fetcher.mock.calls.map(call => JSON.parse(String(call[1].body)))).toStrictEqual([{ method: 'cate.board.todo', args: { create: false } }, { method: 'cate.board.resources', args: {} }])
  // An empty list or an unreachable host leaves the section out.
  expect(resourceSection({ ok: true, items: [] })).toBeUndefined()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
  expect((await hooked(['board_show'])({ systemPrompt: 'Base' }))!.systemPrompt).not.toContain('## Boards and maps')
})

test('board_move accepts positional single and group moves and rejects ambiguous selectors', async () => {
  const { Value } = await import('typebox/value')
  const schema = registered().find(tool => tool.name === 'board_move').parameters
  for (const args of [{ card: 'A', position: 2 }, { cards: ['B', 'A'], column: 'Done', position: 'top' }, { card: 'A', column: 'Done' }]) expect(Value.Check(schema, args)).toBe(true)
  for (const args of [{ cards: [], position: 'top' }, { card: 'A', cards: ['B'], position: 2 }, { card: 'A' }, { cards: ['A'], position: 0 }]) expect(Value.Check(schema, args)).toBe(false)
})
