import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import { createInterruptStore } from './interruptStore'
import { resolveJoinRequest, reconcileJoinApprovals } from './participation'
import { makeTestTemp } from '../../test/testTempFolder'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  const dir = makeTestTemp('participation-'); dirs.push(dir)
  const authority = createInterruptStore({ userData: dir })
  const record = authority.create({ actor: { id: 'agent:pi:requester', kind: 'agent', displayName: 'Writer', color: '#123456' }, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'Research features', payload: { mapId: 'map_123456', mapName: 'Private' } })
  return { authority, record, dir }
}
test('keeps approval pending until membership and publication succeed, then uses the recorded requester', async () => {
  const { authority, record } = fixture()
  const apply = vi.fn(async (current) => { expect(current.actor.id).toBe(record.actor.id); expect(authority.get(record.id)?.state).toBe('pending') })
  await resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply)
  expect(apply).toHaveBeenCalledOnce()
  expect(authority.get(record.id)).toMatchObject({ state: 'answered', joinApproval: { applied: true, answeredBy: 'human:window:1' } })
})
test('leaves a failed approval pending and retries without reporting success', async () => {
  const { authority, record } = fixture()
  const apply = vi.fn().mockRejectedValueOnce(new Error('Disk unavailable')).mockResolvedValue(undefined)
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply)).rejects.toThrow('Disk unavailable')
  expect(authority.get(record.id)?.state).toBe('pending')
  await resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply)
  expect(authority.get(record.id)?.state).toBe('answered')
})
test.each(['decline', 'cancel'] as const)('%s never applies membership', async resolution => {
  const { authority, record } = fixture(); const apply = vi.fn()
  await resolveJoinRequest(authority, record.id, resolution, 'human:window:1', apply)
  expect(apply).not.toHaveBeenCalled()
  expect(authority.get(record.id)?.resolution).toBe(resolution)
})
test('recovers an interrupted approval after restart without replaying completed grants', async () => {
  const { authority, record, dir } = fixture()
  authority.prepareJoinApproval(record.id, 'human:window:1'); authority.dispose()
  const restarted = createInterruptStore({ userData: dir }); const apply = vi.fn(async () => undefined)
  expect(restarted.get(record.id)?.state).toBe('pending')
  await reconcileJoinApprovals(restarted, 'ws', apply)
  await reconcileJoinApprovals(restarted, 'ws', apply)
  expect(apply).toHaveBeenCalledOnce()
  expect(restarted.get(record.id)?.state).toBe('answered')
  restarted.dispose()
})
test('does not recover approvals from another workspace', async () => {
  const { authority, record } = fixture(); authority.prepareJoinApproval(record.id, 'human:window:1')
  const apply = vi.fn(); await reconcileJoinApprovals(authority, 'other', apply)
  expect(apply).not.toHaveBeenCalled()
})
test('allows dismissing an archived or deleted target when approval validation fails', async () => {
  const { authority, record } = fixture(); const apply = vi.fn()
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply, { validate: async () => { throw new Error('Map is archived') } })).rejects.toThrow('Map is archived')
  await resolveJoinRequest(authority, record.id, 'decline', 'human:window:1', apply)
  expect(apply).not.toHaveBeenCalled()
  expect(authority.get(record.id)?.state).toBe('declined')
})
test('retries publication after a persisted grant without granting again', async () => {
  const { authority, record } = fixture(); const apply = vi.fn(async () => {})
  const publish = vi.fn().mockRejectedValueOnce(new Error('Snapshot unavailable')).mockResolvedValue(undefined)
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply, { publish })).rejects.toThrow('Snapshot unavailable')
  expect(authority.get(record.id)).toMatchObject({ state: 'pending', joinApproval: { applied: true } })
  await resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply, { publish })
  expect(apply).toHaveBeenCalledOnce(); expect(publish).toHaveBeenCalledTimes(2)
})
test('continues recovery after a stale target and informs the successfully recovered requester', async () => {
  const { authority, record } = fixture()
  const second = authority.create({ actor: { ...record.actor, id: 'agent:pi:other' }, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'Contribute', payload: { mapId: 'map_abcdef', mapName: 'Other' } })
  authority.prepareJoinApproval(record.id, 'human:window:1'); authority.prepareJoinApproval(second.id, 'human:window:1')
  const notify = vi.fn(async () => {}); const onError = vi.fn()
  await reconcileJoinApprovals(authority, 'ws', async current => { if (current.id === record.id) throw new Error('Map not found') }, 'map', { notify, onError })
  expect(onError).toHaveBeenCalledOnce(); expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: second.id, state: 'answered' }))
  expect(authority.get(record.id)?.state).toBe('pending')
})
test('keeps different requesting actors separate and approves only the selected actor', async () => {
  const { authority, record } = fixture()
  const second = authority.create({ actor: { ...record.actor, id: 'agent:pi:second' }, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'Help too', payload: record.payload })
  expect(authority.listPending()).toHaveLength(2)
  const apply = vi.fn(async () => {})
  await resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply)
  expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actor: record.actor }))
  expect(authority.get(second.id)?.state).toBe('pending')
})
test('unmerges old pending join requests at restart without granting either', () => {
  const { authority, record, dir } = fixture()
  const second = authority.create({ actor: { ...record.actor, id: 'agent:pi:second' }, workspaceId: 'ws', source: 'ask_user', reason: 'join-request', narrative: 'Help too', payload: record.payload })
  authority.dispose()
  fs.writeFileSync(path.join(dir, 'agent', 'interrupts.json'), JSON.stringify([{ ...record, mergedFrom: [second.id] }, { ...second, mergedInto: record.id }]))
  const restarted = createInterruptStore({ userData: dir })
  expect(restarted.listPending()).toHaveLength(2)
  expect(restarted.get(second.id)?.mergedInto).toBeUndefined()
  restarted.dispose()
})
test('cannot decline a granted membership when writing the applied marker fails', async () => {
  const { authority, record } = fixture(); let member = false
  const apply = async () => { member = true }
  const original = authority.prepareJoinApproval
  vi.spyOn(authority, 'prepareJoinApproval').mockImplementation((id, answeredBy, applied) => {
    if (applied) throw new Error('Disk unavailable')
    original(id, answeredBy, applied)
  })
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply)).rejects.toThrow('Disk unavailable')
  await expect(resolveJoinRequest(authority, record.id, 'decline', 'human:window:1', apply, { hasMembership: async () => member })).rejects.toThrow('retry Approve')
  expect(authority.get(record.id)?.state).toBe('pending')
})
test('T-U-109 an Allow the grant itself turns down is taken back: the request waits, a reload grants nothing, and a new Allow is what gives control', async () => {
  const { authority, record, dir } = fixture()
  class TurnedDown extends Error {}
  const refused = (error: unknown) => error instanceof TurnedDown
  const apply = vi.fn(async () => { throw new TurnedDown('read-only') })
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', apply, { refused })).rejects.toThrow('read-only')
  expect(authority.get(record.id)).toMatchObject({ state: 'pending' })
  expect(authority.get(record.id)?.joinApproval).toBeUndefined()
  // After a restart nothing is replayed, though the target could now be joined.
  authority.dispose()
  const restarted = createInterruptStore({ userData: dir }); const later = vi.fn(async () => undefined); const notify = vi.fn(async () => undefined)
  expect(restarted.get(record.id)?.joinApproval).toBeUndefined()
  await reconcileJoinApprovals(restarted, 'ws', later, undefined, { notify })
  expect(later).not.toHaveBeenCalled(); expect(notify).not.toHaveBeenCalled()
  expect(restarted.get(record.id)?.state).toBe('pending')
  // It can still be declined, or allowed afresh.
  await resolveJoinRequest(restarted, record.id, 'accept', 'human:window:2', later, { refused })
  expect(later).toHaveBeenCalledOnce()
  expect(restarted.get(record.id)).toMatchObject({ state: 'answered', joinApproval: { applied: true, answeredBy: 'human:window:2' } })
})
test('T-U-109 any other failure of the grant keeps the recorded Allow, and an applied one is never taken back', async () => {
  const { authority, record } = fixture()
  const refused = () => false
  await expect(resolveJoinRequest(authority, record.id, 'accept', 'human:window:1', vi.fn().mockRejectedValue(new Error('Disk unavailable')), { refused })).rejects.toThrow('Disk unavailable')
  expect(authority.get(record.id)?.joinApproval).toStrictEqual({ answeredBy: 'human:window:1', applied: false })
  authority.prepareJoinApproval(record.id, 'human:window:1', true)
  authority.withdrawJoinApproval(record.id)
  expect(authority.get(record.id)?.joinApproval).toStrictEqual({ answeredBy: 'human:window:1', applied: true })
  authority.withdrawJoinApproval('int_missing')
})
