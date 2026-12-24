// T-U-23.3.43: the agent overview for a joined screen (GAP-055; Always-On Server REQ-006).
// Test Plan: remote-works-like-local §4.6.1
import { describe, expect, it } from 'vitest'
import { asJoinedSnapshot, createOverviewService, type OverviewSnapshot, type ServedOverview } from './overviewServed'

const SERVER = 'server-ws-1111'
const JOINED = 'joined-ws-2222'
const direct = (ws: string) => `cate-agent:${ws}:cate-direct:chat-1`
const worker = `cate-agent:${SERVER}:worker-session-9`

function source(): ServedOverview & { listeners: Array<(snapshot: OverviewSnapshot) => void>; asked: string[] } {
  const listeners: Array<(snapshot: OverviewSnapshot) => void> = []
  const asked: string[] = []
  return {
    listeners, asked,
    async snapshot(workspaceId) { asked.push(workspaceId); return { workspaceId, overviews: [{ actor: { id: direct(workspaceId) }, status: 'working' }] } },
    subscribe(listener) { listeners.push(listener); return () => { listeners.splice(listeners.indexOf(listener), 1) } },
  }
}

describe('the overview service (GAP-055)', () => {
  it('answers with the screen\'s own workspace only', async () => {
    const overview = source()
    const service = createOverviewService({ overview, here: async () => ({ id: SERVER }) })
    await expect(service.call('snapshot', ['another-ws'])).resolves.toStrictEqual({ workspaceId: SERVER, overviews: [{ actor: { id: direct(SERVER) }, status: 'working' }] })
    expect(overview.asked).toStrictEqual([SERVER])
  })

  it('passes on changes of the screen\'s workspace, not another\'s, and stops when unsubscribed', async () => {
    const overview = source()
    const service = createOverviewService({ overview, here: async () => ({ id: SERVER }) })
    const heard: string[] = []
    const stop = service.subscribe(snapshot => heard.push(snapshot.workspaceId))
    await Promise.resolve()
    overview.listeners.forEach(listener => listener({ workspaceId: 'another-ws', overviews: [] }))
    overview.listeners.forEach(listener => listener({ workspaceId: SERVER, overviews: [] }))
    stop()
    expect(overview.listeners).toHaveLength(0)
    expect(heard).toStrictEqual([SERVER])
  })

  it('T-U-23.4.33 reads an agent\'s skills in the server\'s workspace, the screen\'s name for a direct chat given back (REQ-039)', async () => {
    const asked: Array<[string, string]> = []
    const service = createOverviewService({ overview: { ...source(), skills: async (workspaceId, actorId) => { asked.push([workspaceId, actorId]) } }, here: async () => ({ id: SERVER }) })
    await service.call('skills', [direct(JOINED), JOINED])
    await service.call('skills', [worker, JOINED])
    await service.call('skills', ['', JOINED])
    expect(asked).toStrictEqual([[SERVER, direct(SERVER)], [SERVER, worker]])
  })

  it('T-U-23.4.33 a server without the skills reader refuses the method plainly', async () => {
    const service = createOverviewService({ overview: source(), here: async () => ({ id: SERVER }) })
    await expect(service.call('skills', [direct(JOINED), JOINED])).rejects.toMatchObject({ code: 'unknown' })
  })

  it('refuses a method it doesn\'t have', async () => {
    const service = createOverviewService({ overview: source(), here: async () => ({ id: SERVER }) })
    await expect(service.call('stop', [])).rejects.toMatchObject({ code: 'unknown' })
  })
})

describe('a server snapshot as the joined screen keeps it (GAP-055)', () => {
  it('names a direct chat with the screen\'s workspace and keeps a sub-agent\'s server id', () => {
    const snapshot = {
      workspaceId: SERVER,
      overviews: [{ actor: { id: direct(SERVER), workspaceId: SERVER }, status: 'working', subAgents: [{ actor: { id: worker } }] }],
      toolEvents: [{ actorId: direct(SERVER), tool: 'bash' }],
    }
    const joined = asJoinedSnapshot(snapshot, JOINED)
    expect(joined.workspaceId).toBe(JOINED)
    expect(joined.overviews).toStrictEqual([{ actor: { id: direct(JOINED), workspaceId: SERVER }, status: 'working', subAgents: [{ actor: { id: worker } }] }])
    expect(joined.toolEvents).toStrictEqual([{ actorId: direct(JOINED), tool: 'bash' }])
  })

  it('gives an empty overview for an answer that isn\'t one', () => {
    for (const bad of [null, undefined, 'x', { workspaceId: SERVER }, { overviews: [] }]) {
      expect(asJoinedSnapshot(bad, JOINED)).toStrictEqual({ workspaceId: JOINED, overviews: [] })
    }
    expect(asJoinedSnapshot({ workspaceId: SERVER, overviews: [], toolEvents: [] }, JOINED)).toStrictEqual({ workspaceId: JOINED, overviews: [] })
  })
})
