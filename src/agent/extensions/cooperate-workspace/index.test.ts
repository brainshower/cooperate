import { afterEach, expect, it, vi, test } from 'vitest'
import { Value } from 'typebox/value'
import register, { CHAT_SEARCH_SECTION, WORKSPACE_SECTION, WORKSPACE_TOOL_NAMES } from './index'
import { activityTemplates } from './activity'
import { workerToolNames } from '../cooperate-team/index'
import { makeTestTemp } from '../../../test/testTempFolder'

function registered() { const tools: any[] = []; register({ registerTool: (tool: unknown) => tools.push(tool), on: () => {} } as never); return tools }
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

test('T-U-12.1.W1.01 registers the three workspace tools, each forwarding its arguments to the existing host method with the agent token', async () => {
  const tools = registered()
  expect(tools.map(tool => tool.name)).toStrictEqual(['show_target', 'workspace_search', 'workspace_read', 'workspace_outline'])
  expect(WORKSPACE_TOOL_NAMES).toStrictEqual(tools.slice(1).map(tool => tool.name))
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['workspace_search', { query: 'late payment', mode: 'literal', includes: ['*.pdf'], cursor: '20', limit: 10 }, 'cate.workspace.search'],
    ['workspace_read', { path: 'docs/contract.pdf', section: 'p2' }, 'cate.workspace.read'],
    ['workspace_outline', { path: 'docs/contract.pdf' }, 'cate.workspace.outline'],
    ['show_target', { kind: 'board', id: 'brd_123456', itemId: 'crd_123456' }, 'cate.show'],
  ]
  for (const [name, args, method] of cases) {
    const result = { ok: true, method }
    const fetcher = vi.fn(async () => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    const output = await tools.find(tool => tool.name === name).execute('call', args, signal)
    expect(output.details).toStrictEqual(result)
    expect(JSON.parse(output.content[0].text)).toStrictEqual(result)
    expect(fetcher).toHaveBeenCalledWith('http://localhost/invoke', { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }), signal })
  }
})

test('T-U-12.1.W1.02 a host refusal or failure reaches Pi as a failed call; no host connection fails without a request', async () => {
  const search = registered().find(tool => tool.name === 'workspace_search')
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  await expect(search.execute('a', { query: 'x' }, new AbortController().signal)).rejects.toThrow('no-actor')
  expect(fetcher).not.toHaveBeenCalled()
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const refusal = { error: 'Workspace read is disabled in Cate Global Settings → Terminal agents', method: 'cate.workspace.search' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: refusal }) })))
  await expect(search.execute('b', { query: 'x' }, new AbortController().signal)).rejects.toThrow(JSON.stringify({ ok: false, code: 'tool-error', message: refusal.error, action: 'workspace_search', method: refusal.method }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(search.execute('c', { query: 'x' }, new AbortController().signal)).rejects.toThrow('host-unavailable')
})

test('T-U-12.1.W1.03 workspace_read gives the model the text once: section entries keep handle and label, not a second copy of the text', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const result = { sourcePath: '/ws/contract.pdf', format: 'pdf', text: 'Penalty clause', sections: [{ section: 'p2', label: 'p. 2', kind: 'page', text: 'Penalty clause', startLine: 1, endLine: 1 }] }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result }) })))
  const output = await registered().find(tool => tool.name === 'workspace_read').execute('r', { path: 'contract.pdf', section: 'p2' }, new AbortController().signal)
  expect(output.details).toStrictEqual(result)
  expect(JSON.parse(output.content[0].text)).toStrictEqual({ ...result, sections: [{ section: 'p2', label: 'p. 2', kind: 'page', startLine: 1, endLine: 1 }] })
  expect(output.content[0].text.match(/Penalty clause/g)).toHaveLength(1)
})

test('T-U-12.1.W1.04 schemas accept the four modes and paging, and reject empty queries and paths', () => {
  const schema = (name: string) => registered().find(tool => tool.name === name).parameters
  for (const mode of ['rank', 'literal', 'regex', 'filename']) expect(Value.Check(schema('workspace_search'), { query: 'q', mode })).toBe(true)
  expect(Value.Check(schema('workspace_search'), { query: 'q', mode: 'fuzzy' })).toBe(false)
  expect(Value.Check(schema('workspace_search'), { query: '' })).toBe(false)
  expect(Value.Check(schema('workspace_search'), { query: 'q', cursor: '20', limit: 50, includes: ['*.pdf'], excludes: ['drafts/**'] })).toBe(true)
  expect(Value.Check(schema('workspace_read'), { path: 'a.pdf' })).toBe(true)
  expect(Value.Check(schema('workspace_read'), { path: '' })).toBe(false)
  expect(Value.Check(schema('workspace_outline'), { path: 'a.pdf' })).toBe(true)
  for (const name of WORKSPACE_TOOL_NAMES) expect(activityTemplates[name as keyof typeof activityTemplates].template).toBeTruthy()
})

function sectionHook(active: string[]) {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as never)
  return hooks.get('before_agent_start')!
}

test('T-U-12.1.W7.01 appends ## Workspace files only when a workspace tool is active, with the outline-vs-read choice and the read/grep/find rule workers need', async () => {
  await expect(sectionHook(['read', 'grep', 'map_read'])({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  for (const name of WORKSPACE_TOOL_NAMES) {
    expect((await sectionHook([name])({ systemPrompt: 'Base' }))!.systemPrompt).toBe(`Base\n\n${WORKSPACE_SECTION}`)
  }
  expect(WORKSPACE_SECTION.startsWith('## Workspace files\n')).toBe(true)
  for (const text of ['`rank`', '`literal`', '`regex`', '`filename`', '`workspace_outline` first', 'with the hit\'s `path` and `section`', 'without `section`', '`cursor`', 'this workspace only', '`cooperate search` searches the web']) expect(WORKSPACE_SECTION).toContain(text)
  // Workers never see SYSTEM.md, so the section carries the read/grep/find rule too.
  expect(WORKSPACE_SECTION).toContain('`read`, `grep` and `find` cannot see inside PDF and Office documents')
})

test('T-U-12.1.W3.01 a researcher, planner or writer allowlist keeps the workspace tools; a role without them does not get them', () => {
  const all = ['read', 'grep', 'find', 'ls', 'bash', ...WORKSPACE_TOOL_NAMES, 'map_read', 'board_read']
  for (const role of ['researcher', 'planner', 'writer']) {
    const allowlist = ['read', 'grep', 'find', 'ls', 'workspace_search', 'workspace_read', 'workspace_outline', role === 'planner' ? 'spawn_agent' : 'board_*']
    expect(workerToolNames(all, JSON.stringify(allowlist)), role).toStrictEqual(expect.arrayContaining(WORKSPACE_TOOL_NAMES))
    expect(workerToolNames(all, JSON.stringify(allowlist), 'map'), `${role} map handoff`).toStrictEqual(expect.arrayContaining(WORKSPACE_TOOL_NAMES))
  }
  expect(workerToolNames(all, JSON.stringify(['read']))).toStrictEqual(['read'])
})

test('T-U-013 workspace_search takes kinds and includeArchived and forwards them; an unknown kind is refused by the schema', async () => {
  const search = registered().find(tool => tool.name === 'workspace_search')
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['board', 'map'], includeArchived: true })).toBe(true)
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['card'] })).toBe(false)
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: [] })).toBe(false)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const fetcher = vi.fn(async () => ({ json: async () => ({ result: { hits: [] } }) })); vi.stubGlobal('fetch', fetcher)
  await search.execute('call', { query: 'vendor', kinds: ['map'], includeArchived: true }, new AbortController().signal)
  expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toStrictEqual({ method: 'cate.workspace.search', args: { query: 'vendor', kinds: ['map'], includeArchived: true } })
})

test('T-U-014 the guide tells Pi that boards and maps are searched, what item means, and how to follow up', () => {
  for (const phrase of ['Kanban boards', 'knowledge maps', '`item`', '`board_*`', '`map_*`', '`kinds`', '`includeArchived: true`']) expect(WORKSPACE_SECTION).toContain(phrase)
  for (const phrase of ['`stats.indexing`', 'search again shortly', '`stats.onlineOnly`']) expect(WORKSPACE_SECTION).toContain(phrase)
})

test('artifacts are found by label whether or not chats can be searched: the guide always says so', () => {
  const search = registered().find(tool => tool.name === 'workspace_search')
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['artifact'] })).toBe(true)
  for (const phrase of ['artifacts by their label', '`artifact` field', '`artifact_open`']) expect(WORKSPACE_SECTION).toContain(phrase)
  expect(CHAT_SEARCH_SECTION).not.toContain('artifact')
})

test('T-U-015 chats can be searched and read; the guide mentions chats only when the workspace allows it', async () => {
  const search = registered().find(tool => tool.name === 'workspace_search')
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['chat'] })).toBe(true)
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['chats'] })).toBe(false)
  const read = registered().find(tool => tool.name === 'workspace_read')
  expect(Value.Check(read.parameters, { path: '/ws/.cooperate/chats/abc', section: 'p000004' })).toBe(true)
  for (const phrase of ['past chats', '`chat` field', '`kinds: ["chat"]`', 'three before and after']) expect(CHAT_SEARCH_SECTION).toContain(phrase)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  for (const enabled of [true, false]) {
    const fetcher = vi.fn(async () => ({ json: async () => ({ result: { enabled } }) })); vi.stubGlobal('fetch', fetcher)
    const prompt = (await sectionHook(['workspace_search'])({ systemPrompt: 'Base' }))!.systemPrompt
    expect(prompt).toBe(enabled ? `Base\n\n${WORKSPACE_SECTION}\n${CHAT_SEARCH_SECTION}` : `Base\n\n${WORKSPACE_SECTION}`)
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toStrictEqual({ method: 'cate.workspace.chatSearch', args: {} })
  }
  // The host cannot be reached: no chat guidance.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  expect((await sectionHook(['workspace_search'])({ systemPrompt: 'Base' }))!.systemPrompt).toBe(`Base\n\n${WORKSPACE_SECTION}`)
})

test('T-U-136 workspace_search hits in an extension\'s data carry item { id, extension, kind } and record, as the search itself returns them', async () => {
  // The hit is the search's own: the index reads a real item folder and the main process names it.
  const [fs, path, { rgPath }, { workspaceSearch }, { enrichExtensionHits }] = await Promise.all([import('node:fs/promises'), import('node:path'), import('@vscode/ripgrep'),
    import('../../../runtime/workspaceSearch'), import('../../../main/search/extensionSearchScope')])
  const root = await fs.realpath(makeTestTemp('workspace-tool-'))
  try {
    const folder = '.cooperate/extensions/sticky-board/vendor-renewal'
    await fs.mkdir(path.join(root, folder, 'records'), { recursive: true })
    await fs.writeFile(path.join(root, folder, 'item.yaml'), 'id: itm_aaaaaa\nextension: sticky-board\nkind: board\nname: Vendor renewal\narchivedAt: null\n')
    await fs.writeFile(path.join(root, folder, 'records', 'note_aaaaaa.md'), '---\nkind: note\nid: note_aaaaaa\ncolor: yellow\n---\nCall Northwind about the renewal terms\n')
    const found = await workspaceSearch(root, { query: 'northwind', itemFolders: [{ path: folder, kind: 'extension' }] }, { rgPath, exclusions: [], validate: file => fs.realpath(file) })
    const result = await enrichExtensionHits(found, id => id === 'sticky-board' ? { name: 'Sticky Board', icon: 'note', removed: false, recordLabel: () => 'note', kindLabel: () => 'board' } : undefined)
    vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result }) })))
    const search = registered().find(tool => tool.name === 'workspace_search')
    const answer = await search.execute('call', { query: 'northwind' }, new AbortController().signal)
    const seen = JSON.parse(answer.content[0].text) as { hits: Array<Record<string, any>>; kindCounts: Record<string, number>; extensions: unknown[] }
    expect(seen.hits).toHaveLength(1)
    expect(seen.hits[0]).toMatchObject({ item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', recordKind: 'note', summary: 'Call Northwind about the renewal terms', part: 'body' }, record: 'note_aaaaaa', sectionLabel: 'note · Vendor renewal' })
    expect(seen.hits[0].snippet).toContain('Northwind')
    expect(seen.kindCounts.extension).toBe(1)
    expect(seen.extensions).toStrictEqual([{ id: 'sticky-board', count: 1, name: 'Sticky Board', icon: 'note' }])
    expect(answer.details).toStrictEqual(result)

    // The item itself, found by its own name: item { id, extension, kind, name } and no record. The x of a note is not found.
    const config = { rgPath, exclusions: [], validate: (file: string) => fs.realpath(file) }
    await fs.writeFile(path.join(root, folder, 'records', 'note_bbbbbb.md'), '---\nkind: note\nid: note_bbbbbb\nx: 7341\n---\nSecond note\n')
    const named = await enrichExtensionHits(await workspaceSearch(root, { query: 'vendor', itemFolders: [{ path: folder, kind: 'extension' }] }, config),
      id => id === 'sticky-board' ? { name: 'Sticky Board', icon: 'note', removed: false, recordLabel: () => 'note', kindLabel: () => 'board' } : undefined)
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: named }) })))
    const byName = JSON.parse((await search.execute('call', { query: 'vendor' }, new AbortController().signal)).content[0].text) as { hits: Array<Record<string, any>>; kindCounts: Record<string, number>; extensions: unknown[] }
    expect(byName.hits).toHaveLength(1)
    expect(byName.hits[0]).toMatchObject({ item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', part: 'name' }, sectionLabel: 'board' })
    expect(byName.hits[0]).not.toHaveProperty('record')
    expect(byName.hits[0].item).not.toHaveProperty('recordKind')
    expect(byName.kindCounts.extension).toBe(1)
    expect(byName.extensions).toStrictEqual([{ id: 'sticky-board', count: 1, name: 'Sticky Board', icon: 'note' }])
    expect((await workspaceSearch(root, { query: '7341', itemFolders: [{ path: folder, kind: 'extension' }] }, config)).hits).toStrictEqual([])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('T-U-136 an extension\'s item whose kind is "board" is told from a Kanban board by its fields: extension and no container, against container and no extension', async () => {
  const [fs, path, { rgPath }, { workspaceSearch }, { writeBoard }] = await Promise.all([import('node:fs/promises'), import('node:path'), import('@vscode/ripgrep'),
    import('../../../runtime/workspaceSearch'), import('../../../runtime/workspaceSearch/boardMapFolders.test-support')])
  const root = await fs.realpath(makeTestTemp('workspace-tool-'))
  try {
    const folder = '.cooperate/extensions/sticky-board/vendor-renewal'
    await fs.mkdir(path.join(root, folder, 'records'), { recursive: true })
    await fs.writeFile(path.join(root, folder, 'item.yaml'), 'id: itm_aaaaaa\nextension: sticky-board\nkind: board\nname: Vendor renewal\narchivedAt: null\n')
    await fs.writeFile(path.join(root, folder, 'records', 'note_aaaaaa.md'), '---\nkind: note\nid: note_aaaaaa\n---\nAsk the vendor for terms\n')
    await writeBoard(root, '.cooperate/boards/q4', { id: 'brd_aaaaaa', name: 'Vendor board' }, [{ id: 'crd_aaaaaa', title: 'Chase the vendor', status: 'to-do' }])
    const itemFolders = [{ path: folder, kind: 'extension' as const }, { path: '.cooperate/boards/q4', kind: 'board' as const }]
    const config = { rgPath, exclusions: [], validate: (file: string) => fs.realpath(file) }
    const search = (kinds?: Array<'board' | 'extension'>) => workspaceSearch(root, { query: 'vendor', itemFolders, limit: 100, ...(kinds ? { kinds } : {}) }, config)
    const marks = (hits: Array<{ item?: object }>) => hits.map(hit => ({ extension: !!hit.item && 'extension' in hit.item, container: !!hit.item && 'container' in hit.item, kind: (hit.item as { kind?: string } | undefined)?.kind }))

    const all = await search()
    expect(all.kindCounts).toMatchObject({ board: 2, extension: 2 })
    // Both a Kanban board and the extension's item say kind "board": the kind alone does not tell them apart.
    expect(marks(all.hits).filter(mark => mark.kind === 'board')).toStrictEqual(expect.arrayContaining([{ extension: true, container: false, kind: 'board' }, { extension: false, container: true, kind: 'board' }]))
    // Every hit has exactly one of the two marks.
    for (const mark of marks(all.hits)) expect(mark.extension, JSON.stringify(mark)).toBe(!mark.container)
    expect(marks((await search(['extension'])).hits)).toStrictEqual([{ extension: true, container: false, kind: 'board' }, { extension: true, container: false, kind: 'board' }])
    expect(marks((await search(['board'])).hits).map(({ extension, container }) => ({ extension, container }))).toStrictEqual([{ extension: false, container: true }, { extension: false, container: true }])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
  // The guide and the tool's own description say so.
  expect(WORKSPACE_SECTION).toContain('Tell an extension hit from a board or map hit by its fields, never by `item.kind`')
  expect(WORKSPACE_SECTION).toContain('always has `extension` (the extension\'s id) and never `container`')
  expect(WORKSPACE_SECTION).toContain('always has `container` and never `extension`')
  expect(WORKSPACE_SECTION).toContain('never `board_*` or `map_*`')
  expect(registered().find(tool => tool.name === 'workspace_search').description).toContain('The extension field is what marks an extension\'s hit')
})

test('T-U-136 workspace_search takes the extension kind and a list of extensions and forwards them; the guide says what an extension hit holds and how to follow it', async () => {
  const search = registered().find(tool => tool.name === 'workspace_search')
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['extension'], extensions: ['sticky-board'], includeArchived: true })).toBe(true)
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['extension'], extensions: [] })).toBe(false)
  expect(Value.Check(search.parameters, { query: 'vendor', kinds: ['sticky-board'] })).toBe(false)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const fetcher = vi.fn(async () => ({ json: async () => ({ result: { hits: [] } }) })); vi.stubGlobal('fetch', fetcher)
  await search.execute('call', { query: 'vendor', kinds: ['extension'], extensions: ['sticky-board'] }, new AbortController().signal)
  expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toStrictEqual({ method: 'cate.workspace.search', args: { query: 'vendor', kinds: ['extension'], extensions: ['sticky-board'] } })
  expect(WORKSPACE_SECTION).toContain('`item` field with the item\'s `id`, its `extension` and its `kind`')
  expect(WORKSPACE_SECTION).toContain('a `record` field with the record\'s id')
  expect(WORKSPACE_SECTION).toContain('`data_read`')
  // An item found by its own name, and numbers left out.
  expect(WORKSPACE_SECTION).toContain('each item by its own name')
  expect(WORKSPACE_SECTION).toContain('has the `item` field with `id`, `extension`, `kind` and `name` and no `record`')
  expect(WORKSPACE_SECTION).toContain('numbers are not searched')
  expect(search.description).toContain('an item field (id, extension, kind, name) and, for a record, a record field')
})

test('T-U-058 show_target takes a time for a video or audio file and forwards it', async () => {
  const show = registered().find(tool => tool.name === 'show_target')
  expect(show.description).toContain('for a video or audio file, at is the time to show it at, paused')
  for (const at of [303, '0:05:03']) expect(Value.Check(show.parameters, { kind: 'file', id: 'rec/call.mp4', at })).toBe(true)
  expect(Value.Check(show.parameters, { kind: 'file', id: 'rec/call.mp4', at: -1 })).toBe(false)
  expect(Value.Check(show.parameters, { kind: 'file', id: 'rec/call.mp4', at: '' })).toBe(false)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const fetcher = vi.fn(async () => ({ json: async () => ({ result: { ok: true, targetShown: true } }) })); vi.stubGlobal('fetch', fetcher)
  await show.execute('call', { kind: 'file', id: 'rec/call.mp4', at: '0:05:03' }, new AbortController().signal)
  expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toStrictEqual({ method: 'cate.show', args: { kind: 'file', id: 'rec/call.mp4', at: '0:05:03' } })
})

test('T-U-26.1.32 the system prompt asks the agent to leave made paths out unless requested', async () => {
  expect((await sectionHook(['workspace_read'])({ systemPrompt: 'Base' }))?.systemPrompt)
    .toContain('Do not write paths for files you made or changed unless asked.')
})
