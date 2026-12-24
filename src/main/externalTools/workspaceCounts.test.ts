// Test Plan: external-tools §4.3.3
import { expect, vi, test } from 'vitest'
import { workspaceOffCount } from './workspaceTools'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'

const load = vi.hoisted(() => vi.fn())
vi.mock('../workspaceConfigStore', () => ({ loadWorkspaceConfig: load }))
// This computer's workspaces are its history's (Remote Works Like Local Spec §7.5, Gaps GAP-033), uncapped: 12 here.
const roots = ['/recent-on', '/recent-off', 'cooperate-runtime://remote/ready', 'cooperate-runtime://remote/unavailable', ...Array.from({ length: 8 }, (_, index) => `/older-${index}`)]
vi.mock('../workspaceHistoryWiring', () => ({ historyRoots: () => roots }))
vi.mock('../workspaceManager', () => ({}))
vi.mock('./toolHost', () => ({ externalToolHost: {} }))

test('T-I-21a.3.13 counts this computer\'s workspaces from the history, past the old list\'s 10, including reachable remote configurations', async () => {
  load.mockImplementation(async root => {
    if (root.endsWith('/unavailable')) throw new Error('Remote disconnected')
    return resolveWorkspaceConfig({ version: 1, externalTools: { off: root === '/recent-on' ? [] : root === '/older-7' || !root.startsWith('/older') ? ['linear'] : [] } })
  })
  await expect(workspaceOffCount('linear')).resolves.toBe(3)
  expect(load).toHaveBeenCalledWith('cooperate-runtime://remote/ready')
  expect(load).toHaveBeenCalledWith('/older-7')
  expect(load).toHaveBeenCalledTimes(12)
})
