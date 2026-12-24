import { englishT } from '../../shared/i18n'
import { randomBytes } from 'node:crypto'
import { LockError, type createLockStore, type Lock, type LockHolder, type LockOptions } from './lockStore'

type Result = { ok: true; lock: Lock } | { ok: false; code: string; message: string }
type Pending = { invalidated?: { ok: false; code: string; message: string }; resource: string; holder: LockHolder; promise: Promise<Result>; cleanup: ReturnType<typeof setTimeout> }

/** A retained acquisition spans HTTP requests, preserving the original FIFO slot. */
export function createLockWaitPoller(store: ReturnType<typeof createLockStore>, pollMilliseconds = 60_000) {
  const pending = new Map<string, Pending>()
  store.subscribe((_locks, change) => {
    for (const lock of change?.forceReleased ?? []) for (const entry of pending.values()) {
      if (entry.resource === lock.resource && entry.holder.actorId === lock.holderActorId && entry.holder.sessionKey === lock.sessionKey) {
        entry.invalidated = { ok: false, code: 'lock-released-by-human', message: englishT('main:lockDelivery.releasedByHuman', { resource: String(lock.resource) }) }
      }
    }
  })
  async function acquire(resource: string, holder: LockHolder, options: LockOptions = {}, waiterId?: string): Promise<Result | { pending: true; waiterId: string }> {
    let id = waiterId
    let entry = id ? pending.get(id) : undefined
    if (id && (!entry || entry.resource !== resource || entry.holder.actorId !== holder.actorId || entry.holder.sessionKey !== holder.sessionKey)) {
      throw new LockError('bad-args', englishT('main:lockDelivery.unknownWaiter'))
    }
    // Retried first polls must not enqueue the same actor/session twice.
    if (!id && (options.waitSeconds ?? 0) > 0) {
      const retained = [...pending].find(([, item]) => item.resource === resource && item.holder.actorId === holder.actorId && item.holder.sessionKey === holder.sessionKey)
      if (retained) [id, entry] = retained
    }
    if (!entry) {
      const acquired = store.acquire(resource, holder, options)
      if (!(acquired instanceof Promise)) return { ok: true, lock: acquired }
      id = `lwt_${randomBytes(8).toString('hex')}`
      const key = id
      const promise = acquired.then<Result, Result>(
        (lock) => ({ ok: true, lock }),
        (error: LockError) => ({ ok: false, code: error.code, message: error.message }),
      )
      // Retain timeout/cancellation results for a final poll, then reclaim abandoned requests.
      const cleanup = setTimeout(() => pending.delete(key), (options.waitSeconds ?? 0) * 1000 + 65_000)
      cleanup.unref?.()
      entry = { resource, holder, promise, cleanup }
      pending.set(id, entry)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      entry.promise,
      new Promise<{ pending: true; waiterId: string }>((resolve) => {
        timer = setTimeout(() => resolve({ pending: true, waiterId: id! }), pollMilliseconds)
      }),
    ])
    clearTimeout(timer)
    if (!('pending' in result)) {
      clearTimeout(entry.cleanup); pending.delete(id!)
      if (result.ok) {
        if (entry.invalidated) { store.consumeHumanRelease(resource, holder); return entry.invalidated }
        const current = store.list({ holder: holder.actorId, resource }).find((lock) => lock.id === result.lock.id && lock.sessionKey === holder.sessionKey)
        if (!current) return { ok: false, code: 'lock-wait-cancelled', message: englishT('main:lockDelivery.releasedBeforeDelivery', { resource: String(resource) }) }
        return { ok: true, lock: current }
      }
    }
    return result
  }
  return { acquire }
}
