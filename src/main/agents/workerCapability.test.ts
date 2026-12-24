import { afterEach, expect, test } from 'vitest'
import fs from 'node:fs'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { workerSpawnQuestion, grantWorkerSpawnAnswer } from './workerCapability'
import type { Actor, Interrupt } from '../../shared/types'
import { messageText } from '../../shared/i18n'
import { makeTestTemp } from '../../test/testTempFolder'
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
const actor = { id: 'cate-agent:ws:child', kind: 'agent', parentActorId: 'parent', displayName: 'Researcher' } as Actor
test.each(['accept', 'decline', 'cancel', 'timeout', 'reply', 'text-only', 'wrong-choice', 'ordinary'] as const)('only explicit typed acceptance grants delegation: %s', resolution => {
  const dir = makeTestTemp('worker-grant-'); dirs.push(dir)
  const caps = createActorCapabilityStore({ dir })
  const envelope = resolution === 'ordinary' ? {} : { reason: 'authorize', capability: 'spawn', narrative: 'Split research' }
  const answered = { resolution: ['text-only', 'wrong-choice', 'ordinary'].includes(resolution) ? 'accept' : resolution, answer: { choices: resolution === 'text-only' ? [] : [[resolution === 'wrong-choice' ? 'Not now' : 'Allow this worker to spawn sub-agents']], text: 'yes' } } as Interrupt
  grantWorkerSpawnAnswer(envelope, actor, answered, caps)
  expect(caps.hasCapability(actor.id, 'spawn')).toBe(resolution === 'accept')
  expect(caps.hasCapability('parent', 'spawn')).toBe(false)
  expect(caps.hasSpawnScope('ws', 'cate-agent')).toBe(false)
  caps.flushSync()
})
test('validates typed requests and supplies authoritative choices', () => {
  expect(workerSpawnQuestion({ capability: 'spawn', reason: 'authorize', narrative: 'Research' }, actor)).toStrictEqual([{ text: 'Allow Researcher to create sub-agents for its assigned task?', choices: ['Allow this worker to spawn sub-agents', 'Not now'], choiceLabels: [{ key: 'context:spawn.approval.workerAllow' }, { key: 'context:spawn.approval.notNow' }] }])
  expect(() => workerSpawnQuestion({ capability: 'spawn', reason: 'input' }, actor)).toThrow()
  expect(() => workerSpawnQuestion({ capability: 'spawn', reason: 'authorize', narrative: 'Research' }, { ...actor, parentActorId: undefined })).toThrow()
})
test('the answer values stay the English the agent receives and each has a label from the resources', () => {
  const [question] = workerSpawnQuestion({ capability: 'spawn', reason: 'authorize', narrative: 'Research' }, actor)!
  expect(question.choices).toStrictEqual(['Allow this worker to spawn sub-agents', 'Not now'])
  expect(question.choiceLabels!.map(messageText)).toStrictEqual(question.choices)
})
