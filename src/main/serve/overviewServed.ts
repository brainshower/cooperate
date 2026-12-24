// =============================================================================
// The agent overview for a joined screen (Always-On Server REQ-006: a joining
// screen shows the server's chats and their sub-agents): the `overview` service.
// The chats run in the server app, so only its overview knows their status,
// sub-agents, files, tools and skills (GAP-055).
//
//   - `snapshot()`: `{ workspaceId, overviews, toolEvents? }` for the screen's own
//     workspace, as the server's own window gets it.
//   - `skills(actorId, screenWorkspaceId)`: reads that agent's skills from its saved
//     conversation here (Remote Works Like Local REQ-039, `serve.overviewSkills`); the
//     next snapshot carries them. The screen names a direct chat with its own workspace
//     id (`asJoinedSnapshot`), so the id is given this app's back.
//
// Every screen gets `SERVE_OVERVIEW_EVENT` with its workspace's new snapshot when
// it changes. Read only: nothing here changes an agent.
// Plain node: the overview is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

/** The event a screen gets when its workspace's overview changed (args: the snapshot). */
export const SERVE_OVERVIEW_EVENT = 'serve:overview'

export interface OverviewSnapshot {
  workspaceId: string
  overviews: unknown[]
  toolEvents?: unknown[]
}

export interface ServedOverview {
  snapshot(workspaceId: string): Promise<OverviewSnapshot>
  subscribe(listener: (snapshot: OverviewSnapshot) => void): () => void
  /** Reads an agent's skills from its saved conversation (REQ-039); none: no `skills` method. */
  skills?(workspaceId: string, actorId: string): Promise<void>
}

export class OverviewRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The overview service of one screen: its own workspace only. */
export function createOverviewService({ overview, here }: { overview: ServedOverview; here: () => Promise<{ id: string }> }) {
  return {
    async call(method: string, _args: unknown[]): Promise<unknown> {
      if (method === 'snapshot') return overview.snapshot((await here()).id)
      if (method === 'skills' && overview.skills) {
        const [actorId, screenWorkspaceId] = _args
        if (typeof actorId !== 'string' || !actorId) return null
        const { id } = await here()
        await overview.skills(id, typeof screenWorkspaceId === 'string' ? asServerActorId(actorId, screenWorkspaceId, id) : actorId)
        return null
      }
      throw new OverviewRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `overview.${method}` }))
    },
    subscribe(listener: (snapshot: OverviewSnapshot) => void): () => void {
      let workspaceId: string | undefined
      void here().then(workspace => { workspaceId = workspace.id }, () => {})
      return overview.subscribe(snapshot => { if (workspaceId && snapshot.workspaceId === workspaceId) listener(snapshot) })
    },
  }
}

/** A screen's name for a direct chat's agent, given the server's workspace id (the reverse of
 *  `asJoinedSnapshot`); any other id is the server's already. */
export function asServerActorId(actorId: string, screenWorkspaceId: string, serverWorkspaceId: string): string {
  const from = `cate-agent:${screenWorkspaceId}:cate-direct:`
  return actorId.startsWith(from) ? `cate-agent:${serverWorkspaceId}:cate-direct:${actorId.slice(from.length)}` : actorId
}

/**
 * A server's snapshot as the joined screen keeps it: under the screen's own
 * workspace id. A direct chat's agent id names its workspace (nativeActorId), and
 * the screen names it with its own id, so those ids are given the screen's id. A
 * sub-agent keeps the server's id: the shared chat list names it that way.
 */
export function asJoinedSnapshot(snapshot: unknown, joinedWorkspaceId: string): OverviewSnapshot {
  const value = snapshot as Partial<OverviewSnapshot> | null | undefined
  if (!value || typeof value.workspaceId !== 'string' || !Array.isArray(value.overviews)) return { workspaceId: joinedWorkspaceId, overviews: [] }
  const from = `cate-agent:${value.workspaceId}:cate-direct:`
  const to = `cate-agent:${joinedWorkspaceId}:cate-direct:`
  const rewrite = (items: unknown[]) => JSON.parse(JSON.stringify(items).split(from).join(to)) as unknown[]
  return {
    workspaceId: joinedWorkspaceId,
    overviews: rewrite(value.overviews),
    ...(Array.isArray(value.toolEvents) && value.toolEvents.length ? { toolEvents: rewrite(value.toolEvents) } : {}),
  }
}
