import { expect, vi, test } from 'vitest'
import { createAgentActivity } from './agentActivity'
test('T-U-019 T-U-116 tracks parallel tools, streaming, questions and failure sources', () => {
  const tracker = createAgentActivity()
  tracker.event('a', { type: 'tool_execution_start', toolCallId: 'one', toolName: 'read', args: { path: '/work/a' } }, '/work')
  tracker.event('a', { type: 'tool_execution_start', toolCallId: 'two', toolName: 'bash', args: { command: 'pwd' } }, '/work')
  expect(tracker.get('a').activity).toBe('Running pwd')
  tracker.event('a', { type: 'tool_execution_end', toolCallId: 'two', isError: true, result: { content: [{ type: 'text', text: 'No shell' }] } })
  expect(tracker.get('a').activity).toBe('Reading a')
  expect(tracker.get('a').failure).toStrictEqual({ source: 'tool-call', text: 'bash: No shell', toolCallId: 'two' })
  tracker.event('a', { type: 'tool_execution_end', toolCallId: 'one' })
  tracker.settled('a', 'settled', 'Ready?')
  expect(tracker.get('a').question).toBe('Ready?')
  tracker.event('a', { type: 'agent_start' })
  expect(tracker.get('a').question).toBeNull()
  tracker.event('a', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta' } })
  expect(tracker.get('a')).toMatchObject({ activity: 'Thinking', activityKind: 'thinking' })
  tracker.event('a', { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } })
  expect(tracker.get('a')).toMatchObject({ activity: 'Writing reply', activityKind: 'reply' })
  tracker.settled('a', 'failed', '', 'x'.repeat(600))
  expect(tracker.get('a').failure?.text).toHaveLength(500)
  tracker.event('a', { type: 'tool_execution_start', toolName: 'report_outcome', toolCallId: 'three', args: { outcome: 'failed', summary: 'Reported' } })
  tracker.event('a', { type: 'tool_execution_end', toolCallId: 'three' })
  expect(tracker.get('a').failure).toStrictEqual({ source: 'reported', text: 'Reported', toolCallId: 'three' })
})
test('persists the chosen failure source and call id across tracker recreation', () => {
  let saved: { failure?: import('../../shared/agentOverview').AgentFailure; failed?: boolean } = {}
  const persistence = { load: () => saved, save: (_id: string, failure?: typeof saved.failure, failed?: boolean) => { saved = { failure, failed } } }
  const first = createAgentActivity(); first.setPersistence(persistence)
  first.event('a', { type: 'tool_execution_start', toolName: 'bash', toolCallId: 'call-7', args: { command: 'false' } })
  first.event('a', { type: 'tool_execution_end', toolCallId: 'call-7', isError: true, result: { content: [{ type: 'text', text: 'exit 1' }] } })
  first.settled('a', 'failed', '')
  const restored = createAgentActivity(); restored.setPersistence(persistence)
  expect(restored.get('a')).toMatchObject({ failure: { source: 'tool-call', text: 'bash: exit 1', toolCallId: 'call-7' }, failed: true })
  // A coded turn failure keeps its code beside the same English, and across a restart.
  first.settled('a', 'failed', '', 'Queued agent session ended', 'queuedSessionEnded')
  expect(first.get('a').failure).toStrictEqual({ source: 'turn-error', text: 'Queued agent session ended', code: 'queuedSessionEnded' })
  const again = createAgentActivity(); again.setPersistence(persistence)
  expect(again.get('a').failure).toStrictEqual({ source: 'turn-error', text: 'Queued agent session ended', code: 'queuedSessionEnded' })
  first.settled('a', 'failed', '', '401 Unauthorized')
  expect(first.get('a').failure).toStrictEqual({ source: 'turn-error', text: '401 Unauthorized' })
  restored.event('a', { type: 'agent_start' })
  expect(saved).toStrictEqual({ failure: { source: 'tool-call', text: 'bash: exit 1', toolCallId: 'call-7' }, failed: false })
  restored.settled('a', 'failed', '')
  expect(restored.get('a').failure?.toolCallId).toBe('call-7')
})
test('T-U-116 a Pi turn that ends on a question sets the question kind in the tracker', () => {
  const tracker = createAgentActivity()
  tracker.event('a', { type: 'agent_start' })
  tracker.event('a', { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } })
  tracker.settled('a', 'settled', 'I checked the notes. Which folder should I use?')
  expect(tracker.get('a')).toMatchObject({ question: 'Which folder should I use?', activity: 'Which folder should I use?', activityKind: 'question' })
})
test('T-U-115 a replied, idle agent has no activity; the idle line is produced nowhere', () => {
  const tracker = createAgentActivity()
  tracker.event('a', { type: 'agent_start' })
  tracker.event('a', { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } })
  tracker.settled('a', 'settled', 'Added the Bugs child.')
  expect(tracker.get('a')).toMatchObject({ activity: null, activityKind: null, question: null })
  // A second turn that replies again: still nothing to say once idle.
  tracker.event('a', { type: 'agent_start' })
  tracker.settled('a', 'settled', 'Done.')
  expect(tracker.get('a').activity).toBeNull()
  expect(tracker.get('a').activityKind).toBeNull()
  // A question and a failure keep their lines.
  tracker.settled('a', 'settled', 'Which folder?')
  expect(tracker.get('a')).toMatchObject({ activity: 'Which folder?', activityKind: 'question' })
  tracker.settled('a', 'failed', '', 'boom')
  expect(tracker.get('a')).toMatchObject({ activity: 'boom', activityKind: 'error' })
  // The string exists in no source file of the main process or the renderer.
  const { readdirSync, readFileSync, statSync } = require('node:fs') as typeof import('node:fs')
  const path = require('node:path') as typeof import('node:path')
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name)
      if (statSync(file).isDirectory()) walk(file, out)
      else if (/\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(file)
    }
    return out
  }
  const users = walk(path.resolve('src')).filter(file => readFileSync(file, 'utf8').includes('waiting for your next message'))
  expect(users).toStrictEqual([])
})
test('T-U-024 T-U-025 human dismiss clears a settled question and publishes idle activity without messaging', () => {
  const changed = vi.fn(), activity = createAgentActivity(changed)
  activity.settled('actor', 'settled', 'Ready?')
  activity.clearQuestion('actor')
  expect(activity.get('actor')).toMatchObject({ question: null, activity: null, activityKind: null })
  expect(changed).toHaveBeenLastCalledWith('actor')
})
