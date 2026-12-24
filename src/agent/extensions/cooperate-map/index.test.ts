import { afterEach, expect, vi, test } from 'vitest'
import register, { MAP_SECTION, resourceSection } from './index'
function registered() { const tools: any[] = []; register({ registerTool: (tool: unknown) => tools.push(tool), on: () => {} } as never); return tools }
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
test('T-U-5B.2.94 eight lifecycle and node tools call authenticated map methods and preserve results', async () => {
  const tools = registered(); expect(tools.map(tool => tool.name)).toStrictEqual(['map_create', 'map_list', 'map_join', 'map_relocate', 'map_read', 'map_search', 'map_apply', 'map_changes'])
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const result = { ok: true, applied: 1, marker: 'mark_1' }
  const fetcher = vi.fn(async () => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
  for (const tool of tools) {
    const args = { map: 'map_123abc' }; const signal = new AbortController().signal
    expect((await tool.execute('tool', args, signal)).details).toStrictEqual(result)
    expect(fetcher).toHaveBeenLastCalledWith('http://localhost/invoke', expect.objectContaining({ headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `cate.map.${tool.name.slice(4)}`, args }), signal }))
  }
})
test('T-U-5B.2.95 apply schema has exactly eight shapes and no delete, preserving explicit prepend', () => {
  const schemas = registered().find(tool => tool.name === 'map_apply').parameters.properties.ops.items.anyOf
  expect(schemas.map((schema: any) => schema.properties.op.const)).toStrictEqual(['add', 'edit', 'move', 'comment', 'link', 'unlink', 'archive', 'restore'])
  expect(schemas[0].properties.after.anyOf).toContainEqual({ type: 'null' })
})
test('T-U-5B.2.96 work-tracking vocabulary never enters tool names or schemas', () => {
  expect(JSON.stringify(registered().map(({ name, parameters }) => ({ name, parameters })))).not.toMatch(/assign|setBlocked|next|\bwip\b|terminal/)
})

import { Value } from 'typebox/value'
test.each(['add', 'edit'])('T-U-5B.2.95 actual apply schema accepts empty and whitespace %s titles while requiring string titles and references', operation => {
  const schema = registered().find(tool => tool.name === 'map_apply').parameters
  for (const title of ['', '   ']) expect(Value.Check(schema, { ops: [operation === 'add' ? { op: 'add', parent: null, title } : { op: 'edit', id: 'nod_123456', title }] })).toBe(true)
  for (const op of [{ op: 'add', parent: null }, { op: 'add', parent: null, title: 3 }, { op: 'add', parent: '', title: '' }, { op: 'edit', id: '', title: '' }, { op: 'edit', id: 'nod_123456', title: null }]) expect(Value.Check(schema, { ops: [op] })).toBe(false)
})

test('validates lifecycle arguments and keeps approval semantics explicit', () => {
  const tools = registered()
  const schema = (name: string) => tools.find(tool => tool.name === name).parameters
  expect(Value.Check(schema('map_create'), { name: 'Research', visibility: 'private' })).toBe(true)
  expect(Value.Check(schema('map_create'), { name: '' })).toBe(false)
  expect(Value.Check(schema('map_create'), { name: 'Research', visibility: 'public' })).toBe(false)
  expect(Value.Check(schema('map_list'), { archived: true })).toBe(true)
  expect(Value.Check(schema('map_join'), { map: 'map_123abc', narrative: 'Add evidence' })).toBe(true)
  for (const args of [{ map: 'Research' }, { map: '', narrative: 'Add evidence' }, { map: 'Research', narrative: '' }]) {
    expect(Value.Check(schema('map_join'), args)).toBe(false)
  }
  expect(tools.find(tool => tool.name === 'map_join').description).toContain('success does not grant membership')
  expect(tools.find(tool => tool.name === 'map_apply').description).toContain('Cannot create a map')
})

test('T-U-092 a map call the host refuses reaches Pi as a failed call, with the refusal as its text; a success is unchanged', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const apply = registered().find(tool => tool.name === 'map_apply')
  const refusal = { ok: false, code: 'no-such-map', message: 'Map not found' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: refusal }) })))
  // Pi records a thrown tool as isError, with the message as the tool's text.
  await expect(apply.execute('call-1', { map: 'map_123abc', ops: [{ op: 'add', parent: null, title: 'Bugs' }] }, new AbortController().signal)).rejects.toThrow(JSON.stringify({ ...refusal, action: 'map_apply' }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(apply.execute('call-2', { ops: [{ op: 'add', parent: null, title: 'Bugs' }] }, new AbortController().signal)).rejects.toThrow('host-unavailable')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, applied: 1 } }) })))
  await expect(apply.execute('call-3', { ops: [{ op: 'add', parent: null, title: 'Bugs' }] }, new AbortController().signal)).resolves.toStrictEqual({ content: [{ type: 'text', text: '{"ok":true,"applied":1}' }], details: { ok: true, applied: 1 } })
})

function sectionHook(register: (pi: never) => void, active: string[]) {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as never)
  return hooks.get('before_agent_start')!
}

test('T-U-12.D2.03 appends the Maps section, merged from the old guidelines, only when a map tool is active', async () => {
  expect(registered().every(tool => tool.promptGuidelines === undefined)).toBe(true)
  await expect(sectionHook(register as never, ['read', 'board_read'])({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  const prompt = (await sectionHook(register as never, ['map_read'])({ systemPrompt: 'Base' }))!.systemPrompt
  expect(prompt).toBe(`Base\n\n${MAP_SECTION}`)
  for (const text of ['`map_create`', '`map_list`', '`map_join`', 'approval is pending, not access', 'without polling or asking again', 'metadata, not its contents', '`map_apply`, which edits an existing map and cannot create one', 'an open map does not imply a board', 'report the missing capability']) expect(MAP_SECTION).toContain(text)
})

test('T-U-12.2.R6.03 map_create takes a description; the board and map list is appended here only when no board tool is active', async () => {
  const create = registered().find(tool => tool.name === 'map_create')
  expect(create.parameters.properties.description).toMatchObject({ type: 'string', maxLength: 500 })
  expect(create.description).toContain('description')
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const items = [{ kind: 'map', id: 'map_aaaaaa', name: 'Outline', description: 'Report outline' }, { kind: 'board', id: 'brd_bbbbbb', name: 'Plan' }]
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ json: async () => ({ result: { ok: true, items, total: 2 } }) }))
  vi.stubGlobal('fetch', fetcher)
  const prompt = (await sectionHook(register as never, ['map_read', 'map_apply'])({ systemPrompt: 'Base' }))!.systemPrompt
  expect(prompt).toBe(`Base\n\n${MAP_SECTION}\n\n## Boards and maps\n\n- Map: Outline (map_aaaaaa): Report outline\n- Board: Plan (brd_bbbbbb)\n\nUse \`board_list\` or \`map_list\` for others.`)
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toStrictEqual({ method: 'cate.board.resources', args: {} })
  fetcher.mockClear()
  expect((await sectionHook(register as never, ['map_read', 'board_show'])({ systemPrompt: 'Base' }))!.systemPrompt).toBe(`Base\n\n${MAP_SECTION}`)
  expect(fetcher).not.toHaveBeenCalled()
  expect(resourceSection({ ok: true, items: [] })).toBeUndefined()
  expect(resourceSection(null)).toBeUndefined()
})

test('map_apply accepts positional single and group moves and rejects ambiguous selectors', () => {
  const schema = registered().find(tool => tool.name === 'map_apply').parameters
  for (const op of [{ op: 'move', id: 'A', position: 2 }, { op: 'move', ids: ['B', 'A'], parent: null, position: 'top', ifVersions: { B: 'hash' } }, { op: 'move', id: 'A', parent: 'B', after: null }]) expect(Value.Check(schema, { ops: [op] })).toBe(true)
  for (const op of [{ op: 'move', ids: [], position: 'top' }, { op: 'move', id: 'A', ids: ['B'], position: 2 }, { op: 'move', id: 'A' }, { op: 'move', id: 'A', after: null, position: 2 }, { op: 'move', ids: ['A'], after: null }]) expect(Value.Check(schema, { ops: [op] })).toBe(false)
})

test('map_relocate requires map and path and accepts only supported visibility values', () => {
  const tool = registered().find(tool => tool.name === 'map_relocate')
  for (const visibility of [undefined, 'private', 'workspace']) expect(Value.Check(tool.parameters, { map: 'Research', path: 'docs/research', ...(visibility ? { visibility } : {}) })).toBe(true)
  for (const args of [{ map: 'Research' }, { path: 'docs/research' }, { map: '', path: 'docs/research' }, { map: 'Research', path: '' }, { map: 'Research', path: 'docs/research', visibility: 'public' }]) expect(Value.Check(tool.parameters, args)).toBe(false)
  expect(tool.description).toContain('owner')
  expect(MAP_SECTION).toContain('`map_relocate`')
})
