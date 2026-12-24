import { requiresAttention } from '../../shared/attention'
import type { Interrupt } from '../../shared/types'

export const NOTIFICATION_DEFERRAL_MS = 7 * 60 * 1000

interface DeferralOptions {
  clock?: () => number
  deliver: (record: Interrupt) => void
  get: (id: string) => Interrupt | undefined
  held: (id: string, deadline: number) => void
}

/** Only the OS banner waits. The store and renderer surface the row immediately. */
export function createDeferral(options: DeferralOptions) {
  const clock = options.clock ?? Date.now
  const pending = new Map<string, { workspaceId: string; deadline: number; timer: ReturnType<typeof setTimeout> }>()
  const delivered = new Set<string>()
  function cancel(id: string): void {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }
  function deliver(id: string): void {
    cancel(id)
    const record = options.get(id)
    if (!record || record.state !== 'pending' || record.seenAt !== undefined || record.mergedInto || record.suppressed || delivered.has(id)) return
    delivered.add(id)
    options.deliver(record)
  }
  return {
    enqueue(record: Interrupt, focused: boolean): void {
      if (record.state !== 'pending' || record.seenAt !== undefined || record.mergedInto || record.suppressed || record.tier === 'passive' || !requiresAttention(record)
        || delivered.has(record.id) || pending.has(record.id)) return
      if (record.tier === 'timeSensitive' || !focused) { deliver(record.id); return }
      const deadline = clock() + NOTIFICATION_DEFERRAL_MS
      const timer = setTimeout(() => deliver(record.id), NOTIFICATION_DEFERRAL_MS)
      timer.unref?.()
      pending.set(record.id, { workspaceId: record.workspaceId, deadline, timer })
      options.held(record.id, deadline)
    },
    breakpoint(workspaceId: string): void {
      for (const [id, entry] of pending) if (entry.workspaceId === workspaceId) deliver(id)
    },
    /** The injected clock seam also lets Electron tests advance only this queue. */
    flushDue(time = clock()): void {
      for (const [id, entry] of pending) if (entry.deadline <= time) deliver(id)
    },
    cancel,
    dispose(): void { for (const id of pending.keys()) cancel(id); delivered.clear() },
  }
}

const breakpointListeners = new Set<(workspaceId: string) => void>()
export function reportBreakpoint(workspaceId: string): void {
  for (const listener of breakpointListeners) listener(workspaceId)
}
export function subscribeBreakpoints(listener: (workspaceId: string) => void): () => void {
  breakpointListeners.add(listener)
  return () => { breakpointListeners.delete(listener) }
}
