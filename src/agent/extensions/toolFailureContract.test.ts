// =============================================================================
// T-U-24.3.12 every failure of CoOperate's own agent tools reaches the agent in
// the one shape (24c REQ-071): a stable `code`, a sentence `message`, the
// `action`, and the context that applies (`panelId`, `host`, `waitedMs`,
// `accepted`, `next`), with nothing of a page beyond its host. Each pack's tools
// are called against a host that fails in every way a host reply can (thin
// codes, prose, a page script's error, a refusal with no message, a network
// error, no host connection), the host reply completed as the endpoint
// completes it; then a scan keeps hand-rolled failures out of the packs.
// =============================================================================
// Test Plan: journal-improvements §3.1

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { completeAgentFailure } from '../../main/extensions/agentFailureReply'
import { CAUSE_LIMIT, isToolFailure, toolFailureProblems } from '../../shared/toolFailure'
import { inlineToolFailure } from '../main/inlineToolFailure'


/** CoOperate's own packs with tools. Left out: `cooperate-tools` (external tools answer in their
 *  own words), `cooperate-shell-capture` (a command's exit code), `cooperate-plan-mode` (no host
 *  call, never fails). */
const PACKS = ['agent-wait', 'artifact', 'ask-user', 'browser', 'data', 'extensions', 'kanban', 'lock', 'map', 'media', 'pptx', 'team', 'terminal', 'workspace']

/** Packs whose results are someone else's data (an extension's answer, a data item): there only
 *  CoOperate's own `ok: false` is a failure, and an `error` field is data. */
const OK_FALSE_ONLY = new Set(['data', 'extensions'])

/** Arguments a tool needs beyond its schema's made-up values: a pause of 0 s is refused at once. */
const ARGS: Record<string, Record<string, unknown>> = { rate_limit_pause: { seconds: 0 } }

/** Tools whose replies are not in the one shape yet: none. */
const NOT_YET = new Set<string>()

type Tool = { name: string; parameters?: { properties?: Record<string, { type?: string; anyOf?: unknown[] }>; required?: string[] }; execute: (...args: unknown[]) => Promise<unknown> }

async function toolsOf(pack: string): Promise<Tool[]> {
  const tools: Tool[] = []
  const pi = new Proxy({}, {
    get: (_target, key) => key === 'registerTool' ? (tool: Tool) => { tools.push(tool) }
      : key === 'getActiveTools' || key === 'getAllTools' ? () => []
      : () => undefined,
  })
  const register = (await import(`./cooperate-${pack}/index.ts`)).default as (api: unknown) => unknown
  await register(pi)
  return tools.filter(tool => !NOT_YET.has(tool.name))
}

/** Arguments that pass a tool's schema: every required field filled with a made-up value. */
function argsFor(tool: Tool): Record<string, unknown> {
  const args: Record<string, unknown> = { panelId: 'panel-7' }
  for (const name of tool.parameters?.required ?? []) {
    const type = tool.parameters?.properties?.[name]?.type
    args[name] = type === 'number' || type === 'integer' ? 1 : type === 'boolean' ? true : type === 'array' ? ['x'] : type === 'object' ? {} : 'x'
  }
  return { ...args, ...ARGS[tool.name] }
}

/** Host replies as the panels and services give them, before the endpoint completes them. */
const HOST_REPLIES: Array<[string, unknown]> = [
  ['a bare timeout', { error: 'timeout' }],
  ['a page still loading', { error: 'page-loading' }],
  ['a stale section with its own text', { error: 'stale-section: Search again.' }],
  ['a page script’s error, with an address and a path in it', { error: 'Script failed to execute: TypeError: x is null at https://shop.example.test/cart?id=991#top in /Users/someone/Private/notes.txt' }],
  ['a refusal with its own sentence', { ok: false, code: 'no-claim', message: 'Claim panel-7 before acting on it.' }],
  ['a refusal with no sentence', { ok: false, code: 'claim-held-by-other' }],
  ['an unknown key', { error: 'unsupported-key' }],
  ['an unknown panel', { error: 'no-such-panel' }],
  ['a reply naming its page address', { error: 'navigation-timeout', url: 'https://shop.example.test/cart?session=secret' }],
  ['a long cause', { error: `command-failed: ${'the automation service said no. '.repeat(30)}` }],
]

function stubHost(reply: unknown) {
  vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:9/'); vi.stubEnv('COOPERATE_TOKEN', 'made-up-token')
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body ?? '{}')) as { method?: string; args?: { panelId?: string } }
    const method = sent.method ?? 'cate.unknown'
    const result = completeAgentFailure(structuredClone(reply), {
      method, panelId: sent.args?.panelId ?? 'panel-7', pageAddress: 'https://shop.example.test/cart?id=991',
      elapsedMs: 10_012, limitMs: () => 10_000,
      panelChoices: () => [{ panelId: 'panel-7', type: 'browser', name: 'Shop' }],
    })
    return { ok: true, status: 200, json: async () => ({ result }), text: async () => JSON.stringify({ result }) }
  }))
}

/** The failure a call ended in: thrown, or answered as an error. Undefined when it succeeded. */
async function failureOf(call: () => Promise<unknown>, okFalseOnly = false): Promise<unknown> {
  let outcome: unknown
  try {
    outcome = await Promise.race([call(), new Promise((_resolve, reject) => setTimeout(() => reject(new Error('{"hung":true}')), 2_000))])
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    try { return JSON.parse(text) } catch { return { thrownText: text } }
  }
  const answer = outcome as { isError?: boolean; details?: unknown; content?: Array<{ text?: string }> } | undefined
  if (answer?.isError) return answer.details ?? JSON.parse(answer.content?.[0]?.text ?? '{}')
  const details = answer?.details as { ok?: unknown } | undefined
  return (okFalseOnly ? details?.ok === false : isToolFailure(details)) ? details : undefined
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('T-U-24.3.12 each pack’s failures come in the one shape', () => {
  it.each(PACKS)('cooperate-%s', async (pack) => {
    const tools = await toolsOf(pack)
    expect(tools.length).toBeGreaterThan(0)
    const problems: string[] = []
    let failures = 0
    for (const tool of tools) {
      const cases: Array<[string, () => void]> = [
        ...HOST_REPLIES.map(([label, reply]) => [label, () => stubHost(reply)] as [string, () => void]),
        ['a network error', () => {
          vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:9/'); vi.stubEnv('COOPERATE_TOKEN', 'made-up-token')
          vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
        }],
        ['no host connection', () => { vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '') }],
      ]
      for (const [label, arrange] of cases) {
        vi.unstubAllGlobals(); vi.unstubAllEnvs()
        arrange()
        const failure = await failureOf(() => tool.execute(`call-${tool.name}`, argsFor(tool), undefined, undefined, {}), OK_FALSE_ONLY.has(pack))
        if (failure === undefined) continue
        failures++
        const found = toolFailureProblems(failure)
        if (found.length) problems.push(`${tool.name} / ${label}: ${found.join(', ')} ${JSON.stringify(failure).slice(0, 240)}`)
      }
    }
    expect(problems).toStrictEqual([])
    expect(failures).toBeGreaterThan(0)
  })

  it('a thin reply fails the contract: the check is not vacuous', () => {
    expect(toolFailureProblems({ ok: false, code: 'timeout' })).toStrictEqual(expect.arrayContaining(['message', 'action', 'waitedMs']))
    expect(toolFailureProblems({ error: 'page-loading' })).toStrictEqual(expect.arrayContaining(['ok-not-false', 'code', 'message']))
    expect(toolFailureProblems({ ok: false, code: 'unsupported-key', message: 'That key is not one terminal_press knows.', action: 'terminal_press', panelId: 'p' })).toStrictEqual(['accepted'])
    expect(toolFailureProblems({ ok: false, code: 'page-script-failed', message: 'The page failed.', action: 'browser_read', panelId: 'p', cause: 'at https://shop.example.test/a' })).toStrictEqual(['address'])
    expect(toolFailureProblems({ ok: false, code: 'command-failed', message: 'The command failed.', action: 'browser_click', cause: 'x'.repeat(CAUSE_LIMIT + 1) })).toStrictEqual(['cause-length'])
  })
})

describe('T-U-24.3.12 no pack builds a failure by hand', () => {
  const root = path.dirname(new URL(import.meta.url).pathname)
  /** Throws that never reach the agent as a tool's answer: a context hook's image resize, a
   *  frame read caught and reported per frame. */
  const ALLOWED = [
    /cooperate-artifact\/index\.ts: +if \(!image\) throw new Error\(cliText\('packArtifact\.resizeFailed'\)\)/,
    /cooperate-media\/index\.ts: +if \(png\.length === 0\) throw new Error\('empty'\)/,
    /cooperate-media\/index\.ts: +if \(!image\) throw new Error\('resize-failed'\)/,
    /cooperate-pptx\/index\.ts: +if \(!image\) throw new Error\('resize-failed'\)/,
    /cooperate-ask-user\/index\.ts: +return \{ isError: true, content: \[\{ type: "text" as const, text: JSON\.stringify\(failure\) \}\], details: failure \}/,
    /cooperate-pptx\/index\.ts: .*isError: true, content: \[\{ type: 'text' as const, text: JSON\.stringify\(result\) \}\]/,
  ]
  it.each(PACKS)('cooperate-%s', (pack) => {
    const file = path.join(root, `cooperate-${pack}`, 'index.ts')
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const handRolled = lines
      .map(line => `cooperate-${pack}/index.ts: ${line}`)
      .filter(line => !/^\S+: +(?:\/\/|\/\*|\*)/.test(line))
      .filter(line => /\bok: false\b(?!,? \.\.\.)|throw new Error\(|isError: true/.test(line))
      .filter(line => !/completeToolFailure\(|toolFailure\(|refused\(|refusalText\(/.test(line))
      .filter(line => !ALLOWED.some(pattern => pattern.test(line)))
    expect(handRolled).toStrictEqual([])
  })

  it('a hand-rolled failure planted in a pack is found', () => {
    const planted = `cooperate-browser/index.ts:       if (!ok) throw new Error(JSON.stringify({ ok: false, code: 'timeout' }))`
    expect(/\bok: false\b|throw new Error\(/.test(planted) && !ALLOWED.some(pattern => pattern.test(planted))).toBe(true)
  })

  it('an installed pack carries the helper in place of its import', () => {
    for (const pack of PACKS) {
      const source = fs.readFileSync(path.join(root, `cooperate-${pack}`, 'index.ts'), 'utf8')
      if (!source.includes('shared/toolFailure')) continue
      const installed = inlineToolFailure(source)
      expect(installed, pack).not.toMatch(/from ['"][^'"]*shared\/toolFailure['"]/)
      expect(installed, pack).toContain('function toolFailureProblems')
    }
  })
})

describe('T-U-24.3.12 spawn_agent refuses an unknown or ambiguous model with the choices in that reply', () => {
  const served = [{ provider: 'anthropic', id: 'claude-sonnet-4' }, { provider: 'openai', id: 'gpt-5' }, { provider: 'azure', id: 'gpt-5' }]

  /** The spawn service's real batch for one worker naming `model`, as the host answers it. */
  async function spawnReply(model: string): Promise<unknown> {
    const { createSpawnService } = await import('../../main/agents/spawn')
    const service = createSpawnService({
      hasSpawn: () => true, requireSpawn: () => {}, defaultModel: () => undefined,
      resolveRole: async () => ({ name: 'researcher', description: 'Research', tools: ['read'], grants: [], operationalRules: '', defaultPersona: '' }),
      callerModel: () => 'anthropic/claude-sonnet-4', servedModels: async () => served,
      prepareTask: async () => 'Read', preflight: async () => {}, authorize: async () => ({}),
      create: async () => { throw new Error('created') }, assign: async () => {}, grant: () => {}, start: async () => {}, log: () => {},
    })
    const batch = await service.spawnBatch({ actor: { id: 'lead', kind: 'agent', displayName: 'Lead' } as never, workspaceId: 'ws', sessionKey: 's' }, [{ goal: 'Read the sources', role: 'researcher', task: 'Read', model }])
    return { result: [], spawnResults: batch.results, ...(batch.commentary ? { commentary: batch.commentary } : {}) }
  }

  it.each([
    ['several providers serve it', 'gpt-5', 'model-ambiguous', ['openai/gpt-5', 'azure/gpt-5']],
    ['no provider serves it', 'gpt-9', 'model-unknown', ['openai/gpt-5', 'azure/gpt-5', 'anthropic/claude-sonnet-4']],
  ])('%s', async (_label, model, code, accepted) => {
    const reply = await spawnReply(model)
    vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:9/'); vi.stubEnv('COOPERATE_TOKEN', 'made-up-token')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: reply }) })))
    const spawn = (await toolsOf('team')).find(tool => tool.name === 'spawn_agent')!
    const failure = await failureOf(() => spawn.execute('call-spawn', { workers: [{ goal: 'Read the sources', role: 'researcher', task: 'Read', model }] }, undefined, undefined, {}))
    expect(toolFailureProblems(failure)).toStrictEqual([])
    expect(failure).toMatchObject({ ok: false, code, action: 'spawn_agent', accepted })
  })
})

