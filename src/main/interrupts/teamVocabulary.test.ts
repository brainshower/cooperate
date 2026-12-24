// Test Plan: phase-5-multi-agent-research §4.1
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createInterruptStore, type CreateInterruptInput, type InterruptStore } from './interruptStore'
import { transitionEntry } from './instrumentation'
import { makeTestTemp } from '../../test/testTempFolder'

const actor = { id: 'actor', displayName: 'Researcher', kind: 'agent' as const, color: '#123456' }
const input: CreateInterruptInput = { actor, workspaceId: 'workspace', source: 'cate-ask', payload: { questions: [{ text: 'Which source?' }] } }
let directory: string
let store: InterruptStore
beforeEach(() => { directory = makeTestTemp('team-interrupt-'); store = createInterruptStore({ userData: directory, now: () => 100 }) })
afterEach(() => { store.dispose(); fs.rmSync(directory, { recursive: true, force: true }) })

test.each(['escalate', 'join-request', 'claim-return-request'] as const)('T-U-5.1.52 %s requires a nonblank narrative and caps it at400 characters plus ellipsis', (reason) => {
  for (const narrative of [undefined, '', '   ']) expect(() => store.create({ ...input, reason, narrative })).toThrow(expect.objectContaining({ code: 'bad-args' }))
  expect(store.list()).toStrictEqual([])
  const record = store.create({ ...input, reason, narrative: 'a'.repeat(600) })
  expect(record.narrative).toBe('a'.repeat(400) + '…')
  expect(JSON.parse(fs.readFileSync(path.join(directory, 'agent', 'interrupts.json'), 'utf8'))[0].narrative).toBe(record.narrative)
  const log = fs.readFileSync(path.join(directory, 'agent', 'interrupts.log.jsonl'), 'utf8')
  expect(log).not.toContain('narrative')
  expect(Object.keys(transitionEntry(record, 'created', 100))).toStrictEqual(['t', 'id', 'source', 'reason', 'tier', 'workspaceId', 'actorId', 'event'])
})
test('T-U-5.1.52 all Phase4 reasons retain their optional narrative behavior', () => {
  store.dispose()
  store = createInterruptStore({ userData: directory, validateAcquire: () => ({ surfaceId: 'browser', site: 'example.com' }) })
  for (const reason of ['authorize', 'disambiguate-goal', 'disambiguate-input', 'acquire', 'inform'] as const) {
    expect(store.create({ ...input, reason, ...(reason === 'acquire' ? { surfaceId: 'browser' } : {}) }).narrative).toBeUndefined()
  }
  expect(store.create({ ...input, narrative: 'b'.repeat(400) }).narrative).toBe('b'.repeat(400))
})
test('T-U-5.1.51 system information is passive and pre-resolved while join requests remain pending and nonblocking', () => {
  for (const reason of ['human-took-over', 'stalled'] as const) {
    const record = store.create({ ...input, source: 'system', reason, payload: { panelId: 'panel' }, recipientActorId: actor.id })
    expect(record).toMatchObject({ reason, tier: 'passive', state: 'answered', blocking: false, resolution: 'accept', resolvedAt: 100, affordances: {}, recipientActorId: actor.id })
    expect(record.narrative).toBeTruthy()
  }
  expect(store.listPending()).toStrictEqual([])
  const joined = store.create({ ...input, reason: 'join-request', narrative: 'I can research this board.', payload: { boardId: 'brd_one', boardName: 'Research' } })
  expect(joined).toMatchObject({ tier: 'active', state: 'pending', blocking: false, affordances: { accept: true, decline: true, cancel: true } })
  expect(store.listPending()).toStrictEqual([joined])
})
test('T-U-5.1.53 source-card inference is optional, explicit cards take precedence, and future fields survive', () => {
  store.dispose()
  const resolveSourceCard = vi.fn().mockReturnValueOnce(undefined).mockReturnValueOnce('card_one').mockReturnValueOnce(undefined)
  store = createInterruptStore({ userData: directory, resolveSourceCard })
  expect(store.create(input).sourceCard).toBeUndefined()
  expect(store.create(input).sourceCard).toBe('card_one')
  expect(store.create(input).sourceCard).toBeUndefined()
  // REQ-042: duplicate pending questions now merge into the first durable row.
  const firstId = store.listPending()[0].id
  const record = store.create({ ...input, sourceCard: 'card_explicit', recipientActorId: 'recipient', mergedFrom: ['old'], mergedInto: 'new', suppressed: false, deferredUntil: 500 })
  expect(resolveSourceCard).toHaveBeenCalledTimes(3)
  expect(resolveSourceCard).toHaveBeenLastCalledWith(input)
  expect(record).toMatchObject({ sourceCard: 'card_explicit', recipientActorId: 'recipient', mergedFrom: ['old'], mergedInto: firstId, suppressed: false, deferredUntil: 500 })
})
