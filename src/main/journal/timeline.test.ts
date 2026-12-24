import { expect, it } from 'vitest'
import { makeJournalEvent } from './envelope'
import { JournalTimeline, localJournalDay } from './timeline'
import type { JournalInput } from './envelope'

it('T-U-24.1.09 assigns increasing sequence and elapsed time across a wall-clock correction', () => {
  let wall = Date.parse('2026-12-12T02:30:00.000Z')
  let mono = 100
  const timeline = new JournalTimeline({ wall: () => wall, mono: () => mono, offset: () => -180 })
  expect(timeline.day).toBe('2026-12-11')
  expect(timeline.offset).toBe(-180)
  expect(localJournalDay(wall, 330)).toBe('2026-12-12')
  const first = timeline.stamp()
  wall -= 1000
  mono += 40
  const second = timeline.stamp()
  expect(first).toMatchObject({ seq: 1, mono: 0, ts: '2026-12-12T02:30:00.000Z' })
  expect(second).toMatchObject({ seq: 2, mono: 40, ts: '2026-12-12T02:29:59.000Z', run: first.run })
  expect(first.id).toMatch(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/)
  expect(second.id > first.id).toBe(true)
  expect(first.run).toMatch(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
})

it('T-U-24.1.09 keeps a source time beside the writer time for events from outside the main process', () => {
  const timeline = new JournalTimeline({ wall: () => Date.parse('2026-12-12T02:30:00.000Z'), mono: () => 0, offset: () => -180 })
  const renderer = makeJournalEvent(timeline.stamp(), { kind: 'panel.focus', srcTs: '2026-12-12T02:29:59.950Z', data: { type: 'editor' } }, value => value)
  expect(renderer).toMatchObject({ ts: '2026-12-12T02:30:00.000Z', srcTs: '2026-12-12T02:29:59.950Z', seq: 1 })
  const main = makeJournalEvent(timeline.stamp(), { kind: 'ws.close' }, value => value)
  expect(main.srcTs).toBeUndefined()
  expect(main.seq).toBe(2)
})

it('T-U-24.1.09 parents in-turn events on the turn, carries ref.session, parents a worker on its spawn_agent call, and writes a tool call after its child cli.call', async () => {
  const { AgentJournal } = await import('../../agent/main/agentJournal')
  const { cliJournalEvents } = await import('./cliJournal')
  // One sink in write order, as the writer would get the lines.
  const written: JournalInput[] = []
  const write = (event: JournalInput) => { written.push(event); return true }
  const parent = new AgentJournal({ ws: 'fixture-ws', actor: 'parent-actor', panel: () => 'fixture-panel', write, recording: () => true, now: () => 0 })
  parent.start({ sessionId: 'parent-session', transcript: '/synthetic/parent.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  parent.observe({ type: 'agent_start' })

  // A bash call whose `cooperate` command reaches the host while it runs.
  parent.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'bash-call', args: { command: 'cooperate panel list' } })
  for (const event of cliJournalEvents({ ws: 'fixture-ws', method: 'cate.panel.list', requestStart: 1, terminal: false,
    actor: 'parent-actor', toolCall: 'bash-call', toolContext: parent.runningBash('bash-call') }, 200, { result: [] }, 2)) write(event)
  parent.observe({ type: 'tool_execution_end', toolName: 'bash', toolCallId: 'bash-call', result: { content: [{ type: 'text', text: '[]' }] } })

  // A spawn_agent call whose worker session starts while it runs, as codingManager starts it.
  parent.observe({ type: 'tool_execution_start', toolName: 'spawn_agent', toolCallId: 'spawn-call', args: { role: 'researcher' } })
  const worker = new AgentJournal({ ws: 'fixture-ws', actor: 'worker-actor', panel: () => 'worker-panel', write, recording: () => true, now: () => 0 })
  worker.start({ sessionId: 'worker-session', transcript: '/synthetic/worker.jsonl', model: 'faux', role: 'worker', name: 'Worker',
    title: 'Worker', goal: '', guidanceHash: '', parentSpan: parent.toolSpan('spawn-call', 'spawn_agent') })
  worker.observe({ type: 'agent_start' })
  worker.observe({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] })
  parent.observe({ type: 'tool_execution_end', toolName: 'spawn_agent', toolCallId: 'spawn-call', result: { content: [{ type: 'text', text: 'started' }] } })
  // A failed call and a model change inside the same turn.
  parent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'read-call', args: { path: 'missing.md' } })
  parent.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'read-call', isError: true, result: { content: [{ type: 'text', text: 'ENOENT' }], details: {} } })
  parent.modelChanged('faux-2')
  parent.observe({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] })

  const parentEvents = written.filter(event => event.actor === 'parent-actor')
  const turn = parentEvents.find(event => event.kind === 'agent.turn')!
  const sessionStart = parentEvents.find(event => event.kind === 'agent.session.start')!
  const toolCalls = parentEvents.filter(event => event.kind === 'agent.tool.call')
  expect(toolCalls.map(event => event.ref?.toolCall)).toStrictEqual(['bash-call', 'spawn-call', 'read-call'])
  // Inside the turn: each call, the failed call's error and the model change have the turn's
  // span as parent; the turn's own parent is the session.
  const inTurn = parentEvents.filter(event => ['agent.tool.call', 'agent.tool.error', 'agent.model.change'].includes(event.kind))
  expect(inTurn.map(event => event.kind)).toStrictEqual(['agent.tool.call', 'agent.tool.call', 'agent.tool.call', 'agent.tool.error', 'agent.model.change'])
  for (const event of inTurn) expect(event.parent, event.kind).toBe(turn.span)
  expect(turn.parent).toBe(sessionStart.span)
  // Every session event, the CLI call made from the session's tool included, names its session.
  for (const event of parentEvents) expect(event.ref?.session, event.kind).toBe('ses_parent-session')
  for (const event of written.filter(event => event.actor === 'worker-actor')) expect(event.ref?.session, event.kind).toBe('ses_worker-session')
  // The worker session's parent is the parent's spawn_agent span.
  const workerStart = written.find(event => event.actor === 'worker-actor' && event.kind === 'agent.session.start')!
  const spawnCall = toolCalls.find(event => event.ref?.toolCall === 'spawn-call')!
  expect(workerStart.parent).toBe(spawnCall.span)
  // The bash call's line comes after the cli.call it caused, which names the call's span as its parent.
  const cliCall = written.findIndex(event => event.kind === 'cli.call')
  const bashCall = written.findIndex(event => event.kind === 'agent.tool.call' && event.ref?.toolCall === 'bash-call')
  expect(cliCall).toBeGreaterThanOrEqual(0)
  expect(cliCall).toBeLessThan(bashCall)
  expect(written[cliCall]).toMatchObject({ parent: written[bashCall].span, ref: { toolCall: 'bash-call' } })
})
