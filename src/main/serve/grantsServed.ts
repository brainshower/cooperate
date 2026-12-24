// =============================================================================
// The file access the agent was given, for a joined screen (Remote Works Like
// Local REQ-040; configuration-ownership Q-15): the `grants` service. The agent
// runs here, so the files it may read outside the workspace are this app's
// grants, whoever connects; a screen in control changes them, kept here.
//
//   - `list()`: `{ attachments: [{ actorId, files }] }`, each agent's granted files
//     (paths on this computer), the screen's own workspace's agents only, named as
//     the screen names them.
//   - `grant(actorId, files)`: lets the agent read `files` (paths on this computer,
//     each checked here: it must be a file). From the screen in control only.
//   - `remove(actorId, file)`: takes that access away. From the screen in control only.
//
// Plain node: the store is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'
import { asServerActorId } from './overviewServed'

export interface ServedGrants {
  list(): Promise<Record<string, string[]>>
  grant(actorId: string, files: string[]): Promise<void>
  remove(actorId: string, file: string): Promise<void>
}

export class GrantsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** A refused grant in words: a file that isn't here (a path of the screen's own computer)
 *  names the file; the store's own worded refusal stays; anything else is the plain one.
 *  A system error's text (its code and this computer's path) is never sent. */
function grantFailure(error: unknown, files: string[]): string {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    const missing = typeof (error as { path?: unknown }).path === 'string' ? (error as { path: string }).path : files[0]
    return englishT('main:serve.grantFileNotOnServer', { file: missing.split(/[\\/]/).pop() || missing })
  }
  if (typeof code === 'string' || !(error instanceof Error) || !error.message) return englishT('main:serve.grantRefused')
  return error.message
}

/** The grants service of one screen: its own workspace's agents only. */
export function createGrantsService({ grants, here, mayChange }: {
  grants: ServedGrants
  here(): Promise<{ id: string }>
  mayChange(): boolean
}) {
  const inWorkspace = (actorId: string, workspaceId: string) => actorId.split(':')[1] === workspaceId
  /** The agent as this app names it: a direct chat's id carries the screen's workspace id. */
  const agentOf = async (actorId: unknown, screenWorkspaceId: unknown) => {
    const { id } = await here()
    if (typeof actorId !== 'string' || !actorId.startsWith('cate-agent:')) throw new GrantsRefusal('bad-args', englishT('main:serve.grantRefused'))
    const named = typeof screenWorkspaceId === 'string' ? asServerActorId(actorId, screenWorkspaceId, id) : actorId
    if (!inWorkspace(named, id)) throw new GrantsRefusal('bad-args', englishT('main:serve.grantRefused'))
    return named
  }
  const refuseUnlessInControl = () => {
    if (!mayChange()) throw new GrantsRefusal('not-in-control', englishT('main:serve.notInControl'))
  }
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'list') {
        const { id } = await here()
        const screenWorkspaceId = typeof args[0] === 'string' ? args[0] : id
        const all = await grants.list()
        const from = `cate-agent:${id}:cate-direct:`
        return {
          attachments: Object.entries(all)
            .filter(([actorId, files]) => inWorkspace(actorId, id) && files.length > 0)
            .map(([actorId, files]) => ({
              actorId: actorId.startsWith(from) ? `cate-agent:${screenWorkspaceId}:cate-direct:${actorId.slice(from.length)}` : actorId,
              files,
            })),
        }
      }
      if (method === 'grant') {
        refuseUnlessInControl()
        const actorId = await agentOf(args[0], args[2])
        const files = Array.isArray(args[1]) ? args[1].filter((file): file is string => typeof file === 'string') : []
        if (!files.length) return null
        try { await grants.grant(actorId, files) } catch (error) {
          throw new GrantsRefusal('bad-args', grantFailure(error, files))
        }
        return null
      }
      if (method === 'remove') {
        refuseUnlessInControl()
        const actorId = await agentOf(args[0], args[2])
        if (typeof args[1] === 'string') await grants.remove(actorId, args[1])
        return null
      }
      throw new GrantsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `grants.${method}` }))
    },
  }
}
