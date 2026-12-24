// Test Plan: phase-5-multi-agent-research §4.1
import { afterEach, expect, vi, test } from 'vitest'
import { dispatchLockMethod } from './lockHost'
import { getWorkspaceLockStore } from './lockStore'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
const a = { actorId: 'a', sessionKey: 'sa', kind: 'agent' }
test('T-U-5.1.06 enforces actor identity and human-window force-release authority', async () => {
  await expect(dispatchLockMethod('lock-auth', undefined, 'cate.lock.list', {})).resolves.toMatchObject({ code: 'no-actor' })
  await expect(dispatchLockMethod('lock-auth', a, 'cate.lock.acquire', { resource: 'x' })).resolves.toMatchObject({ ok: true })
  for (const holder of [a, { ...a, kind: 'human' }]) {
    await expect(dispatchLockMethod('lock-auth', holder, 'cate.lock.forceRelease', { resource: 'x' })).resolves.toMatchObject({ code: 'first-party-only' })
  }
  await expect(dispatchLockMethod('lock-auth', { actorId: 'human', kind: 'human', sessionKey: HUMAN_PROCESS_SESSION_KEY }, 'cate.lock.forceRelease', { resource: 'x' })).resolves.toStrictEqual({ ok: true })
  await expect(dispatchLockMethod('lock-auth', a, 'cate.lock.acquire', { resource: 'x' })).resolves.toMatchObject({ code: 'lock-released-by-human' })
})
test('T-U-5.1.06 validates host parameters and permits unhidden filtered lists', async () => {
  const acquired = await dispatchLockMethod('lock-args', a, 'cate.lock.acquire', { resource: 'external:x', count: 2 })
  expect(acquired).toMatchObject({ ok: true })
  await expect(dispatchLockMethod('lock-args', { actorId: 'b', sessionKey: 'sb' }, 'cate.lock.list', { holder: 'a', resource: 'external:x' })).resolves.toMatchObject({ locks: [{ holderActorId: 'a' }] })
  for (const args of [{}, { resource: 'x', count: '2' }, { resource: 'x', count: 0 }, { resource: 'x', waitSeconds: -1 }]) {
    await expect(dispatchLockMethod('lock-args', a, 'cate.lock.acquire', args)).resolves.toMatchObject({ code: 'bad-args' })
  }
  const lock = getWorkspaceLockStore('lock-args').list()[0]
  await expect(dispatchLockMethod('lock-args', a, 'cate.lock.release', { lockId: lock.id })).resolves.toStrictEqual({ ok: true })
})


afterEach(() => vi.useRealTimers())
test('T-U-5.1.06 the host keeps no-wait requests nonblocking when the session already has a waiter', async () => {
  vi.useFakeTimers()
  const workspace = 'lock-host-no-wait'
  const store = getWorkspaceLockStore(workspace)
  const first = store.acquire('x', a)
  if (first instanceof Promise) throw new Error('Expected a free lock')
  const b = { actorId: 'b', sessionKey: 'sb' }
  const waiting = dispatchLockMethod(workspace, b, 'cate.lock.acquire', { resource: 'x', waitSeconds: 125 })
  await vi.advanceTimersByTimeAsync(60_000)
  const pending = await waiting
  if (!('pending' in pending)) throw new Error('Expected pending')
  const queue = store.list()[0].waiters
  await expect(dispatchLockMethod(workspace, b, 'cate.lock.acquire', { resource: 'x' })).resolves.toMatchObject({ code: 'lock-held-by-other' })
  expect(store.list()[0].waiters).toStrictEqual(queue)
  const resumed = dispatchLockMethod(workspace, b, 'cate.lock.acquire', { resource: 'x', waiterId: pending.waiterId })
  store.release(first.id, a)
  await expect(resumed).resolves.toMatchObject({ ok: true, lock: { holderActorId: 'b' } })
  store.releaseWhere(() => true)
})
