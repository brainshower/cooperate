// Test Plan: optimization-capture §4.2.2, optimization-capture §4.2.3, agent-ui-redesign §4.1.8
import * as sdk from '@earendil-works/pi-coding-agent'
import { expect, vi, test } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { registerShellCapture, shellErrorOutcome, SHELL_CAPTURE_PI_VERSION, SHELL_CAPTURE_STATUS_KEY } from './index'
import { ENV_NAMES } from '../../../shared/processEnvNames'

test('T-U-24.1.22 keeps stock bash when the Pi version or a required export differs', () => {
  const registerTool = vi.fn()
  const on = vi.fn()
  const pi = { registerTool, on } as unknown as ExtensionAPI
  registerShellCapture(pi, { ...sdk, VERSION: '0.0.0' })
  registerShellCapture(pi, { ...sdk, createLocalBashOperations: undefined })
  expect(registerTool).not.toHaveBeenCalled()
  expect(on).toHaveBeenCalledTimes(2)
  expect(sdk.VERSION).toBe(SHELL_CAPTURE_PI_VERSION)
  registerShellCapture(pi, sdk)
  expect(registerTool).toHaveBeenCalledOnce()
  expect(registerTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'bash' }))
})

test('T-U-24.1.21 classifies shell errors by the pinned Pi backend contract', () => {
  expect(shellErrorOutcome(new Error('aborted'))).toBe('aborted')
  expect(shellErrorOutcome(new Error('timeout:1'))).toBe('timeout')
  expect(shellErrorOutcome(new Error('spawn /synthetic/shell ENOENT'))).toBe('execution-error')
  expect(shellErrorOutcome('aborted')).toBe('execution-error')
})

/** A Pi stand-in that keeps the handlers and the registered bash tool, so the real bash
 *  tool definition and local shell run each call. */
function fakePi() {
  const handlers = new Map<string, (event: never, ctx: never) => unknown>()
  let tool: { execute(id: string, input: { command: string; description?: string }, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<{ content: Array<{ text?: string }> }> } | undefined
  const pi = {
    on: (name: string, handler: (event: never, ctx: never) => unknown) => { handlers.set(name, handler) },
    registerTool: (definition: typeof tool) => { tool = definition },
  } as unknown as ExtensionAPI
  return {
    pi, handlers,
    run: (id: string, command: string, ctx: unknown) => tool!.execute(id, { command }, undefined, undefined, ctx),
    runWith: (id: string, input: { command: string; description?: string }, ctx: unknown) => tool!.execute(id, input, undefined, undefined, ctx),
    tool: () => tool as unknown as { parameters: { properties: Record<string, unknown>; required?: string[] }; promptGuidelines?: string[] },
    result: (event: { toolName: string; toolCallId: string; details?: unknown }) => handlers.get('tool_result')!(event as never, {} as never) as { details?: { shell?: unknown } } | undefined,
  }
}

function settingsSpy(prefix?: string) {
  const create = vi.fn((_cwd: string, _agentDir: string, _options: { projectTrusted: boolean }) => ({
    getShellCommandPrefix: () => prefix, getShellPath: () => undefined,
  }))
  return { create, SettingsManager: { create } as unknown as typeof sdk.SettingsManager }
}

const context = (cwd: string, trusted = true) => ({
  cwd, isProjectTrusted: () => trusted, ui: { setStatus: vi.fn() },
  sessionManager: { getSessionId: () => 'synthetic-session', getSessionFile: () => undefined },
})
const output = (result: { content: Array<{ text?: string }> }) => result.content.map(part => part.text ?? '').join('').trim()

test('T-U-24.1.21 gives each shell call its own call id, keeps two overlapping calls apart, and records each outcome', async () => {
  const { pi, run, result } = fakePi()
  const { SettingsManager } = settingsSpy()
  registerShellCapture(pi, { ...sdk, SettingsManager, getAgentDir: () => '/synthetic/agent' })
  const ctx = context(process.cwd())
  const variable = '$' + ENV_NAMES.TOOL_CALL_ID
  const [first, second] = await Promise.all([
    run('call-first', `sleep 0.2; echo ${variable}`, ctx),
    run('call-second', `echo ${variable}; exit 3`, ctx).catch((error: Error) => error),
  ])
  expect(output(first as never)).toBe('call-first')
  expect(String((second as Error).message)).toContain('call-second')
  expect(result({ toolName: 'bash', toolCallId: 'call-first' })?.details?.shell).toStrictEqual({ exitCode: 0, outcome: 'success', ms: expect.any(Number) })
  expect(result({ toolName: 'bash', toolCallId: 'call-second', details: { truncation: 'kept' } })?.details).toStrictEqual({
    truncation: 'kept', shell: { exitCode: 3, outcome: 'failure', ms: expect.any(Number) },
  })
  // Each result is given once; a repeat finds nothing left to add.
  expect(result({ toolName: 'bash', toolCallId: 'call-first' })).toBeUndefined()
})

test('T-U-24.1.21 reads the shell settings at session start, or on the first call when the session start was missed', async () => {
  const atStart = fakePi()
  const started = settingsSpy('export SYNTHETIC_PREFIX=from-settings')
  registerShellCapture(atStart.pi, { ...sdk, SettingsManager: started.SettingsManager, getAgentDir: () => '/synthetic/agent' })
  const ctx = context(process.cwd())
  atStart.handlers.get('session_start')!({} as never, ctx as never)
  expect(started.create).toHaveBeenCalledOnce()
  expect(ctx.ui.setStatus).toHaveBeenCalledWith(SHELL_CAPTURE_STATUS_KEY, JSON.stringify({ pi: SHELL_CAPTURE_PI_VERSION, shellCapture: 'available' }))
  expect(output(await atStart.run('call-prefix', 'echo $SYNTHETIC_PREFIX', ctx))).toBe('from-settings')
  expect(started.create).toHaveBeenCalledOnce()

  const late = fakePi()
  const lazily = settingsSpy()
  registerShellCapture(late.pi, { ...sdk, SettingsManager: lazily.SettingsManager, getAgentDir: () => '/synthetic/agent' })
  expect(lazily.create).not.toHaveBeenCalled()
  await late.run('call-late', 'true', ctx)
  await late.run('call-later', 'true', ctx)
  expect(lazily.create).toHaveBeenCalledOnce()
})

test('T-U-24.1.21 reads project shell settings only when the project is trusted', () => {
  for (const trusted of [true, false]) {
    const { pi, handlers } = fakePi()
    const { create, SettingsManager } = settingsSpy()
    registerShellCapture(pi, { ...sdk, SettingsManager, getAgentDir: () => '/synthetic/agent' })
    handlers.get('session_start')!({} as never, context('/synthetic/project', trusted) as never)
    expect(create).toHaveBeenCalledWith('/synthetic/project', '/synthetic/agent', { projectTrusted: trusted })
  }
})

test('T-U-24.1.21 adds no shell record to terminal tools or a bash call it never ran', () => {
  const { pi, result } = fakePi()
  registerShellCapture(pi, { ...sdk, SettingsManager: settingsSpy().SettingsManager, getAgentDir: () => '/synthetic/agent' })
  expect(result({ toolName: 'terminal_type', toolCallId: 'call-type' })).toBeUndefined()
  expect(result({ toolName: 'terminal_press', toolCallId: 'call-press' })).toBeUndefined()
  expect(result({ toolName: 'bash', toolCallId: 'call-unknown' })).toBeUndefined()
})

test('T-U-24.1.22 reports shell capture unavailable with the running Pi version, and leaves its calls without a shell record', () => {
  const { pi, handlers } = fakePi()
  const registerTool = vi.fn()
  registerShellCapture({ ...pi, registerTool } as unknown as ExtensionAPI, { ...sdk, VERSION: '0.0.0' })
  const ctx = context('/synthetic/project')
  handlers.get('session_start')!({} as never, ctx as never)
  expect(ctx.ui.setStatus).toHaveBeenCalledWith(SHELL_CAPTURE_STATUS_KEY, JSON.stringify({ pi: '0.0.0', shellCapture: 'unavailable' }))
  expect(registerTool).not.toHaveBeenCalled()
  expect(handlers.has('tool_result')).toBe(false)
})

// Requirement (draft): REQ-008: The agent's shell tool shall take an optional description of what the command does, ask the agent for one, and run the command the same way with or without it.
test('T-U-26.1.102 takes an optional command description and runs the command with or without it', async () => {
  const { pi, run, runWith, tool } = fakePi()
  registerShellCapture(pi, { ...sdk, SettingsManager: settingsSpy().SettingsManager, getAgentDir: () => '/synthetic/agent' })
  const ctx = context(process.cwd())

  const plain = output(await run('call-plain', 'echo same', ctx))
  const described = output(await runWith('call-described', { command: 'echo same', description: 'Print a word' }, ctx))

  expect(tool().parameters.properties.description).toMatchObject({ type: 'string' })
  expect(tool().parameters.required).toStrictEqual(['command'])
  expect(tool().promptGuidelines?.some(line => /description/i.test(line))).toBe(true)
  expect([plain, described]).toStrictEqual(['same', 'same'])
})
