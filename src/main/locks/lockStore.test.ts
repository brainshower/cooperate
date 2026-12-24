import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLockStore, type Lock, type LockHolder } from './lockStore'
const a: LockHolder = { actorId: 'a', sessionKey: 'sa', displayName: 'Alice', kind: 'pi' }
const b: LockHolder = { actorId: 'b', sessionKey: 'sb' }
const c: LockHolder = { actorId: 'c', sessionKey: 'sc' }
const d: LockHolder = { actorId: 'd', sessionKey: 'sd' }
afterEach(() => vi.useRealTimers())
describe('Phase 5.1 lock primitive', () => {
  it('T-U-5.1.01 acquires opaque resources idempotently and reports the holder', () => {
    const store = createLockStore({ clock: () => 42 })
    const lock = store.acquire('odd opaque value', a) as Lock
    expect(lock).toMatchObject({ resource: 'odd opaque value', acquiredAt: 42, count: 1, holderActorId: 'a' })
    expect(lock.id).toMatch(/^lck_[0-9a-f]{8}$/)
    expect(store.acquire('odd opaque value', a)).toStrictEqual(lock)
    expect(() => store.acquire('odd opaque value', b)).toThrow('Alice (pi)')
    expect(() => store.release(lock.id, b)).toThrow(expect.objectContaining({ code: 'lock-not-held' }))
    store.release(lock.id, a)
    expect(store.list()).toStrictEqual([])
  })
  it('T-U-5.1.02 implements capacity without letting a later caller enlarge it', () => {
    const store = createLockStore()
    store.acquire('external:service', a, { count: 3 })
    store.acquire('external:service', b, { count: 3 })
    store.acquire('external:service', c, { count: 3 })
    expect(() => store.acquire('external:service', d, { count: 4 })).toThrow()
    expect(() => store.release('missing', a)).toThrow(expect.objectContaining({ code: 'no-such-lock' }))
    expect(store.list()).toHaveLength(3)
  })
  it('T-U-5.1.04 hands off three waiters in FIFO order before release returns', async () => {
    const store = createLockStore()
    const first = store.acquire('card:x', a) as Lock
    const waits = [b, c, d].map((holder) => store.acquire('card:x', holder, { waitSeconds: 5 }))
    expect(store.list()[0].waiters.map((w) => w.actorId)).toStrictEqual(['b', 'c', 'd'])
    store.release(first.id, a)
    expect(store.list()[0].holderActorId).toBe('b')
    for (const [i, holder] of [b, c, d].entries()) store.release((await waits[i]).id, holder)
    expect(store.list()).toStrictEqual([])
  })
  it('T-U-5.1.04 expires waiters and preserves the holder', async () => {
    vi.useFakeTimers()
    const store = createLockStore()
    store.acquire('x', a)
    const waited = store.acquire('x', b, { waitSeconds: 2 }) as Promise<Lock>
    const rejected = expect(waited).rejects.toMatchObject({ code: 'lock-wait-timeout' })
    await vi.advanceTimersByTimeAsync(2000)
    await rejected
    expect(store.list()[0].waiters).toStrictEqual([])
    expect(store.list()[0].holderActorId).toBe('a')
  })
  it('T-U-5.1.03 session teardown drops its waiters before releasing holders', async () => {
    const store = createLockStore()
    store.acquire('x', a)
    const waited = store.acquire('x', { ...b, sessionKey: a.sessionKey }, { waitSeconds: 5 }) as Promise<Lock>
    const rejected = expect(waited).rejects.toMatchObject({ code: 'lock-wait-cancelled' })
    const next = store.acquire('x', c, { waitSeconds: 5 })
    store.releaseWhere((entry) => entry.sessionKey === a.sessionKey)
    await rejected
    expect((await next).holderActorId).toBe('c')
  })
  it('T-U-5.1.03 force-release records a one-shot human interruption', () => {
    const store = createLockStore()
    store.acquire('x', a)
    store.forceRelease('x')
    expect(() => store.acquire('x', a)).toThrow(expect.objectContaining({ code: 'lock-released-by-human' }))
    expect(store.acquire('x', a)).toMatchObject({ holderActorId: 'a' })
  })
  it('publishes mutations and returns isolated snapshots with filters', () => {
    const store = createLockStore()
    const listener = vi.fn()
    const stop = store.subscribe(listener)
    store.acquire('x', a)
    const snapshot = store.list({ holder: a.actorId, resource: 'x' })
    snapshot[0].holderActorId = 'tampered'
    expect(store.list()[0].holderActorId).toBe('a')
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    store.forceRelease('x')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

it('T-U-5.1.08 external resources are semaphores of the requested capacity', () => {
  const store = createLockStore()
  store.acquire('external:service', a, { count: 2 })
  store.acquire('external:service', b, { count: 2 })
  expect(() => store.acquire('external:service', c, { count: 2 })).toThrow(expect.objectContaining({ code: 'lock-held-by-other' }))
})

it('a failed subscriber cannot corrupt an acquisition or prevent other subscribers', () => {
  const store = createLockStore()
  store.subscribe(() => { throw new Error('renderer disconnected') })
  const next = vi.fn()
  store.subscribe(next)
  expect(store.acquire('x', a)).toMatchObject({ holderActorId: a.actorId })
  expect(next).toHaveBeenCalledOnce()
})

it('T-U-5.1.01 repeated queued acquire shares one waiter and one lock under semaphore handoff', async () => {
  const store = createLockStore()
  const first = store.acquire('x', a, { count: 2 }) as Lock
  const second = store.acquire('x', b, { count: 2 }) as Lock
  const waiting = store.acquire('x', c, { count: 2, waitSeconds: 10 })
  expect(store.acquire('x', c, { count: 2, waitSeconds: 10 })).toBe(waiting)
  expect(store.list()[0].waiters).toHaveLength(1)
  expect(() => store.acquire('x', c)).toThrow(expect.objectContaining({ code: 'lock-held-by-other' }))
  expect(() => store.acquire('x', c, { waitSeconds: 0 })).toThrow(expect.objectContaining({ code: 'lock-held-by-other' }))
  store.release(first.id, a)
  store.release(second.id, b)
  expect(store.list()).toHaveLength(1)
  expect(store.acquire('x', c)).toStrictEqual(await waiting)
})
