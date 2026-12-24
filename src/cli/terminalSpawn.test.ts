import { expect, it, vi } from 'vitest'
import { send } from './workspaceCli'

it.each([
  { COOPERATE_PANEL_ID: 'caller' },
  { COOPERATE_PANEL_ID: 'caller', COOPERATE_PLACEMENT_GROUP: 'team' },
])('T-U-5.2.01 forwards terminal spawn placement affinity: %j', async (affinity) => {
  const fetch = vi.fn(async () => ({ status: 200, json: async () => ({ result: { panelId: 'worker' } }) }) as Response)
  await send('cate.terminal.spawn', { agentName: 'Worker1' }, {
    fetch: fetch as typeof globalThis.fetch,
    env: { COOPERATE_API: 'http://127.0.0.1:1', COOPERATE_TOKEN: 'test', ...affinity },
    timeout: 1000,
  })
  const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(JSON.parse(request.body as string).args).toStrictEqual({
    agentName: 'Worker1', placementGroupId: affinity.COOPERATE_PANEL_ID ?? affinity.COOPERATE_PLACEMENT_GROUP,
  })
})
