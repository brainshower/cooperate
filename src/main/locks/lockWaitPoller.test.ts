// Test Plan: phase-5-multi-agent-research §4.1
import { afterEach, expect, vi, test } from 'vitest'
import { createLockStore, type Lock } from './lockStore'
import { createLockWaitPoller } from './lockWaitPoller'
const a = { actorId: 'a', sessionKey: 'sa' }
const b = { actorId: 'b', sessionKey: 'sb' }
afterEach(() => vi.useRealTimers())
test('T-U-5.1.06 retains the original waiter and deadline across a 60 second long-poll', async () => {
  vi.useFakeTimers()
  const store = createLockStore()
  const polls = createLockWaitPoller(store)
  const first = store.acquire('x', a) as Lock
  const waiting = polls.acquire('x', b, { waitSeconds: 125 })
  const initialWaiter = store.list()[0].waiters[0]
  await vi.advanceTimersByTimeAsync(60_000)
  const pending = await waiting
  expect(pending).toMatchObject({ pending: true, waiterId: expect.any(String) })
  if (!('pending' in pending)) throw new Error('Expected pending')
  const second = polls.acquire('x', b, { waitSeconds: 125 }, pending.waiterId)
  expect(store.list()[0].waiters).toStrictEqual([initialWaiter])
  await vi.advanceTimersByTimeAsync(1000)
  store.release(first.id, a)
  await expect(second).resolves.toMatchObject({ ok: true, lock: { holderActorId: 'b' } })
})
test('T-U-5.1.06 refuses another session resuming a waiter and removes ended waiters', async () => {
  vi.useFakeTimers()
  const store = createLockStore()
  const polls = createLockWaitPoller(store)
  store.acquire('x', a)
  const waiting = polls.acquire('x', b, { waitSeconds: 125 })
  await vi.advanceTimersByTimeAsync(60_000)
  const pending = await waiting
  if (!('pending' in pending)) throw new Error('Expected pending')
  await expect(polls.acquire('x', a, {}, pending.waiterId)).rejects.toMatchObject({ code: 'bad-args' })
  store.releaseWhere((entry) => entry.sessionKey === b.sessionKey)
  await expect(polls.acquire('x', b, {}, pending.waiterId)).resolves.toMatchObject({ ok: false, code: 'lock-wait-cancelled' })
  expect(store.list()[0].waiters).toStrictEqual([])
})

test.each(['session', 'human'])('T-U-5.1.06 a resumed poll cannot deliver a lock released by %s after handoff', async (reason) => {
  vi.useFakeTimers()
  const store = createLockStore()
  const polls = createLockWaitPoller(store)
  const first = store.acquire('x', a) as Lock
  const waiting = polls.acquire('x', b, { waitSeconds: 125 })
  await vi.advanceTimersByTimeAsync(60_000)
  const pending = await waiting
  if (!('pending' in pending)) throw new Error('Expected pending')
  store.release(first.id, a)
  if (reason === 'human') store.forceRelease('x')
  else store.releaseWhere((entry) => entry.sessionKey === b.sessionKey)
  await expect(polls.acquire('x', b, {}, pending.waiterId)).resolves.toMatchObject({ ok: false, code: reason === 'human' ? 'lock-released-by-human' : 'lock-wait-cancelled' })
  if (reason === 'human') expect(store.acquire('x', b)).toMatchObject({ holderActorId: 'b' })
})

test('T-U-5.1.06 fresh nonblocking polls reject immediately without adopting an existing waiter', async () => {
  vi.useFakeTimers()
  const store = createLockStore()
  const polls = createLockWaitPoller(store)
  const first = store.acquire('x', a) as Lock
  const waiting = polls.acquire('x', b, { waitSeconds: 125 })
  await vi.advanceTimersByTimeAsync(60_000)
  const pending = await waiting
  if (!('pending' in pending)) throw new Error('Expected pending')
  const queue = store.list()[0].waiters
  for (const options of [{}, { waitSeconds: 0 }]) {
    await expect(polls.acquire('x', b, options)).rejects.toMatchObject({ code: 'lock-held-by-other' })
    expect(store.list()[0].waiters).toStrictEqual(queue)
  }
  const resumed = polls.acquire('x', b, {}, pending.waiterId)
  store.release(first.id, a)
  await expect(resumed).resolves.toMatchObject({ ok: true, lock: { holderActorId: 'b' } })
})
