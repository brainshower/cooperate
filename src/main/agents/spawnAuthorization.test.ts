import { BRAND } from '../../shared/brand'
import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { createInterruptStore } from '../interrupts/interruptStore'
import { createSpawnAuthorization, createTerminalSpawnAuthorization, DECLINED_SPAWN, NO_MODEL } from './spawnAuthorization'
import type { ResolvedWorker } from './spawn'
import type { SpawnCaller } from '../../shared/teams'
import { messageText } from '../../shared/i18n'

const cleanups: Array<() => void> = []
afterEach(() => cleanups.splice(0).forEach(cleanup => cleanup()))
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-approval-'))
  const capabilities = createActorCapabilityStore({ dir })
  const interrupts = createInterruptStore({ userData: dir })
  const saveModel = vi.fn()
  const models = vi.fn(async () => [{ provider: 'faux', id: 'one', label: 'One', contextWindow: 1000, reasoning: false }])
  const authorize = createSpawnAuthorization({ capabilities, interrupts, saveModel, models })
  const caller: SpawnCaller = { actor: { id: 'agent:claude-code:first', kind: 'agent', displayName: 'Lead', color: '#abc', createdAt: '' }, workspaceId: 'ws', sessionKey: 'first' }
  const workers = (): ResolvedWorker[] => ['Read A', 'Read B'].map(task => ({ goal: 'Research the assigned sources', role: 'researcher', task, taskText: task, narrative: 'Compare two sources', tools: ['read'], grants: [], model: 'faux/one', host: 'pi', lifetime: 'one-shot', systemPrompt: 'read only' }))
  cleanups.push(() => { capabilities.flushSync(); interrupts.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { dir, capabilities, interrupts, saveModel, models, authorize, caller, workers }
}
it('T-U-5.2.10/T-U-5.2.30 authorization choice persists per workspace/kind, not worker or session', async () => {
  const f = fixture(); const waiting = f.authorize(f.caller, f.workers())
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  const ask = f.interrupts.listPending()[0]
  expect(ask).toMatchObject({ reason: 'authorize', tier: 'active', reversibility: 'reversible' })
  expect('questions' in ask.payload && ask.payload.questions[0]).toStrictEqual({ text: 'Lead wants to spawn 2 worker(s) in this workspace.\n1. researcher · faux/one — Read A\n2. researcher · faux/one — Read B\nWhy: Compare two sources', choices: ['Allow claude-code to spawn in this workspace', 'Not now'], choiceLabels: [{ key: 'context:spawn.approval.allow', params: { kind: 'claude-code' } }, { key: 'context:spawn.approval.notNow' }] })
  expect('questions' in ask.payload && ask.payload.questions[0].choiceLabels!.map(messageText)).toStrictEqual(['Allow claude-code to spawn in this workspace', 'Not now'])
  f.interrupts.resolve(ask.id, 'accept', { answer: { choices: [['Allow claude-code to spawn in this workspace']], text: 'Only public sources' } })
  expect(await waiting).toStrictEqual({ commentary: 'Only public sources' })
  f.capabilities.flushSync()
  expect(createActorCapabilityStore({ dir: f.dir }).hasSpawnScope('ws', 'claude-code')).toBe(true)
  const second = { ...f.caller, actor: { ...f.caller.actor, id: 'agent:claude-code:second' } }
  await f.authorize(second, f.workers()); expect(f.interrupts.list()).toHaveLength(1)
  expect(f.capabilities.hasSpawnScope('elsewhere', 'claude-code')).toBe(false)
  expect(f.capabilities.hasSpawnScope('ws', 'codex')).toBe(false)
  await expect(f.authorize({ ...second, actor: { ...second.actor, id: 'agent:claude-code:worker', parentActorId: f.caller.actor.id } }, f.workers())).rejects.toMatchObject({ code: 'capability-missing' })
  expect(f.interrupts.list()).toHaveLength(1)
})
it.each(['choice', 'decline', 'cancel'])('T-U-5.2.53 refuses %s without a standing denial', async refusal => {
  const f = fixture(); const waiting = f.authorize(f.caller, f.workers()); const rejected = expect(waiting).rejects.toThrow(DECLINED_SPAWN)
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  f.interrupts.resolve(f.interrupts.listPending()[0].id, refusal === 'choice' ? 'accept' : refusal as 'decline' | 'cancel', refusal === 'choice' ? { answer: { choices: [['Not now']] } } : {})
  await rejected; expect(f.capabilities.hasSpawnScope('ws', 'claude-code')).toBe(false)
  const again = f.authorize(f.caller, f.workers()); const declined = expect(again).rejects.toThrow(DECLINED_SPAWN)
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1)); f.interrupts.clear(f.interrupts.listPending()[0].id); await declined
})
it('T-U-5.2.54/T-U-5.2.55 text alone is commentary, never permission or a model', async () => {
  const f = fixture(); const workers = f.workers(); workers[0].model = undefined
  const waiting = f.authorize(f.caller, workers); const rejected = expect(waiting).rejects.toThrow('The human did not authorise this fan-out and said: one writer instead')
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  f.interrupts.resolve(f.interrupts.listPending()[0].id, 'accept', { answer: { choices: [[], []], text: 'one writer instead' } })
  await rejected; expect(f.saveModel).not.toHaveBeenCalled(); expect(f.capabilities.hasCapability(f.caller.actor.id, 'spawn')).toBe(false)
})
it('T-U-5.2.47/T-U-5.2.54 combines authorization and model, validating selection independently of text', async () => {
  const f = fixture(); const workers = f.workers(); workers.forEach(worker => { worker.model = undefined })
  const waiting = f.authorize(f.caller, workers)
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  const record = f.interrupts.listPending()[0]
  expect('questions' in record.payload && record.payload.questions[1]).toMatchObject({ suggestedModel: 'faux/one', modelPicker: [{ id: 'one' }] })
  f.interrupts.resolve(record.id, 'accept', { answer: { choices: [['Allow claude-code to spawn in this workspace'], ['faux/one']], text: 'keep it brief' } })
  expect(await waiting).toStrictEqual({ commentary: 'keep it brief' }); expect(workers.map(worker => worker.model)).toStrictEqual(['faux/one', 'faux/one'])
  expect(f.saveModel).toHaveBeenCalledWith({ provider: 'faux', model: 'one' })
})
it.each([undefined, 'unknown/model'])('T-U-5.2.55/T-U-5.2.56 refuses missing or unlisted model %s', async selected => {
  const f = fixture(); f.capabilities.grantCapability(f.caller.actor.id, 'spawn'); const workers = f.workers(); workers[0].model = undefined
  const waiting = f.authorize(f.caller, workers); const rejected = expect(waiting).rejects.toThrow(NO_MODEL)
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  f.interrupts.resolve(f.interrupts.listPending()[0].id, 'accept', { answer: { choices: [selected ? [selected] : []] } })
  await rejected; expect(f.saveModel).not.toHaveBeenCalled()
})
it('T-U-5.2.47 no provider is a connection failure, not an ask', async () => {
  const f = fixture(); f.models.mockResolvedValue([]); const workers = f.workers(); workers[0].model = undefined
  await expect(f.authorize(f.caller, workers)).rejects.toMatchObject({ code: 'provider-unavailable' }); expect(f.interrupts.list()).toStrictEqual([])
})

it.each(['decline', 'cancel', 'text', 'neither'] as const)('T-U-5.2.47 T-U-5.2.54 T-U-5.2.56 model-only %s preserves settings and never chooses a worker model', async route => {
  const f = fixture(); f.capabilities.grantCapability(f.caller.actor.id, 'spawn')
  const workers = f.workers(); workers.forEach(worker => { worker.model = undefined })
  const waiting = f.authorize(f.caller, workers)
  const rejected = expect(waiting).rejects.toThrow(route === 'text' ? 'Use a cheaper model' : NO_MODEL)
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  f.interrupts.resolve(f.interrupts.listPending()[0].id, route === 'decline' || route === 'cancel' ? route : 'accept', route === 'text' ? { answer: { text: 'Use a cheaper model' } } : {})
  await rejected
  expect(f.saveModel).not.toHaveBeenCalled()
  expect(workers.every(worker => worker.model === undefined)).toBe(true)
})
it('T-U-5.2.30 standing authorization still asks in another workspace or for another agent kind', async () => {
  const f = fixture(); f.capabilities.grantSpawnScope('ws', 'claude-code')
  for (const caller of [{ ...f.caller, workspaceId: 'elsewhere' }, { ...f.caller, actor: { ...f.caller.actor, id: 'agent:codex:another' } }]) {
    const waiting = f.authorize(caller, f.workers()); const rejected = expect(waiting).rejects.toThrow(DECLINED_SPAWN)
    await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
    expect(f.interrupts.listPending()[0].workspaceId).toBe(caller.workspaceId)
    f.interrupts.clear(f.interrupts.listPending()[0].id); await rejected
  }
})

it('T-U-5.2.53 the grant guard reads structured answer choices', () => {
  const source = fs.readFileSync(new URL('./spawnAuthorization.ts', import.meta.url), 'utf8').split('export function createSpawnAuthorization')[1]
  expect(source).toMatch(/const grantChoice = needGrant \? answered\.answer\?\.choices\?\.\[0\]\?\.\[0\]/)
  expect(source.indexOf('if (needGrant && grantChoice !== allow)')).toBeLessThan(source.indexOf('caps.grantSpawnScope('))
})

it('asks before terminal creation, persists the workspace grant, and reuses it for another external actor', async () => {
  const f = fixture()
  const authorize = createTerminalSpawnAuthorization(f)
  const actor = { ...f.caller.actor, id: 'agent:cli:one', displayName: 'Cate Agent 1' }
  const pending = authorize(actor, 'ws', 'pi-panel')
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  const ask = f.interrupts.listPending()[0]
  expect(ask).toMatchObject({ askerPanelId: 'pi-panel', workspaceId: 'ws', reason: 'authorize' })
  expect('questions' in ask.payload && ask.payload.questions[0].text).toContain(`also lets cli create ${BRAND.name} workers`)
  expect(f.capabilities.hasCapability(actor.id, 'spawn')).toBe(false)
  f.interrupts.resolve(ask.id, 'accept', { answer: { choices: [['Allow cli to spawn in this workspace']] } })
  await pending
  expect(f.capabilities.hasSpawnScope('ws', 'cli')).toBe(true)
  expect(f.capabilities.hasCapability(actor.id, 'spawn')).toBe(true)
  const second = { ...actor, id: 'agent:cli:two' }
  await authorize(second, 'ws')
  expect(f.capabilities.hasCapability(second.id, 'spawn')).toBe(true)
  expect(f.interrupts.list()).toHaveLength(1)
})

it.each(['decline', 'cancel', 'wrong-choice'] as const)('terminal spawn %s leaves no grant', async route => {
  const f = fixture()
  const authorize = createTerminalSpawnAuthorization(f)
  const pending = authorize({ ...f.caller.actor, id: 'agent:cli:pi' }, 'ws')
  const denied = expect(pending).rejects.toMatchObject({ code: 'spawn-declined' })
  await vi.waitFor(() => expect(f.interrupts.listPending()).toHaveLength(1))
  f.interrupts.resolve(f.interrupts.listPending()[0].id,
    route === 'wrong-choice' ? 'accept' : route,
    route === 'wrong-choice' ? { answer: { choices: [['Not now']] } } : {})
  await denied
  expect(f.capabilities.hasSpawnScope('ws', 'cate-agent')).toBe(false)
  expect(f.capabilities.hasCapability('cate-agent:ws:pi', 'spawn')).toBe(false)
})

it('native workers open ordinary terminals without gaining delegation permission', async () => {
  const f = fixture()
  const actor = { ...f.caller.actor, id: 'cate-agent:ws:child', parentActorId: 'parent' }
  await createTerminalSpawnAuthorization(f)(actor, 'ws')
  expect(f.interrupts.list()).toStrictEqual([])
  expect(f.capabilities.hasCapability(actor.id, 'spawn')).toBe(false)
  expect(f.capabilities.hasSpawnScope('ws', 'cate-agent')).toBe(false)
})
