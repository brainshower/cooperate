// Test Plan: phase-2-actors-and-ownership §4.4
import { describe, expect, it, vi, test } from 'vitest'
import type { Actor, WindowPanelInfo } from '../shared/types'
import { ACCENT_COLORS, HUMAN_ACTOR_COLOR } from '../shared/colors'
import { createPanelVisibility, runPanelGates } from './panelVisibility'

const human: Actor = {
  id: 'human:a', displayName: 'Matt', kind: 'human', color: HUMAN_ACTOR_COLOR, createdAt: '2026-08-28T12:00:00.000Z',
}
const agent: Actor = {
  id: 'agent:b', displayName: 'Agent B', kind: 'agent', color: ACCENT_COLORS[1], createdAt: '2026-08-28T12:00:00.000Z',
}
const pi: Actor = {
  id: 'pi:c', displayName: 'Pi', kind: 'agent', color: ACCENT_COLORS[2], createdAt: '2026-08-28T12:00:00.000Z',
}
const panels = [
  { panelId: 'auth', type: 'browser', browserJar: 'authenticated' },
  { panelId: 'research', type: 'browser', browserJar: 'research' },
  { panelId: 'terminal', type: 'terminal' },
] as WindowPanelInfo[]

const visibility = createPanelVisibility({
  getActor: (actorId) => [human, agent, pi].find((candidate) => candidate.id === actorId),
  getPanels: () => panels,
})

test('finds retained worker names only inside the caller visible workspace and rejects duplicates', () => {
  const workerIdentity = { actorId: 'ended', displayName: 'fact-finder-4' }
  const rows = [
    { panelId: 'hidden', workspaceId: 'ws', type: 'browser', browserJar: 'authenticated', name: 'fact-finder-4' },
    { panelId: 'other', workspaceId: 'other', type: 'cateAgent', workerIdentity },
    { panelId: 'worker', workspaceId: 'ws', type: 'cateAgent', workerIdentity },
  ] as WindowPanelInfo[]
  const service = createPanelVisibility({ getActor: () => agent, getPanels: () => rows })
  expect(service.findVisibleByName(agent.id, 'ws', 'FACT-FINDER-4')?.panelId).toBe('worker')
  rows.push({ ...rows[2], panelId: 'duplicate' })
  expect(service.findVisibleByName(agent.id, 'ws', 'fact-finder-4')).toBeUndefined()
  rows.splice(2)
  expect(service.findVisibleByName(agent.id, 'ws', 'fact-finder-4')).toBeUndefined()
})

describe('Phase 2.3 panel visibility seam', () => {
  it('AUX-2.3.06 centralizes authenticated-panel visibility for known actors', () => {
    expect(visibility.wouldSee(human.id, 'auth')).toBe(true)
    expect(visibility.wouldSee(agent.id, 'auth')).toBe(false)
    expect(visibility.wouldSee(agent.id, 'research')).toBe(true)
    expect(visibility.wouldSee(agent.id, 'terminal')).toBe(true)
  })

  it('AUX-2.3.07 hides authenticated panels from an unbound caller', () => {
    expect(visibility.wouldSee(undefined, 'auth')).toBe(false)
  })

  it('AUX-2.3.08 returns false for a panel that does not exist', () => {
    expect(visibility.wouldSee(agent.id, 'missing')).toBe(false)
  })

  it('T-U-2.4.01 visibility runs before claim and emits no claim rejection', () => {
    const checkClaim = vi.fn(() => ({ code: 'claim-held-by-other' }))
    expect(runPanelGates(agent, panels[0], 'write', checkClaim)).toStrictEqual({
      visible: false,
      claimRejection: null,
    })
  })

  it('T-U-2.4.02 a visibility rejection does not run the claim check', () => {
    const checkClaim = vi.fn(() => ({ code: 'no-claim' }))
    runPanelGates(agent, panels[0], 'write', checkClaim)
    expect(checkClaim).not.toHaveBeenCalled()
  })

  it('T-U-2.4.03 agents cannot see authenticated panels but humans can', () => {
    expect(visibility.wouldSee(agent.id, 'auth')).toBe(false)
    expect(visibility.wouldSee(human.id, 'auth')).toBe(true)
  })

  it('T-U-2.4.04 agents and humans can both see research panels', () => {
    expect(visibility.wouldSee(agent.id, 'research')).toBe(true)
    expect(visibility.wouldSee(human.id, 'research')).toBe(true)
  })

  it("T-U-2.4.07 pi's cate-agent identity remains subject to agent visibility", () => {
    expect(visibility.wouldSee(pi.id, 'auth')).toBe(false)
  })
})
