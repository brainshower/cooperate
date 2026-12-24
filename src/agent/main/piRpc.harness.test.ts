// Test Plan: phase-3b-pi-runtime §4.1
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, test } from 'vitest'
import { handleCodingEvent, useCodingStore } from '../renderer/codingStore'
import { getActivePiPids, requireHarnessNode, startPi, type PiHarness } from '../../test/piHarness/harness'
import { cutChatHistory } from './truncateChat'
import { listSessions } from './sessionFiles'
import { AgentLifecycleController } from './agentLifecycle'
import { SteeringDelivery } from './steeringDelivery'
import { normalizeAgentHookPayload } from '../../shared/agentHooks'
import { runtimes } from '../../main/runtime/runtimeManager'
import { formatLocator } from '../../shared/runtimeLocator'
import type { Runtime } from '../../main/runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'

const skipReason = requireHarnessNode()
const describeHarness = skipReason ? describe.skip : describe
const running = new Set<PiHarness>()
const fixtures = path.resolve('src/test/piHarness/fixtures')

async function readHarnessSessions(pi: PiHarness, sessionFile: string) {
  const runtimeId = `pi-harness-reader-${Date.now()}-${Math.random()}`
  const runtime = {
    id: runtimeId,
    file: {
      readFile: () => readFile(sessionFile, 'utf8'),
      readDir: async () => [{ name: path.basename(sessionFile), path: sessionFile, isDirectory: false }],
    },
  } as unknown as Runtime
  runtimes.register(runtime)
  try {
    return await listSessions(formatLocator({ runtimeId, path: pi.dir }), { scopeId: 'test' })
  } finally {
    runtimes.unregister(runtimeId)
  }
}

async function harness(...args: Parameters<typeof startPi>): Promise<PiHarness> {
  const value = await startPi(...args)
  running.add(value)
  const lifecycle = new AgentLifecycleController(value.client, {
    publish: (event) => handleCodingEvent('harness', event),
  })
  value.consume((event) => {
    handleCodingEvent('harness', event as { type: string; [key: string]: unknown })
    lifecycle.dispatch(event as { type: string; [key: string]: unknown })
    normalizeAgentHookPayload('pi', 'harness', { event: event.type })
  })
  const stop = value.stop.bind(value)
  value.stop = async () => { lifecycle.dispose(); await stop() }
  return value
}

afterEach(async () => {
  const values = [...running]
  running.clear()
  const consumerErrors = values.flatMap((value) => value.consumerErrors)
  const cleanup = await Promise.allSettled(values.map((value) => value.stop()))
  expect(cleanup.filter((result) => result.status === 'rejected'), 'Pi harness cleanup failed').toStrictEqual([])
  expect(consumerErrors, 'a real event consumer threw').toStrictEqual([])
})

afterAll(() => expect(getActivePiPids(), 'Pi harness leaked child processes').toStrictEqual([]))

describeHarness(`Pi RPC harness on Node >= 22.19${skipReason ? ` (${skipReason})` : ''}`, { timeout: 30_000 }, () => {
  test('T-I-3b.1.01 / T-U-3b.1.37 starts the installed Pi and immediately serves state, model selection, and models', async () => {
    const pi = await harness([])
    const state = await pi.client.getState() as { model: { provider: string; id: string } }

    expect(state.model).toMatchObject({ provider: 'faux', id: 'faux-1' })
    expect(pi.spawnOptions.cwd).toBe(pi.dir)
    expect(pi.spawnOptions.env).toMatchObject({ HOME: pi.dir, USERPROFILE: pi.dir, PI_CODING_AGENT_DIR: pi.agentDir })
    for (const value of [pi.spawnOptions.env?.HOME, pi.spawnOptions.env?.USERPROFILE, pi.spawnOptions.env?.PI_CODING_AGENT_DIR]) {
      expect(value).not.toBe(os.homedir())
      expect(value?.startsWith(pi.dir)).toBe(true)
    }
    await expect(pi.client.setModel('faux', 'faux-1')).resolves.toMatchObject({ provider: 'faux', id: 'faux-1' })
    await expect(pi.client.getAvailableModels()).resolves.toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'faux', id: 'faux-1' }),
    ]))
  })

  test('T-I-3b.1.02 / T-I-3b.1.03 / T-I-3b.1.17 streams thinking and text deltas through the real chat consumer and settles once', async () => {
    const pi = await harness([{ type: 'message', thinking: 'considering evidence', text: 'final answer' }])
    await pi.client.prompt('respond')
    await pi.waitFor('agent_settled')

    const updates = pi.events.filter((event) => event.type === 'message_update')
    expect(updates.every((event) => event.assistantMessageEvent != null)).toBe(true)
    expect(updates.some((event) => (event.assistantMessageEvent as { type?: string })?.type === 'thinking_delta')).toBe(true)
    expect(updates.some((event) => (event.assistantMessageEvent as { type?: string })?.type === 'text_delta')).toBe(true)
    const ended = pi.events.find((event) => event.type === 'message_end' && (event.message as { role?: string })?.role === 'assistant')
    expect(ended?.message).toMatchObject({ content: [{ type: 'thinking', thinking: 'considering evidence' }, { type: 'text', text: 'final answer' }] })
    expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
    const panel = useCodingStore.getState().panels.harness
    expect(panel.messages.at(-1)).toMatchObject({ type: 'assistant', text: 'final answer', thinking: 'considering evidence' })
    expect(pi.consumerErrors).toStrictEqual([])
  })

  test('resumes a shortened transcript and supplies only retained history to the next Pi turn', async () => {
    const pi = await harness([
      { type: 'message', text: 'keep-answer' },
      { type: 'message', text: 'discard-answer' },
    ])
    await pi.client.prompt('keep-question')
    await pi.waitFor('agent_end', event => JSON.stringify(event.messages).includes('keep-answer'))
    await pi.client.prompt('discard-question')
    await pi.waitFor('agent_end', event => JSON.stringify(event.messages).includes('discard-answer'))
    const state = await pi.client.getState() as { sessionFile: string }
    const original = await readFile(state.sessionFile, 'utf8')
    const anchor = original.split('\n').filter(Boolean).map(line => JSON.parse(line))
      .find(entry => entry.type === 'message' && entry.message.role === 'assistant').id
    const cut = cutChatHistory(original, '', anchor)!
    const replacement = state.sessionFile.replace(/\.jsonl$/, '-cut.jsonl')
    await writeFile(replacement, cut.transcript)
    await expect(pi.client.switchSession(replacement)).resolves.toStrictEqual({ cancelled: false })
    expect(JSON.stringify(await pi.client.getMessages())).toContain('keep-answer')
    expect(JSON.stringify(await pi.client.getMessages())).not.toContain('discard-')
    await pi.client.prompt('next-question')
    await pi.waitFor('agent_end', event => pi.events.filter(item => item.type === 'agent_end').indexOf(event) === 2)
    const context = JSON.stringify(await pi.client.getMessages())
    expect(context).toContain('keep-question')
    expect(context).toContain('next-question')
    expect(context).not.toContain('discard-')
  })

  // Pi 0.84.0 changelog: message_update removed cumulative message and partial fields.
  test('T-I-3b.1.18 (version-specific, Pi >= 0.84.0) message_update carries only assistantMessageEvent deltas', async () => {
    const pi = await harness([{ type: 'message', text: 'version-specific delta' }])
    await pi.client.prompt('respond')
    await pi.waitFor('agent_settled')

    const updates = pi.events.filter((event) => event.type === 'message_update')
    expect(updates.length).toBeGreaterThan(0)
    expect(updates.every((event) => event.assistantMessageEvent != null && !Object.hasOwn(event, 'message'))).toBe(true)
  })

  test('T-I-3b.1.04 executes a real read tool and feeds its result into the next faux step', async () => {
    const pi = await harness([{ type: 'read', path: 'fixture.txt', then: 'harness sentinel' }])
    await writeFile(path.join(pi.dir, 'fixture.txt'), 'harness sentinel')
    await pi.client.prompt('read the fixture')
    await pi.waitFor('agent_settled')

    expect(pi.events.some((event) => event.type === 'tool_execution_start' && event.toolName === 'read')).toBe(true)
    expect(pi.events.some((event) => event.type === 'tool_execution_end' && JSON.stringify(event).includes('harness sentinel'))).toBe(true)
    expect(pi.events.some((event) => event.type === 'message_end' && JSON.stringify(event).includes('tool-result-observed:harness sentinel'))).toBe(true)
  })

  test('T-I-3b.1.17 / T-I-3b.1.19 reports a scripted model error and still settles exactly once', async () => {
    const pi = await harness([{ type: 'message', text: 'partial', stopReason: 'error', errorMessage: 'scripted failure' }])
    await pi.client.prompt('fail')
    await pi.waitFor('agent_settled')

    const ended = pi.events.find((event) => event.type === 'message_end' && (event.message as { role?: string })?.role === 'assistant') as { message: { stopReason: string; errorMessage: string } }
    expect(ended.message).toMatchObject({ stopReason: 'error', errorMessage: 'scripted failure' })
    expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
  })

  test('T-I-3b.1.05 / T-I-3b.1.17 aborts a slow stream and settles with an aborted assistant message', async () => {
    const pi = await harness([{ type: 'message', text: 'a very long response '.repeat(80) }], { tokensPerSecond: 8, tokenSize: 1 })
    await pi.client.prompt('start')
    await pi.waitFor('message_update', (event) => (event.assistantMessageEvent as { type?: string })?.type === 'text_delta')
    await pi.client.abort()
    await pi.waitFor('agent_settled')

    const ended = pi.events.filter((event) => event.type === 'message_end').at(-1) as { message: { stopReason: string } }
    expect(ended.message.stopReason).toBe('aborted')
    expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
  })

  test('T-I-3b.1.06 / T-I-3b.1.07 queues steering and follow-up text and delivers both continuation turns', async () => {
    const pi = await harness([
      { type: 'message', text: 'first '.repeat(40) },
      { type: 'message', text: 'steered turn' },
      { type: 'message', text: 'follow-up turn' },
    ], { tokensPerSecond: 20, tokenSize: 1 })
    await pi.client.prompt('initial')
    await pi.waitFor('message_update', (event) => (event.assistantMessageEvent as { type?: string })?.type === 'text_delta')
    const statuses: string[] = []
    const messageId = useCodingStore.getState().appendUser('harness', 'steering instruction', 'sending')
    const delivery = new SteeringDelivery(event => {
      statuses.push(event.status)
      handleCodingEvent('harness', event)
    })
    pi.consume(event => delivery.onEvent(event as { type: string; [key: string]: unknown }))
    await delivery.enqueue(() => pi.client.steer('steering instruction'), messageId)
    expect(useCodingStore.getState().panels.harness.messages.find(message => message.id === messageId)).toMatchObject({ delivery: 'queued' })
    const steerQueued = await pi.waitFor('queue_update', (event) => (event.steering as string[])?.includes('steering instruction'))
    await pi.client.followUp('queued follow-up')
    const bothQueued = await pi.waitFor('queue_update', (event) => (event.followUp as string[])?.includes('queued follow-up'))
    await pi.waitFor('agent_settled')

    expect(statuses).toStrictEqual(['queued', 'delivered'])
    expect(useCodingStore.getState().panels.harness.messages.find(message => message.id === messageId)).toMatchObject({
      text: 'steering instruction', delivery: 'delivered',
    })
    expect(steerQueued).toMatchObject({ steering: ['steering instruction'], followUp: [] })
    expect(bothQueued).toMatchObject({ steering: ['steering instruction'], followUp: ['queued follow-up'] })
    const firstTurnEnd = pi.events.findIndex((event) => event.type === 'turn_end')
    const steerDelivery = pi.events.findIndex((event) => event.type === 'message_start' && JSON.stringify(event).includes('steering instruction'))
    const followUpDelivery = pi.events.findIndex((event) => event.type === 'message_start' && JSON.stringify(event).includes('queued follow-up'))
    const finalSettled = pi.events.map((event) => event.type).lastIndexOf('agent_settled')
    expect(firstTurnEnd).toBeGreaterThanOrEqual(0)
    expect(steerDelivery).toBeGreaterThan(firstTurnEnd)
    expect(followUpDelivery).toBeGreaterThan(steerDelivery)
    expect(finalSettled).toBeGreaterThan(followUpDelivery)
    expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
  })

  test('correlates real expanded templates, skill commands, duplicate text, and internal steering', async () => {
    const rootDir = makeTestTemp('steering-delivery-')
    const agentDir = path.join(rootDir, '.cooperate', 'agent')
    await mkdir(path.join(agentDir, 'prompts'), { recursive: true })
    await mkdir(path.join(agentDir, 'skills', 'delivery-test'), { recursive: true })
    await writeFile(path.join(agentDir, 'prompts', 'delivery-template.md'), 'Expanded correction: $@')
    await writeFile(path.join(agentDir, 'skills', 'delivery-test', 'SKILL.md'), '---\nname: delivery-test\ndescription: Delivery harness skill\n---\nSkill instruction for the delivery harness.')
    const pi = await harness([
      { type: 'message', text: 'first '.repeat(40) },
      { type: 'message', text: 'acknowledged all corrections' },
    ], { rootDir, tokensPerSecond: 20, tokenSize: 1 })
    await pi.client.setSteeringMode('all')
    const statuses: Array<[string, string]> = []
    const delivery = new SteeringDelivery(event => { statuses.push([event.messageId, event.status]); handleCodingEvent('harness', event) })
    pi.consume(event => delivery.onEvent(event as { type: string; [key: string]: unknown }))
    await pi.client.prompt('initial')
    await pi.waitFor('message_update')
    await delivery.enqueue(() => pi.client.steer('Expanded correction: Cate'))
    const first = useCodingStore.getState().appendUser('harness', '/delivery-template Cate', 'sending')
    await delivery.enqueue(() => pi.client.steer('/delivery-template Cate'), first)
    const second = useCodingStore.getState().appendUser('harness', '/delivery-template Cate', 'sending')
    await delivery.enqueue(() => pi.client.steer('/delivery-template Cate'), second)
    const skill = useCodingStore.getState().appendUser('harness', '/skill:delivery-test', 'sending')
    await delivery.enqueue(() => pi.client.steer('/skill:delivery-test'), skill)
    const queued = pi.events.filter(event => event.type === 'queue_update').at(-1)?.steering as string[]
    expect(queued.filter(text => text === 'Expanded correction: Cate')).toHaveLength(3)
    expect(queued.at(-1)).toContain('Skill instruction for the delivery harness.')
    await pi.waitFor('agent_settled')
    expect(statuses).toStrictEqual([[first, 'queued'], [second, 'queued'], [skill, 'queued'], [first, 'delivered'], [second, 'delivered'], [skill, 'delivered']])
  })

  test('T-I-3b.1.08 runs manual compaction through the faux provider', async () => {
    const pi = await harness([
      { type: 'message', text: `first:${'context '.repeat(7_000)}` },
      { type: 'message', text: `second:${'context '.repeat(7_000)}` },
      { type: 'message', text: `third:${'context '.repeat(7_000)}` },
      { type: 'message', text: 'compact summary' },
      { type: 'message', text: 'turn prefix summary' },
    ])
    for (const marker of ['first:', 'second:', 'third:']) {
      const settled = new Promise<void>((resolve) => {
        pi.consume((event) => { if (event.type === 'agent_settled') resolve() })
      })
      await pi.client.prompt(`make history ${marker}`)
      await settled
    }
    const before = await pi.client.getState() as { messageCount: number }
    await pi.client.compact('summarize deterministically')
    const after = await pi.client.getState() as { messageCount: number }

    expect(pi.events.some((event) => event.type === 'compaction_start')).toBe(true)
    expect(pi.events.some((event) => event.type === 'compaction_end')).toBe(true)
    expect(after.messageCount).toBeLessThan(before.messageCount)
  }, 20_000)

  test('T-I-3b.1.16 relays a real cooperate-ask-user dialog response back to the tool', async () => {
    const askUserExtension = path.resolve('src/agent/extensions/cooperate-ask-user/index.ts')
    const pi = await harness([{
      type: 'tool', name: 'ask_user',
      args: { questions: [{ question: 'Choose?', options: [{ label: 'Alpha' }] }] },
      resultIncludes: 'Alpha', then: 'dialog answer observed',
    }], { args: ['-e', askUserExtension] })
    await pi.client.prompt('ask')
    const request = await pi.waitFor('extension_ui_request')
    expect(request).toMatchObject({ method: 'input' })
    const title = String(request.title)
    expect(title.startsWith('cate-ask-user:')).toBe(true)
    expect(JSON.parse(title.slice('cate-ask-user:'.length))).toStrictEqual({ questions: [{ question: 'Choose?', options: [{ label: 'Alpha' }] }] })
    pi.client.writeRaw({ type: 'extension_ui_response', id: request.id, value: JSON.stringify({ answers: [['Alpha']] }) })
    await pi.waitFor('agent_settled')

    expect(pi.events.some((event) => event.type === 'message_end' && JSON.stringify(event).includes('dialog answer observed'))).toBe(true)
  })

  test('T-I-3b.1.09 / T-I-3b.1.10 resumes a session with the same id, messages, model, and thinking level', async () => {
    const first = await harness([{ type: 'message', text: 'persisted answer' }], { keepDir: true })
    await first.client.setThinkingLevel('high')
    await first.client.prompt('persist this turn')
    await first.waitFor('agent_settled')
    const before = await first.client.getState() as { sessionFile: string; sessionId: string; messageCount: number; thinkingLevel: string; model: { provider: string; id: string } }
    running.delete(first)
    await first.stop()

    const resumed = await harness([], { rootDir: first.dir, args: ['--session', before.sessionFile] })
    const after = await resumed.client.getState() as typeof before
    expect(after).toMatchObject({
      sessionId: before.sessionId,
      messageCount: before.messageCount,
      thinkingLevel: 'high',
      model: { provider: 'faux', id: 'faux-1' },
    })
  })

  for (const version of ['0.80.6', '0.80.7']) {
    test(`T-I-3b.1.12 accepts auth.json written by Pi ${version} without rewriting it`, async () => {
      const source = path.join(fixtures, `auth-${version}.json`)
      const expected = await readFile(source, 'utf8')
      const pi = await harness([], { configFiles: { 'auth.json': source } })
      await expect(pi.client.getState()).resolves.toBeTruthy()
      await expect(readFile(path.join(pi.agentDir, 'auth.json'), 'utf8')).resolves.toBe(expected)
    })
  }

  test('T-I-3b.1.13 accepts models.json written by Pi 0.80.6 and lists its custom model', async () => {
    const source = path.join(fixtures, 'models-0.80.6.json')
    const pi = await harness([], { configFiles: { 'models.json': source } })
    await expect(pi.client.getAvailableModels()).resolves.toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'custom-openai', id: 'fixture-model' }),
    ]))
  })

  for (const version of ['0.80.6', '0.80.7', '0.85.1']) {
    test(`T-U-3b.1.25 / T-I-3b.1.14 / T-I-3b.1.15 opens the Pi ${version} session fixture on the installed Pi`, async () => {
      const sessionFile = path.join(fixtures, `session-${version}.jsonl`)
      const header = JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]) as { id: string }
      const pi = await harness([], { sessionFixture: sessionFile })
      const state = await pi.client.getState() as { sessionId: string; messageCount: number; thinkingLevel: string; model: { provider: string; id: string } }
      expect(state).toMatchObject({
        sessionId: header.id,
        messageCount: 3,
        thinkingLevel: 'high',
        model: { provider: 'faux', id: 'faux-1' },
      })
      if (version !== '0.85.1') {
        const sessions = await readHarnessSessions(pi, (await pi.client.getState() as { sessionFile: string }).sessionFile)
        expect(sessions).toStrictEqual(expect.arrayContaining([
          expect.objectContaining({ title: `Fixture ${version}`, named: true, messageCount: 4 }),
        ]))
      }
    })
  }

  test('T-I-3b.1.20 keeps the current chat consumer tolerant of the 0.85.1 event vocabulary', () => {
    const eventTypes = [
      'thinking_level_changed',
      'summarization_retry_scheduled',
      'summarization_retry_attempt_start',
      'summarization_retry_finished',
      'bash_execution_update',
      'entry_appended',
      'session_info_changed',
    ]
    for (const type of eventTypes) {
      expect(() => handleCodingEvent('synthetic-harness', { type })).not.toThrow()
    }
  })

  test('T-I-3b.1.21 reads a session name written by the live Pi process', async () => {
    const pi = await harness([{ type: 'message', text: 'named session answer' }])
    await pi.client.prompt('create the named session')
    await pi.waitFor('agent_settled')
    await pi.client.setSessionName('Quarterly review')
    const state = await pi.client.getState() as { sessionFile: string }
    const sessions = await readHarnessSessions(pi, state.sessionFile)
    expect(sessions).toStrictEqual(expect.arrayContaining([expect.objectContaining({ title: 'Quarterly review', named: true })]))
  })

  test('T-I-3b.1.22 emits and consumes thinking level off when selecting a non-reasoning model', async () => {
    const pi = await harness([])
    await pi.client.setThinkingLevel('high')
    await pi.client.setModel('faux', 'faux-basic')
    await pi.waitFor('thinking_level_changed', (event) => event.level === 'off')

    expect(useCodingStore.getState().panels.harness.thinkingLevel).toBe('off')
  })

  test('T-I-3b.1.23 applies a startup thinking level and reports the model clamp', async () => {
    const pi = await harness([])
    await pi.client.setThinkingLevel('medium')
    await expect(pi.client.getState()).resolves.toMatchObject({ thinkingLevel: 'medium' })

    await pi.client.setModel('faux', 'faux-basic')
    await pi.client.setThinkingLevel('medium')
    await expect(pi.client.getState()).resolves.toMatchObject({ thinkingLevel: 'off' })
  })

  test('T-I-3b.1.11 still stops the child when an event consumer throws', async () => {
    const pi = await startPi([{ type: 'message', text: 'cleanup proof' }])
    pi.consume(() => { throw new Error('consumer failed') })
    try {
      await pi.client.prompt('trigger consumer')
      await pi.waitFor('agent_settled')
      expect(pi.consumerErrors.length).toBeGreaterThan(0)
    } finally {
      await pi.stop()
    }
    expect(getActivePiPids()).toStrictEqual([])
  })
})
