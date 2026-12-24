import { BRAND } from '../../../shared/brand'
import { afterEach, expect, vi, test } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import register, { TERMINAL_SECTION } from './index'

type Tool = { name: string; execute: (_id: string, params: Record<string, string>, signal?: AbortSignal) => Promise<{ isError?: boolean; details: any }> }
function setup() {
  const tools: Tool[] = []
  const hooks = new Map<string, (event: any) => Promise<any>>()
  const entries: any[] = []
  const api = { appendEntry: (customType: string, data: unknown) => entries.push({ type: 'custom', customType, data }), registerTool: (tool: unknown) => tools.push(tool as Tool), on: (name: string, hook: (event: any) => Promise<any>) => hooks.set(name, hook), getActiveTools: () => [] }
  register(api as unknown as ExtensionAPI)
  const tool = (name: string) => tools.find(candidate => candidate.name === name)!
  return { tool, hooks, entries, restart: async () => { tools.length = 0; register(api as unknown as ExtensionAPI); await (hooks.get('session_start') as any)({}, { sessionManager: { getEntries: () => entries } }) } }
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

test.each(['shell', 'Claude Code', 'Codex'])('routes %s prompt actions to the named visible panel, never private bash', async foregroundApp => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const calls: Array<{ method: string; args: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body)); calls.push(request)
    const result = request.method === 'cate.panel.list'
      ? [{ panelId: 'panel-12345678', type: 'terminal', name: 'My Terminal', foregroundApp }, { panelId: 'other', type: 'terminal', name: 'Other' }]
      : request.method === 'cate.terminal.read' ? { panelId: 'panel-12345678', text: foregroundApp === 'shell' ? '$ ' : `> ${foregroundApp}`, foregroundApp }
        : { ok: true }
    return { ok: true, json: async () => ({ result }) }
  }))
  const { tool, hooks, restart } = setup()
  expect((await tool('terminal_list').execute('1', {})).details.terminals).toHaveLength(2)
  expect((await tool('terminal_select').execute('2', { panelId: 'panel-12345678' })).details.panelName).toBe('My Terminal')
  await restart()
  expect((await tool('terminal_list').execute('resume', {})).details.selectedPanelId).toBe('panel-12345678')
  await expect(tool('terminal_type').execute('3', { text: 'help' })).rejects.toThrow('read-required')
  expect((await tool('terminal_read').execute('4', {})).details.foregroundApp).toBe(foregroundApp)
  await hooks.get('before_agent_start')!({})
  await expect(tool('terminal_type').execute('4b', { text: 'help' })).rejects.toThrow('read-required')
  await tool('terminal_read').execute('4c', {})
  expect((await tool('terminal_type').execute('5', { text: 'help' })).details).toMatchObject({ panelId: 'panel-12345678', panelName: 'My Terminal', action: 'terminal_type' })
  await tool('terminal_press').execute('6', { key: 'enter' })
  expect(calls.filter(call => call.method === 'cate.terminal.type' || call.method === 'cate.terminal.press')).toStrictEqual([
    { method: 'cate.terminal.type', args: { panelId: 'panel-12345678', text: 'help' } },
    { method: 'cate.terminal.press', args: { panelId: 'panel-12345678', key: 'enter' } },
  ])
  await expect(hooks.get('tool_call')!({ toolName: 'bash', input: { command: 'help' } })).resolves.toMatchObject({ block: true })
  await expect(hooks.get('tool_call')!({ toolName: 'bash', input: { command: 'cooperate terminal type help' } })).resolves.toMatchObject({ block: true })
  await expect(hooks.get('tool_call')!({ toolName: 'bash', input: { command: 'cooperate panel list' } })).resolves.toBeUndefined()
  expect((await tool('terminal_release').execute('7', {})).details).toMatchObject({ panelId: 'panel-12345678', action: 'released' })
  await expect(tool('terminal_type').execute('8', { text: 'help' })).rejects.toThrow('read-required')
})

test('requests ownership once, requires a new read, and reports Terminal Control denial', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const calls: Array<{ method: string; args: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body)); calls.push(request)
    const result = request.method === 'cate.panel.list' ? [{ panelId: 'terminal-1', type: 'terminal', name: 'Build' }]
      : request.method === 'cate.panel.claims' ? []
        : request.method === 'cate.panel.claim' ? { ok: false, code: 'terminal-claim-approval-required' }
          : request.method === 'cate.panel.requestClaim' ? { interruptId: 'approval-1' }
            : request.method === 'cate.terminal.read' ? { panelId: 'terminal-1', text: '$ ' }
              : request.method === 'cate.terminal.type' ? { ok: false, code: 'terminal-input-disabled', message: 'enable Terminal → Control in Cate Global Settings → Terminal agents' }
                : { ok: true }
    return { ok: true, json: async () => ({ result }) }
  }))
  const { tool } = setup()
  await tool('terminal_select').execute('1', { panelId: 'terminal-1' })
  await tool('terminal_read').execute('2', {})
  const request = await tool('terminal_acquire').execute('3', { narrative: 'Run the build in Build' })
  expect(request.details.interruptId).toBe('approval-1')
  expect(calls.find(call => call.method === 'cate.panel.requestClaim')?.args).toStrictEqual({ panelId: 'terminal-1', narrative: 'Run the build in Build' })
  await expect(tool('terminal_type').execute('4', { text: 'npm test' })).rejects.toThrow('read-required')
  await tool('terminal_read').execute('5', {})
  // The denial reaches Pi as a failed call, with the same text.
  await expect(tool('terminal_type').execute('6', { text: 'npm test' })).rejects.toThrow('Cate Global Settings → Terminal agents')
})

test('rejects a title reference when multiple terminals fit and forgets a closed panel', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  let open = true
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const { method } = JSON.parse(String(options.body))
    return { ok: true, json: async () => ({ result: method === 'cate.panel.list'
      ? open ? [{ panelId: 'one', type: 'terminal', name: 'Shell' }, { panelId: 'two', type: 'terminal', name: 'Shell' }] : []
      : { ok: true } }) }
  }))
  const { tool } = setup()
  await expect(tool('terminal_select').execute('1', { panelId: 'Shell' })).rejects.toThrow('no-such-terminal')
  await tool('terminal_select').execute('2', { panelId: 'one' })
  open = false
  await expect(tool('terminal_read').execute('3', {})).rejects.toThrow('Selected terminal closed')
  expect((await tool('terminal_list').execute('4', {})).details.selectedPanelId).toBeNull()
})

test('T-U-092 a terminal call the host refuses reaches Pi as a failed call, with the refusal as its text; a success is unchanged', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const refusal = { ok: false, code: 'claim-held-by-human', message: 'The human owns this terminal.' }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const { method } = JSON.parse(String(options.body))
    const result = method === 'cate.panel.list' ? [{ panelId: 'terminal-1', type: 'terminal', name: 'Build' }]
      : method === 'cate.panel.claims' ? [{ panelId: 'terminal-1', owner: 'human' }]
        : method === 'cate.panel.claim' ? refusal
          : method === 'cate.panel.requestClaim' ? refusal
            : method === 'cate.panel.release' ? refusal
              : method === 'cate.terminal.read' ? { panelId: 'terminal-1', text: '$ ' }
                : { ok: true }
    return { ok: true, json: async () => ({ result }) }
  }))
  const { tool } = setup()
  // A success is unchanged: an ordinary result with its JSON as the text.
  const selected = await tool('terminal_select').execute('1', { panelId: 'terminal-1' })
  expect(selected).toStrictEqual({ content: [{ type: 'text', text: JSON.stringify(selected.details) }], details: expect.objectContaining({ action: 'selected', panelId: 'terminal-1' }) })
  expect(selected).not.toHaveProperty('isError')
  // Pi records a thrown tool as isError, with the message as the tool's text: the same JSON, refusal fields included.
  await expect(tool('terminal_acquire').execute('2', { narrative: 'Run the build' })).rejects.toThrow('"code":"claim-held-by-human"')
  await expect(tool('terminal_release').execute('3', {})).rejects.toThrow(JSON.stringify({ ...refusal, action: 'terminal_release', panelId: 'terminal-1', panelName: 'Build', step: 'released' }))
  // A host that cannot be reached is a failed call too.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(tool('terminal_list').execute('4', {})).rejects.toThrow('ECONNREFUSED')
})

test('T-U-12.D2.04 appends the Terminals protocol only when a terminal tool is active, and still resets the screen read', async () => {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  let active = ['read']
  register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as unknown as ExtensionAPI)
  await expect(hooks.get('before_agent_start')!({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  active = ['terminal_read']
  expect((await hooks.get('before_agent_start')!({ systemPrompt: 'Base' }))!.systemPrompt).toBe(`Base\n\n${TERMINAL_SECTION}`)
  for (const text of ['`terminal_list`', '`terminal_select`', '`terminal_read` before input', '`terminal_acquire` before the first write', 'never queue input while waiting', '`terminal_release`', `private \`bash\` may carry a ${BRAND.name} CLI call`]) expect(TERMINAL_SECTION).toContain(text)
})
