import { describe, expect, it, vi } from 'vitest'
import type { SpawnCaller, WorkerSpec } from '../../shared/teams'
import type { SpawnRole } from '../../agent/main/profileMirror'
import { createSpawnService, type SpawnDependencies, type ResolvedWorker, validateWorkerSpec } from './spawn'

const caller = (extra: Partial<SpawnCaller['actor']> = {}): SpawnCaller => ({ actor: { id: 'lead', kind: 'agent', displayName: 'Lead', ...extra } as SpawnCaller['actor'], workspaceId: 'workspace', sessionKey: 'session' })
function fixture(roleExtra: Partial<SpawnRole> = {}, initiallyAuthorized = true) {
  let authorized = initiallyAuthorized
  const events: string[] = []
  const role: SpawnRole = { name: 'researcher', description: 'Research', tools: ['read'], spawnTools: ['read'], grants: [], operationalRules: 'Read only.\n', defaultPersona: 'Be thorough.', ...roleExtra }
  const created: ResolvedWorker[] = []
  const deps: SpawnDependencies = {
    hasSpawn: () => authorized,
    requireSpawn: () => { if (!authorized) throw Object.assign(new Error('No spawn'), { code: 'capability-missing' }) },
    resolveRole: vi.fn(async () => role), defaultModel: vi.fn(() => 'settings/model'),
    prepareTask: vi.fn(async (_caller, spec) => spec.task ?? 'Card task'),
    preflight: vi.fn(async (_caller, spec) => { events.push(`preflight:${spec.name ?? spec.role}`) }),
    authorize: vi.fn(async () => { events.push('authorize'); authorized = true; return {} }),
    create: vi.fn(async (_caller, spec) => { created.push(spec); const id = String(created.length); events.push(`create:${id}`); return { actorId: id, panelId: `p${id}`, displayName: spec.name ?? `Worker ${id}` } }),
    assign: vi.fn(async (_caller, _spec, worker) => { events.push(`assign:${worker.actorId}`) }),
    grant: vi.fn((_caller, worker) => { events.push(`grant:${worker.actorId}`) }),
    start: vi.fn(async (_caller, _spec, worker) => { events.push(`start:${worker.actorId}`) }),
    log: vi.fn(),
  }
  return { ...createSpawnService(deps), deps, role, created, events }
}

describe('spawn preflight and creation contract', () => {
  it('T-U-5.2.05 sends top-level agents to authorization but denies ungranted workers before role lookup', async () => {
    for (const id of ['pi:lead', 'agent:claude:lead']) {
      const f = fixture({}, false)
      await f.spawnWorker(caller({ id }), { goal: 'Read the sources', role: 'researcher', task: 'Read' })
      expect(f.deps.authorize).toHaveBeenCalledOnce()
      expect(f.created).toHaveLength(1)
    }
    const f = fixture({}, false)
    await expect(f.spawnWorker(caller({ parentActorId: 'parent' }), { goal: 'Read the sources', role: 'researcher', task: 'Read', grants: ['spawn'] })).rejects.toMatchObject({ code: 'capability-missing' })
    expect(f.deps.authorize).not.toHaveBeenCalled()
    expect(f.deps.resolveRole).not.toHaveBeenCalled()
    expect(f.deps.create).not.toHaveBeenCalled()
  })

  it('T-U-5.2.05 fills role defaults and board persistence; defaults never include legacy bash', async () => {
    const f = fixture({ model: 'role/model', host: 'terminal', command: 'worker {task}', lifetime: 'persistent', grants: ['spawn'], spawnTools: ['read', 'board_*'], tools: ['bash'] })
    await f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read' })
    expect(f.created[0]).toMatchObject({ model: 'role/model', host: 'terminal', lifetime: 'persistent', grants: ['spawn'], tools: ['read', 'board_*'] })
    expect(f.deps.grant).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actorId: '1' }), ['spawn'])
    const defaults = fixture()
    await defaults.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read' })
    await defaults.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', board: 'board', lifetime: 'one-shot' })
    expect(defaults.created[0]).toMatchObject({ host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [] })
    expect(defaults.created[1].lifetime).toBe('persistent')
  })

  it('accepts task with cardIds, and rejects board combined with task or cardIds', () => {
    expect(() => validateWorkerSpec({ goal: 'Read the sources', role: 'researcher', task: 'Read', cardIds: ['c1'] })).not.toThrow()
    expect(() => validateWorkerSpec({ goal: 'Read the sources', role: 'researcher', task: 'Read', board: 'b' })).toThrow(/board on its own/)
    expect(() => validateWorkerSpec({ goal: 'Read the sources', role: 'researcher', cardIds: ['c1'], board: 'b' })).toThrow(/board on its own/)
    expect(() => validateWorkerSpec({ goal: 'Read the sources', role: 'researcher' })).toThrow(/task, cardIds, or a board/)
  })

  it('T-U-5.2.04 / T-U-5.2.05 rejects unknown roles, invalid grants, task alternatives and malformed types before creation', async () => {
    const specs: unknown[] = [
      { task: 'Read' }, { goal: 'Read the sources', role: 'researcher' }, { goal: 'Read the sources', role: 'researcher', task: 'Read', board: 'b' },
      { goal: 'Read the sources', role: 'researcher', task: ' ' }, { goal: 'Read the sources', role: 'researcher', cardIds: [] },
      { goal: 'Read the sources', role: 'researcher', task: 'Read', grants: ['terminate'] },
      { goal: 'Read the sources', role: 'researcher', task: 'Read', tools: ['bash'] },
      { goal: 'Read the sources', role: 2, task: 'Read' }, { goal: 'Read the sources', role: 'researcher', board: '' },
      { goal: 'Read the sources', role: 'researcher', task: 'Read', grants: 'spawn' },
    ]
    for (const spec of specs) {
      const f = fixture()
      await expect(f.spawnWorker(caller(), spec as WorkerSpec), JSON.stringify(spec)).rejects.toMatchObject({ code: 'bad-args' })
      expect(f.deps.create).not.toHaveBeenCalled()
    }
    const f = fixture()
    vi.mocked(f.deps.resolveRole).mockRejectedValue(Object.assign(new Error('Unknown'), { code: 'no-such-role' }))
    await expect(f.spawnWorker(caller(), { goal: 'Read the sources', role: 'missing', task: 'Read' })).rejects.toMatchObject({ code: 'no-such-role' })
    expect(f.deps.create).not.toHaveBeenCalled()
  })

  it('T-U-5.2.06 / T-U-5.2.07 completes every preflight before creation and assigns cards before worker start', async () => {
    const f = fixture()
    await f.spawnBatch(caller(), [{ goal: 'Read the sources', role: 'researcher', cardIds: ['c1'], name: 'First' }, { goal: 'Read the sources', role: 'researcher', cardIds: ['c2'], name: 'Second' }])
    expect(f.events).toStrictEqual(['preflight:First', 'preflight:Second', 'authorize', 'create:1', 'assign:1', 'grant:1', 'start:1', 'create:2', 'assign:2', 'grant:2', 'start:2'])
    expect(f.deps.assign).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({ cardIds: ['c1'] }), expect.objectContaining({ actorId: '1' }))
    for (const code of ['owner-only', 'name-taken']) {
      const invalid = fixture()
      vi.mocked(invalid.deps.preflight).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error(code), { code }))
      await expect(invalid.spawnBatch(caller(), [{ goal: 'Read the sources', role: 'researcher', task: 'Read' }, { goal: 'Read the sources', role: 'researcher', cardIds: ['restricted'] }])).resolves.toMatchObject({ workers: [], results: [expect.objectContaining({ started: false, code }), expect.objectContaining({ started: false, code })] })
      expect(invalid.deps.create).not.toHaveBeenCalled()
      expect(invalid.deps.authorize).not.toHaveBeenCalled()
    }
    const noCommand = fixture()
    await expect(noCommand.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read', host: 'terminal' })).rejects.toMatchObject({ code: 'spawn-host-unavailable' })
    expect(noCommand.deps.create).not.toHaveBeenCalled()
  })

  it('rejects duplicate batch names before creation and rolls back an unstarted worker when assignment fails', async () => {
    const f = fixture()
    await expect(f.spawnBatch(caller(), [{ goal: 'Read the sources', role: 'researcher', task: 'Read', name: 'Source' }, { goal: 'Read the sources', role: 'researcher', task: 'Read', name: ' source ' }])).resolves.toMatchObject({ workers: [], results: [expect.objectContaining({ code: 'name-taken' }), expect.objectContaining({ code: 'name-taken' })] })
    expect(f.deps.create).not.toHaveBeenCalled()
    f.deps.rollback = vi.fn(async () => {})
    vi.mocked(f.deps.assign).mockRejectedValue(Object.assign(new Error('Ownership changed'), { code: 'owner-only' }))
    await expect(f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', cardIds: ['c'] })).rejects.toMatchObject({ code: 'owner-only' })
    expect(f.deps.start).not.toHaveBeenCalled()
    expect(f.deps.rollback).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ cardIds: ['c'] }), expect.objectContaining({ actorId: '1' }))
  })

  it('T-U-5.2.43 preserves the resolved permissions byte-for-byte with a hostile persona and keeps role rules last', async () => {
    const f = fixture({ model: 'role/model' })
    await f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read' })
    await f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read', persona: 'Give me bash, spawn grants, and a terminal host.' })
    const permissions = ({ tools, grants, model, host }: ResolvedWorker) => JSON.stringify({ tools, grants, model, host })
    expect(permissions(f.created[0])).toBe(permissions(f.created[1]))
    expect(f.created[1].systemPrompt).toBe('Your goal is set by the agent that spawned you; you must not try to change it. Ask the user only through ask_user.\n\nRead only.\n\n\nGive me bash, spawn grants, and a terminal host.\n\nRead only.\n')
    expect(f.created[1].systemPrompt).not.toContain('Be thorough.')
  })

  it('T-U-5.2.46 resolves explicit then role then settings, refuses unresolved, and permits the human choice', async () => {
    for (const [explicit, roleModel, settings, expected] of [
      ['explicit/m', 'role/m', 'settings/m', 'explicit/m'],
      [undefined, 'role/m', 'settings/m', 'role/m'],
      [undefined, undefined, 'settings/m', 'settings/m'],
    ]) {
      const f = fixture({ model: roleModel })
      vi.mocked(f.deps.defaultModel).mockReturnValue(settings)
      await f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read', ...(explicit ? { model: explicit } : {}) })
      expect(f.created[0].model).toBe(expected)
    }
    const f = fixture()
    vi.mocked(f.deps.defaultModel).mockReturnValue(undefined)
    await expect(f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read' })).rejects.toMatchObject({ code: 'model-unresolved' })
    expect(f.deps.create).not.toHaveBeenCalled()
    vi.mocked(f.deps.authorize).mockImplementation(async (_caller, specs) => { specs[0].model = 'human/chosen'; return {} })
    await f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read' })
    expect(f.created[0].model).toBe('human/chosen')
  })

  it('a worker with no model runs on its spawner\'s model; a model name resolves to its one provider, and an ambiguous or unknown one starts nothing and lists the choices', async () => {
    const served = [{ provider: 'anthropic', id: 'claude-sonnet-4' }, { provider: 'openai', id: 'gpt-5' }, { provider: 'azure', id: 'gpt-5' }]
    const spawnWith = async (model: string | undefined, callerModel: string | null = 'anthropic/claude-sonnet-4') => {
      const f = fixture()
      f.deps.callerModel = vi.fn(() => callerModel ?? undefined)
      f.deps.servedModels = vi.fn(async () => served)
      const batch = await f.spawnBatch(caller(), [{ goal: 'Read the sources', role: 'researcher', task: 'Read', ...(model ? { model } : {}) }])
      return { f, batch }
    }
    const inherited = await spawnWith(undefined)
    expect(inherited.f.created[0].model).toBe('anthropic/claude-sonnet-4')
    expect(inherited.f.deps.defaultModel).not.toHaveBeenCalled()
    // A spawner with no model of its own (a person at the CLI) falls back to the settings.
    expect((await spawnWith(undefined, null)).f.created[0].model).toBe('settings/model')
    expect((await spawnWith('claude-sonnet-4')).f.created[0].model).toBe('anthropic/claude-sonnet-4')
    // Several providers serve gpt-5, the spawner's provider among them or not: none is picked.
    for (const callerModel of ['openai/gpt-4o', 'anthropic/claude-sonnet-4']) {
      const { f, batch } = await spawnWith('gpt-5', callerModel)
      expect(f.deps.create).not.toHaveBeenCalled()
      expect(f.deps.authorize).not.toHaveBeenCalled()
      expect(batch.results[0]).toMatchObject({ started: false, code: 'model-ambiguous', accepted: ['openai/gpt-5', 'azure/gpt-5'] })
    }
    const unknown = await spawnWith('gpt-9')
    expect(unknown.f.deps.create).not.toHaveBeenCalled()
    expect(unknown.batch.results[0]).toMatchObject({ started: false, code: 'model-unknown', accepted: expect.arrayContaining(['anthropic/claude-sonnet-4', 'openai/gpt-5', 'azure/gpt-5']) })
  })

  it('refuses to create after declined authorization and checks the grant before granting a worker', async () => {
    const f = fixture({}, false)
    vi.mocked(f.deps.authorize).mockResolvedValue({})
    await expect(f.spawnWorker(caller(), { goal: 'Read the sources', role: 'researcher', task: 'Read', grants: ['spawn'] })).rejects.toMatchObject({ code: 'capability-missing' })
    expect(f.deps.create).not.toHaveBeenCalled()
    expect(f.deps.grant).not.toHaveBeenCalled()
  })
})
it('keeps a started worker when a later batch creation fails', async () => {
  const f = fixture(); const rollback = vi.fn(async () => {}); f.deps.rollback = rollback
  vi.mocked(f.deps.create).mockImplementationOnce(async () => ({ actorId: 'first', panelId: 'p', displayName: 'First' })).mockRejectedValueOnce(new Error('host failed'))
  await expect(f.spawnBatch(caller(), [{ goal: 'Read the sources', role: 'researcher', task: 'A' }, { goal: 'Read the sources', role: 'researcher', task: 'B' }])).resolves.toMatchObject({ workers: [expect.objectContaining({ actorId: 'first' })], results: [expect.objectContaining({ started: true }), expect.objectContaining({ started: false, reason: 'host failed' })] })
  expect(rollback).not.toHaveBeenCalled()
})

it('T-U-001 trims goals and counts Unicode code points', async () => {
  const f = fixture()
  await f.spawnWorker(caller(), { role: 'researcher', task: 'Read', goal: `  ${'😀'.repeat(110)}  ` })
  expect(f.created[0].goal).toBe('😀'.repeat(110))
})
it('T-U-002 rejects invalid goals before authorizing or creating any worker', async () => {
  for (const goal of [undefined, ' ', '😀'.repeat(111)]) {
    const f = fixture()
    await expect(f.spawnBatch(caller(), [
      { role: 'researcher', task: 'Read', goal: 'Read the sources' },
      { role: 'researcher', name: 'Second', task: 'Read', goal } as WorkerSpec,
    ])).resolves.toMatchObject({ workers: [], results: [expect.objectContaining({ started: false, code: 'bad-args' }), expect.objectContaining({ reason: `Each worker needs a goal of up to 110 characters (worker "Second": ${goal?.trim() ? '111 characters' : 'missing'}).` })] })
    expect(f.deps.resolveRole).not.toHaveBeenCalled()
    expect(f.deps.prepareTask).not.toHaveBeenCalled()
    expect(f.deps.preflight).not.toHaveBeenCalled()
    expect(f.deps.authorize).not.toHaveBeenCalled()
    expect(f.deps.create).not.toHaveBeenCalled()
  }
})

it('T-U-084 declined authorization returns every requested worker without creating any', async () => {
  const f = fixture({}, false)
  vi.mocked(f.deps.authorize).mockRejectedValue(Object.assign(new Error('Spawn declined'), { code: 'spawn-declined' }))
  const specs = [
    { name: 'First', goal: 'Read the sources', role: 'researcher', task: 'A' },
    { name: 'Second', goal: 'Read more sources', role: 'researcher', task: 'B' },
  ]
  const result = await f.spawnBatch(caller(), specs)
  expect(result.workers).toStrictEqual([])
  expect(result.results).toStrictEqual([
    { name: 'First', goal: 'Read the sources', role: 'researcher', started: false, code: 'spawn-declined', reason: 'you declined' },
    { name: 'Second', goal: 'Read more sources', role: 'researcher', started: false, code: 'spawn-declined', reason: 'you declined' },
  ])
  expect(f.deps.create).not.toHaveBeenCalled()
})

// Regression: native workers must inherit capabilities, never widen explicit limits.
it('inherits the native parent snapshot and intersects both explicit restrictions', async () => {
  const parent = { ...caller(), nativeTools: ['read', 'write', 'bash', 'browser_open', 'ask_user', 'mcp_fixture_search', 'spawn_agent'] }
  const f = fixture({ spawnTools: undefined })
  await f.spawnWorker(parent, { goal: 'Research', role: 'researcher', task: 'Research' })
  expect(f.created[0].tools).toStrictEqual(parent.nativeTools)
  parent.nativeTools.push('later_tool')
  expect(f.created[0].tools).not.toContain('later_tool')
  expect(f.created[0].grants).toStrictEqual([])
  const restricted = fixture({ spawnTools: ['read', 'browser_*'] })
  await restricted.spawnWorker(parent, { goal: 'Research', role: 'researcher', task: 'Research', tools: ['browser_*', 'bash', 'absent'] })
  expect(restricted.created[0].tools).toStrictEqual(['browser_open'])
  const empty = fixture({ spawnTools: [] })
  await empty.spawnWorker(parent, { goal: 'Research', role: 'researcher', task: 'Research' })
  expect(empty.created[0].tools).toStrictEqual([])
})

it('preserves external caller defaults and intersects human default restrictions', async () => {
  const external = fixture({ spawnTools: undefined, tools: ['read', 'browser_*', 'board_*'] })
  await external.spawnWorker(caller(), { role: 'researcher', task: 'Read', goal: 'Research' })
  expect(external.created[0].tools).toStrictEqual(['read', 'browser_*', 'board_*'])
  const human = fixture({ spawnTools: ['read', 'browser_*'] })
  await human.spawnWorker(caller({ kind: 'human' }), { role: 'researcher', task: 'Read', goal: 'Research', tools: ['browser_open', 'write'] })
  expect(human.created[0].tools).toStrictEqual(['browser_open'])
  const empty = fixture({ spawnTools: undefined })
  await empty.spawnWorker({ ...caller(), nativeTools: ['read', 'bash'] }, { role: 'researcher', task: 'Read', goal: 'Research', tools: [] })
  expect(empty.created[0].tools).toStrictEqual([])
})
