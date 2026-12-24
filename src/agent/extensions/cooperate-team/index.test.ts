import { inlineBrand } from '../../main/inlineBrand'
import { inlineCliText } from '../../main/inlineCliText'
import { inlineToolFailure } from '../../main/inlineToolFailure'
import { afterEach, expect, vi, test } from 'vitest'
import { readFileSync } from 'node:fs'
import register, { teamSection, workerToolNames } from './index'
import registerWait from '../cooperate-agent-wait'
function setup() {
  const tools: any[] = []
  const hooks: Record<string, () => Promise<void>> = {}
  const pi = { registerTool: (tool: unknown) => tools.push(tool), on: (name: string, hook: () => Promise<void>) => { hooks[name] = hook }, getActiveTools: () => ['read', 'board_show'], getAllTools: () => ['bash', 'read', 'board_show', 'report_outcome', 'terminate_agent', 'rate_limit_pause'].map(name => ({ name })), setActiveTools: vi.fn() }
  register(pi as never)
  return { tools, hooks, pi }
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

test.each([
  ['map', ['read', 'map_read', 'map_apply', 'report_outcome']],
  ['board', ['read', 'board_read', 'board_comment', 'report_outcome']],
] as const)('a %s handoff excludes the other entity even with a wildcard role', (kind, expected) => {
  expect(workerToolNames(['bash', 'read', 'map_read', 'map_apply', 'board_read', 'board_comment', 'report_outcome'], '["*"]', kind)).toStrictEqual(expected)
})

test('an ordinary worker keeps both entity tool sets when its role allows both', () => {
  expect(workerToolNames(['read', 'map_read', 'board_read', 'report_outcome'], '["read","map_*","board_*"]'))
    .toStrictEqual(['read', 'map_read', 'board_read', 'report_outcome'])
})

test('T-U-5.2.29 registers team lifecycle and panel cleanup tools with complete worker metadata and required summary', () => {
  const { tools } = setup()
  expect(tools.map(tool => tool.name)).toStrictEqual(['spawn_agent', 'report_outcome', 'terminate_agent', 'close_panel', 'read_panel_messages', 'agent_overview', 'set_goal'])
  const worker = tools[0].parameters.properties.workers.items
  expect(worker.required).toStrictEqual(['goal', 'role'])
  expect(Object.keys(worker.properties).sort()).toStrictEqual(['goal', 'role', 'persona', 'task', 'cardIds', 'board', 'model', 'tools', 'grants', 'name', 'host', 'lifetime', 'narrative'].sort())
  expect(tools[1].parameters.required).toStrictEqual(['outcome', 'summary'])
  expect(tools[1].parameters.properties.summary).not.toHaveProperty('minLength')
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  expect(inlineToolFailure(inlineCliText(inlineBrand(source))).match(/^import .*$/gm)).toStrictEqual(["import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'", "import { Type } from 'typebox'"])
})

test('forwards each team tool in one event-driven request with cancellation, and ends a reported turn', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ json: async () => ({ result: { ok: true } }) })); vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  const { tools } = setup()
  for (const [index, method] of ['cate.agent.spawnMany', 'cate.agent.return', 'cate.agent.terminate'].entries()) {
    const params = index === 0 ? { workers: [{ role: 'researcher', task: 'Read' }] } : index === 1 ? { outcome: 'done', summary: 'Read sources' } : { actorId: 'a', cascade: true }
    const result = await tools[index].execute('tool', params, signal)
    expect(fetcher).toHaveBeenLastCalledWith('http://localhost:1234/invoke', expect.objectContaining({ body: JSON.stringify({ method, args: index === 0 ? { ...params, _toolCallId: 'tool' } : params }), signal }))
    if (index === 1) expect(result.content[0].text).toContain('turn has ended')
  }
  expect(fetcher).toHaveBeenCalledTimes(3)
})

test('T-U-5.2.13 renders the host declaration response verbatim', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const message = 'Outcome recorded; finish your message and stop.'
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: message }) })))
  const result = await setup().tools.find(tool => tool.name === 'report_outcome').execute('tool', { outcome: 'done', summary: 'Read sources' })
  expect(result.content[0].text).toBe(message)
})

test('report_outcome takes a long summary: its schema sets no length, asks for a few short paragraphs, and an ended turn carries the host\'s note', async () => {
  const tool = setup().tools.find(tool => tool.name === 'report_outcome')
  expect(tool.parameters.properties.summary.maxLength).toBeUndefined()
  expect(tool.parameters.properties.summary.description).toMatch(/a few short paragraphs/i)
  expect(tool.description).not.toMatch(/\d+ characters/)
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, note: 'Your summary was long.' } }) })))
  const result = await tool.execute('tool', { outcome: 'done', summary: 'x'.repeat(9000) })
  expect(result.content[0].text).toMatch(/turn has ended.*Your summary was long\./)
})

test('report_outcome takes deliverables, and no description still says finishing leaves panels open', () => {
  const { tools } = setup()
  const named = (name: string) => tools.find(tool => tool.name === name)
  expect(named('report_outcome').parameters.properties.deliverables.type).toBe('array')
  expect(named('report_outcome').description).toMatch(/With done, name your deliverables/)
  expect(named('close_panel').description).not.toContain('Completion alone does not close panels')
  expect(named('close_panel').description).toContain('Reporting done with report_outcome closes the panels you opened')
  expect(named('spawn_agent').description).not.toContain('Completion does not close the worker panel')
})

test('installs allowlists at session_start with wildcard matching, inherited shell and safe pause/reporting tools', async () => {
  expect(workerToolNames(['read', 'bash', 'board_show', 'board_move', 'spawn_agent', 'report_outcome', 'rate_limit_pause'], '["read","board_*","bash"]')).toStrictEqual(['read', 'bash', 'board_show', 'board_move', 'report_outcome', 'rate_limit_pause'])
  for (const invalid of ['invalid', '{}', '[1]']) expect(workerToolNames(['read', 'bash', 'report_outcome', 'rate_limit_pause'], invalid)).toStrictEqual(['report_outcome', 'rate_limit_pause'])
  const { hooks, pi } = setup()
  vi.stubEnv('COOPERATE_ALLOWED_TOOLS', '["read","board_*"]')
  await hooks.session_start()
  expect(pi.setActiveTools).toHaveBeenCalledWith(['read', 'board_show', 'report_outcome', 'rate_limit_pause'])
})

test('registers agent_wait independently and preserves pending responses without polling', async () => {
  const tools: any[] = []
  registerWait({ registerTool: (tool: unknown) => tools.push(tool) } as never)
  expect(tools.map(tool => tool.name)).toStrictEqual(['agent_wait', 'rate_limit_pause'])
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const pending = { pending: true, done: [], running: [{ actorId: 'a' }] }
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => ({ json: async () => ({ result: pending }) })); vi.stubGlobal('fetch', fetcher)
  const args = { workerIds: ['a'], timeoutMs: 1000 }
  expect((await tools.find(tool => tool.name === 'agent_wait').execute('tool', args)).details).toStrictEqual(pending)
  expect(fetcher).toHaveBeenCalledOnce()
  expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string)).toStrictEqual({ method: 'cate.agent.wait', args })
})
test('rate_limit_pause is bounded, cancellable, and returns the actual delay', async () => {
  vi.useFakeTimers()
  try {
    const tools: any[] = []
    registerWait({ registerTool: (tool: unknown) => tools.push(tool) } as never)
    const pause = tools.find(tool => tool.name === 'rate_limit_pause')
    expect(pause.description).toContain('HTTP 429')
    expect(pause.description).toContain('otherwise use 5 seconds')
    expect(pause.description).toContain('Do not use this to poll')
    expect(pause.parameters.properties.seconds).toMatchObject({ minimum: 1, maximum: 60 })
    for (const seconds of [0, 61, 1.5]) {
      await expect(pause.execute('tool', { seconds }, new AbortController().signal)).rejects.toThrow('integer from 1 through 60')
    }

    const completed = pause.execute('tool', { seconds: 5 }, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(4_999)
    let settled = false
    void completed.finally(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(completed).resolves.toMatchObject({ details: { ok: true, waitedSeconds: 5 } })

    const controller = new AbortController()
    const cancelled = pause.execute('tool', { seconds: 60 }, controller.signal)
    controller.abort(new Error('turn cancelled'))
    await expect(cancelled).rejects.toThrow('turn cancelled')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
test('REQ029/053 planner spawn permission includes scoped wait and termination lifecycle controls', () => {
  expect(workerToolNames(['spawn_agent', 'agent_wait', 'terminate_agent', 'bash', 'report_outcome'], '["spawn_agent"]')).toStrictEqual(['spawn_agent', 'agent_wait', 'terminate_agent', 'report_outcome'])
  expect(workerToolNames(['agent_wait', 'terminate_agent', 'report_outcome'], '["read"]')).toStrictEqual(['report_outcome'])
})
test('T-U-092 REQ031/054 throws declined and model-unresolved tool text exactly', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  for (const [code, message] of [['spawn-declined', 'The human declined to allow spawning in this workspace. Do not retry; do the work yourself or explain what you would have delegated.'], ['model-unresolved', 'The human has not chosen a model for workers.'], ['spawn-not-authorized', 'Spawning is not authorized.']]) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: false, code, message } }) })))
    await expect(setup().tools.find(tool => tool.name === 'spawn_agent').execute('tool', { workers: [] })).rejects.toThrow(message)
  }
})

test.each(['', '   '])('T-U-5.2.40 empty summary %j reaches host validation and permits retry in the same turn', async summary => {
  const { createWorkerResults } = await import('../../../main/agents/workerResults')
  const service = createWorkerResults({ actor: () => undefined, cards: async () => [], disposition: async () => ({ cardsReleased: [], panelsKept: [] }), persist: vi.fn(), deliver: async () => {}, escalate: async () => {}, now: Date.now })
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    let result: unknown
    try { service.declare('worker', JSON.parse(String(init.body)).args) } catch (error) { result = { ok: false, code: (error as { code: string }).code, message: (error as Error).message } }
    return { json: async () => ({ result }) }
  }))
  // The refusal is thrown, so Pi records the call as failed with the host's message as its text.
  const failed = await setup().tools.find(tool => tool.name === 'report_outcome').execute('tool', { outcome: 'done', summary }).then(() => null, (error: Error) => error)
  expect(failed).toBeInstanceOf(Error)
  expect(failed!.message).toContain('report_outcome needs a summary: what you attempted, what you accomplished, what you did not.')
  expect(failed!.message).not.toContain('turn has ended')
})

test('exposes closePanel and forwards explicit close refusals as tool errors', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const refusal = { ok: false, code: 'agent-running', actorId: 'worker' }
  const fetcher = vi.fn(async (_url: string, _init: any) => ({ json: async () => ({ result: refusal }) })); vi.stubGlobal('fetch', fetcher)
  const { tools } = setup()
  const terminate = tools.find(tool => tool.name === 'terminate_agent')
  expect(terminate.parameters.properties.closePanel.type).toBe('boolean')
  await expect(terminate.execute('t', { actorId: 'worker', closePanel: true })).rejects.toThrow('"code":"agent-running"')
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).args.closePanel).toBe(true)
  // The refusal is thrown, so Pi records the call as failed, with the same JSON as its text.
  await expect(tools.find(tool => tool.name === 'close_panel').execute('t', { panelId: 'host' })).rejects.toThrow('"action":"close_panel","actorId":"worker"')
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toStrictEqual({ method: 'cate.panel.close', args: { panelId: 'host' } })
  expect(workerToolNames(['close_panel'], '["spawn_agent"]')).toStrictEqual(['close_panel'])
  expect(workerToolNames(['close_panel'], '["read"]')).toStrictEqual([])
})

test('makes conversation reading available to read-only workers and forwards paging without claiming', async () => {
  const { tools } = setup()
  expect(workerToolNames(['read_panel_messages', 'close_panel'], '["read"]')).toStrictEqual(['read_panel_messages'])
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ json: async () => ({ result: { ok: true, messages: [{ role: 'user', text: 'Human question' }], hasMore: false } }) }))
  vi.stubGlobal('fetch', fetcher)
  const args = { panelId: 'Larry', limit: 2, includeTools: true }
  const result = await tools.find(tool => tool.name === 'read_panel_messages').execute('read', args)
  expect(result.details.messages[0].text).toBe('Human question')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toStrictEqual({ method: 'cate.panel.messages', args })
})

test('T-U-007 T-U-012 exposes set_goal to every worker and requires spawn goals', async () => {
  const { tools } = setup()
  expect(workerToolNames(['read', 'set_goal'], '[]')).toStrictEqual(['set_goal'])
  const goal = tools.find(tool => tool.name === 'set_goal')
  expect(goal.parameters.required).toContain('goal')
  expect(goal.parameters.required).not.toContain('actorId')
  const spawn = tools.find(tool => tool.name === 'spawn_agent')
  expect(spawn.description).toContain('110')
  expect(spawn.parameters.properties.workers.items.required).toContain('goal')
})

test('T-U-092 a team call the host refuses reaches Pi as a failed call, with the refusal as its text; a success and the declined-spawn texts are unchanged', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost:1234/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const { tools } = setup()
  const named = (name: string) => tools.find(tool => tool.name === name)
  for (const [name, args] of [['spawn_agent', { workers: [{ goal: 'Read', role: 'researcher' }] }], ['terminate_agent', { actorId: 'worker' }], ['close_panel', { panelId: 'p' }]] as const) {
    const refusal = { ok: false, code: 'not-authorized', message: `${name} refused` }
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: refusal }) })))
    // Every refusal names the tool (24c REQ-071), spawn_agent's too.
    await expect(named(name).execute('t', args)).rejects.toThrow(JSON.stringify({ ...refusal, action: name }))
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { error: 'no such worker' } }) })))
    await expect(named(name).execute('t', args)).rejects.toThrow('no such worker')
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, id: 'x' } }) })))
    const success = await named(name).execute('t', args)
    expect(success).toStrictEqual({ content: [{ type: 'text', text: '{"ok":true,"id":"x"}' }], details: { ok: true, id: 'x' } })
  }
  // Without a host connection every call fails.
  vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '')
  await expect(named('close_panel').execute('t', { panelId: 'p' })).rejects.toThrow('no-actor')
})

test('T-U-092 all-refused real spawnResults fail; a partially started batch succeeds', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const spawn = setup().tools.find(tool => tool.name === 'spawn_agent')
  const result = { result: [], spawnResults: [{ started: false, code: 'spawn-declined' }], commentary: 'Do not retry spawning.' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result }) })))
  await expect(spawn.execute('call', { workers: [{ role: 'researcher', goal: 'Read' }] })).rejects.toThrow(JSON.stringify({ ok: false, code: 'spawn-declined', message: 'Do not retry spawning.', action: 'spawn_agent', workers: result.spawnResults }))
  const partial = { ...result, spawnResults: [...result.spawnResults, { started: true }] }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: partial }) })))
  expect((await spawn.execute('call', { workers: [] })).details).toStrictEqual(partial)
})

test('T-U-12.D7.01 a worker allowed board tools gets todo_board; a map handoff or a role without boards does not', () => {
  const names = ['read', 'board_read', 'todo_board', 'map_read', 'report_outcome']
  expect(workerToolNames(names, '["read","board_*"]')).toStrictEqual(['read', 'board_read', 'todo_board', 'report_outcome'])
  expect(workerToolNames(names, '["read","map_read"]')).toStrictEqual(['read', 'map_read', 'report_outcome'])
  expect(workerToolNames(names, '["*"]', 'map')).toStrictEqual(['read', 'map_read', 'report_outcome'])
  expect(workerToolNames(names, '["*"]', 'board')).toStrictEqual(['read', 'board_read', 'todo_board', 'report_outcome'])
})

test('T-U-12.D2.06 the team section carries only the parts whose tools are active', async () => {
  const lead = teamSection(new Set(['spawn_agent', 'agent_wait', 'report_outcome', 'close_panel', 'read_panel_messages', 'terminate_agent']), false)!
  expect(lead.startsWith('## Team and panels\n\n### Research teams')).toBe(true)
  expect(lead).not.toContain('### Your outcome')
  // A chat that isn't a worker finishes its work with report_outcome done, naming deliverables.
  expect(lead).toContain('### Finishing work')
  expect(lead).toContain('`deliverables`')
  expect(lead).not.toContain('keep your own browser and your to-do board open')
  expect(lead).toContain('Workers share your to-do board without asking to join')
  const researcher = teamSection(new Set(['report_outcome', 'read_panel_messages', 'set_goal']), true)!
  expect(researcher).not.toContain('### Research teams')
  expect(researcher).not.toContain('close_panel')
  expect(researcher).toContain('### Your outcome')
  expect(researcher).toContain('`read_panel_messages(')
  expect(researcher).toContain('The to-do board you share with your spawner stays')
  expect(researcher).toContain('Nothing closes when you report `failed`')
  expect(researcher).not.toContain('### Finishing work')
  expect(`${lead}\n${researcher}`).not.toMatch(/\bsubagent\b/)
  // Wired through before_agent_start against Pi's active tools.
  const hooks: Record<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>> = {}
  register({ registerTool: () => {}, on: (name: string, hook: never) => { hooks[name] = hook }, getActiveTools: () => ['read'] } as never)
  await expect(hooks.before_agent_start({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  vi.stubEnv('COOPERATE_ALLOWED_TOOLS', '["read"]')
  register({ registerTool: () => {}, on: (name: string, hook: never) => { hooks[name] = hook }, getAllTools: () => [{ name: 'read' }, { name: 'report_outcome' }], setActiveTools: vi.fn(), getActiveTools: () => ['read', 'report_outcome'] } as never)
  expect((await hooks.before_agent_start({ systemPrompt: 'Base' }))!.systemPrompt).toContain('### Your outcome')
})

test('allows inherited shell and MCP tools while retaining handoff exclusions', () => {
  expect(workerToolNames(['bash', 'mcp_fixture_search', 'ask_user', 'browser_open', 'report_outcome'], '["bash","mcp_fixture_search","ask_user","browser_open"]'))
    .toStrictEqual(['bash', 'mcp_fixture_search', 'ask_user', 'browser_open', 'report_outcome'])
})

test('captures active tools internally when spawning and ignores model-supplied snapshots', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  const tools: any[] = []
  register({ on: vi.fn(), registerTool: (tool: unknown) => tools.push(tool), getActiveTools: () => ['read', 'mcp', 'ask_user'] } as never)
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ json: async () => ({ result: { ok: true } }) })); vi.stubGlobal('fetch', fetcher)
  const input = vi.fn(async (_title: string) => 'recorded')
  await tools[0].execute('t', { workers: [], _activeTools: ['bash'] }, undefined, undefined, { ui: { input } })
  expect(JSON.parse(input.mock.calls[0][0].slice('cate-active-tools:'.length)).tools).toStrictEqual(['read', 'mcp', 'ask_user'])
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).args).not.toHaveProperty('_activeTools')
})
test('includes MCP tools registered after session_start and reports missing inherited tools before the first turn', async () => {
  vi.stubEnv('COOPERATE_ALLOWED_TOOLS', '["read","mcp","absent"]')
  const names = ['read', 'report_outcome']; let active = [...names]
  const hooks: Record<string, any> = {}; const notify = vi.fn()
  register({ registerTool: vi.fn(), on: (name: string, hook: unknown) => { hooks[name] = hook }, getAllTools: () => names.map(name => ({ name })), getActiveTools: () => active, setActiveTools: (next: string[]) => { active = next } } as never)
  await hooks.session_start({}, { ui: { notify } })
  names.push('mcp', 'not_inherited')
  await hooks.before_agent_start({ systemPrompt: '' }, { ui: { notify } })
  expect(active).toStrictEqual(['read', 'report_outcome', 'mcp'])
  expect(notify.mock.calls.some(call => String(call[0]).includes('absent'))).toBe(true)
})
