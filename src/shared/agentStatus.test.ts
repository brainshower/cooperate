import { expect, test } from 'vitest'
import { aggregateAgentStatus, deriveAgentStatus, endOfTurnQuestion, isAgentStalled } from './agentStatus'
test('T-U-015 T-U-016 applies the ordered status rules and direct-child waiting', () => {
  expect(deriveAgentStatus({ endedAt: 'now', pendingInterrupt: true, lifecycle: 'failed' })).toBe('closed')
  expect(deriveAgentStatus({ pendingInterrupt: true, lifecycle: 'failed' })).toBe('needs-input')
  expect(deriveAgentStatus({ question: 'Ready?', lifecycle: 'failed' })).toBe('needs-input')
  expect(deriveAgentStatus({ lifecycle: 'failed', inFlightTools: ['agent_wait'] })).toBe('failed')
  for (const tool of ['agent_wait', 'spawn_agent']) expect(deriveAgentStatus({ lifecycle: 'working', inFlightTools: [tool] })).toBe('waiting-on-sub-agents')
  for (const status of ['working', 'failed', 'needs-input', 'waiting-on-sub-agents'] as const) {
    expect(deriveAgentStatus({ lifecycle: 'settled', children: [{ status }] })).toBe('waiting-on-sub-agents')
    expect(deriveAgentStatus({ lifecycle: 'working', children: [{ status }] })).toBe('working')
  }
  expect(deriveAgentStatus({ children: [{ status: 'idle', pause: 'paused' }] })).toBe('waiting-on-sub-agents')
  expect(deriveAgentStatus({ children: [{ status: 'closed', pause: 'paused' }, { status: 'idle' }] })).toBe('idle')
  for (const lifecycle of ['idle', 'settled', 'aborted']) expect(deriveAgentStatus({ lifecycle })).toBe('idle')
})
test('T-U-017 T-U-018 extracts only a final visible question on a settled turn', () => {
  for (const text of ['Choose one?', 'Choose one? **', 'Choose one?”', 'Choose one? 😀', 'Some context.\nChoose one?']) expect(endOfTurnQuestion(text, 'settled')).toBe('Choose one?')
  for (const text of ['Choose one? Done.', '```\nChoose one?\n```', 'Intro\n```js\nready?\n```']) expect(endOfTurnQuestion(text, 'settled')).toBeNull()
  for (const state of ['failed', 'aborted']) expect(endOfTurnQuestion('Ready?', state)).toBeNull()
})
test('T-U-023 stalls only quiet Pi workers without running tools', () => {
  expect(isAgentStalled('working', 'pi', 0, 0, 300000)).toBe(true)
  expect(isAgentStalled('working', 'pi', 0, 1, 900000)).toBe(false)
  expect(isAgentStalled('working', 'terminal', 0, 0, 900000)).toBe(false)
  expect(isAgentStalled('idle', 'pi', 0, 0, 900000)).toBe(false)
})
test('T-U-026 T-U-099 aggregates all chats by urgency', () => {
  expect(aggregateAgentStatus(['closed', 'idle'])).toBe('idle')
  expect(aggregateAgentStatus(['working', 'failed', 'needs-input'])).toBe('needs-input')
  expect(aggregateAgentStatus(['working', 'failed'])).toBe('failed')
  expect(aggregateAgentStatus(['working', 'waiting-on-sub-agents'])).toBe('waiting-on-sub-agents')
})
test('T-U-065 all seen waits quietly and unseen requests win in roll-up', () => {
  expect(deriveAgentStatus({ waitingOnUser: true, lifecycle: 'working' })).toBe('waiting-on-user')
  expect(deriveAgentStatus({ pendingInterrupt: true, waitingOnUser: true })).toBe('needs-input')
  expect(aggregateAgentStatus(['working', 'waiting-on-user'])).toBe('waiting-on-user')
  expect(aggregateAgentStatus(['needs-input', 'waiting-on-user'])).toBe('needs-input')
})
