import { englishT } from '../../shared/i18n'
import { randomBytes } from 'node:crypto'

import type { Lock } from '../../shared/locks'
export type { Lock } from '../../shared/locks'
export interface LockHolder { actorId: string; sessionKey: string; displayName?: string; kind?: string }
export interface LockOptions { count?: number; waitSeconds?: number }
export class LockError extends Error {
  constructor(public code: string, message: string) { super(message) }
}
type Waiter = LockHolder & { promise: Promise<Lock>; since: number; deadline: number; count: number; timeoutMessage: string; resolve: (lock: Lock) => void; reject: (error: LockError) => void; timer: ReturnType<typeof setTimeout> }

/** Process-local, resource-opaque FIFO locks. An uncontended acquisition is synchronous. */
export function createLockStore({ clock = Date.now }: { clock?: () => number } = {}) {
  const locks = new Map<string, Lock>()
  const holders = new Map<string, LockHolder>()
  const queues = new Map<string, Waiter[]>()
  const forced = new Set<string>()
  const listeners = new Set<(locks: Lock[], change?: { forceReleased: Lock[] }) => void>()
  const identity = (resource: string, holder: LockHolder) => JSON.stringify([resource, holder.actorId, holder.sessionKey])
  const same = (a: LockHolder, b: LockHolder) => a.actorId === b.actorId && a.sessionKey === b.sessionKey
  const forResource = (resource: string) => [...locks.values()].filter((lock) => lock.resource === resource)
  const snapshot = (lock: Lock): Lock => ({ ...lock, waiters: (queues.get(lock.resource) ?? []).map(({ actorId, sessionKey, since, deadline }) => ({ actorId, sessionKey, since, deadline })) })
  const list = ({ holder, resource }: { holder?: string; resource?: string } = {}) => [...locks.values()].filter((lock) => (!holder || lock.holderActorId === holder) && (resource === undefined || lock.resource === resource)).map(snapshot)
  const publish = (change?: { forceReleased: Lock[] }) => { for (const listener of listeners) { try { listener(list(), change) } catch { /* A projection must never roll back ownership. */ } } }
  function grant(resource: string, holder: LockHolder, count: number): Lock {
    const lock: Lock = { id: `lck_${randomBytes(4).toString('hex')}`, resource, holderActorId: holder.actorId, sessionKey: holder.sessionKey, acquiredAt: clock(), count, waiters: [] }
    locks.set(lock.id, lock)
    holders.set(lock.id, holder)
    return lock
  }
  function handoff(resource: string) {
    const queue = queues.get(resource)
    while (queue?.length) {
      const next = queue[0]
      const active = forResource(resource)
      const capacity = active[0]?.count ?? next.count
      if (active.length >= capacity) break
      queue.shift()
      clearTimeout(next.timer)
      if (next.deadline <= clock()) next.reject(new LockError('lock-wait-timeout', next.timeoutMessage))
      else next.resolve(snapshot(grant(resource, next, capacity)))
    }
    if (!queue?.length) queues.delete(resource)
  }
  function acquire(resource: string, holder: LockHolder, { count = 1, waitSeconds }: LockOptions = {}): Lock | Promise<Lock> {
    if (!resource || !holder.actorId || !holder.sessionKey || !Number.isSafeInteger(count) || count < 1 || (waitSeconds !== undefined && (!Number.isFinite(waitSeconds) || waitSeconds < 0))) throw new LockError('bad-args', englishT('main:lockStore.invalidRequest'))
    const key = identity(resource, holder)
    if (forced.delete(key)) throw new LockError('lock-released-by-human', englishT('main:lockStore.releasedByHuman', { resource: String(resource) }))
    const active = forResource(resource)
    const existing = active.find((lock) => lock.holderActorId === holder.actorId && lock.sessionKey === holder.sessionKey)
    if (existing) return snapshot(existing)
    const queued = queues.get(resource)?.find((waiter) => same(waiter, holder))
    const capacity = active[0]?.count ?? count
    if (active.length < capacity && !queues.get(resource)?.length) {
      const lock = grant(resource, holder, capacity)
      publish()
      return snapshot(lock)
    }
    const owner = active[0] && holders.get(active[0].id)
    const ownerName = owner ? `${owner.displayName ?? owner.actorId} (${owner.kind ?? 'agent'})` : 'another waiter'
    if (!waitSeconds) throw new LockError('lock-held-by-other', englishT('main:lockStore.resourceHeld', { resource: String(resource), holder: String(ownerName) }))
    if (queued) return queued.promise
    // The host retains this promise between polls: queue position and deadline never reset.
    let resolve!: (lock: Lock) => void
    let reject!: (error: LockError) => void
    const promise = new Promise<Lock>((yes, no) => { resolve = yes; reject = no })
    const waiter: Waiter = { ...holder, promise, count: capacity, since: clock(), deadline: clock() + waitSeconds * 1000, timeoutMessage: `Timed out after ${waitSeconds} s waiting for ${resource}; held by ${ownerName}`, resolve, reject, timer: setTimeout(() => {
      const queue = queues.get(resource)
      if (!queue) return
      const index = queue.indexOf(waiter)
      if (index < 0) return
      queue.splice(index, 1)
      if (!queue.length) queues.delete(resource)
      reject(new LockError('lock-wait-timeout', englishT('main:lockStore.waitTimedOut', { seconds: String(waitSeconds), resource: String(resource), holder: String(ownerName) })))
      handoff(resource)
      publish()
    }, waitSeconds * 1000) }
    const queue = queues.get(resource) ?? []
    queue.push(waiter)
    queues.set(resource, queue)
    publish()
    return promise
  }
  function remove(lock: Lock) { locks.delete(lock.id); holders.delete(lock.id) }
  function release(lockId: string, holder: LockHolder): void {
    const lock = locks.get(lockId)
    if (!lock) throw new LockError('no-such-lock', englishT('main:lockStore.lockMissing', { lock: String(lockId) }))
    if (!same(holders.get(lockId)!, holder)) throw new LockError('lock-not-held', englishT('main:lockStore.lockNotYours', { lock: String(lockId) }))
    remove(lock)
    handoff(lock.resource)
    publish()
  }
  function transfer(resource: string, expected: LockHolder, next: LockHolder): Lock {
    const active = forResource(resource)
    const lock = active[0]
    if (!lock || active.length !== 1 || !same(holders.get(lock.id)!, expected)) throw new LockError('lock-not-held', englishT('main:lockStore.holderChanged', { resource: String(resource) }))
    if (!next.actorId || !next.sessionKey) throw new LockError('bad-args', englishT('main:lockStore.holderRequired'))
    const transferred = { ...lock, holderActorId: next.actorId, sessionKey: next.sessionKey, acquiredAt: clock() }
    locks.set(lock.id, transferred)
    holders.set(lock.id, next)
    forced.delete(identity(resource, next))
    publish()
    return snapshot(transferred)
  }
  function forceRelease(resource: string, holder?: string): void {
    const released = forResource(resource).filter((lock) => !holder || lock.holderActorId === holder)
    if (!released.length) throw new LockError('no-such-lock', englishT('main:lockStore.matchingLockMissing', { resource: String(resource) }))
    for (const lock of released) { forced.add(identity(resource, holders.get(lock.id)!)); remove(lock) }
    handoff(resource)
    publish({ forceReleased: released.map(snapshot) })
  }
  function releaseWhere(predicate: (entry: { sessionKey: string; actorId: string; resource: string }) => boolean): void {
    const affected = new Set<string>()
    for (const key of forced) {
      const [resource, actorId, sessionKey] = JSON.parse(key) as string[]
      if (predicate({ resource, actorId, sessionKey })) forced.delete(key)
    }
    // Remove waiters first, so an ended session cannot receive a released lock.
    for (const [resource, queue] of queues) {
      for (let i = queue.length - 1; i >= 0; i--) {
        const waiter = queue[i]
        if (!predicate({ ...waiter, resource })) continue
        queue.splice(i, 1); clearTimeout(waiter.timer)
        waiter.reject(new LockError('lock-wait-cancelled', englishT('main:lockStore.sessionEnded', { resource: String(resource) })))
        affected.add(resource)
      }
      if (!queue.length) queues.delete(resource)
    }
    for (const lock of locks.values()) if (predicate({ sessionKey: lock.sessionKey, actorId: lock.holderActorId, resource: lock.resource })) { remove(lock); affected.add(lock.resource) }
    for (const resource of affected) handoff(resource)
    if (affected.size) publish()
  }
  return { acquire, release, transfer, forceRelease, list, releaseWhere, consumeHumanRelease(resource: string, holder: LockHolder) { return forced.delete(identity(resource, holder)) }, subscribe(listener: (locks: Lock[], change?: { forceReleased: Lock[] }) => void) { listeners.add(listener); return () => { listeners.delete(listener) } } }
}

const workspaceListeners = new Set<(workspaceId: string, locks: Lock[]) => void>()
const workspaceStores = new Map<string, ReturnType<typeof createLockStore>>()
export function getWorkspaceLockStore(workspaceId: string) {
  let store = workspaceStores.get(workspaceId)
  if (!store) {
    store = createLockStore()
    workspaceStores.set(workspaceId, store)
    store.subscribe((locks) => { for (const listener of workspaceListeners) { try { listener(workspaceId, locks) } catch { /* projection disconnected */ } } })
  }
  return store
}
export function releaseSessionLocks(sessionKey: string) {
  for (const store of workspaceStores.values()) store.releaseWhere((entry) => entry.sessionKey === sessionKey)
}

export function subscribeWorkspaceLocks(listener: (workspaceId: string, locks: Lock[]) => void) {
  workspaceListeners.add(listener)
  return () => { workspaceListeners.delete(listener) }
}
export function listWorkspaceLocks(workspaceId?: string): Lock[] {
  return workspaceId === undefined ? [...workspaceStores.values()].flatMap((store) => store.list()) : (workspaceStores.get(workspaceId)?.list() ?? [])
}

if (process.env.CATE_E2E === '1') {
  const root = globalThis as typeof globalThis & { __cateE2E?: Record<string, unknown> }
  const bridge = root.__cateE2E ??= {}
  bridge.lockState = listWorkspaceLocks
}
