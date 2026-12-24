// Test Plans: optimization-capture §4.1.11, optimization-capture §4.2.1, optimization-capture §4.2.3, optimization-capture §4.2.5, optimization-capture §4.2.6, optimization-capture §4.2.7, optimization-capture §4.2.8, optimization-capture §4.2.9, optimization-capture §4.2.14, journal-improvements §3.1
import { createHash } from 'node:crypto'
import { expect, vi, test } from 'vitest'
import type { JournalInput } from '../../main/journal/envelope'
import { AgentJournal, SHELL_CAPTURE_STATUS_KEY } from './agentJournal'

test('T-U-24.1.20 records completed tool calls, unmarked failures, and process exits with open calls', () => {
  const events: JournalInput[] = []
  let now = 0
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'actor-1', panel: () => 'panel-1',
    write: event => { events.push(event); return true },
    recording: () => true, now: () => now
  })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux-1', role: 'composer', title: 'Fixture', goal: '', guidanceHash: '' })
  journal.observe({ type: 'agent_start' })
  journal.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'one', args: { command: 'exit 7' } })
  const running = journal.runningBash('one')
  expect(running).toMatchObject({ ref: { session: 'ses_fixture-session', toolCall: 'one' } })
  now = 28
  journal.observe({
    type: 'tool_execution_end', toolName: 'bash', toolCallId: 'one', isError: true,
    result: { content: [{ type: 'text', text: 'Command exited with code 7' }], details: { shell: { exitCode: 7, ms: 25, outcome: 'failure' } } }
  })
  expect(journal.runningBash('one')).toBeUndefined()
  const call = events.find(event => event.kind === 'agent.tool.call')
  expect(call).toMatchObject({
    panel: 'panel-1', actor: 'actor-1', model: 'faux-1', span: running?.parent,
    ref: { session: 'ses_fixture-session', toolCall: 'one' },
    data: { tool: 'bash', ok: false, code: 'exit-7', ms: 28, args: { command: 'exit 7' }, shell: { exitCode: 7, ms: 25, outcome: 'failure' } }
  })
  expect(events.find(event => event.kind === 'agent.tool.error')).toMatchObject({
    data: { errorLevel: 'process_exit', message: 'Command exited with code 7', error: { code: 'exit-7', process: { exitCode: 7 } } }
  })
  for (const outcome of ['failed', 'refused', 'declined', 'ok']) {
    journal.observe({ type: 'tool_execution_end', toolName: 'connector', toolCallId: outcome,
      result: { content: [{ type: 'text', text: 'Synthetic response' }], details: { externalTool: { outcome } } } })
  }
  expect(events.filter(event => event.kind === 'agent.tool.error').map(event => event.data?.code)).toStrictEqual(['exit-7', 'failed', 'refused'])
  journal.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'open' })
  journal.exited(2, 'unexpected')
  expect(events.at(-1)).toMatchObject({
    kind: 'agent.process.exit', data: { exitCode: 2, lastToolCall: 'open', openToolCalls: ['open'] }
  })
})

test('T-U-24.1.30 records interventions without prompt or image contents', () => {
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'synthetic-ws', actor: 'synthetic-actor', panel: () => 'editor-1',
    write: event => { events.push(event); return true }, recording: () => true
  })
  journal.start({ sessionId: 'synthetic', transcript: '/fixture/session.jsonl', model: 'faux', role: 'main', title: 'Fixture', goal: '', guidanceHash: '' })
  const text = 'Synthetic private prompt text'
  journal.personMessage('prompt', text, ['synthetic-image-bytes'])
  journal.personMessage('steer', 'next')
  journal.personMessage('follow_up', 'later')
  journal.personAbort()
  expect(events.slice(1).map(({ kind, data }) => ({ kind, data }))).toStrictEqual([
    { kind: 'user.prompt', data: { length: text.length, images: true } },
    { kind: 'user.steer', data: { length: 4, images: false } },
    { kind: 'user.follow_up', data: { length: 5, images: false } },
    { kind: 'user.abort', data: {} }
  ])
  expect(events.slice(1).every(event => event.ref?.session === 'ses_synthetic')).toBe(true)
  expect(JSON.stringify(events)).not.toContain(text)
  expect(JSON.stringify(events)).not.toContain('synthetic-image-bytes')
})


test('T-U-24.1.26 records only successful reads of known skills with their source and file hash', async () => {
  const events: JournalInput[] = []
  const builtIn = '/fixture/project/.cooperate/skills/cooperate/SKILL.md'
  const extension = '/fixture/extension/alpha/SKILL.md'
  const user = '/fixture/extra/nested/demo/SKILL.md'
  const outside = '/fixture/other/SKILL.md'
  const content = Buffer.from('---\nname: example\n---\nA synthetic skill.\n')
  const read = vi.fn(async () => content)
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'actor-1', panel: () => 'panel-1',
    write: event => { events.push(event); return true }, recording: () => true,
    skills: {
      cwd: '/fixture/project', home: '/fixture/home',
      builtIn: [builtIn], extension: [extension], user: ['/fixture/extra'],
      read
    }
  })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Fixture', goal: '', guidanceHash: '' })
  function load(id: string, file: string, isError = false) {
    journal.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: id, args: { path: file } })
    journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: id, isError,
      result: { content: [{ type: 'text', text: 'Partial tool result' }] } })
  }
  load('seeded', builtIn)
  load('extension', extension)
  load('added', user)
  load('again', user)
  load('failed', user, true)
  load('outside', outside)
  const sha256 = createHash('sha256').update(content).digest('hex')
  await vi.waitFor(() => expect(events.filter(event => event.kind === 'agent.skill.load').map(({ ref, parent, data }) => ({
    toolCall: ref?.toolCall, session: ref?.session, parent, data
  }))).toStrictEqual([
    { toolCall: 'seeded', session: 'ses_fixture-session', parent: expect.any(String), data: { name: 'example', source: 'built-in', sha256 } },
    { toolCall: 'extension', session: 'ses_fixture-session', parent: expect.any(String), data: { name: 'example', source: 'extension', sha256 } },
    { toolCall: 'added', session: 'ses_fixture-session', parent: expect.any(String), data: { name: 'example', source: 'user', sha256 } },
    { toolCall: 'again', session: 'ses_fixture-session', parent: expect.any(String), data: { name: 'example', source: 'user', sha256, again: true } }
  ]))
  expect(read.mock.calls).toStrictEqual([[builtIn], [extension], [user], [user]])
  expect(events.find(event => event.kind === 'agent.tool.error')?.ref?.toolCall).toBe('failed')
})

test('T-U-24.1.28 carries worker identity, guidance changes, title and goal updates, and the final outcome', () => {
  const events: JournalInput[] = []
  let elapsed = 0
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'worker-actor', panel: () => 'worker-panel',
    write: event => { events.push(event); return true }, recording: () => true, now: () => elapsed
  })
  const originalHash = 'a'.repeat(64)
  const changedHash = 'b'.repeat(64)
  journal.start({ sessionId: 'worker-session', transcript: '/synthetic/worker.jsonl', model: 'faux', role: 'worker',
    name: 'Worker', title: 'New chat', goal: 'First goal', guidanceHash: originalHash, parentSpan: 'spn_parent' })
  journal.describe({ title: 'Suggested title', by: 'auto' })
  journal.describe({ title: 'Person title', by: 'person' })
  journal.describe({ title: 'Person title', by: 'person' })
  journal.describe({ goal: 'New goal', by: 'agent' })
  journal.observe({ type: 'agent_start' })
  journal.guidanceChanged(changedHash)
  journal.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'read-fixture' })
  journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'read-fixture', isError: true })
  elapsed = 350
  journal.observe({ type: 'agent_end', messages: [
    { role: 'assistant', stopReason: 'toolUse', usage: { input: 120, output: 12, cost: { total: 0.02 } } },
    { role: 'assistant', stopReason: 'stop', usage: { input: 150, output: 24, cost: { total: 0.04 } } },
  ] })
  journal.end('quit')
  journal.end('quit')
  expect(events[0]).toMatchObject({ kind: 'agent.session.start', parent: 'spn_parent',
    data: { name: 'Worker', title: 'New chat', goal: 'First goal', guidanceHash: originalHash } })
  expect(events.filter(event => event.kind === 'agent.session.rename').map(event => event.data)).toStrictEqual([
    { title: 'Suggested title', from: 'New chat', by: 'auto' },
    { title: 'Person title', from: 'Suggested title', by: 'person' },
    { title: 'Person title', from: 'Person title', by: 'agent', goal: 'New goal', goalFrom: 'First goal' },
  ])
  expect(events.find(event => event.kind === 'agent.turn')?.data).toMatchObject({ guidanceHash: changedHash, toolCalls: 1, stopReason: 'stop' })
  const outcome = events.filter(event => event.kind === 'agent.outcome')
  expect(outcome).toHaveLength(1)
  expect(outcome[0].data).toStrictEqual({
    outcome: 'done', toolCalls: 1, errors: { tool_error: 1, process_exit: 0, model_error: 0, run_error: 0 },
    tokens: { in: 270, out: 36 }, cost: 0.06, ms: 350, workers: 0,
  })
})

test('T-U-24.1.29 connects spawn and return chat events to the live tool call', () => {
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'parent-actor', panel: () => 'parent-panel',
    write: event => { events.push(event); return true }, recording: () => true,
  })
  journal.start({ sessionId: 'parent-session', transcript: '/synthetic/parent.jsonl', model: 'faux', role: 'main', title: 'Parent', goal: '', guidanceHash: '' })
  journal.observe({ type: 'agent_start' })
  journal.observe({ type: 'tool_execution_start', toolName: 'spawn_agent', toolCallId: 'spawn-tool' })
  const at = '2026-12-11T12:00:00.000Z'
  journal.chatEvent({ kind: 'spawn', at, toolCallId: 'spawn-tool', workers: [
    { actorId: 'child-actor', name: 'Child', role: 'reader', goal: 'Read fixture', started: true },
    { name: 'Unavailable', role: 'reader', goal: 'Read second fixture', started: false, reason: 'Unavailable', code: 'spawn-failed' },
  ] }, actorId => actorId === 'child-actor' ? 'ses_child' : undefined)
  journal.observe({ type: 'tool_execution_end', toolName: 'spawn_agent', toolCallId: 'spawn-tool' })
  journal.chatEvent({ kind: 'return', at, actorId: 'child-actor', name: 'Child', outcome: 'done', summary: 'Private result' })
  const tool = events.find(event => event.kind === 'agent.tool.call')
  const spawn = events.filter(event => event.kind === 'agent.spawn')
  expect(spawn).toStrictEqual([
    expect.objectContaining({ parent: tool?.span, data: { name: 'Child', role: 'reader', goal: 'Read fixture', started: true, session: 'ses_child' } }),
    expect.objectContaining({ parent: tool?.span, data: { name: 'Unavailable', role: 'reader', goal: 'Read second fixture', started: false, reason: 'Unavailable', code: 'spawn-failed' } }),
  ])
  expect(events.find(event => event.kind === 'agent.return')).toMatchObject({
    parent: tool?.span, data: { name: 'Child', outcome: 'done', summaryLength: 'Private result'.length }
  })
  expect(JSON.stringify(events)).not.toContain('Private result')
})


test('T-U-24.1.27 records provider errors and detailed upstream evidence when Pi includes it', () => {
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true,
  })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'fixture-model', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  const reply = (message: Record<string, unknown>) => journal.observe({ type: 'message_end', message: {
    role: 'assistant', provider: 'fixture-provider', stopReason: 'error', ...message,
  } })
  reply({ errorMessage: 'Synthetic prompt too long.', error: { code: 'context_length_exceeded', status: 400 } })
  reply({ errorMessage: 'Synthetic request aborted.', stopReason: 'aborted' })
  reply({ errorMessage: 'Synthetic rate limit.', error: { code: 'rate_limit', statusCode: 429, requestId: 'fixture-request', attempt: 2 } })
  reply({ stopReason: 'aborted' })
  reply({ stopReason: 'stop' })
  const rows = events.filter(event => event.kind === 'agent.model.error').map(event => event.data)
  expect(rows).toStrictEqual([
    expect.objectContaining({ provider: 'fixture-provider', model: 'fixture-model', code: 'context-length-exceeded',
      message: 'Synthetic prompt too long.', errorLevel: 'model_error',
      error: { code: 'context-length-exceeded', layer: 'provider', upstream: { httpStatus: 400 } } }),
    expect.objectContaining({ code: 'aborted', message: 'Synthetic request aborted.', errorLevel: 'model_error' }),
    expect.objectContaining({ code: 'rate-limit', message: 'Synthetic rate limit.', errorLevel: 'model_error',
      error: { code: 'rate-limit', layer: 'provider', upstream: { httpStatus: 429, requestId: 'fixture-request' }, retries: { attempt: 2 } } }),
  ])
})

function recordingJournal(now: () => number) {
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true, now,
  })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  return { events, journal }
}

test('T-U-24.1.15 tags a call repeated with the same tool and arguments three times in a turn as repeated-call', () => {
  const { events, journal } = recordingJournal(() => 0)
  let id = 0
  const call = (tool: string, args: Record<string, unknown>) => {
    const toolCallId = 'call-' + ++id
    journal.observe({ type: 'tool_execution_start', toolName: tool, toolCallId, args })
    journal.observe({ type: 'tool_execution_end', toolName: tool, toolCallId, result: { content: [] } })
  }
  journal.observe({ type: 'agent_start' })
  call('read', { path: 'a.md', limit: 5 })
  call('read', { limit: 5, path: 'a.md' })
  call('read', { path: 'b.md', limit: 5 })
  call('grep', { path: 'a.md', limit: 5 })
  call('read', { path: 'a.md', limit: 5 })
  call('read', { path: 'a.md', limit: 5 })
  journal.observe({ type: 'agent_end', messages: [] })
  journal.observe({ type: 'agent_start' })
  call('read', { path: 'a.md', limit: 5 })
  call('read', { path: 'a.md', limit: 5 })
  journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'never-started', result: { content: [] } })
  journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'never-started-2', result: { content: [] } })
  journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'never-started-3', result: { content: [] } })
  expect(events.filter(event => event.kind === 'agent.tool.call').map(event => event.tags ?? [])).toStrictEqual([
    [], [], [], [], ['repeated-call'], ['repeated-call'],
    [], [],
    [], [], [],
  ])
})

test('T-U-24.3.05 does not tag terminal reads and Enters with typing in between as repeated-call, and still tags them in a row', () => {
  const { events, journal } = recordingJournal(() => 0)
  let id = 0
  const call = (tool: string, args: Record<string, unknown> = {}) => {
    const toolCallId = 'call-' + ++id
    journal.observe({ type: 'tool_execution_start', toolName: tool, toolCallId, args })
    journal.observe({ type: 'tool_execution_end', toolName: tool, toolCallId, result: { content: [] } })
  }
  journal.observe({ type: 'agent_start' })
  for (let i = 0; i < 5; i++) {
    call('terminal_type', { text: `echo made-up-${i}` })
    call('terminal_press', { key: 'ENTER' })
    call('terminal_read')
  }
  call('terminal_read')
  call('terminal_read')
  call('terminal_press', { key: 'ENTER' })
  call('terminal_press', { key: 'ENTER' })
  const tags = events.filter(event => event.kind === 'agent.tool.call').map(event => event.tags ?? [])
  expect(tags.slice(0, 15).flat()).toStrictEqual([])
  // The last read had two more after it with nothing typed; the last Enter two more as well.
  expect(tags.slice(15)).toStrictEqual([[], ['repeated-call'], [], ['repeated-call']])
})

test('T-U-24.1.15 tags the same call made within 30 seconds after it failed as retried, and a later or different one not', () => {
  let now = 0
  const { events, journal } = recordingJournal(() => now)
  let id = 0
  const call = (args: Record<string, unknown>, failed: boolean, ms = 10) => {
    const toolCallId = 'call-' + ++id
    journal.observe({ type: 'tool_execution_start', toolName: 'fetch', toolCallId, args })
    now += ms
    journal.observe({ type: 'tool_execution_end', toolName: 'fetch', toolCallId, isError: failed,
      result: { content: [{ type: 'text', text: failed ? 'fetch failed' : 'ok' }] } })
  }
  journal.observe({ type: 'agent_start' })
  call({ url: 'https://example.test' }, true)
  now += 29_990
  call({ url: 'https://example.test' }, true)
  now += 30_001
  call({ url: 'https://example.test' }, false)
  call({ url: 'https://example.test' }, false)
  call({ url: 'https://other.test' }, true)
  call({ url: 'https://example.test' }, false)
  const calls = events.filter(event => event.kind === 'agent.tool.call')
  expect(calls.map(event => event.tags ?? [])).toStrictEqual([[], ['retried'], ['repeated-call'], ['repeated-call'], [], ['repeated-call']])
  expect(events.filter(event => event.kind === 'agent.tool.error').map(event => event.tags ?? [])).toStrictEqual([[], ['retried'], []])
})

test('T-U-24.1.15 does not tag an identical call that started before the failure as retried, and still tags the next one', () => {
  let now = 0
  const { events, journal } = recordingJournal(() => now)
  const args = { url: 'https://example.test' }
  const start = (toolCallId: string) => journal.observe({ type: 'tool_execution_start', toolName: 'fetch', toolCallId, args })
  const end = (toolCallId: string, failed: boolean) => journal.observe({ type: 'tool_execution_end', toolName: 'fetch', toolCallId, isError: failed,
    result: { content: [{ type: 'text', text: failed ? 'fetch failed' : 'ok' }] } })
  journal.observe({ type: 'agent_start' })
  start('first')
  now += 5
  start('overlapping')
  now += 100
  end('first', true)
  now += 100
  end('overlapping', false)
  now += 1_000
  start('after')
  now += 10
  end('after', false)
  const tags = Object.fromEntries(events.filter(event => event.kind === 'agent.tool.call')
    .map(event => [event.ref?.toolCall, event.tags ?? []]))
  expect(tags).toStrictEqual({ first: [], overlapping: [], after: ['retried', 'repeated-call'] })
})

test('T-U-24.1.15 keeps after-compaction beside a repeat tag on the first error after a compaction', () => {
  const { events, journal } = recordingJournal(() => 0)
  journal.observe({ type: 'agent_start' })
  for (const toolCallId of ['one', 'two']) {
    if (toolCallId === 'two') journal.compacted(1000, 200, 'threshold')
    journal.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId, args: { command: 'false' } })
    journal.observe({ type: 'tool_execution_end', toolName: 'bash', toolCallId, isError: true, result: { content: [{ type: 'text', text: 'failed' }] } })
  }
  expect(events.filter(event => event.kind === 'agent.tool.error').map(event => event.tags)).toStrictEqual([undefined, ['after-compaction', 'retried']])
})

test('T-U-24.1.52 journals argument and policy refusals with their layer and validation, never guessing one', () => {
  const { events, journal } = recordingJournal(() => 0)
  const refuse = (toolCallId: string, text: string, externalTool: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    journal.observe({ type: 'tool_execution_start', toolName: 'connector', toolCallId, args: { to: 'synthetic-secret-value' } })
    journal.observe({ type: 'tool_execution_end', toolName: 'connector', toolCallId,
      result: { content: [{ type: 'text', text }], details: { externalTool: { outcome: 'failed', ...externalTool } }, ...extra } })
  }
  refuse('invalid', 'INVALID_ARGS: The arguments do not match the action.', { validation: { message: "data must have required property 'subject'" } })
  refuse('credential', 'CREDENTIAL_IN_ARGS: A saved credential was found in the arguments.', {})
  refuse('changed', 'SCHEMA_CHANGED: The action changed while it waited for approval.', {})
  refuse('schema', 'SCHEMA_INVALID: The action has an input schema CoOperate cannot check.', {})
  refuse('unknown', 'UNKNOWN_TOOL: The tool is missing.', {})
  refuse('no-message', 'INVALID_ARGS: The arguments do not match the action.', {})
  journal.observe({ type: 'tool_execution_start', toolName: 'spawn_agent', toolCallId: 'bad-args', args: {} })
  journal.observe({ type: 'tool_execution_end', toolName: 'spawn_agent', toolCallId: 'bad-args', isError: true,
    result: { code: 'bad-args', content: [{ type: 'text', text: 'A worker needs a role.' }] } })
  journal.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'plain', args: {} })
  journal.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'plain', isError: true, result: { content: [{ type: 'text', text: 'ENOENT' }] } })
  expect(events.filter(event => event.kind === 'agent.tool.error').map(event => [event.ref?.toolCall, event.data?.error])).toStrictEqual([
    ['invalid', { code: 'invalid-args', layer: 'model-args', validation: { message: "data must have required property 'subject'" } }],
    ['credential', { code: 'credential-in-args', layer: 'policy', validation: { rule: 'no credentials in tool arguments' } }],
    ['changed', { code: 'schema-changed', layer: 'policy', validation: { rule: 'tool schema unchanged while approval was pending' } }],
    ['schema', { code: 'schema-invalid', layer: 'host' }],
    ['unknown', { code: 'unknown-tool' }],
    ['no-message', { code: 'invalid-args' }],
    ['bad-args', { code: 'bad-args', layer: 'model-args', validation: { message: 'A worker needs a role.' } }],
    ['plain', { code: 'tool-error' }],
  ])
  expect(JSON.stringify(events.map(event => event.data?.error))).not.toContain('synthetic-secret-value')
})

test('T-U-24.1.27 records model and thinking changes, compaction with an unknown size after, the after-compaction tag, and a cut-off reply as incomplete', () => {
  const { events, journal } = recordingJournal(() => 0)
  journal.modelChanged('faux')
  journal.thinkingChanged('low')
  // A finished turn first, so the cut-off turn after it is what makes the outcome incomplete.
  journal.observe({ type: 'agent_start' })
  journal.observe({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] })
  journal.observe({ type: 'agent_start' })
  journal.modelChanged('faux-larger')
  journal.thinkingChanged('low')
  journal.thinkingChanged('high')
  journal.compacted(120_000, undefined, 'threshold')
  journal.compacted(90_000, 30_000, 'manual')
  journal.observe({ type: 'message_end', message: { role: 'assistant', provider: 'fixture-provider', stopReason: 'error', errorMessage: 'Synthetic overload.' } })
  journal.observe({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'length', usage: { input: 10, output: 20 } }] })
  const turn = events.filter(event => event.kind === 'agent.turn')[1]
  expect(events.filter(event => event.kind === 'agent.model.change')).toStrictEqual([
    expect.objectContaining({ model: 'faux-larger', data: { field: 'model', from: 'faux', to: 'faux-larger' }, parent: turn.span }),
    expect.objectContaining({ data: { field: 'thinking', from: 'low', to: 'high' }, parent: turn.span }),
  ])
  expect(events.filter(event => event.kind === 'agent.compaction').map(event => event.data)).toStrictEqual([
    { before: 120_000, after: null, trigger: 'threshold' },
    { before: 90_000, after: 30_000, trigger: 'manual' },
  ])
  expect(events.find(event => event.kind === 'agent.model.error')?.tags).toStrictEqual(['after-compaction'])
  expect(turn.data).toMatchObject({ stopReason: 'length', tokens: { in: 10, out: 20 } })
  journal.end('closed')
  expect(events.find(event => event.kind === 'agent.outcome')?.data).toMatchObject({ outcome: 'incomplete' })
})

test('T-U-24.1.29 records a worker that started and then failed to fetch: the spawn says started, the failed call carries its error', () => {
  const { events, journal } = recordingJournal(() => 0)
  journal.observe({ type: 'agent_start' })
  journal.observe({ type: 'tool_execution_start', toolName: 'spawn_agent', toolCallId: 'spawn-fetch' })
  journal.chatEvent({ kind: 'spawn', at: '2026-12-11T12:00:00.000Z', toolCallId: 'spawn-fetch', workers: [
    { actorId: 'fetch-worker', name: 'Fetcher', role: 'researcher', goal: 'Fetch the synthetic page', started: true },
  ] }, () => 'ses_fetch_worker')
  journal.observe({ type: 'tool_execution_end', toolName: 'spawn_agent', toolCallId: 'spawn-fetch', result: { content: [] } })
  journal.observe({ type: 'tool_execution_start', toolName: 'fetch', toolCallId: 'fetch-call', args: { url: 'https://example.test/synthetic' } })
  journal.observe({ type: 'tool_execution_end', toolName: 'fetch', toolCallId: 'fetch-call', isError: true,
    result: { content: [{ type: 'text', text: 'fetch failed' }] } })
  expect(events.find(event => event.kind === 'agent.spawn')?.data).toMatchObject({ started: true, session: 'ses_fetch_worker' })
  const failed = events.find(event => event.kind === 'agent.tool.error')!
  expect(failed.data).toMatchObject({ tool: 'fetch', message: 'fetch failed' })
  expect(events.find(event => event.kind === 'agent.tool.call' && (event.data as { tool?: string }).tool === 'fetch')?.data).toMatchObject({ ok: false })
})

test('T-U-24.1.22 opens the session with shell capture unavailable and the running Pi version, and records bash calls without a shell record', () => {
  const events: JournalInput[] = []
  const journal = new AgentJournal({
    ws: 'fixture', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true,
  })
  journal.observe({ type: 'extension_ui_request', statusKey: SHELL_CAPTURE_STATUS_KEY, statusText: JSON.stringify({ pi: '0.0.0', shellCapture: 'unavailable' }) })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  journal.observe({ type: 'agent_start' })
  journal.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'bash-call', args: { command: 'true' } })
  journal.observe({ type: 'tool_execution_end', toolName: 'bash', toolCallId: 'bash-call', result: { content: [], details: {} } })
  expect(events.find(event => event.kind === 'agent.session.start')?.data).toMatchObject({ shellCapture: 'unavailable', pi: '0.0.0' })
  expect(events.find(event => event.kind === 'agent.tool.call')?.data).not.toHaveProperty('shell')
})

test('agent.model.error:aborted excludes only the turn explicitly stopped by the person', () => {
  const events: JournalInput[] = []
  const journal = new AgentJournal({ ws: 'ws', actor: 'a', panel: () => 'p',
    write: event => { events.push(event); return true }, recording: () => true })
  journal.start({ sessionId: 'demo', transcript: '/demo', model: 'faux', role: 'main', title: 'Demo', goal: '', guidanceHash: '' })
  for (const reason of ['aborted', 'error', 'aborted']) {
    journal.observe({ type: 'agent_start' })
    if (events.filter(e => e.kind === 'agent.turn').length < 2) journal.personAbort()
    const message = { role: 'assistant', stopReason: reason, errorMessage: 'synthetic' }
    journal.observe({ type: 'message_end', message })
    journal.observe({ type: 'agent_end', messages: [message] })
  }
  expect(events.filter(e => e.kind === 'agent.model.error').map(e => e.data?.code)).toStrictEqual(['provider-error', 'aborted'])
})

// pattern:not-enough-to-diagnose:agent.tool.error — CoOperate's own tools answer a failed call
// with JSON naming the reason; the record keeps that reason as its code, under the tool-answer layer.
function toolAnswer(journal: AgentJournal, tool: string, toolCallId: string, reply: string | unknown[], extra: Record<string, unknown> = {}) {
  journal.observe({ type: 'tool_execution_start', toolName: tool, toolCallId, args: {} })
  journal.observe({ type: 'tool_execution_end', toolName: tool, toolCallId, isError: true,
    result: { content: typeof reply === 'string' ? [{ type: 'text', text: reply }] : reply, ...extra } })
}

test('pattern:not-enough-to-diagnose:agent.tool.error records a tool reply\'s code field, its error prefix, or a bare error token, fingerprinted as agent.tool.error:<tool>:<code>', async () => {
  const { diagnosisGap } = await import('../../../scripts/harness-journal.mjs') as unknown as { diagnosisGap: (event: unknown) => string | null }
  const { journalFingerprint } = await import('../../main/journal/fingerprint')
  const { events, journal } = recordingJournal(() => 0)
  toolAnswer(journal, 'close_panel', 'claim', '{"ok":false,"code":"no-claim","message":"Synthetic panel has no claim."}')
  toolAnswer(journal, 'browser_search', 'loading', '{"error":"page-loading: Wait for navigation to finish, then search again."}')
  toolAnswer(journal, 'browser_read', 'timeout', '{"error":"timeout","method":"cate.browser.readCommand"}')
  toolAnswer(journal, 'terminal_press', 'key', '{"action":"terminal_press","error":"unsupported-key"}')
  toolAnswer(journal, 'set_goal', 'args', '{"ok":false,"code":"bad-args","message":"A goal needs text."}')
  const errors = events.filter(event => event.kind === 'agent.tool.error')
  expect(errors.map(event => [event.data?.code, event.data?.error])).toStrictEqual([
    ['no-claim', { code: 'no-claim', layer: 'tool-answer', upstream: { message: 'Synthetic panel has no claim.' } }],
    ['page-loading', { code: 'page-loading', layer: 'tool-answer', upstream: { message: 'page-loading: Wait for navigation to finish, then search again.' } }],
    ['timeout', { code: 'timeout', layer: 'tool-answer', upstream: { message: 'timeout' }, request: { method: 'cate.browser.readCommand' } }],
    ['unsupported-key', { code: 'unsupported-key', layer: 'tool-answer', upstream: { message: 'unsupported-key' }, request: { action: 'terminal_press' } }],
    ['bad-args', { code: 'bad-args', layer: 'model-args', validation: { message: 'A goal needs text.' } }],
  ])
  expect(events.filter(event => event.kind === 'agent.tool.call').map(event => event.data?.code)).toStrictEqual(['no-claim', 'page-loading', 'timeout', 'unsupported-key', 'bad-args'])
  for (const event of errors) expect(diagnosisGap(event), String(event.data?.code)).toBeNull()
  const fingerprint = (event: JournalInput) => journalFingerprint({ ...event, level: 'error' } as Parameters<typeof journalFingerprint>[0])
  expect(errors.map(fingerprint)).toStrictEqual([
    'agent.tool.error:close_panel:no-claim', 'agent.tool.error:browser_search:page-loading',
    'agent.tool.error:browser_read:timeout', 'agent.tool.error:terminal_press:unsupported-key',
    'agent.tool.error:set_goal:bad-args',
  ])
})

test('T-U-24.3.12 a failure reply in the one shape records its message, and its action, method, panel, host and wait as evidence, never its cause or choices', async () => {
  const { buildSchema } = await import('../../main/journal/kinds')
  const { events, journal } = recordingJournal(() => 0)
  toolAnswer(journal, 'browser_search', 'loading', JSON.stringify({ ok: false, code: 'page-loading', message: 'The page was still loading after 10 seconds.', action: 'browser_search',
    method: 'cate.browser.search', panelId: 'browser-1', host: 'docs.example.test', waitedMs: 10012, next: 'Try again in a moment, or read another page.' }))
  toolAnswer(journal, 'browser_read', 'script', JSON.stringify({ ok: false, code: 'page-script-failed', message: 'A script run in the page failed.', action: 'browser_read',
    panelId: 'browser-1', host: 'https://docs.example.test/private?q=1', cause: 'TypeError: synthetic', accepted: [{ panelId: 'browser-2', type: 'browser' }] }))
  const [loading, script] = events.filter(event => event.kind === 'agent.tool.error').map(event => event.data?.error)
  expect(loading).toStrictEqual({ code: 'page-loading', layer: 'tool-answer', upstream: { message: 'The page was still loading after 10 seconds.' },
    request: { action: 'browser_search', method: 'cate.browser.search', panelId: 'browser-1', host: 'docs.example.test' }, timing: { elapsedMs: 10012 } })
  // A host that is really an address is left out; the cause and the choices never reach the record.
  expect(script).toStrictEqual({ code: 'page-script-failed', layer: 'tool-answer', upstream: { message: 'A script run in the page failed.' }, request: { action: 'browser_read', panelId: 'browser-1' } })
  const errorRecord = (buildSchema() as { $defs: { errorRecord: { properties: { request: { properties: Record<string, unknown> } } } } }).$defs.errorRecord
  expect(Object.keys(errorRecord.properties.request.properties)).toStrictEqual(expect.arrayContaining(['action', 'method', 'host', 'panelId']))
})

test('pattern:not-enough-to-diagnose:agent.tool.error leaves malformed, non-object, long, prose and empty replies, CODE: replies and shell failures as they were', () => {
  const { events, journal } = recordingJournal(() => 0)
  toolAnswer(journal, 'browser_search', 'malformed', '{"error":"page-loading: cut off')
  toolAnswer(journal, 'browser_search', 'array', '[{"code":"no-claim"}]')
  toolAnswer(journal, 'browser_search', 'long', JSON.stringify({ code: 'x'.repeat(81) }))
  toolAnswer(journal, 'browser_search', 'not-token', '{"code":"No Claim","error":"Page Loading: synthetic"}')
  toolAnswer(journal, 'browser_search', 'prose', '{"error":"failed to load the synthetic page"}')
  toolAnswer(journal, 'browser_search', 'empty', [])
  journal.observe({ type: 'tool_execution_start', toolName: 'connector', toolCallId: 'server-code', args: {} })
  journal.observe({ type: 'tool_execution_end', toolName: 'connector', toolCallId: 'server-code',
    result: { content: [{ type: 'text', text: 'UNKNOWN_TOOL: {"code":"no-claim"}' }], details: { externalTool: { outcome: 'failed' } } } })
  toolAnswer(journal, 'bash', 'shell', '{"code":"no-claim"}', { details: { shell: { exitCode: 3, ms: 5, outcome: 'failure' } } })
  expect(events.filter(event => event.kind === 'agent.tool.error').map(event => [event.ref?.toolCall, event.data?.error])).toStrictEqual([
    ['malformed', { code: 'tool-error' }],
    ['array', { code: 'tool-error' }],
    ['long', { code: 'tool-error' }],
    ['not-token', { code: 'tool-error' }],
    ['prose', { code: 'tool-error' }],
    ['empty', { code: 'tool-error' }],
    ['server-code', { code: 'unknown-tool' }],
    ['shell', { code: 'exit-3', process: { exitCode: 3 } }],
  ])
})
