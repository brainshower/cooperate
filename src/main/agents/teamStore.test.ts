// Test Plan: phase-5-multi-agent-research §4.2
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import { createActorStore } from '../actorStore'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { createTeamStore } from './teamStore'
import { toActorTriple } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'

const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn() })
function fixture() {
  const dir = makeTestTemp('team-')
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const actors = createActorStore({ dir, capabilityStore: createActorCapabilityStore({ dir }) })
  const team = createTeamStore({ actors })
  cleanup.push(() => { team.dispose(); actors.flushSync() })
  const parent = actors.registerTerminalAgent('codex', 'parent', 'Lead', { workspaceId: 'ws' })
  const worker = actors.registerPi('ws', 'worker', 'Worker', { parentActorId: parent.id, role: 'researcher', lifetime: 'one-shot', host: 'pi', model: 'faux/faux-1' })
  const child = actors.registerTerminalAgent('pi', 'child', 'Child', { parentActorId: worker.id, workspaceId: 'ws', role: 'writer', lifetime: 'persistent', host: 'terminal', model: 'faux/faux-1' })
  return { dir, actors, team, parent, worker, child }
}
test('T-U-5.2.02 registration persists metadata and attribution remains exactly four keys', () => {
  const { dir, actors, worker, child } = fixture()
  actors.flushSync()
  const reloaded = createActorStore({ dir })
  for (const actor of [worker, child]) {
    expect(reloaded.getActor(actor.id)).toStrictEqual(actor)
    expect(Object.keys(toActorTriple(actor))).toStrictEqual(['id', 'displayName', 'kind', 'color'])
  }
})
test('T-U-5.2.03 caches a three-level tree and invalidates on actor changes', () => {
  const { actors, team, parent, worker, child } = fixture()
  expect(team.teamOf(parent.id).map(actor => actor.id)).toStrictEqual([parent.id, worker.id, child.id])
  expect(team.parentOf(child.id)).toStrictEqual(worker)
  expect(team.rootOf(child.id)).toStrictEqual(parent)
  expect(team.childrenOf(parent.id)).toStrictEqual([worker])
  expect(team.state('ws').roots[0]).toMatchObject({ actor: parent, children: [{ actor: worker, children: [{ actor: child, children: [] }] }], usage: { input: 0, output: 0, total: 0 } })
  const changed = vi.fn()
  const off = team.subscribe(changed)
  actors.updateMetadata(child.id, { outcome: 'incomplete', outcomeSummary: 'Needs more evidence' })
  expect(changed).toHaveBeenCalledExactlyOnceWith()
  expect(team.childrenOf(worker.id)[0].outcome).toBe('incomplete')
  off()
})
test('T-U-5.2.48/T-U-5.2.49/T-U-5.2.52 retains ended ancestry, outcome and final usage across restart', () => {
  const { dir, actors, team, parent, worker } = fixture()
  actors.updateMetadata(worker.id, { outcome: 'done', outcomeSummary: 'x'.repeat(5000) + '\nsecond', usage: { input: 4, output: 2, total: 6, cost: 0.01 } })
  actors.endActor(parent.id)
  actors.endActor(worker.id)
  actors.flushSync()
  const restarted = createTeamStore({ actors: createActorStore({ dir }) })
  cleanup.push(() => restarted.dispose())
  expect(restarted.state('ws')).toStrictEqual(team.state('ws'))
  const root = restarted.state('ws').roots[0]
  expect(root.actor.endedAt).toBeDefined()
  expect(root.children[0].actor.outcomeSummary).toHaveLength(200)
  expect(root.children[0].actor.usage?.total).toBe(6)
  expect(restarted.state('ws').usage?.total).toBe(0)
  expect(root.children[0].children).toHaveLength(1)
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'actors.json'), 'utf8')).actors.find((actor: { id: string }) => actor.id === worker.id)
  expect(persisted).not.toHaveProperty('cards')
  expect(persisted).not.toHaveProperty('panelsKept')
})
test('does not leak another workspace under a shared human parent', () => {
  const { actors, team } = fixture()
  const human = actors.bootstrapHuman()
  actors.registerPi('other', 'other', 'Other', { parentActorId: human.id })
  actors.registerPi('ws', 'ours', 'Ours', { parentActorId: human.id })
  const root = team.state('ws').roots.find(node => node.actor.id === human.id)!
  expect(root.children.map(node => node.actor.displayName)).toStrictEqual(['Ours'])
})

test('registration attaches worker metadata to an already bound actor without changing identity', () => {
  const { actors } = fixture()
  const initial = actors.registerTerminalAgent('pi', 'prebound')
  const adopted = actors.registerTerminalAgent('pi', 'prebound', undefined, { parentActorId: 'parent', workspaceId: 'ws', role: 'researcher' })
  expect(adopted.id).toBe(initial.id)
  expect(adopted.role).toBe('researcher')
  expect(adopted.parentActorId).toBe('parent')
})

test('T-U-5.2.50 team nodes omit cost when Pi has not reported one', () => {
  const { team } = fixture()
  expect(team.state('ws').roots[0]).not.toHaveProperty('cost')
})
test('T-U-010 valid human color change pushes owner directory; invalid color emits nothing', () => {
  const { actors, team, worker } = fixture()
  actors.initializeProcess('Matt')
  const changed = vi.fn(() => team.state('ws'))
  const off = team.subscribe(changed)
  actors.setColorAsHuman('human:process', worker.id, '#d05c5c')
  expect(changed).toHaveBeenCalledExactlyOnceWith()
  expect(team.state('ws').ownerActors?.find(actor => actor.id === worker.id)?.color).toBe('#d05c5c')
  changed.mockClear()
  expect(() => actors.setColorAsHuman('human:process', worker.id, 'invalid')).toThrow()
  expect(changed).not.toHaveBeenCalled(); off()
})
