// Test Plan: external-tools §4.4.1, external-tools §4.4.3
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, expect, vi, test } from 'vitest'
import type { AgentTool } from '../../../shared/externalTools/types'
import extension from './index'

afterEach(() => vi.unstubAllGlobals())
afterEach(() => vi.unstubAllEnvs())

const schema = { type: 'object', properties: { recipient: { type: 'string' } } } as const
const service = (count = 1): AgentTool => ({
  id: 'sample', name: 'Sample', status: 'connected',
  actions: Array.from({ length: count }, (_, i) => ({ name: `read_${i}`, description: 'Read a record', inputSchema: schema, group: 'reads', setting: 'on' })),
})

function session(initial: AgentTool[]) {
  let data = initial
  let active = ['read']
  let start: () => Promise<void>
  const tools = new Map<string, ToolDefinition>()
  const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body)) as { method: string }
    return Response.json({ result: request.method === 'cate.tools.list' ? { tools: data } : { result: { content: [{ type: 'text', text: 'fixture' }] } } })
  })
  vi.stubGlobal('fetch', fetcher)
  vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:1/invoke')
  vi.stubEnv('COOPERATE_TOKEN', 'fixture-key')
  extension({ on: (_event: string, handler: () => Promise<void>) => { start = handler },
    getActiveTools: () => active, setActiveTools: (next: string[]) => { active = next },
    getAllTools: () => [...tools.values()], registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool) } as unknown as ExtensionAPI)
  return { tools, fetcher, start: () => start(), active: () => active, update: (value: AgentTool[]) => { data = value } }
}

test('T-I-21a.4.01 registers each action with the service prefix and published schema', async () => {
  const chat = session([service()])
  await chat.start()
  expect(chat.active()).toStrictEqual(['read', 'sample_read_0', 'external_tools_propose'])
  const tool = chat.tools.get('sample_read_0')!
  expect(tool.description).toBe('Sample: Read a record')
  expect(tool.parameters).toStrictEqual(schema)
})

test('T-I-21a.4.02 uses the three action proxies above the action limit', async () => {
  const chat = session([service(80)])
  await chat.start()
  expect(chat.active()).toHaveLength(82)
  chat.update([service(81)])
  await chat.start()
  expect(chat.active()).toStrictEqual(['read', 'external_tools_search', 'external_tools_describe', 'external_tools_call', 'external_tools_propose'])
})

test('T-I-21a.4.03 an unreachable host returns a row message and no fix without throwing', async () => {
  const chat = session([service()])
  await chat.start()
  chat.fetcher.mockRejectedValueOnce(new Error('Offline'))
  const tool = chat.tools.get('sample_read_0')!
  const result = await tool.execute('fixture', {}, undefined, undefined, {} as never)
  expect(result).toMatchObject({ details: { externalTool: {
    outcome: 'failed', service: 'Sample', message: { key: 'externalTools:agent.unreachable' },
  } } })
  expect(result.details).not.toHaveProperty('externalTool.fix')
})

test('T-I-21a.4.07 discovers additions and removals from the next prompt', async () => {
  const chat = session([])
  await chat.start()
  chat.update([service()])
  expect(chat.active()).toStrictEqual(['read', 'external_tools_propose'])
  await chat.start()
  expect(chat.active()).toStrictEqual(['read', 'sample_read_0', 'external_tools_propose'])
  chat.update([])
  expect(chat.active()).toContain('sample_read_0')
  await chat.start()
  expect(chat.active()).toStrictEqual(['read', 'external_tools_propose'])
})
