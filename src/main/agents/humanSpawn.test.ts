// Test Plan: phase-5-multi-agent-research §4.2
import fs from 'node:fs'
import { expect, vi, test } from 'vitest'
import { messageText } from '../../shared/i18n'
import { refOf } from '../../shared/i18n/messageError'
import { spawnForHuman } from './humanSpawn'
import { createActorStore } from '../actorStore'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import type { HumanSpawnOptions, HumanSpawnRequest, SpawnCaller, WorkerSpec } from '../../shared/teams'
import { makeTestTemp } from '../../test/testTempFolder'

const caller: SpawnCaller = { actor: { id: 'human:test', kind: 'human', displayName: 'Matt', createdAt: 'now', color: '#fff' }, workspaceId: 'ws', sessionKey: 'human' }
const request: HumanSpawnRequest = { workspaceId: 'ws', count: 2, spec: { goal: 'Research the assigned sources', role: 'researcher', persona: 'Be skeptical', task: 'Read sources', model: 'faux/faux-1' } }
function deps(options: Partial<HumanSpawnOptions> = {}) {
  return { options: vi.fn(async () => ({ roles: [{ name: 'researcher', description: 'Research' }], models: [{ provider: 'faux', id: 'faux-1', name: 'Faux' }], ...options } as HumanSpawnOptions)), saveModel: vi.fn(), spawnBatch: vi.fn(async (_caller: SpawnCaller, _specs: WorkerSpec[]) => ({ workers: [] })) }
}
test('T-U-5.2.31 human bootstrap grants spawn on a fresh registry', () => {
  const dir = makeTestTemp('human-spawn-')
  try {
    const capabilityStore = createActorCapabilityStore({ dir })
    const actors = createActorStore({ dir, capabilityStore })
    const human = actors.initializeProcess('Matt')
    expect(capabilityStore.hasCapability(human.id, 'spawn')).toBe(true)
    actors.flushSync()
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
// Covers: T-U-5.2.32
test('routes composed workers through the same service as the human, preserving persona', async () => {
  const d = deps()
  await spawnForHuman(caller, request, d)
  expect(d.spawnBatch).toHaveBeenCalledWith(caller, [request.spec, request.spec])
  expect(d.saveModel).toHaveBeenCalledWith({ provider: 'faux', model: 'faux-1' })
})
test('REQ-054 only persists a validated model when role/default resolution was absent', async () => {
  const d = deps({ defaultModel: 'faux/faux-1' })
  await spawnForHuman(caller, request, d)
  expect(d.saveModel).not.toHaveBeenCalled()
  await expect(spawnForHuman(caller, { ...request, spec: { ...request.spec, model: 'unknown/model' } }, d)).rejects.toThrow('Choose an available model')
  expect(d.spawnBatch).toHaveBeenCalledTimes(1)
})
// Covers: T-U-5.2.32
test('rejects missing role/count errors and partitions cards without duplicate assignments', async () => {
  const d = deps()
  await expect(spawnForHuman(caller, { ...request, spec: { ...request.spec, role: '' } }, d)).rejects.toThrow('role')
  await expect(spawnForHuman(caller, { ...request, count: 9 }, d)).rejects.toThrow('1 and 8')
  await spawnForHuman(caller, { ...request, spec: { goal: 'Research the assigned sources', role: 'researcher', model: 'faux/faux-1', cardIds: ['a', 'b', 'c'] } }, d)
  expect(d.spawnBatch.mock.calls[0][1].map(spec => spec.cardIds)).toStrictEqual([['a', 'c'], ['b']])
})
test('a refusal the dialog shows carries its code, the English message and a message ref', async () => {
  const error = await spawnForHuman(caller, { ...request, spec: { ...request.spec, role: 'missing' } }, deps()).catch(reason => reason)
  expect(error).toMatchObject({ code: 'no-such-role', message: 'Role not found' })
  expect(messageText(refOf(error)!)).toBe('Role not found')
  const count = await spawnForHuman(caller, { ...request, count: 9 }, deps()).catch(reason => reason)
  expect(count).toMatchObject({ code: 'bad-args', message: 'Choose between 1 and 8 workers' })
  expect(messageText(refOf(count)!)).toBe('Choose between 1 and 8 workers')
})
