import { describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../../main/runtime/types'
import { PiRpcClient } from './piRpcClient'
import { SteeringDelivery } from './steeringDelivery'

function sleepTransport() {
  const commands: Array<Record<string, any>> = []
  const launches: Array<any> = []
  const callbacks = new Map<string, { line: (id: string, line: string) => void; exit: (id: string, code: number) => void }>()
  const state = { sessionFile: '/repo/chat.jsonl', model: { provider: 'faux', id: 'changed' }, thinkingLevel: 'high',
    isStreaming: false, isCompacting: false, pendingMessageCount: 0, autoCompactionEnabled: false,
    steeringMode: 'all', followUpMode: 'one-at-a-time', sessionName: 'My chat' }
  const stats = { tokens: { total: 123 }, cost: 0.25 }
  let fail = false
  let saved = true
  const runtime = { id: 'local', file: { stat: async () => { if (!saved) throw new Error('missing'); return { isFile: true } } }, agent: {
    start: vi.fn(async (options: any, line: any, exit: any) => {
      if (fail) throw new Error('offline')
      launches.push(options); callbacks.set(options.id, { line, exit }); return { id: options.id, pid: 123 }
    }),
    stop: vi.fn(),
    writeLine: (id: string, line: string) => {
      const command = JSON.parse(line); commands.push(command)
      const data = command.type === 'get_state' ? state : command.type === 'get_session_stats' ? stats : command.type === 'get_available_models' ? { models: [{ provider: 'faux', id: 'changed', name: 'Changed' }] } : command.type === 'get_commands' ? { commands: [{ name: 'plan', description: 'Plan', source: 'extension' }] } : command.type === 'get_fork_messages' ? { messages: [{ entryId: 'one', text: 'Earlier context' }] } : command.type === 'get_messages' ? { messages: [{ role: 'user', content: 'Earlier context' }] } : undefined
      callbacks.get(id)!.line(id, JSON.stringify({ type: 'response', id: command.id, success: true, data }))
    },
  } } as unknown as Runtime
  const client = new PiRpcClient(runtime, { cwd: '/repo', args: ['--system-prompt', 'Original role'], env: { COOPERATE_ALLOWED_TOOLS: '["read"]' } })
  return { client, runtime, launches, commands, callbacks, state, stats, fail: () => { fail = true }, unsave: () => { saved = false } }
}

describe('sleeping Pi transport', () => {
  it('delivers a prompt rejected as busy as steering, preserving its contents', async () => {
    const f = sleepTransport()
    const write = f.runtime.agent.writeLine
    let first = true
    f.runtime.agent.writeLine = (id, line) => {
      const command = JSON.parse(line)
      if (command.type === 'prompt' && first) {
        first = false
        f.commands.push(command)
        f.callbacks.get(id)!.line(id, JSON.stringify({ type: 'response', id: command.id, success: false, error: "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message." }))
      } else write(id, line)
    }
    await f.client.start()
    const images = [{ type: 'image' as const, data: 'image-data', mimeType: 'image/png' }]
    await f.client.prompt('Please adjust', images)
    expect(f.commands).toHaveLength(2)
    expect(f.commands[1]).toMatchObject({ type: 'prompt', message: 'Please adjust', images, streamingBehavior: 'steer' })
    await f.client.stop()
  })

  it('does not retry unrelated prompt errors', async () => {
    const f = sleepTransport()
    f.runtime.agent.writeLine = (id, line) => {
      const command = JSON.parse(line); f.commands.push(command)
      f.callbacks.get(id)!.line(id, JSON.stringify({ type: 'response', id: command.id, success: false, error: 'provider failed' }))
    }
    await f.client.start()
    await expect(f.client.prompt('hello')).rejects.toThrow('provider failed')
    expect(f.commands).toHaveLength(1)
    await f.client.stop()
  })

  it('snapshots a file-based role prompt before another launch can rewrite it', async () => {
    const f = sleepTransport()
    const read = vi.fn(async () => 'Frozen role contents')
    f.runtime.file.readFile = read
    const client = new PiRpcClient(f.runtime, { cwd: '/repo', args: ['--system-prompt', '/repo/SYSTEM.md'] })
    await client.start()
    expect(f.launches[0].args).toStrictEqual(['--system-prompt', 'Frozen role contents'])
    expect(read).toHaveBeenCalledWith('/repo/SYSTEM.md')
    await client.stop()
  })

  it('does not checkpoint when configuration becomes unsafe', async () => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start()
      f.client.configureSleep({ delayMs: () => 1, eligible: () => true, checkpointEligible: async () => false, wakeFailed: vi.fn() })
      await vi.advanceTimersByTimeAsync(1)
      expect(f.runtime.agent.stop).not.toHaveBeenCalled()
      await f.client.stop()
    } finally { vi.useRealTimers() }
  })

  it('restores an explicit auto-retry choice before dispatching the wake action', async () => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start(); await f.client.setAutoRetry(false)
      f.client.configureSleep({ delayMs: () => 1, eligible: () => true, wakeFailed: vi.fn() })
      await vi.advanceTimersByTimeAsync(1)
      const checkpointEnd = f.commands.length
      await f.client.getCommands()
      expect(f.commands.slice(checkpointEnd).map(command => command.type)).toStrictEqual([
        'get_state', 'set_thinking_level', 'set_auto_compaction', 'set_steering_mode', 'set_follow_up_mode', 'set_session_name', 'set_auto_retry', 'get_commands',
      ])
      expect([...f.commands].reverse().find(command => command.type === 'set_auto_retry')?.enabled).toBe(false)
      await f.client.stop()
    } finally { vi.useRealTimers() }
  })

  it('stops only the process, serves cached reads, resumes original launch with selected settings and ignores the old exit', async () => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start()
      const events = vi.fn(); f.client.onExit(events)
      f.client.configureSleep({ delayMs: () => 10, eligible: () => true, wakeFailed: vi.fn() })
      await vi.advanceTimersByTimeAsync(10)
      expect(f.runtime.agent.stop).toHaveBeenCalledOnce(); expect(f.client.isSleeping()).toBe(true)
      expect(await f.client.getState()).toStrictEqual(f.state); expect(await f.client.getSessionStats()).toStrictEqual(f.stats)
      expect(await f.client.getMessages()).toStrictEqual([{ role: 'user', content: 'Earlier context' }])
      expect(await f.client.getCommands(true)).toStrictEqual([{ name: 'plan', description: 'Plan', source: 'extension' }])
      expect(await f.client.getForkMessages(true)).toStrictEqual([{ entryId: 'one', text: 'Earlier context' }])
      expect(await f.client.getAvailableModels()).toStrictEqual([{ provider: 'faux', id: 'changed', name: 'Changed' }])
      expect(f.launches).toHaveLength(1)
      await Promise.all([f.client.prompt('first'), f.client.followUp('second')])
      expect(f.launches).toHaveLength(2)
      expect(f.launches[1]).toMatchObject({ cwd: '/repo', provider: 'faux', model: 'changed', env: { COOPERATE_ALLOWED_TOOLS: '["read"]' }, args: ['--system-prompt', 'Original role', '--session', '/repo/chat.jsonl'] })
      const commands = f.commands.slice(6)
      expect(commands.map(c => c.type)).toStrictEqual(['get_state', 'set_thinking_level', 'set_auto_compaction', 'set_steering_mode', 'set_follow_up_mode', 'set_session_name', 'prompt', 'follow_up'])
      expect(commands[1].level).toBe('high'); expect(commands[2].enabled).toBe(false)
      f.callbacks.get(f.launches[0].id)!.exit('old', 0)
      expect(f.client.isStarted()).toBe(true); expect(events).not.toHaveBeenCalled()
      await f.client.stop()
    } finally { vi.useRealTimers() }
  })

  // Always-On Server Fixes REQ-006 AC3 (T-U-23.3.06): a models save marks a sleeping chat stale, never wakes it.
  it('T-U-23.3.06 a refresh while asleep starts nothing; the next model list asks the agent', async () => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start()
      f.client.configureSleep({ delayMs: () => 10, eligible: () => true, wakeFailed: vi.fn() })
      await vi.advanceTimersByTimeAsync(10)
      expect(f.client.isSleeping()).toBe(true)
      const sent = f.commands.length
      await f.client.refreshCredentials()
      expect(f.launches).toHaveLength(1)
      expect(f.commands).toHaveLength(sent)
      await f.client.getAvailableModels()
      expect(f.commands.slice(sent).map(c => c.type)).toContain('get_available_models')
      await f.client.stop()
    } finally { vi.useRealTimers() }
  })

  it.each(['streaming', 'compacting', 'queue', 'unsaved'])('blocks sleeping with %s state', async condition => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start()
      if (condition === 'streaming') f.state.isStreaming = true
      if (condition === 'compacting') f.state.isCompacting = true
      if (condition === 'queue') f.state.pendingMessageCount = 1
      if (condition === 'unsaved') f.unsave()
      f.client.configureSleep({ delayMs: () => 1, eligible: () => true, wakeFailed: vi.fn() })
      await vi.advanceTimersByTimeAsync(100)
      expect(f.client.isSleeping()).toBe(false); expect(f.runtime.agent.stop).not.toHaveBeenCalled()
      await f.client.stop()
    } finally { vi.useRealTimers() }
  })

  it('reports wake failure once, rejects queued messages and quits without starting a process', async () => {
    vi.useFakeTimers()
    try {
      const f = sleepTransport(); await f.client.start()
      const failed = vi.fn()
      f.client.configureSleep({ delayMs: () => 1, eligible: () => true, wakeFailed: failed })
      await vi.advanceTimersByTimeAsync(1); f.fail()
      const results = await Promise.allSettled([f.client.prompt('keep me'), f.client.followUp('me too')])
      expect(results.map(r => r.status)).toStrictEqual(['rejected', 'rejected']); expect(failed).toHaveBeenCalledOnce()
      await f.client.stop(); expect(f.launches).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})

function runtimeWithStart(start: Runtime['agent']['start']): Runtime {
  return {
    id: 'local',
    agent: {
      start,
    },
  } as unknown as Runtime
}

describe('PiRpcClient startup lifecycle', () => {
  it('rejects when the process exits before startup completes', async () => {
    const runtime = runtimeWithStart(vi.fn(async (options, _onLine, onExit) => {
      onExit(options.id, 1, 'startup failed')
      return { id: options.id, pid: 123 }
    }))
    const client = new PiRpcClient(runtime, { cwd: '/repo' })

    await expect(client.start()).rejects.toThrow("The agent's process exited during startup")
    expect(client.isStarted()).toBe(false)
  })

  it('stops a process whose delayed startup finishes after cancellation', async () => {
    let resolveStart!: (value: { id: string; pid: number }) => void
    const stop = vi.fn()
    const runtime = runtimeWithStart(vi.fn(() => new Promise<{ id: string; pid: number }>(resolve => { resolveStart = resolve })))
    runtime.agent.stop = stop
    const client = new PiRpcClient(runtime, { cwd: '/repo' })
    const startup = client.start()
    const rejected = expect(startup).rejects.toThrow("The agent's startup was cancelled")
    await client.stop()
    resolveStart({ id: 'late', pid: 123 })
    await rejected
    expect(stop).toHaveBeenCalledTimes(2)
    expect(stop.mock.calls[0][0]).toBe(stop.mock.calls[1][0])
    expect(client.isStarted()).toBe(false)
  })

  it('resets its state when the transport fails to start', async () => {
    const runtime = runtimeWithStart(vi.fn(async () => {
      throw new Error('transport unavailable')
    }))
    const client = new PiRpcClient(runtime, { cwd: '/repo' })

    await expect(client.start()).rejects.toThrow('transport unavailable')
    expect(client.isStarted()).toBe(false)
  })
})

function transport() {
  let line!: Parameters<Runtime['agent']['start']>[1]
  let exit!: Parameters<Runtime['agent']['start']>[2]
  const writeLine = vi.fn()
  const runtime = { id: 'local', agent: {
    start: async (_options: unknown, onLine: typeof line, onExit: typeof exit) => { line = onLine; exit = onExit; return { id: 'x', pid: 1 } },
    writeLine, stop: vi.fn(),
  } } as unknown as Runtime
  const client = new PiRpcClient(runtime, { cwd: '/repo' })
  const respond = (data: unknown) => {
    const command = JSON.parse(writeLine.mock.calls.at(-1)![1])
    line('x', JSON.stringify({ type: 'response', id: command.id, success: true, data }))
  }
  return { client, writeLine, respond, exit: () => exit('x', 9, 'killed') }
}

describe('PiRpcClient queue and timeout contracts', () => {
  it('keeps Cate delivery IDs out of Pi steering commands', async () => {
    const { client, writeLine, respond } = transport()
    await client.start()
    const delivery = new SteeringDelivery(vi.fn())
    const sent = delivery.enqueue(() => client.steer('correction', [{ type: 'image', data: 'image', mimeType: 'image/png' }]), 'cate-message-id')
    const command = JSON.parse(writeLine.mock.calls[0][1])
    expect(command).toStrictEqual({ id: expect.any(String), type: 'steer', message: 'correction', images: [{ type: 'image', data: 'image', mimeType: 'image/png' }] })
    respond(undefined); await sent
  })

  it('T-U-3b.2.39 clearQueue sends clear_queue and unwraps data; thinking levels unwrap levels', async () => {
    const { client, writeLine, respond } = transport(); await client.start()
    const queue = client.clearQueue()
    expect(JSON.parse(writeLine.mock.calls[0][1])).toMatchObject({ type: 'clear_queue' })
    respond({ steering: ['s'], followUp: ['f'] })
    expect(await queue).toStrictEqual({ steering: ['s'], followUp: ['f'] })
    const levels = client.getAvailableThinkingLevels()
    expect(JSON.parse(writeLine.mock.calls[1][1])).toMatchObject({ type: 'get_available_thinking_levels' })
    respond({ levels: ['off', 'high'] }); expect(await levels).toStrictEqual(['off', 'high'])
  })
  it('T-U-3b.2.40 defaults to 30 seconds while abort sets no timer', async () => {
    vi.useFakeTimers()
    try {
      const { client, respond } = transport(); await client.start()
      const timed = client.getState(); const rejected = expect(timed).rejects.toThrow('Timeout waiting for response to get_state')
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(30000); await rejected
      const abort = client.abort(); expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(60000)
      respond(undefined); await abort
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it.each(['stop', 'exit'])('T-U-3b.2.40 untimed abort rejects on %s', async action => {
    const { client, exit } = transport(); await client.start()
    const pending = client.abort()
    const rejected = expect(pending).rejects.toThrow(action === 'stop' ? "The agent's session stopped" : "The agent's process exited (code 9):\nkilled")
    if (action === 'stop') await client.stop(); else exit()
    await rejected
  })
})

it('T-U-3b.3.12 sends discovery commands and unwraps models and levels', async () => {
  const { client, writeLine, respond } = transport(); await client.start()
  const models = client.getAvailableModels()
  expect(JSON.parse(writeLine.mock.calls[0][1])).toMatchObject({ type: 'get_available_models' })
  const rows = [{ provider: 'faux', id: 'one', name: 'One', contextWindow: 123, reasoning: true }]
  respond({ models: rows }); expect(await models).toStrictEqual(rows)
  const levels = client.getAvailableThinkingLevels()
  expect(JSON.parse(writeLine.mock.calls[1][1])).toMatchObject({ type: 'get_available_thinking_levels' })
  respond({ levels: ['off', 'max'] }); expect(await levels).toStrictEqual(['off', 'max'])
})

describe('private desktop credential broker', () => {
  it('authenticates requests, consumes them before tool/event listeners, and sanitizes failures', async () => {
    let emit!: (id: string, line: string) => void
    let launch: any
    const writeLine = vi.fn()
    const runtime = { id: 'srv_test', agent: {
      start: vi.fn(async (options, onLine) => { launch = options; emit = onLine; return { id: options.id, pid: 1 } }),
      writeLine, stop: vi.fn(),
    } } as unknown as Runtime
    const broker = vi.fn(async () => { throw new Error('invalid_grant private-refresh-token') })
    const client = new PiRpcClient(runtime, { cwd: '/repo' }, broker)
    const events = vi.fn()
    client.onEvent(events)
    await client.start()
    const frame = { type: 'cate_credentials', version: 1, token: launch.env.COOPERATE_AUTH_TOKEN, id: 'read-1', request: { operation: 'read', providerId: 'anthropic' } }
    emit(launch.id, JSON.stringify({ ...frame, token: 'wrong' }))
    emit(launch.id, JSON.stringify({ ...frame, version: 999 }))
    emit(launch.id, JSON.stringify({ ...frame, request: { operation: 'delete', providerId: 'anthropic' } }))
    expect(broker).not.toHaveBeenCalled()
    emit(launch.id, JSON.stringify(frame))
    await vi.waitFor(() => expect(writeLine).toHaveBeenCalledTimes(1))
    expect(events).not.toHaveBeenCalled()
    const response = JSON.parse(writeLine.mock.calls[0][1])
    expect(response).toMatchObject({ type: 'cate_credentials_response', success: false, error: expect.stringMatching(/reconnect/i) })
    expect(JSON.stringify(response)).not.toContain('private-refresh-token')
    await client.stop()
  })
})

describe('agent process ids', () => {
  it('two apps joined to one server never give their agent processes the same id (Always-On Server §7.2)', async () => {
    const first = sleepTransport()
    await first.client.start()
    vi.resetModules()
    const other = await import('./piRpcClient')
    const second = sleepTransport()
    const client = new other.PiRpcClient(second.runtime, { cwd: '/repo' })
    await client.start()
    expect(first.launches[0].id).toMatch(/-local$/)
    expect(second.launches[0].id).toMatch(/-local$/)
    expect(first.launches[0].id).not.toBe(second.launches[0].id)
    await client.stop()
    await first.client.stop()
  })
})
