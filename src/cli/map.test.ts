// Test Plan: map-panel §4.2.21
import { afterEach, expect, test } from 'vitest'
import { buildRequest, formatHuman, parseCli, run } from './workspaceCli'
import { MAP_COMMANDS } from '../shared/mapCommands'
import { mapOps, executeMapOperation } from '../main/maps/mapOps'
import { operationFixture, agent, human } from '../main/maps/operationFixtures'
function request(args: string[]) { const parsed = parseCli(['map', ...args]); return buildRequest(parsed.positionals, parsed.flags) }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanups.splice(0)) await close() })
test('T-U-5B.2.91 CLI exposes every host method once and rejects extra verbs; stdin carries bodies and atomic batches', async () => {
  expect(Object.keys(MAP_COMMANDS).sort()).toStrictEqual(Object.keys(mapOps).sort())
  expect(Object.keys(MAP_COMMANDS)).toHaveLength(30)
  for (const [operation, definition] of Object.entries(MAP_COMMANDS)) {
    const argv = [operation.replace('Map', '-map'), ...definition.fields.map(field => field === 'ops' ? '-' : 'example')]
    if ('required' in definition) for (const option of definition.required) argv.push(`--${option}`, option === 'index' ? '0' : 'example')
    if (operation === 'move') argv.push('--position', 'top')
    expect(request(argv).method).toBe(`cate.map.${operation}`)
  }
  expect(() => request(['duplicate'])).toThrow('unknown map command')
  const calls: any[] = []; const output: string[] = []
  const deps = { env: { COOPERATE_API: 'http://localhost/invoke', COOPERATE_TOKEN: 'token' }, stdout: (text: string) => output.push(text), stderr: (text: string) => output.push(text), fetch: (async (_url: unknown, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ result: { ok: true } })) }) as typeof fetch, readStdin: async () => 'A short paragraph' }
  await expect(run(['map', 'edit', 'nod_123abc', '--body', '-'], deps)).resolves.toBe(0)
  expect(calls.at(-1).args.body).toBe('A short paragraph')
  await expect(run(['map', 'apply', '-'], { ...deps, readStdin: async () => '[{"op":"add","parent":null,"title":"Claim"}]' })).resolves.toBe(0)
  expect(calls.at(-1).args.ops).toStrictEqual([{ op: 'add', parent: null, title: 'Claim' }])
})
test('T-U-5B.2.92 every read accepts archived; search names hidden matches only when present and preserves JSON', async () => {
  for (const verb of ['list', 'show', 'read', 'search', 'export']) {
    const args = verb === 'list' ? [verb] : verb === 'search' ? [verb, 'map_123abc', '--query', 'claim'] : [verb, 'map_123abc']
    expect(request([...args, '--archived']).args.archived).toBe(true)
    expect(request(args).args).not.toHaveProperty('archived')
  }
  const f = await operationFixture(); cleanups.push(f.close)
  await mapOps.edit(human, f.store, { id: f.b, title: 'Alpha archived' })
  await mapOps.archive(human, f.store, { id: f.b })
  const output: string[] = []; const envelopes: unknown[] = []
  const deps = { env: { COOPERATE_API: 'http://localhost/invoke', COOPERATE_TOKEN: 'token' }, stdout: (text: string) => output.push(text), stderr: (text: string) => { throw new Error(text) }, fetch: (async (_url: unknown, init: RequestInit) => {
    const { method, args } = JSON.parse(String(init.body))
    const result = await executeMapOperation(human, f.store, method.slice('cate.map.'.length), args)
    envelopes.push(result)
    return new Response(JSON.stringify({ result }))
  }) as typeof fetch }
  const search = ['map', 'search', f.map, '--query', 'Alpha']
  await expect(run(search, deps)).resolves.toBe(0)
  expect(output.at(-1)).toBe(`- Alpha (${f.a}) — Research › Alpha\n1 archived also match`)
  expect(output.at(-1)).not.toContain(f.b)
  await expect(run([...search, '--json'], deps)).resolves.toBe(0)
  expect(JSON.parse(output.at(-1)!)).toStrictEqual(envelopes.at(-1))
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ archivedMatches: 1 })
  await expect(run([...search, '--archived'], deps)).resolves.toBe(0)
  expect(output.at(-1)).toContain(`Alpha archived (${f.b}) — Research › Alpha archived`)
  expect(output.at(-1)).not.toContain('archived also match')
  expect(envelopes.at(-1)).not.toHaveProperty('archivedMatches')
  await expect(run([...search, '--archived', '--json'], deps)).resolves.toBe(0)
  expect(JSON.parse(output.at(-1)!)).toStrictEqual(envelopes.at(-1))
  expect(JSON.parse(output.at(-1)!)).not.toHaveProperty('archivedMatches')
  expect(formatHuman('cate.map.search', { ok: true, nodes: [], archivedMatches: 0 })).toBe('')
})
test('T-U-5B.2.93 CLI delete and delete-map return failure for a real non-human host caller without deleting files', async () => {
  const f = await operationFixture(); cleanups.push(f.close)
  const before = await f.bytes()
  for (const [verb, id] of [['delete', f.a], ['delete-map', f.map]]) {
    const errors: string[] = []
    const exit = await run(['map', verb, id], { env: { COOPERATE_API: 'http://localhost/invoke', COOPERATE_TOKEN: 'token' }, stdout: () => {}, stderr: text => errors.push(text), fetch: (async (_url: unknown, init: RequestInit) => {
      const { method, args } = JSON.parse(String(init.body))
      return new Response(JSON.stringify({ result: await executeMapOperation(agent, f.store, method.slice('cate.map.'.length), args) }))
    }) as typeof fetch })
    expect(exit).not.toBe(0); expect(errors.join('\n')).toContain('human-only')
  }
  await expect(f.bytes()).resolves.toStrictEqual(before)
})

test('renders private map and board discovery without configuration fields', () => {
  const entry = { id: 'map_000001', name: 'Private research', visibility: 'private', archived_at: null, access: 'request-required' }
  expect(formatHuman('cate.map.list', { maps: [entry] })).toBe('Private research (map_000001) · private · request-required')
  expect(formatHuman('cate.board.list', { boards: [{ ...entry, id: 'brd_000001', archived_at: '2026-09-16' }] })).toBe('Private research (brd_000001) · private · request-required · archived')
})

test('map CLI requires a safe timestamp and non-negative comment index', () => {
  expect(request(['uncomment', 'example', '--index', '0', '--timestamp', '2026-09-17T12:00:00Z'])).toStrictEqual({ method: 'cate.map.uncomment', args: { id: 'example', index: 0, timestamp: '2026-09-17T12:00:00Z' } })
  expect(() => request(['uncomment', 'example', '--index', '-1', '--timestamp', 'stamp'])).toThrow('index must be a non-negative integer')
  expect(() => request(['uncomment', 'example', '--index', '0'])).toThrow('timestamp')
})

test('CLI group moves reach the map transaction and preserve ordered node responses', async () => {
  const f = await operationFixture(); cleanups.push(f.close); const output: string[] = []
  const version = (await mapOps.read(human, f.store, { id: f.a })).node!.version
  const exit = await run(['map', 'move', '--ids', f.b, f.a, '--position', 'top', '--if-versions', JSON.stringify({ [f.a]: version }), '--json'], {
    env: { COOPERATE_API: 'http://localhost/invoke', COOPERATE_TOKEN: 'token' }, stdout: text => output.push(text), stderr: text => { throw new Error(text) },
    fetch: (async (_url: unknown, init: RequestInit) => {
      const { method, args } = JSON.parse(String(init.body))
      return new Response(JSON.stringify({ result: await executeMapOperation(human, f.store, method.slice('cate.map.'.length), args) }))
    }) as typeof fetch,
  })
  expect(exit).toBe(0)
  expect(JSON.parse(output.at(-1)!).nodes.map((node: { id: string }) => node.id)).toStrictEqual([f.b, f.a])
  expect((await mapOps.show(human, f.store, { map: f.map, depth: 1 })).nodes.map(node => node.id)).toStrictEqual([f.b, f.a])
})

test('relocate parses a map and destination with optional visibility and formats the resulting storage', async () => {
  expect(request(['relocate', 'Research', 'docs/research'])).toMatchObject({ method: 'cate.map.relocate', args: { map: 'Research', path: 'docs/research' } })
  expect(request(['relocate', 'Research', 'docs/research', '--visibility', 'private']).args).toStrictEqual({ map: 'Research', path: 'docs/research', visibility: 'private' })
  for (const args of [['relocate'], ['relocate', 'Research'], ['relocate', 'Research', 'docs/research', 'extra'], ['relocate', 'Research', 'docs/research', '--visibility', 'public']]) expect(() => request(args)).toThrow()
  const value = { ok: true, map: { name: 'Research', class: 'project-tree', visibility: 'workspace', path: 'docs/research' } }
  expect(formatHuman('cate.map.relocate', value)).toBe('Map Research is now a project-tree map, visible to every agent in the workspace. Folder: docs/research')
  expect(formatHuman('cate.map.relocate', { ...value, map: { ...value.map, visibility: 'private', class: 'scratch' } })).toBe('Map Research is now a scratch map, private to its owner and participants. Folder: docs/research')
  const output: string[] = []
  await expect(run(['map', 'relocate', 'Research', 'docs/research', '--json'], { env: { COOPERATE_API: 'http://localhost/invoke', COOPERATE_TOKEN: 'token' }, stdout: text => output.push(text), stderr: text => { throw new Error(text) }, fetch: (async () => new Response(JSON.stringify({ result: value }))) as typeof fetch })).resolves.toBe(0)
  expect(JSON.parse(output.at(-1)!)).toStrictEqual(value)
  await run(['map', '--help'], { env: {}, fetch, stdout: text => output.push(text), stderr: text => { throw new Error(text) } })
  expect(output.at(-1)).toContain('relocate <map> <path>')
})
