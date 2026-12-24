import { expect, vi, test } from 'vitest'
import plan from '../extensions/cooperate-plan-mode'
import canvas from '../extensions/cooperate-canvas-mode'
import orchestrator from '../extensions/cooperate-orchestrator'

function extension(register: (api: any) => void, entries: any[]) {
  const commands = new Map<string, any>(); const hooks = new Map<string, any>(); const tools = new Map<string, any>()
  const sendMessage = vi.fn()
  register({ registerCommand: (k: string, v: any) => commands.set(k, v), registerTool: (v: any) => tools.set(v.name, v),
    on: (k: string, v: any) => hooks.set(k, v), sendMessage,
    appendEntry: (customType: string, data: any) => entries.push({ type: 'custom', customType, data: structuredClone(data) }) })
  const ctx = { ui: { setStatus: vi.fn() }, sessionManager: { getEntries: () => entries }, abort: vi.fn() }
  return { commands, hooks, tools, ctx, sendMessage }
}

test('restores plan restrictions, researcher count and last plan after a process restart and compaction', async () => {
  const entries: any[] = []
  const a = extension(plan, entries)
  await a.commands.get('plan').handler('0', a.ctx)
  await a.tools.get('plan_complete').execute('id', { summary: 'Remember me', steps: [{ title: 'Do it' }] }, undefined, undefined, a.ctx)
  const b = extension(plan, entries)
  await b.hooks.get('session_start')({}, b.ctx)
  expect((await b.hooks.get('before_agent_start')({ systemPrompt: '' })).systemPrompt).toContain('user selected zero researchers')
  await expect(b.hooks.get('tool_call')({ toolName: 'write' })).resolves.toMatchObject({ block: true })
  await b.commands.get('apply-plan').handler('fresh', b.ctx)
  expect(b.sendMessage.mock.calls[0][0].content).toContain('Remember me')
  const c = extension(plan, entries); await c.hooks.get('session_start')({}, c.ctx)
  await expect(c.hooks.get('before_agent_start')({ systemPrompt: '' })).resolves.toBeUndefined()
})

test.each([[canvas, 'canvas', 'inspect', 'Canvas access is INSPECT ONLY'], [orchestrator, 'orchestrate', '', 'Orchestration mode is ACTIVE']] as const)(
  'restores %s prompt mode from hidden session entries', async (register, command, args, expected) => {
    const entries: any[] = []; const a = extension(register, entries)
    await a.commands.get(command).handler(args, a.ctx)
    const b = extension(register, entries); await b.hooks.get('session_start')({}, b.ctx)
    expect((await b.hooks.get('before_agent_start')({ systemPrompt: 'base' })).systemPrompt).toContain(expected)
    await b.commands.get(command).handler('', b.ctx)
    const c = extension(register, entries); await c.hooks.get('session_start')({}, c.ctx)
    await expect(c.hooks.get('before_agent_start')({ systemPrompt: '' })).resolves.toBeUndefined()
  },
)
