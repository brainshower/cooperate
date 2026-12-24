// =============================================================================
// Who made a change, and telling whoever listens (REQ-032): one call per
// applied change set, whatever its source.
// =============================================================================

import type { By } from '../../shared/extensionData'
import type { DataCaller } from './types'

/** How a caller's change to an item of `itemExtension` is recorded (§7.1). */
export function byFor(caller: DataCaller, itemExtension: string): By {
  switch (caller.kind) {
    case 'agent': return { kind: 'agent', id: caller.id, name: caller.name }
    case 'user': return { kind: 'user' }
    case 'panel': return caller.extension === itemExtension ? { kind: 'user' } : { kind: 'user', through: caller.extension }
    case 'cate': return { kind: 'cate', reason: caller.reason }
  }
}

/** Listeners that can't break the change that tells them. */
export class Listeners<T> {
  private readonly listeners = new Set<(value: T) => void>()
  constructor(private readonly onError: (error: unknown) => void = () => undefined) {}

  add(listener: (value: T) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emit(value: T): void {
    for (const listener of [...this.listeners]) {
      try { listener(value) } catch (error) { this.onError(error) }
    }
  }
}
