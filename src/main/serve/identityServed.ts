// =============================================================================
// "Your name and colour" for a joined screen (Always-On Server; configuration-
// ownership.md Q-23: the server's): the `identity` service. The person's name and
// colour are the server app's own human actor's, so every screen and the server's
// own window show and change the same ones.
//
//   - `get()`: `{ displayName, color }`, or null when the server has no human actor yet.
//   - `rename(name)` / `setColor(color)`: changed here, as in the server's own
//     General settings; any screen, in control or not (as settings, Q-28).
//
// Every screen gets `SERVE_IDENTITY_EVENT` when the name or colour changes.
// Plain node: the actor store is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

/** The event a screen gets when the server's name or colour changed. */
export const SERVE_IDENTITY_EVENT = 'serve:identity'

export interface ServedIdentityView {
  displayName: string
  color: string
}

export interface ServedIdentity {
  get(): ServedIdentityView | null
  rename(name: string): void
  /** False when the colour is refused. */
  setColor(color: string): boolean
  subscribe(listener: () => void): () => void
}

export class IdentityRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function textOf(value: unknown, method: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new IdentityRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: `identity.${method}` }))
  return value.trim()
}

/** The identity service of one screen. */
export function createIdentityService(identity: ServedIdentity) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'get') return identity.get()
      if (method === 'rename') { identity.rename(textOf(args[0], method)); return identity.get() }
      if (method === 'setColor') {
        if (!identity.setColor(textOf(args[0], method))) throw new IdentityRefusal('bad-args', englishT('main:runtimeRpc.unknownMethod', { method: 'identity.setColor' }))
        return identity.get()
      }
      throw new IdentityRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `identity.${method}` }))
    },
    subscribe(listener: () => void): () => void {
      return identity.subscribe(listener)
    },
  }
}
