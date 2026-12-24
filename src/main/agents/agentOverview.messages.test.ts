// What the CLI and agents read (`get`) stays fixed English with no message
// refs; what windows read (`workspace`) carries the ref beside the same English.
import { expect, test } from 'vitest'
import type { Actor } from '../../shared/types'
import { messageText } from '../../shared/i18n'
import { createAgentOverviewService } from './agentOverview'
import { createAgentActivity } from './agentActivity'
const actor = (id: string, extra: Partial<Actor> = {}) => ({ id, kind: 'agent', host: 'pi', displayName: id, workspaceId: 'ws', createdAt: '2026-01-01T00:00:00Z', ...extra } as Actor)

test('the tracker keeps a ref for its own sentences and none for the agent’s words', () => {
  const tracker = createAgentActivity()
  tracker.event('a', { type: 'agent_start' })
  expect(tracker.get('a')).toMatchObject({ activity: 'Thinking', activityRef: { key: 'overview:activity.thinking' } })
  tracker.event('a', { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } })
  expect(tracker.get('a')).toMatchObject({ activity: 'Writing reply', activityRef: { key: 'overview:activity.writingReply' } })
  tracker.event('a', { type: 'tool_execution_start', toolCallId: 't', toolName: 'read', args: { path: '/work/a' } }, '/work')
  expect(tracker.get('a')).toMatchObject({ activity: 'Reading a', activityRef: { key: 'overview:activity.tool.read', params: { file: 'a' } } })
  tracker.settled('a', 'settled', 'Which folder?')
  expect(tracker.get('a')).toMatchObject({ activity: 'Which folder?', activityRef: null })
  const bare = createAgentActivity()
  bare.settled('b', 'failed', '')
  expect(bare.get('b')).toMatchObject({ activity: 'Agent failed', activityKind: 'error', activityRef: { key: 'overview:activity.failed' } })
  bare.settled('b', 'failed', '', 'boom')
  expect(bare.get('b')).toMatchObject({ activity: 'boom', activityRef: null })
})

test('windows get the ref; the CLI and agent copy is the same English without it', () => {
  const actors = [actor('parent'), actor('a', { parentActorId: 'parent' }), actor('term', { host: 'terminal' }), actor('broke')]
  const activity = createAgentActivity()
  const service = createAgentOverviewService({ actors: () => actors, activity, lifecycle: id => id === 'broke' ? 'failed' : id === 'parent' ? 'settled' : 'working', terminal: id => id === 'term' ? 'working' : '', paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
  activity.event('a', { type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: { command: 'pwd' } })
  const shown = new Map(service.workspace('ws').map(item => [item.actor.id, item]))
  expect(shown.get('a')).toMatchObject({ activity: 'Running pwd', activityRef: { key: 'overview:activity.tool.run', params: { command: 'pwd' } } })
  expect(shown.get('parent')).toMatchObject({ activity: 'Waiting on 1 sub-agents · a', activityRef: { key: 'overview:activity.waiting.named', params: { amount: 1, names: 'a' } } })
  expect(shown.get('parent')!.subAgents[0]).toMatchObject({ activity: 'Running pwd', activityRef: { key: 'overview:activity.tool.run' } })
  expect(shown.get('term')).toMatchObject({ activity: 'Working', activityRef: { key: 'overview:activity.terminal.working' } })
  expect(shown.get('broke')).toMatchObject({ activity: 'Agent failed', activityRef: { key: 'overview:activity.failed' }, failure: { source: 'turn-error', text: 'Agent failed', textRef: { key: 'overview:activity.failed' } } })
  for (const item of shown.values()) if (item.activityRef) expect(messageText(item.activityRef), item.actor.id).toBe(item.activity)

  for (const id of ['parent', 'a', 'term', 'broke']) {
    const english = service.get(id)
    expect(JSON.stringify(english), id).not.toContain('Ref')
    const { activityRef: _ref, ...rest } = shown.get(id)!
    expect(Object.keys(english), id).toStrictEqual(Object.keys(rest))
    expect(english.activity, id).toBe(shown.get(id)!.activity)
  }
  expect(service.get('broke').failure).toStrictEqual({ source: 'turn-error', text: 'Agent failed' })
  // A failure's code is for windows; the CLI and agent copy is the record as it was before codes.
  activity.settled('broke', 'failed', '', 'Queued agent session ended', 'queuedSessionEnded')
  expect(service.workspace('ws').find(item => item.actor.id === 'broke')!.failure).toStrictEqual({ source: 'turn-error', text: 'Queued agent session ended', code: 'queuedSessionEnded' })
  expect(service.get('broke').failure).toStrictEqual({ source: 'turn-error', text: 'Queued agent session ended' })
})

test('a question or a result summary on the line is content: no ref', () => {
  const actors = [actor('pi'), actor('done', { endedAt: '2026-01-02', outcome: 'done', outcomeSummary: 'Compared the fees' })]
  const activity = createAgentActivity()
  const service = createAgentOverviewService({ actors: () => actors, activity, lifecycle: id => id === 'pi' ? 'settled' : undefined, paused: () => false, interrupts: () => [], panel: () => ({ open: true }) })
  activity.event('pi', { type: 'agent_start' })
  activity.settled('pi', 'settled', 'Shall I continue?')
  const shown = new Map(service.workspace('ws').map(item => [item.actor.id, item]))
  expect(shown.get('pi')).toMatchObject({ activity: 'Shall I continue?', activityKind: 'question' })
  expect(shown.get('pi')!.activityRef).toBeUndefined()
  expect(shown.get('done')).toMatchObject({ activity: 'Compared the fees', activityKind: 'result' })
  expect(shown.get('done')!.activityRef).toBeUndefined()
})

test('T-U-041 an artifact tool\'s line names the artifact by its label once the chat has it in its Resources, and by what the agent passed until then', () => {
  const activity = createAgentActivity()
  const resources = [{ key: 'artifact:art_1a2b3c', type: 'artifact', name: 'Vendor comparison', access: 'write' as const, lastAt: '2026-11-11T10:00:00Z', open: false, history: [] }]
  const service = createAgentOverviewService({ actors: () => [actor('a'), actor('b')], activity, lifecycle: () => 'working', terminal: () => '', paused: () => false, interrupts: () => [], panel: () => ({ open: true }),
    history: who => ({ resources: who.id === 'a' ? resources : [], files: [] }) })
  const line = (id: string) => service.workspace('ws').find(item => item.actor.id === id)!
  activity.event('a', { type: 'tool_execution_start', toolCallId: 't1', toolName: 'artifact_show', args: { artifact: 'art_1a2b3c' } })
  expect(line('a')).toMatchObject({ activity: 'Showing artifact Vendor comparison', activityRef: { key: 'overview:activity.tool.artifact.show', params: { name: 'Vendor comparison' } } })
  // Another chat has not worked with it: the line keeps what the agent passed.
  activity.event('b', { type: 'tool_execution_start', toolCallId: 't2', toolName: 'artifact_show', args: { artifact: 'art_1a2b3c' } })
  expect(line('b').activity).toBe('Showing artifact art_1a2b3c')
  // Creating one names it by the label given, never by another artifact.
  activity.event('a', { type: 'tool_execution_end', toolCallId: 't1', toolName: 'artifact_show', result: {} })
  activity.event('a', { type: 'tool_execution_start', toolCallId: 't3', toolName: 'artifact_create', args: { label: 'Launch checklist' } })
  expect(line('a').activity).toBe('Making artifact Launch checklist')
})
