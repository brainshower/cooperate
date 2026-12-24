// Test Plan: external-tools §4.6
import { expect, test } from 'vitest'
import type { ToolCallEvent } from '../../../shared/externalTools/types'
import { toolMotion, toolTrace } from './toolMotion'

function event(id: string, at: number, phase: ToolCallEvent['phase'], patch: Partial<ToolCallEvent> = {}): ToolCallEvent {
  return { id, at, phase, actorId: 'agent', callerKind: 'agent', color: '#123456',
    panelId: 'panel', workspaceId: 'workspace', toolId: 'sample', service: 'Sample',
    action: 'read_sample', verbKind: 'read', via: 'tool', ...patch }
}

test('T-U-21b.2.03 holds a live route, returns along it and fades after the reply and hold', () => {
  const start = event('one', 1_000, 'start')
  expect(toolMotion(toolTrace([start]), 9_000)).toMatchObject({ line: 1, opacity: 1, working: true })
  const trace = toolTrace([start, event('one', 2_000, 'end', { outcome: 'ok' })])
  expect(toolMotion(trace, 2_400)).toMatchObject({ line: 1, reply: { at: 2_000 } })
  expect(toolMotion(trace, 3_800)?.opacity).toBe(1)
  expect(toolMotion(trace, 5_050)?.opacity).toBeCloseTo(.5)
  expect(toolMotion(trace, 6_300)).toBeUndefined()
})

test.each([
  ['read', 550, 900],
  ['change', 900, 550],
] as const)('T-U-21b.2.04 weights the %s request and reply', (verbKind, outbound, inbound) => {
  const trace = toolTrace([event('one', 0, 'start', { verbKind }), event('one', 20, 'end', { verbKind, outcome: 'ok' })])
  expect(toolMotion(trace, 100)?.out).toMatchObject({ duration: outbound, big: verbKind === 'change' })
  expect(toolMotion(trace, outbound + 40)?.reply).toMatchObject({ at: outbound, duration: inbound, big: verbKind === 'read' })
})

test('T-U-21b.2.05 merges concurrent calls and shares one comet in each direction', () => {
  const trace = toolTrace([
    event('one', 20, 'start'), event('two', 30, 'start'), event('three', 38, 'start'),
    event('one', 190, 'end', { outcome: 'ok' }), event('two', 200, 'end', { outcome: 'ok' }),
  ])
  const mixedActions = toolTrace([event('one', 20, 'start'), { ...event('two', 25, 'start'), action: 'list_sample' }])
  expect(toolMotion(mixedActions, 300)).toMatchObject({ count: 2, event: { action: 'list_sample' } })
  expect(toolMotion(trace, 300)).toMatchObject({ count: 3, working: true, out: { at: 20 } })
  expect(toolMotion(trace, 800)).toMatchObject({ count: 3, line: 1, reply: { at: 570 } })
})

test('T-U-21b.2.07 a review waits without a line and a question keeps the working line', () => {
  const pending = event('one', 1_000, 'waiting-approval', { interruptId: 'approval' })
  expect(toolMotion(toolTrace([pending]), 100_000)).toMatchObject({ line: 0, wait: pending, working: false })
  const question = event('one', 1_900, 'waiting-question', { interruptId: 'question' })
  expect(toolMotion(toolTrace([pending, event('one', 1_200, 'start'), question]), 100_000))
    .toMatchObject({ line: 1, wait: question, working: false })
})
