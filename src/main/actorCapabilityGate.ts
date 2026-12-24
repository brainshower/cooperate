import type { Actor, ActorCapability } from '../shared/types'
import { englishText, type MessageRef } from '../shared/i18n'

export class ActorCapabilityError extends Error {
  /** `message` is the fixed English the CLI and agents receive; `ref` is what a
   *  window shows (read with `refOf`). */
  constructor(public readonly code: 'capability-missing', message: string, public readonly ref?: MessageRef) {
    super(message)
    this.name = 'ActorCapabilityError'
  }
}

export function requireActorCapability(
  holder: Actor,
  capability: ActorCapability,
  target: Actor | undefined,
  authorized: boolean,
): void {
  if (authorized) return
  const ref: MessageRef = target
    ? { key: 'main:actors.errors.capabilityMissingOnActor', params: { holder: holder.displayName, capability, target: target.displayName } }
    : { key: 'main:actors.errors.capabilityMissingOnWorkspace', params: { holder: holder.displayName, capability } }
  throw new ActorCapabilityError('capability-missing', englishText(ref), ref)
}
