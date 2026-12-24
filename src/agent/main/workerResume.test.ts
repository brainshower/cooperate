import { expect, it, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { SpawnRole } from './profileMirror'
import { humanWorkerResumeOptions } from './workerResume'

const human = { id: 'human:owner', kind: 'human' } as Actor
const worker = {
  id: 'worker', kind: 'agent', parentActorId: 'parent', displayName: 'Fact finder',
  workspaceId: 'ws', role: 'researcher', host: 'pi', lifetime: 'one-shot',
  workerLaunch: { systemPrompt: 'Read sources carefully', allowedTools: ['read'] },
} as Actor
const options = { panelId: 'session', askerPanelId: 'physical', workspaceId: 'ws', cwd: '/repo', sessionFile: '/repo/session.jsonl' }

test('continues the same worker under human ownership without widening its tools or replacing its name', async () => {
  const readRole = vi.fn()
  const result = await humanWorkerResumeOptions({ ...options, actorDisplayName: 'Different' }, worker, human, () => true, readRole)
  expect(result).toMatchObject({
    ...options, actorDisplayName: 'Fact finder', systemPrompt: 'Read sources carefully', allowedTools: ['read'],
    actorMetadata: { parentActorId: 'parent', role: 'researcher', workerLaunch: worker.workerLaunch },
  })
  expect(readRole).not.toHaveBeenCalled()
})

test('refuses a continuation without a human-held physical panel', async () => {
  const readRole = vi.fn()
  await expect(humanWorkerResumeOptions(options, worker, human, () => false, readRole)).rejects.toThrow('Take ownership')
  await expect(humanWorkerResumeOptions(options, worker, worker, () => true, readRole)).rejects.toThrow('Take ownership')
  await expect(humanWorkerResumeOptions({ ...options, askerPanelId: undefined }, worker, human, () => true, readRole)).rejects.toThrow('Take ownership')
  expect(readRole).not.toHaveBeenCalled()
})

test('uses the role allowlist for legacy workers without a saved launch configuration', async () => {
  const readRole = vi.fn(async () => ({ operationalRules: 'Rules', defaultPersona: 'Researcher', spawnTools: ['read', 'web_search'] } as SpawnRole))
  const result = await humanWorkerResumeOptions(options, { ...worker, workerLaunch: undefined }, human, () => true, readRole)
  expect(readRole).toHaveBeenCalledWith('researcher')
  expect(result.allowedTools).toStrictEqual(['read', 'web_search'])
  expect(result.systemPrompt).toBe('Your goal is set by the agent that spawned you; you must not try to change it. Ask the user only through ask_user.\n\nRules\n\nResearcher\n\nRules')
})

test('does not alter ordinary chats or trusted initial worker creation', async () => {
  await expect(humanWorkerResumeOptions(options, undefined, human, () => false, vi.fn())).resolves.toBe(options)
  const initial = { ...options, actorMetadata: { parentActorId: 'parent' } }
  await expect(humanWorkerResumeOptions(initial, worker, worker, () => false, vi.fn())).resolves.toBe(initial)
})
test('preserves goal and its timestamp on human continuation', async () => {
  const result = await humanWorkerResumeOptions(options, { ...worker, goal: 'Find evidence', goalSetAt: '2026-09-25' }, human, () => true, vi.fn())
  expect(result.actorMetadata).toMatchObject({ goal: 'Find evidence', goalSetAt: '2026-09-25' })
})

test('does not widen a legacy worker when its original restricted role is replaced by inheritance', async () => {
  const readRole = async () => ({ operationalRules: 'Rules', defaultPersona: '', spawnTools: undefined } as SpawnRole)
  await expect(humanWorkerResumeOptions(options, { ...worker, workerLaunch: undefined }, human, () => true, readRole)).rejects.toThrow('original worker tool snapshot is unavailable')
})
