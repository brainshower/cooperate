// =============================================================================
// The Spawn workers dialog of a joined screen, the server's side (Always-On
// Server REQ-026 AC5; REQ-012): the `spawn` service. A worker a joined screen
// asks for is the server's: its roles, models and default model are the
// server's, and it is started, bound and run here under the server's rules,
// as `cooperate agent spawn` from a joined shell is.
//
//   - `options()`: the roles and models the dialog offers, the server's own.
//   - `start(request)`: the dialog's request, for the screen's workspace here
//     (whatever workspace id or folder the screen names); only from the screen
//     in control (REQ-020 rule 4), refused `not-in-control` otherwise.
//
// Plain node: the server's spawn is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import type { HumanSpawnOptions, HumanSpawnReply, HumanSpawnRequest } from '../../shared/teams'

export interface ServedSpawn {
  /** The dialog's roles and models for the workspace `workspaceId` here. */
  options(workspaceId: string): Promise<HumanSpawnOptions>
  /** Starts the workers in the workspace `workspaceId` here, as the server's own person. */
  start(workspaceId: string, request: HumanSpawnRequest): Promise<HumanSpawnReply>
}

export class SpawnRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The spawn service of one screen. */
export function createScreenSpawnService(opts: {
  spawn: ServedSpawn
  /** The workspace here for the screen's folder. */
  here(): Promise<{ id: string }>
  /** Whether the screen is in control of its workspace now. */
  mayChange(): boolean
}) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'options') return opts.spawn.options((await opts.here()).id)
      if (method === 'start') {
        if (!opts.mayChange()) throw new SpawnRefusal('not-in-control', englishT('main:serve.notInControl'))
        const given = (args[0] ?? {}) as Partial<HumanSpawnRequest>
        const { id } = await opts.here()
        // The screen's own workspace only: its id here, whatever the screen sent.
        const request: HumanSpawnRequest = {
          workspaceId: id,
          count: given.count as number,
          spec: given.spec as HumanSpawnRequest['spec'],
          ...(typeof given.panelId === 'string' && given.panelId ? { panelId: given.panelId } : {}),
        }
        return opts.spawn.start(id, request)
      }
      throw new SpawnRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `spawn.${method}` }))
    },
  }
}
