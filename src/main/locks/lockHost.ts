import { englishT } from '../../shared/i18n'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { getWorkspaceLockStore, LockError, type LockHolder } from './lockStore'
import { createLockWaitPoller } from './lockWaitPoller'
import { BRAND } from '../../shared/brand'

const pollers = new Map<string, ReturnType<typeof createLockWaitPoller>>()
export async function dispatchLockMethod(workspaceId: string, holder: LockHolder | undefined, method: string, raw: unknown) {
  const fail = (code: string, message: string) => ({ ok: false, code, message })
  if (!holder) return fail('no-actor', englishT('main:lockHost.identityRequired', { command: String(BRAND.pinned.cliCommand), commandAlias: String(BRAND.pinned.cliCommand) }))
  const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const store = getWorkspaceLockStore(workspaceId)
  function string(key: string, required = false): string | undefined {
    const value = args[key]
    if ((value === undefined && required) || (value !== undefined && (typeof value !== 'string' || !value))) throw new LockError('bad-args', englishT('main:lockHost.invalidArgument', { argument: String(key) }))
    return value as string | undefined
  }
  try {
    if (method === 'cate.lock.acquire') {
      const resource = string('resource', true)!
      if (args.count !== undefined && typeof args.count !== 'number') throw new LockError('bad-args', englishT('main:lockHost.countNumber'))
      if (args.waitSeconds !== undefined && typeof args.waitSeconds !== 'number') throw new LockError('bad-args', englishT('main:lockHost.waitNumber'))
      let poller = pollers.get(workspaceId)
      if (!poller) { poller = createLockWaitPoller(store); pollers.set(workspaceId, poller) }
      return await poller.acquire(resource, holder, { count: args.count as number | undefined, waitSeconds: args.waitSeconds as number | undefined }, string('waiterId'))
    }
    if (method === 'cate.lock.release') {
      store.release(string('lockId', true)!, holder)
      return { ok: true }
    }
    if (method === 'cate.lock.list') return { locks: store.list({ holder: string('holder'), resource: string('resource') }) }
    if (method === 'cate.lock.forceRelease') {
      if (holder.kind !== 'human' || holder.sessionKey !== HUMAN_PROCESS_SESSION_KEY) return fail('first-party-only', englishT('main:lockHost.forceReleaseHumanOnly'))
      store.forceRelease(string('resource', true)!, string('holder'))
      return { ok: true }
    }
    return fail('bad-args', englishT('main:lockHost.unknownMethod', { method: String(method) }))
  } catch (error) {
    if (error instanceof LockError) return fail(error.code, error.message)
    throw error
  }
}
