// @vitest-environment jsdom
// Test Plan: panel-consistency §4.2.2
import { afterEach, expect, vi, test } from 'vitest'
import { observeOwners } from '../stores/ownerStore'
import { useTeamStore } from '../stores/teamStore'
import type { TeamState } from '../../shared/types'
afterEach(() => vi.useRealTimers())
test('T-I-008 / T-I-010 / T-I-012: shared refresh has no panel timers and last release drops stale owners', async () => {
  vi.useFakeTimers()
  const callbacks: Array<(state: TeamState & { workspaceId: string }) => void> = []
  const off = vi.fn()
  let resolve!: (value: TeamState) => void
  window.electronAPI = { panelAttribution: vi.fn(), onTeamState: vi.fn(cb => { callbacks.push(cb); return off }), teamState: vi.fn(() => new Promise<TeamState>(done => { resolve = done })) } as never
  const stops = Array.from({ length: 10 }, () => observeOwners('ws'))
  expect(window.electronAPI.teamState).toHaveBeenCalledTimes(1)
  const actor = { id: 'a', color: '#123456', displayName: 'A', kind: 'agent' as const, createdAt: '' }
  callbacks[0]({ workspaceId: 'ws', roots: [], ownerActors: [actor] })
  resolve({ roots: [], ownerActors: [{ ...actor, color: '#654321' }] })
  await Promise.resolve()
  expect(useTeamStore.getState().workspaces.ws.ownerActors?.[0].color).toBe('#123456')
  callbacks[0]({ workspaceId: 'other', roots: [], ownerActors: [] })
  expect(useTeamStore.getState().workspaces.ws.ownerActors).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(5000)
  expect(window.electronAPI.panelAttribution).not.toHaveBeenCalled()
  stops.slice(0, 9).forEach(stop => stop())
  expect(off).not.toHaveBeenCalled()
  stops[9]()
  expect(off).toHaveBeenCalledOnce()
  expect(useTeamStore.getState().workspaces.ws).toBeUndefined()
  const stop = observeOwners('ws')
  expect(useTeamStore.getState().workspaces.ws).toBeUndefined()
  stop()
})
