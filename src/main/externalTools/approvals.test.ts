// Test Plan: external-tools §4.4.5, external-tools §4.4.8, external-tools §4.5.4
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createInterruptStore } from '../interrupts/interruptStore'
import { validateToolApproval, waitForToolApproval, type ToolCaller } from './approvals'

const caller: ToolCaller = { actor: { id: 'fixture', kind: 'agent', displayName: 'Agent', color: '#abc' }, workspaceId: 'workspace', panelId: 'panel' }
const summary = { toolId: 'sample', service: 'Sample', action: 'send_email', group: 'sends', catchAll: false } as const
const schema = { type: 'object', properties: { to: { type: 'string', format: 'email' } }, required: ['to'] } as const
let folder: string, authority: ReturnType<typeof createInterruptStore>
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'cooperate-approval-'))
  authority = createInterruptStore({ userData: folder })
})
afterEach(async () => {
  vi.useRealTimers()
  authority.dispose()
  await rm(folder, { recursive: true, force: true })
})
const ask = () => waitForToolApproval(authority, caller, summary, { to: 'example@example.invalid' }, schema, 'example@example.invalid')

test('T-I-21a.4.10 creates a blocking, irreversible authorization interrupt for a send', async () => {
  const pending = ask()
  const [question] = authority.listPending()
  expect(question).toMatchObject({
    actor: caller.actor, workspaceId: 'workspace', askerPanelId: 'panel',
    blocking: true, reversibility: 'irreversible', tier: 'timeSensitive', reason: 'authorize', source: 'external-tool',
    payload: { toolApproval: { ...summary, items: [{ args: { to: 'example@example.invalid' }, schemaRef: schema }] } },
  })
  authority.resolve(question.id, 'decline')
  await expect(pending).resolves.toHaveProperty('record.resolution', 'decline')
})

test('T-I-21a.4.11 does not answer or time out when a whole day passes', async () => {
  vi.useFakeTimers()
  const response = vi.fn()
  const pending = ask().then(response)
  const [question] = authority.listPending()
  await vi.advanceTimersByTimeAsync(24 * 3600 * 1000)
  expect(response).not.toHaveBeenCalled()
  expect(authority.get(question.id)?.state).toBe('pending')
  authority.resolve(question.id, 'cancel')
  await pending
})

test('T-I-21a.4.12 an asker exit resolves the pending call and clears it', async () => {
  const pending = ask()
  const [question] = authority.listPending()
  authority.resolve(question.id, 'cancel', { cancelledBy: 'asker-exit' })
  await expect(pending).resolves.toMatchObject({ record: { resolution: 'cancel', cancelledBy: 'asker-exit' } })
  expect(authority.listPending()).toStrictEqual([])
})

test('T-I-21a.4.17 validates edited arguments using the exact server schema', async () => {
  const pending = ask()
  const [question] = authority.listPending()
  if (!('toolApproval' in question.payload)) throw new Error('Expected a tool approval')
  const approval = question.payload.toolApproval
  const answer = { choice: 'allow-once', args: { to: 'edited@example.invalid' } } as const
  expect(() => validateToolApproval(approval, answer)).not.toThrow()
  expect(() => validateToolApproval(approval, { ...answer, args: { to: 'not an address' } })).toThrow()
  authority.resolve(question.id, 'accept', { answer: { toolApproval: answer } })
  await expect(pending).resolves.toMatchObject({ record: { answer: { toolApproval: answer } } })
})

test('T-U-21b.1.05 groups arrivals under a pending action and validates the exact set of reviewed items', async () => {
  const first = ask()
  const second = ask()
  const stale = authority.listPending()[0]
  const third = ask()
  const other = waitForToolApproval(authority, caller, { ...summary, action: 'delete_email' }, {}, schema, '')
  const [batch, separate] = authority.listPending()
  if (!('toolApproval' in batch.payload) || !('toolApproval' in stale.payload)) throw new Error('Expected an approval')
  const approval = batch.payload.toolApproval
  expect(batch.id).toBe(stale.id)
  expect(approval.items).toHaveLength(3)
  expect(separate.payload).toHaveProperty('toolApproval.action', 'delete_email')
  const staleAnswer = { choice: 'allow-once', items: stale.payload.toolApproval.items.map(item => ({ id: item.id })) }
  expect(() => validateToolApproval(approval, staleAnswer)).toThrow()
  const answer = { choice: 'allow-once' as const, items: approval.items.map((item, index) =>
    index === 1 ? { id: item.id, dropped: true } : { id: item.id }) }
  expect(() => validateToolApproval(approval, answer)).not.toThrow()
  authority.resolve(batch.id, 'accept', { answer: { toolApproval: answer } })
  authority.resolve(separate.id, 'decline')
  const answered = await Promise.all([first, second, third])
  expect(answered.map(result => result.itemId)).toStrictEqual(answer.items.map(item => item.id))
  await other
})
