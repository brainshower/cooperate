// @vitest-environment jsdom
// Test Plan: phase-5-multi-agent-research §4.2
import { afterAll, expect, vi, test } from 'vitest'
import type { ActorStore } from '../../main/actorStore'
import type { ActorCapabilityStore } from '../../main/actorCapabilityStore'
import type { CodingManager } from './codingManager'
import type { createTeamHarness } from './teamHarness.test-support'

const state = vi.hoisted(() => ({
  models: [] as Array<{ provider: string; id: string; label: string }>,
  h: undefined as Awaited<ReturnType<typeof createTeamHarness>> | undefined,
  actors: undefined as ActorStore | undefined,
  caps: undefined as ActorCapabilityStore | undefined,
  manager: undefined as CodingManager | undefined,
  ipc: new Map<string, (...args: any[]) => any>(),
  unnamedPanels: [] as string[],
  panels: [] as Array<Record<string, unknown>>,
  forwarded: [] as Array<Record<string, unknown>>,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => state.ipc.set(channel, handler) }, app: { getPath: () => state.h?.userData ?? '/tmp/cate-team-uninitialized', getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./authManager', () => ({ authManager: { setOnChange: vi.fn(), listAvailableModels: async () => state.models } }))
vi.mock('../../main/actorActivity', () => ({ actorActivity: { arm: vi.fn(), clear: vi.fn() } }))
vi.mock('../../main/actorStore', async original => ({ ...await original<typeof import('../../main/actorStore')>(),
  actorStore: new Proxy({}, { get: (_, key) => {
    const value = state.actors?.[key as keyof ActorStore]
    return typeof value === 'function' ? value.bind(state.actors) : value
  } }),
}))
vi.mock('../../main/actorCapabilityStore', async original => ({ ...await original<typeof import('../../main/actorCapabilityStore')>(),
  actorCapabilityStore: new Proxy({}, { get: (_, key) => {
    const value = state.caps?.[key as keyof ActorCapabilityStore]
    return typeof value === 'function' ? value.bind(state.caps) : value
  } }),
}))
vi.mock('../../main/actorOperations', () => ({ actorOperations: {
  requireSpawn: (actor: { id: string }) => state.caps!.requireCapability(actor as never, 'spawn'),
  requireTerminate: (actor: { id: string }, target: { id: string }) => state.caps!.requireCapability(actor as never, 'terminate', target as never),
} }))
vi.mock('./codingManager', async original => ({ ...await original<typeof import('./codingManager')>(),
  codingManager: new Proxy({}, { get: (_, key) => {
    const value = state.manager?.[key as keyof CodingManager]
    return typeof value === 'function' ? value.bind(state.manager) : value
  } }),
}))
vi.mock('../../main/workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.h!.workspacePath }) }))
vi.mock('../../main/workspaceStateStore', () => ({ isProjectTrusted: () => false }))
vi.mock('../../main/worktreeContext', () => ({ resolveWorktreeContext: () => null }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: () => state.h!.runtime } }))
vi.mock('../../main/boards/boardService', () => ({ getWorkspaceBoards: async () => state.h!.boards }))
vi.mock('../../main/interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.h!.interrupts, humanWindowSessionKey: (event: { sender: unknown }) => { if (event.sender !== sender) throw new Error('Only a Cate window'); return 'human:window:4' }, resolveInterruptPanel: () => undefined }))
vi.mock('../../main/ipc/terminal', () => ({ prepareTerminalWorker: vi.fn(), waitForTerminalWorker: vi.fn(), writeTerminal: vi.fn(), terminateTerminalActorProcess: vi.fn() }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn(), getWindow: () => ({ webContents: sender }), getActiveMainWindow: () => ({ id: 4, isDestroyed: () => false, webContents: sender }) }))
vi.mock('../../main/windowPanels', () => ({ getWindowPanels: () => state.panels, closeWindowPanel: vi.fn(), upsertWindowPanel: (windowId: number, panel: Record<string, unknown>) => state.panels.push({ ...panel, ownerWindowId: windowId }) }))
vi.mock('../../main/extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(), forwardToOwner: (_sender: unknown, payload: unknown) => forward(payload), dispatchCateInvoke: (_scope: unknown, method: string, args: unknown) => dispatch('human', method, args) }))
vi.mock('../../main/extensions/extensionHostReverse', () => ({ actorPanelTarget: () => undefined, claimWorkerHost: async () => ({ ok: true }) }))
vi.mock('../../main/extensions/workspaceHostApi', () => ({ workspaceCateApi: {
  ensureCateAgentEndpoint: (workspaceId: string, panelId: string) => state.h!.endpoint(workspaceId, panelId),
  claimCateAgentPanel: async () => ({ ok: true }), disposeCateAgentEndpoint: (workspaceId: string, panelId: string) => releaseSessionLocks(`cate-agent:${workspaceId}:${panelId}`),
} }))
vi.mock('./installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('./installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('./installMap', () => ({ installMapExtension: vi.fn() }))
vi.mock('./installArtifact', () => ({ installArtifactExtension: vi.fn() }))
vi.mock('./installData', () => ({ installDataExtension: vi.fn() }))
vi.mock('./installExtensions', () => ({ installExtensionsExtension: vi.fn() }))
vi.mock('./installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('./installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('./installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('./installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('./installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
vi.mock('./installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('./installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('./installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('./installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('./installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('./customModels', () => ({ mirrorModelsToWorkspace: vi.fn() }))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('./codingDir', () => ({ hostCodingDir: (_runtime: string, cwd: string) => `${cwd}/.cooperate/agent`, prepareCodingDir: vi.fn(), watchWorkspaceAuth: () => () => {}, pushSharedToWorkspace: vi.fn(), CODING_AGENT_DIR: 'cate-agent', hostJoin: (_runtime: string, ...segments: string[]) => segments.join('/') }))

import fs from 'node:fs/promises'
import path from 'node:path'
import { createActorStore } from '../../main/actorStore'
import { createActorCapabilityStore } from '../../main/actorCapabilityStore'
import { CodingManager as RealCodingManager } from './codingManager'
import { createTeamHarness as harness } from './teamHarness.test-support'
import { executeBoardOperation } from '../../main/boards/boardOps'
import { dispatchLockMethod } from '../../main/locks/lockHost'
import { releaseSessionLocks } from '../../main/locks/lockStore'
import { dispatchTeamMethod } from '../../main/agents/teamApi'
import { profileFolder } from './profileSeed'
import { pauseStore, pauseBlocksMethod } from '../../main/agents/pauseStore'
import { getSetting, setSetting, flushPendingWritesSync } from '../../main/settingsFile'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import type { BoardOperation, BoardOperationMap } from '../../shared/boards'
import type { InvokeScope } from '../../main/extensions/extensionHostHandlers'

const sender = { id: 4, isDestroyed: () => false, send: (_channel: string, envelope: Record<string, unknown>) => state.forwarded.push(envelope) }
const scriptsForNoBoard: Record<string, FauxStep[]> = {}
async function forward(raw: unknown) {
  const payload = raw as { method: string; args: { name?: string } }
  if (payload.method === 'cate.team.updateWorkerIdentity') return { ok: true }
  if (payload.method !== 'cate.team.createWorkerPanel') throw new Error(`Unexpected renderer action ${payload.method}`)
  const name = payload.args.name ?? state.unnamedPanels.shift()
  const panelId = `${name}-panel`
  state.panels.push({ panelId, type: 'cateAgent', ownerWindowId: 4, workspaceId: state.h!.workspaceId })
  return { panelId, sessionId: `${name}-session` }
}
function scope(panelId: string): InvokeScope {
  const h = state.h!
  const sessionKey = panelId === 'human' ? h.human.sessionKey : `cate-agent:${h.workspaceId}:${panelId}`
  return { extensionId: 'cate-agent', workspaceId: h.workspaceId, panelId, actorSessionKey: sessionKey,
    caller: 'cate-agent', ownerWebContents: sender as never, forward }
}
async function dispatch(panelId: string, method: string, args: unknown): Promise<unknown> {
  const h = state.h!
  const current = scope(panelId)
  const actor = h.actors.actorForSession(current.actorSessionKey!)!
  if (pauseStore.isPaused(actor.id, h.workspaceId) && pauseBlocksMethod(method, args)) return { ok: false, code: 'paused', message: 'This team is paused. Wait for resume and retry.' }
  if (method.startsWith('cate.board.')) return executeBoardOperation({ actor, sessionKey: current.actorSessionKey! }, h.boards,
    method.slice('cate.board.'.length) as BoardOperation, args as BoardOperationMap[BoardOperation])
  if (method.startsWith('cate.lock.')) return dispatchLockMethod(h.workspaceId, { actorId: actor.id, sessionKey: current.actorSessionKey! }, method, args)
  return dispatchTeamMethod(current, method, args)
}


import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SingleGroupSlideout as AnswerForm } from '../../renderer/questionSlideout/singleGroupTestHarness'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
afterAll(async () => { await state.h?.cleanup() })

test('T-I-5.2.20 T-U-5.2.47 T-U-5.2.54 T-U-5.2.56: real first-fan-out model asks use the picker for six choices and radios for three', async () => {
  state.h = await harness({ preserveFauxModel: true, scripts: scriptsForNoBoard,
    extensions: ['src/agent/extensions/cooperate-team/index.ts'],
    createActors(userData) {
      state.caps = createActorCapabilityStore({ dir: userData })
      state.actors = createActorStore({ dir: userData, capabilityStore: state.caps })
      state.actors.initializeProcess('Human')
      return state.actors
    },
    createManager(interrupts) { state.manager = new RealCodingManager({ setOnChange() {} } as never, interrupts); return state.manager },
    human: actors => ({ actor: actors.actorForSession('human:process')!, sessionKey: 'human:process' }), dispatch,
  })
  const h = state.h
  Object.assign(h.runtime, { file: {
    readFile: (file: string) => fs.readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await fs.writeFile(file, text); return file },
    mkdir: async (dir: string) => { await fs.mkdir(dir, { recursive: true }) },
    remove: (file: string) => fs.rm(file),
  } })
  await fs.cp(path.resolve('src/agent/profile'), profileFolder(h.userData), { recursive: true })
  // Spawners whose own model isn't known: their workers can't inherit it, so the approval asks for one.
  const ownModel = vi.spyOn(h.manager, 'actorModel').mockReturnValue(null)
  for (const count of [6, 3]) {
    state.models = Array.from({ length: count }, (_, index) => ({ provider: index > 1 ? 'second-provider' : 'faux', id: index === 1 ? 'faux-basic' : `faux-${index + 1}`, label: `Choice ${index + 1}` }))
    setSetting('agentDefaultModel', null)
    const lead = `PickerLead${count}-session`
    const workerName = `PickerWorker${count}`
    scriptsForNoBoard[lead] = [{ type: 'tool', name: 'spawn_agent', args: { narrative: 'Compare evidence with a researcher.', workers: [{ goal: 'Complete the assigned research', name: workerName, role: 'researcher', task: 'Research the evidence' }] }, resultIncludes: 'done', then: 'Research returned.' }]
    scriptsForNoBoard[`${workerName}-session`] = [{ type: 'tool', name: 'report_outcome', args: { outcome: 'done', summary: 'Evidence checked' }, resultIncludes: '', then: 'Done' }]
    await h.manager.create({ panelId: lead, actorDisplayName: `PickerLead${count}`, workspaceId: h.workspaceId, cwd: h.workspacePath, model: { provider: 'faux', model: 'faux-1' } }, sender as never)
    await h.manager.prompt(lead, 'Research')
    await vi.waitFor(() => expect(h.interrupts.listPending().some(record => record.reason === 'authorize')).toBe(true), { timeout: 10000 })
    const approval = h.interrupts.listPending().find(record => record.reason === 'authorize')!
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent === label || node.textContent === `${label} · API key` || (node.hasAttribute('data-worker-model-picker') && node.textContent?.startsWith(label)))!
    const click = (node: HTMLElement) => act(() => node.click())
    try {
      act(() => root.render(<AnswerForm interrupt={approval} onRespond={response => {
        h.interrupts.resolve(response.id, response.resolution, { answeredBy: h.human.actor.id, answer: response.answer })
      }} />))
      const grant = host.querySelector<HTMLInputElement>('[role=radio]')
      if ((approval.payload as { questions: unknown[] }).questions.length > 1 && grant) click(grant)
      if (count > 5) {
        expect(host.textContent).toContain('Choice 1')
        expect(host.textContent).toContain('API key')
        click(button('Choice 1'))
        expect(host.querySelector('input[placeholder="Search models"]')).not.toBeNull()
        click(button('First available'))
        click(button('Choice 1'))
        const search = host.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Choice 2')
          search.dispatchEvent(new Event('input', { bubbles: true }))
        })
        expect(host.textContent).toContain('Choice 2')
        expect(host.textContent).not.toContain('Choice 3')
        click(button('Choice 2'))
      } else {
        const fields = host.querySelectorAll('[data-question]')
        const radios = fields[fields.length - 1].querySelectorAll<HTMLInputElement>('[role=radio]')
        expect(radios).toHaveLength(3)
        expect(radios[0].getAttribute('aria-checked')).toBe('true')
        expect(host.textContent).not.toContain('Clear selection')
        click(radios[1])
      }
      click(button('Send'))
      await vi.waitFor(() => expect(h.wire.get(lead)?.some(event => event.type === 'message_end' && JSON.stringify(event).includes('Research returned')), JSON.stringify({ interrupt: h.interrupts.get(approval.id), events: h.wire.get(lead)?.filter(event => event.type === 'tool_execution_end') })).toBe(true), { timeout: 15000 })
      expect(h.startup.get(`${workerName}-session`)!.requested.model).toBe('faux-basic')
      expect(getSetting('agentDefaultModel')).toStrictEqual({ provider: 'faux', model: 'faux-basic' })
      flushPendingWritesSync()
      expect(JSON.parse(await fs.readFile(path.join(h.userData, 'settings.json'), 'utf8')).agentDefaultModel).toStrictEqual({ provider: 'faux', model: 'faux-basic' })
      expect(h.actors.getActor(`cate-agent:${h.workspaceId}:${workerName}-session`)).toMatchObject({ model: 'faux/faux-basic', outcome: 'done' })
    } finally { act(() => root.unmount()); host.remove() }
  }
  for (const route of ['decline', 'cancel', 'text', 'neither'] as const) {
    setSetting('agentDefaultModel', null)
    const before = h.startup.size
    const waiting = dispatch('PickerLead3-session', 'cate.agent.spawnMany', { workers: [{ goal: 'Complete the assigned research', name: `Refused-${route}`, role: 'researcher', task: 'Read' }] })
    await vi.waitFor(() => expect(h.interrupts.listPending().filter(record => record.reason === 'authorize')).toHaveLength(1))
    const record = h.interrupts.listPending().find(record => record.reason === 'authorize')!
    h.interrupts.resolve(record.id, route === 'decline' || route === 'cancel' ? route : 'accept', route === 'text' ? { answer: { text: 'Use a cheaper model' } } : {})
    await expect(waiting).resolves.toMatchObject({ ok: false, message: route === 'text' ? 'Use a cheaper model' : 'The human has not chosen a model for workers.' })
    expect(h.startup.size).toBe(before)
    expect(getSetting('agentDefaultModel')).toBeNull()
    flushPendingWritesSync()
    expect(JSON.parse(await fs.readFile(path.join(h.userData, 'settings.json'), 'utf8')).agentDefaultModel).toBeNull()
  }
  ownModel.mockRestore()
}, 40_000)
