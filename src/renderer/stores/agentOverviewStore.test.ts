// @vitest-environment jsdom
import { expect, vi, test } from 'vitest'
import { subscribeAgentOverviews, useAgentOverviewStore } from './agentOverviewStore'
import type { AgentOverview } from '../../shared/agentOverview'
test('shares one subscription and request across consumers; a late initial read cannot overwrite an event', async () => {
  let callback!: (event: { workspaceId: string; overviews: AgentOverview[] }) => void
  let resolve!: (value: AgentOverview[]) => void
  const off = vi.fn()
  Object.assign(window.electronAPI, { onAgentOverviewChanged: vi.fn(fn => { callback = fn; return off }), agentOverviewGet: vi.fn(() => new Promise<AgentOverview[]>(r => { resolve = r })) })
  const put = vi.spyOn(useAgentOverviewStore.getState(), 'put')
  const releases = Array.from({ length: 12 }, () => subscribeAgentOverviews('workspace'))
  expect(window.electronAPI.onAgentOverviewChanged).toHaveBeenCalledTimes(1)
  expect(window.electronAPI.agentOverviewGet).toHaveBeenCalledTimes(1)
  const updated: AgentOverview[] = [{
    actor: { id: 'cate-agent:workspace:cate-direct:subscription', name: 'Subscription fixture', host: 'pi', workspaceId: 'workspace', color: '#3b82f6' },
    status: 'working', goal: null, activity: 'Checking subscriptions', activityKind: 'thinking',
    since: '2026-10-06T00:00:00Z', stalled: false,
    stats: { models: ['fixture/model'], messages: { user: 1, agent: 0 }, toolCalls: 0, startedAt: '2026-10-06T00:00:00Z' },
    files: [], resources: [], subAgents: [],
  }]

  callback({ workspaceId: 'workspace', overviews: updated })
  expect(put).toHaveBeenCalledTimes(1)
  resolve([]); await Promise.resolve()
  expect(useAgentOverviewStore.getState().workspaces.workspace).toBe(updated)
  releases.slice(0, -1).forEach(release => release())
  expect(off).not.toHaveBeenCalled()
  releases.at(-1)!()
  expect(off).toHaveBeenCalledTimes(1)
  put.mockRestore()
})
