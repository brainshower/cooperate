import { expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import { createAgentOverviewService, resolveOverviewActor } from './agentOverview'
import { NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { createAgentActivity } from './agentActivity'
const actor = (id: string, extra: Partial<Actor> = {}) => ({ id, kind: 'agent', host: 'pi', displayName: id, workspaceId: 'ws', createdAt: '2026-01-01T00:00:00Z', ...extra } as Actor)
test('T-U-022 T-U-023 activity clears a stall without resetting status age, and a long tool never stalls', () => {
  let now = 1000; let paused = false
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const activity = createAgentActivity()
    const service = createAgentOverviewService({
      actors: () => [actor('pi')], activity, lifecycle: () => 'working', paused: () => paused,
      interrupts: () => [], panel: () => ({ open: true }), now: () => now,
    })
    activity.event('pi', { type: 'agent_start' })
    const since = service.get('pi').since
    now += 299999
    expect(service.get('pi').stalled).toBe(false)
    now++
    expect(service.get('pi')).toMatchObject({ status: 'working', stalled: true, since })
    paused = true
    expect(service.get('pi')).toMatchObject({ pause: 'pausing', since })
    activity.event('pi', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta' } })
    expect(service.get('pi')).toMatchObject({ stalled: false, since })
    activity.event('pi', { type: 'tool_execution_start', toolCallId: 'long', toolName: 'bash', args: { command: 'sleep 1200' } })
    now += 20 * 60000
    expect(service.get('pi')).toMatchObject({ status: 'working', stalled: false, since })
  } finally { clock.mockRestore() }
})
test('T-U-020 terminal permission activity stays bounded even when the interrupt carries explanatory text', () => {
  const service = createAgentOverviewService({
    actors: () => [actor('terminal', { host: 'terminal' })], activity: createAgentActivity(),
    lifecycle: () => undefined, terminal: () => 'permission-wait', paused: () => false,
    interrupts: () => [{ actor: { id: 'terminal' }, payload: { questions: [{ text: 'Claude Code is waiting for permission in the terminal' }] } }],
    panel: () => ({ panelId: 'terminal-panel', open: true }),
  })
  expect(service.get('terminal')).toMatchObject({ status: 'needs-input', activity: 'Waiting for permission', activityKind: 'question', resources: [], files: [], stats: { notMetered: true } })
})
test('assembles direct children, state duration, pause and closed outcomes from one model', () => {
  const actors = [actor('parent'), actor('child', { parentActorId: 'parent' }), actor('grandchild', { parentActorId: 'child' })]
  let now = 1000; let working = true
  const activity = createAgentActivity()
  const service = createAgentOverviewService({ actors: () => actors, activity, lifecycle: id => id === 'child' && working ? 'working' : 'settled', paused: id => id === 'grandchild', interrupts: () => [], now: () => now, panel: id => ({ panelId: id, open: true }) })
  expect(service.get('parent').status).toBe('waiting-on-sub-agents')
  expect(service.get('parent').subAgents.map(child => child.actor.id)).toStrictEqual(['child'])
  const since = service.get('parent').since; now += 2000
  expect(service.get('parent').since).toBe(since)
  working = false; actors[1].endedAt = '2026-01-02T00:00:00Z'
  expect(service.get('parent').status).toBe('idle')
  expect(service.get('child')).toMatchObject({ status: 'closed', outcome: 'stopped', since: actors[1].endedAt, resources: [], files: [] })
})
test('T-U-047 resolves exact ids, rejects ambiguous open names, and prefers latest closed name', () => {
  const actors = [actor('one', { displayName: 'Same' }), actor('two', { displayName: 'same' }), actor('old', { displayName: 'Past', endedAt: '2026-01-01' }), actor('new', { displayName: 'Past', endedAt: '2026-02-01' })]
  expect(resolveOverviewActor(actors, 'ws', 'one').id).toBe('one')
  try { resolveOverviewActor(actors, 'ws', 'one', 'same'); throw Error('must reject') } catch (error) { expect(error).toMatchObject({ code: 'ambiguous-actor' }) }
  try { resolveOverviewActor(actors, 'ws', 'one', 'missing'); throw Error('must reject') } catch (error) { expect(error).toMatchObject({ code: 'unknown-actor' }) }
  expect(resolveOverviewActor(actors, 'ws', 'one', 'one').id).toBe('one')
  expect(() => resolveOverviewActor(actors, 'ws', 'one', 'same')).toThrow('Ambiguous actor: one (Same), two (same)')
  expect(resolveOverviewActor(actors, 'ws', 'one', 'PAST').id).toBe('new')
  expect(() => resolveOverviewActor(actors, 'elsewhere', 'one', 'one')).toThrow('Unknown actor')
})

test('T-U-019 T-U-116 supplies a failure for live and restored closed failures without error events', () => {
  const actors = [actor('live'), actor('closed', { endedAt: '2026-01-02', outcome: 'failed', outcomeSummary: 'Restored failure' })]
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'failed', paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
  expect(service.get('live').failure).toStrictEqual({ source: 'turn-error', text: 'Agent failed' })
  expect(service.get('closed').failure).toStrictEqual({ source: 'turn-error', text: 'Restored failure' })
  actors[1].outcomeSummary = 'y'.repeat(600)
  expect(service.get('closed').failure).toStrictEqual({ source: 'turn-error', text: 'y'.repeat(499) + '…' })
  expect(service.get('live')).toMatchObject({ activity: 'Agent failed', activityKind: 'error' })
})
test('T-U-044 T-U-045 T-U-117 returns host shapes, direct children, window metadata and every closed outcome', () => {
  const actors = [actor('parent'), actor('worker', { parentActorId: 'parent' }), actor('terminal', { host: 'terminal', parentActorId: 'parent' })]
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: id => ({ panelId: id, open: id !== 'worker', canReopen: id === 'worker' }) })
  expect(service.get('parent')).toMatchObject({ actor: { host: 'pi', workspaceId: 'ws' }, goal: null, resources: [], files: [] })
  expect(service.get('parent').subAgents).toStrictEqual(expect.arrayContaining([expect.objectContaining({ actor: expect.objectContaining({ id: 'worker' }), startedAt: actors[1].createdAt, activityKind: null, windowOpen: false, canReopen: true })]))
  expect(service.get('terminal').stats).toMatchObject({ notMetered: true })
  for (const [input, output] of Object.entries({ done: 'done', failed: 'failed', aborted: 'stopped', incomplete: 'incomplete', escalate: 'escalated', handoff: 'handed-off' })) {
    actors[1].endedAt = '2026-01-02'; actors[1].outcome = input as Actor['outcome']
    expect(service.get('worker')).toMatchObject({ status: 'closed', outcome: output })
  }
})
test('T-U-019 T-U-115 reported failure wins over turn error and errored tools in the overview', () => {
  const activity = createAgentActivity()
  const service = createAgentOverviewService({ actors: () => [actor('a')], activity, lifecycle: () => 'failed', paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
  activity.event('a', { type: 'tool_execution_start', toolName: 'read', toolCallId: 'read', args: {} })
  activity.event('a', { type: 'tool_execution_end', toolCallId: 'read', isError: true, result: { content: [{ type: 'text', text: 'Tool failure' }] } })
  expect(service.get('a').failure).toMatchObject({ source: 'tool-call', toolCallId: 'read' })
  activity.settled('a', 'failed', '', 'x'.repeat(600))
  expect(service.get('a').failure).toStrictEqual({ source: 'turn-error', text: 'x'.repeat(499) + '…' })
  activity.event('a', { type: 'tool_execution_start', toolName: 'report_outcome', toolCallId: 'report', args: { outcome: 'failed', summary: 'Reported reason' } })
  activity.event('a', { type: 'tool_execution_end', toolCallId: 'report' })
  activity.settled('a', 'failed', '', 'Later error')
  expect(service.get('a').failure).toStrictEqual({ source: 'reported', text: 'Reported reason', toolCallId: 'report' })
})
test('T-U-044 lists direct sub-agents only, open newest first, then closed newest first', () => {
  const actors = [actor('parent'), actor('old-open', { parentActorId: 'parent', createdAt: '2026-01-01T00:00:00Z' }), actor('new-open', { parentActorId: 'parent', createdAt: '2026-01-03T00:00:00Z' }),
    actor('new-closed', { parentActorId: 'parent', createdAt: '2026-01-05T00:00:00Z', endedAt: '2026-01-06T00:00:00Z', outcome: 'done' }),
    actor('old-closed', { parentActorId: 'parent', createdAt: '2026-01-02T00:00:00Z', endedAt: '2026-01-07T00:00:00Z', outcome: 'done' }),
    actor('grandchild', { parentActorId: 'new-open', createdAt: '2026-01-08T00:00:00Z' })]
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: id => ({ panelId: id, open: true }) })
  expect(service.get('parent').subAgents.map(child => child.actor.id)).toStrictEqual(['new-open', 'old-open', 'new-closed', 'old-closed'])
})
test('T-U-117 windowOpen follows the panel while canReopen stays unchanged', () => {
  const actors = [actor('parent'), actor('worker', { parentActorId: 'parent', createdAt: '2026-01-03T00:00:00Z', endedAt: '2026-01-04T00:00:00Z', outcome: 'done' })]
  let open = true
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: id => ({ panelId: id, open: id === 'worker' ? open : true, canReopen: true }) })
  expect(service.get('parent').subAgents[0]).toMatchObject({ startedAt: '2026-01-03T00:00:00Z', status: 'closed', windowOpen: true, canReopen: true })
  open = false
  expect(service.get('parent').subAgents[0]).toMatchObject({ startedAt: '2026-01-03T00:00:00Z', status: 'closed', windowOpen: false, canReopen: true })
})
test('T-U-029 a waiting parent reads "Waiting on N sub-agents · names" through the overview', () => {
  const actors = [actor('parent'), actor('a', { parentActorId: 'parent' }), actor('b', { parentActorId: 'parent', createdAt: '2026-01-02T00:00:00Z' })]
  const activity = createAgentActivity()
  let parentLifecycle = 'settled'
  const service = createAgentOverviewService({ actors: () => actors, activity, lifecycle: id => id === 'parent' ? parentLifecycle : 'working', paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
  // Settled parent, both workers still running: the line names the pending workers.
  expect(service.get('parent')).toMatchObject({ status: 'waiting-on-sub-agents', activity: 'Waiting on 2 sub-agents · b, a', activityKind: 'wait' })
  // Parent blocked in agent_wait: the line names the awaited workers in call order.
  parentLifecycle = 'working'
  activity.event('parent', { type: 'tool_execution_start', toolCallId: 'wait', toolName: 'agent_wait', args: { workerIds: ['a', 'b'] } })
  expect(service.get('parent')).toMatchObject({ activity: 'Waiting on 2 sub-agents · a, b', activityKind: 'wait' })
})
test('T-U-116 a Pi needs-input agent reports the question kind in the overview', () => {
  const activity = createAgentActivity()
  let interrupts: Array<{ actor: { id: string }; payload: unknown }> = []
  const service = createAgentOverviewService({ actors: () => [actor('pi')], activity, lifecycle: () => 'settled', paused: () => false, interrupts: () => interrupts, panel: () => ({ open: true }) })
  // End-of-turn question from the tracker.
  activity.event('pi', { type: 'agent_start' })
  activity.settled('pi', 'settled', 'Shall I continue?')
  expect(service.get('pi')).toMatchObject({ status: 'needs-input', activity: 'Shall I continue?', activityKind: 'question' })
  // A pending ask_user interrupt while that tool is still in flight.
  activity.event('pi', { type: 'agent_start' })
  activity.event('pi', { type: 'tool_execution_start', toolCallId: 'ask', toolName: 'ask_user', args: {} })
  interrupts = [{ actor: { id: 'pi' }, payload: { questions: [{ text: 'Pick a board' }] } }]
  expect(service.get('pi')).toMatchObject({ status: 'needs-input', activity: 'Pick a board', activityKind: 'question' })
})

test('T-U-063 T-U-123 stalled parents and child summaries retain the authoritative last activity after thirty minutes', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-27T12:00:00Z'))
  try {
    const actors = [actor('parent'), actor('child', { parentActorId: 'parent' })]
    const activity = createAgentActivity()
    const service = createAgentOverviewService({ actors: () => actors, activity, lifecycle: () => 'working', paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
    activity.event('parent', { type: 'agent_start' })
    activity.event('child', { type: 'agent_start' })
    vi.advanceTimersByTime(30 * 60_000)
    expect(service.get('parent')).toMatchObject({ stalled: true, lastActivityAt: '2026-09-27T12:00:00.000Z', subAgents: [expect.objectContaining({ stalled: true, lastActivityAt: '2026-09-27T12:00:00.000Z' })] })
    expect(service.get('child')).toMatchObject({ stalled: true, lastActivityAt: '2026-09-27T12:00:00.000Z' })
  } finally { vi.useRealTimers() }
})
test('T-U-065 overview keeps all-seen requests quietly waiting and prioritizes a new unseen request', () => {
  let pending: Array<{ actor: { id: string }; payload: unknown; seenAt?: number }> = [{ actor: { id: 'pi' }, payload: {}, seenAt: 0 }]
  const service = createAgentOverviewService({ actors: () => [actor('pi')], activity: createAgentActivity(), lifecycle: () => 'working', paused: () => false, interrupts: () => pending, panel: () => ({ open: true }) })
  expect(service.get('pi').status).toBe('waiting-on-user')
  pending = [...pending, { actor: { id: 'pi' }, payload: {} }]
  expect(service.get('pi').status).toBe('needs-input')
})


test('exposes authoritative window availability on top-level overviews without retained closed panel IDs', () => {
  const service = createAgentOverviewService({ actors: () => [actor('saved', { endedAt: '2026-01-02' })], activity: createAgentActivity(),
    lifecycle: () => 'settled', paused: () => false, interrupts: () => [],
    panel: () => ({ panelId: 'retained-session', open: false, canReopen: true }),
  })
  expect(service.get('saved')).toMatchObject({ windowOpen: false, canReopen: true })
  expect(service.get('saved').actor.panelId).toBeUndefined()
})

test('reads shared inputs once and computes each actor once per workspace pass', () => {
  const actors = vi.fn(() => Array.from({ length: 24 }, (_, i) => actor(`a${i}`, i ? { parentActorId: `a${Math.floor((i - 1) / 2)}` } : {})))
  const interrupts = vi.fn(() => [])
  const panel = vi.fn(() => ({ open: false }))
  const stats = vi.fn(() => ({ models: [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: '2026-01-01' }))
  const service = createAgentOverviewService({ actors, interrupts, panel, stats, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false })
  expect(service.workspace('ws')).toHaveLength(24)
  expect(actors).toHaveBeenCalledExactlyOnceWith()
  expect(interrupts).toHaveBeenCalledExactlyOnceWith()
  expect(panel).toHaveBeenCalledTimes(24)
  expect(stats).toHaveBeenCalledTimes(24)
})

test.each(['inform', 'stalled', 'human-took-over', 'comment-reply'] as const)('%s records do not block the author or change a settled Pi into waiting', reason => {
  const service = createAgentOverviewService({ actors: () => [actor('pi')], activity: createAgentActivity(),
    lifecycle: () => 'settled', paused: () => false, panel: () => ({ open: true }),
    interrupts: () => [{ actor: { id: 'pi' }, reason, payload: { message: 'Update' } }] })
  expect(service.get('pi').status).toBe('idle')
})
test('A-U-29 AgentRef.color is the saved actor colour for agents and their sub-agents; a legacy actor gives the neutral grey', () => {
  const actors = [actor('parent', { color: '#c87090' }), actor('child', { parentActorId: 'parent', color: '#5fa89a' }), actor('legacy', { color: undefined as unknown as string })]
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: id => ({ panelId: id, open: true }) })
  expect(service.get('parent').actor.color).toBe('#c87090')
  expect(service.get('parent').subAgents[0].actor.color).toBe('#5fa89a')
  expect(service.workspace('ws').find(item => item.actor.id === 'child')?.actor.color).toBe('#5fa89a')
  expect(service.get('legacy').actor.color).toBe(NEUTRAL_ACTOR_COLOR)
})
test('B-U-05 AgentRef.voice is set only for actors in voiceActors; others, and a service with no isVoice, leave it out', () => {
  const actors = [actor('voice-chat'), actor('typed-chat'), actor('voice-child', { parentActorId: 'voice-chat' })]
  const voice = new Set(['voice-chat'])
  const service = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: () => ({ open: false }), isVoice: id => voice.has(id) })
  expect(service.get('voice-chat').actor.voice).toBe(true)
  expect(service.get('typed-chat').actor).not.toHaveProperty('voice')
  expect(service.get('voice-chat').subAgents[0].actor).not.toHaveProperty('voice')
  voice.delete('voice-chat')
  expect(service.get('voice-chat').actor).not.toHaveProperty('voice')
  const plain = createAgentOverviewService({ actors: () => actors, activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: () => ({ open: false }) })
  expect(plain.get('voice-chat').actor).not.toHaveProperty('voice')
})
