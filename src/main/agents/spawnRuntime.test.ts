import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { ActorStore } from '../actorStore'
import type { ActorCapabilityStore } from '../actorCapabilityStore'
import type { WorkspaceBoardStore } from '../boards/boardRegistry'
import type { WorkerCodingCreateOptions } from '../../agent/main/codingManager'
const h = vi.hoisted(() => ({ actors: undefined as ActorStore | undefined, caps: undefined as ActorCapabilityStore | undefined, boards: undefined as WorkspaceBoardStore | undefined, root: '', sequence: 0, race: false, terminalInput: true, connection: undefined as unknown,
  forwarded: [] as Array<{ method: string; args?: unknown }>, noWindow: false, scopes: [] as any[], activeForwarded: [] as Array<{ method: string; args?: unknown }>, workerEvent: vi.fn(async () => {}), create: vi.fn(), prompt: vi.fn(async () => {}), write: vi.fn(), events: [] as string[], panels: [] as any[],
}))
vi.mock('electron', () => ({ app: { getPath: () => h.root, getAppPath: () => process.cwd() } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('../actorStore', async original => ({ ...await original<typeof import('../actorStore')>(), actorStore: new Proxy({}, { get: (_, key) => { const value = h.actors?.[key as keyof ActorStore]; return typeof value === 'function' ? value.bind(h.actors) : value } }) }))
vi.mock('../actorCapabilityStore', async original => ({ ...await original<typeof import('../actorCapabilityStore')>(), actorCapabilityStore: new Proxy({}, { get: (_, key) => { const value = h.caps?.[key as keyof ActorCapabilityStore]; return typeof value === 'function' ? value.bind(h.caps) : value } }) }))
vi.mock('../actorOperations', () => ({ actorOperations: { requireSpawn: (actor: any) => h.caps!.requireCapability(actor, 'spawn') } }))
vi.mock('../settingsFile', () => ({ getSetting: (key: string) => key === 'cliTerminalInputEnabled' ? h.terminalInput : { provider: 'faux', model: 'faux-1' } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: h.root, ...(h.connection ? { connection: h.connection } : {}) }) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ file: {} }) } }))
vi.mock('../boards/boardService', () => ({ getWorkspaceBoards: async () => h.boards }))
vi.mock('../../agent/main/profileMirror', async original => ({ ...await original<typeof import('../../agent/main/profileMirror')>(), mirrorProfile: vi.fn(), resolveSpawnRole: async () => ({ name: 'researcher', description: 'Research', tools: ['read'], spawnTools: ['read'], operationalRules: 'RULES', defaultPersona: 'PERSONA', command: 'claude -p "{task}"' }) }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { appendActorChatEvent: vi.fn(async () => ({ id: 'goal-event' })), create: h.create, prompt: h.prompt, dispose: vi.fn(), subscribeWorkerEvents: vi.fn(), getState: async (id: string) => ({ sessionFile: `/sessions/${id}.jsonl` }), actorModel: () => null } }))
// The served models are made up here: never the person's own provider connections.
vi.mock('../../agent/main/authManager', () => ({ authManager: { listAvailableModels: async () => [] } }))
vi.mock('./spawnAuthorization', () => ({ authorizeSpawn: async () => ({}) }))
vi.mock('./workerResults', () => ({ registerWorker: vi.fn(), handleWorkerEvent: h.workerEvent, getWorkerResults: async () => ({ result: () => undefined, discardUnstarted: vi.fn() }) }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => h.panels, closeWindowPanel: vi.fn(), upsertWindowPanel: vi.fn() }))
vi.mock('../windowRegistry', () => ({ getActiveMainWindow: () => h.noWindow ? undefined : ({ id: 4, isDestroyed: () => false, webContents: { id: 4, isDestroyed: () => false } }), getWindow: vi.fn(), listWindows: () => h.noWindow ? [] : [{ id: 4 }] }))
vi.mock('../extensions/extensionHostReverse', () => ({ claimWorkerHost: vi.fn((_workspace: string, _panel: string, parent: { actorId: string; sessionKey: string }) => { expect(h.actors!.actorForSession(parent.sessionKey)?.id).toBe(parent.actorId) }) }))
vi.mock('../extensions/extensionHostHandlers', () => ({ forwardToOwner: async (_sender: unknown, payload: { method: string; args?: unknown }) => { h.forwarded.push(payload); if (payload.method !== 'cate.team.createWorkerPanel') return { ok: true }; const id = `p${++h.sequence}`; h.panels.push({ panelId: id, ownerWindowId: 4 }); return { panelId: id, sessionId: id } }, forwardToActiveWindow: async (payload: { method: string; args?: unknown }) => { h.activeForwarded.push(payload); return payload.method === 'cate.team.createWorkerPanel' ? { panelId: 'saved-panel', sessionId: 'cate-direct:saved-chat' } : { ok: true } }, dispatchCateInvoke: async (scope: unknown) => { h.scopes.push(scope); h.events.push('spawn'); return { panelId: 'terminal' } } }))
vi.mock('../ipc/terminal', () => ({ prepareTerminalWorker: () => () => {}, waitForTerminalWorker: async () => { const actor = h.actors!.registerTerminalAgent('pi', 'shell'); return { actor, terminalId: 'pty', sessionKey: 'shell' } }, writeTerminal: h.write, terminateTerminalActorProcess: vi.fn(), finishTerminalWorkerProcess: vi.fn() }))
import { createActorStore } from '../actorStore'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { createWorkspaceBoardStore } from '../boards/boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { boardOps } from '../boards/boardOps'
import { getSpawnService, rememberInvocation } from './spawnRuntime'
import * as spawnTasks from './spawnTasks'
import type { SpawnCaller } from '../../shared/teams'
let caller: SpawnCaller
beforeEach(async () => {
  vi.clearAllMocks(); h.events = []; h.forwarded = []; h.noWindow = false; h.scopes = []; h.activeForwarded = []; h.panels = []; h.race = false; h.terminalInput = true; h.connection = undefined
  h.root = await fs.mkdtemp(path.join(os.tmpdir(), 'spawn-runtime-'))
  h.caps = createActorCapabilityStore({ dir: h.root }); h.actors = createActorStore({ dir: h.root, capabilityStore: h.caps }); h.actors.initializeProcess('Human')
  const actor = h.actors.registerPi('ws', 'lead', 'Lead'); h.actors.bind(actor.id, actor.id); h.caps.grantCapability(actor.id, 'spawn')
  caller = { actor, workspaceId: 'ws', sessionKey: actor.id }
  h.boards = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: h.root, locks: createLockStore(), resolveActor: id => h.actors!.getActor(id) }); await h.boards.load()
  h.create.mockImplementation(async (opts: WorkerCodingCreateOptions) => {
    if (h.race && opts.actorDisplayName) { h.race = false; h.actors!.registerTerminalAgent('codex', 'competitor', opts.actorDisplayName) }
    const actor = h.actors!.registerPi(opts.workspaceId, opts.panelId, opts.actorDisplayName, opts.actorMetadata)
    h.actors!.bind(actor.id, actor.id)
  })
  h.write.mockImplementation(() => { h.events.push('type') })
})
afterEach(async () => { await h.boards!.close(); h.actors!.flushSync(); await fs.rm(h.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }) })
test('a deliberately terminated terminal worker propagates aborted to its result owner', async () => {
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', host: 'terminal', task: 'Read' })
  h.actors!.bind('shell', worker.actorId)
  h.actors!.updateMetadata(worker.actorId, { outcome: 'aborted' })
  h.actors!.endSession('shell')
  await vi.waitFor(() => expect(h.workerEvent).toHaveBeenCalledWith(expect.objectContaining({ actorId: worker.actorId, classification: 'aborted' })))
})
test('T-U-5.2.07 real board authority refuses a non-owner before creating a worker and owner assignment auto-adds participation', async () => {
  const board = (await boardOps.create(caller, h.boards!, { name: 'Work', visibility: 'workspace' })).board!
  const card = (await boardOps.add(caller, h.boards!, { board: board.id, title: 'Evidence' })).card!
  const other = h.actors!.registerPi('ws', 'other', 'Other'); h.caps!.grantCapability(other.id, 'spawn')
  await expect(getSpawnService().spawnWorker({ ...caller, actor: other }, { goal: 'Read sources', role: 'researcher', cardIds: [card.id] })).rejects.toMatchObject({ code: 'owner-only' })
  expect(h.create).not.toHaveBeenCalled()
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', cardIds: [card.id] })
  expect((await h.boards!.resolveCard(card.id).readCard(card.id)).assignee).toBe(worker.actorId)
  expect(h.boards!.resolveBoard(board.id).read().board.participants).toContain(worker.actorId)
})
test('explicit-board spawn preflight returns actionable denial if access becomes private after task preparation', async () => {
  const human = { actor: h.actors!.actorForSession('human:process')!, sessionKey: 'human:process' }
  const board = (await boardOps.create(human, h.boards!, { name: 'Private work', visibility: 'workspace' })).board!
  const prepare = spawnTasks.prepareWorkerTask
  const spy = vi.spyOn(spawnTasks, 'prepareWorkerTask').mockImplementationOnce(async (...args) => {
    const task = await prepare(...args)
    await boardOps.settings(human, h.boards!, { board: board.id, visibility: 'private' })
    return task
  })
  try {
    await expect(getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', board: board.id })).rejects.toMatchObject({ code: 'not-participant', message: `Board "Private work" (${board.id}) is private; request access with board_join (CLI: cooperate board join) and provide a narrative. Access requires human approval.` })
    expect(h.create).not.toHaveBeenCalled(); expect(h.forwarded).toStrictEqual([])
  } finally { spy.mockRestore() }
})
test('T-U-5.2.05 T-U-5.2.06 T-U-5.2.36 production spawn passes role prompt and model and grants terminate without task', async () => {
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Research sources', name: 'Researcher', role: 'researcher', task: 'Read source', persona: 'Precise', grants: ['spawn'], model: 'faux/faux-basic' })
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ actorDisplayName: 'Researcher', model: { provider: 'faux', model: 'faux-basic' }, allowedTools: ['read'], systemPrompt: 'Your goal is set by the agent that spawned you; you must not try to change it. Ask the user only through ask_user.\n\nRULES\n\nPrecise\n\nRULES', actorMetadata: expect.objectContaining({ parentActorId: caller.actor.id }) }), expect.anything())
  expect(h.prompt).toHaveBeenCalledWith(expect.any(String), 'Read source')
  expect(h.caps!.hasCapability(caller.actor.id, 'terminate', worker.actorId)).toBe(true)
  expect(h.caps!.hasCapability(caller.actor.id, 'task', worker.actorId)).toBe(false)
  expect(h.caps!.hasCapability(worker.actorId, 'spawn')).toBe(true)
  const human = h.actors!.actorForSession('human:process')!
  expect(h.caps!.hasCapability(human.id, 'terminate', worker.actorId)).toBe(true)
  expect(h.caps!.hasCapability(human.id, 'observe', worker.actorId)).toBe(true)
  expect(h.caps!.hasCapability(human.id, 'task', worker.actorId)).toBe(true)
})
test('T-U-5.2.06 terminal creation precedes typing and task expansion excludes the system prompt', async () => {
  await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', host: 'terminal', task: 'Read source' })
  expect(h.events).toStrictEqual(['spawn', 'type'])
  expect(h.write).toHaveBeenCalledExactlyOnceWith('pty', 'claude -p "Read source"\r')
})
test('T-I-23.2.10 with no window open a terminal-hosted sub-agent still starts: its terminal is the workspace\'s, its name reaches its panel', async () => {
  h.noWindow = true
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', host: 'terminal', task: 'Read source' })
  expect(worker.panelId).toBe('terminal')
  expect(h.events).toStrictEqual(['spawn', 'type'])
  // The spawn ran with no window behind it, and the identity went to the workspace (REQ-007 AC1).
  expect(h.scopes[0]).toMatchObject({ workspaceId: 'ws', actorId: caller.actor.id })
  expect(h.scopes[0].ownerWebContents).toBeUndefined()
  expect(h.activeForwarded).toStrictEqual([expect.objectContaining({ method: 'cate.team.updateWorkerIdentity', args: expect.objectContaining({ panelId: 'terminal', actorId: worker.actorId }) })])
  expect(h.forwarded).toStrictEqual([])
})
test('T-I-23.2.10 with no window open a chat sub-agent starts in this app: its panel is the saved one and its events go to no window', async () => {
  h.noWindow = true
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', name: 'Reader', task: 'Read source' })
  expect(worker).toMatchObject({ panelId: 'saved-panel', displayName: 'Reader' })
  const [options, receiver] = h.create.mock.calls[0] as [WorkerCodingCreateOptions, { screen?: boolean; isDestroyed(): boolean }]
  expect(options).toMatchObject({ panelId: 'cate-direct:saved-chat', askerPanelId: 'saved-panel', askerSaved: true })
  // Not a window: nothing waits on one, and a screen that opens the chat joins it then.
  expect(receiver.screen).toBe(true)
  expect(receiver.isDestroyed()).toBe(true)
  expect(h.activeForwarded.map(call => call.method)).toStrictEqual(['cate.team.createWorkerPanel', 'cate.team.updateWorkerIdentity'])
  expect(h.activeForwarded[1].args).toMatchObject({ panelId: 'saved-panel', sessionId: 'cate-direct:saved-chat', actorId: worker.actorId, sessionFile: '/sessions/cate-direct:saved-chat.jsonl' })
  expect(h.forwarded).toStrictEqual([])
})
test('T-I-23.2.10 with no window open a chat sub-agent that fails to start takes its saved panel out again', async () => {
  h.noWindow = true
  h.create.mockRejectedValueOnce(new Error('no model'))
  await expect(getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: 'Read source' })).rejects.toThrow('no model')
  expect(h.activeForwarded.map(call => call.method)).toStrictEqual(['cate.team.createWorkerPanel', 'cate.panel.close'])
  expect(h.activeForwarded[1].args).toStrictEqual({ panelId: 'saved-panel' })
})
test('T-U-5.2.06 rejects an eager name collision and survives a registration race under a default name with notice', async () => {
  await expect(getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', name: 'Lead', task: 'Read' })).rejects.toMatchObject({ code: 'name-taken' })
  expect(h.create).not.toHaveBeenCalled()
  h.race = true
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', name: 'Raced', task: 'Read' })
  expect(worker.displayName).toBe('Agent')
  expect(worker.notice).toContain("'Raced' is already taken")
  expect(h.actors!.getActor(worker.actorId)?.endedAt).toBeUndefined()
})

test('terminal host surfaces the fallback-name notice', async () => {
  const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', name: 'Requested', host: 'terminal', task: 'Read' })
  expect(worker.notice).toBe(`Agent name 'Requested' is already taken. Registered as '${worker.displayName}'.`)
  expect(worker.displayName).not.toBe('Requested')
})

test('does not prompt a worker whose physical host closed during startup', async () => {
  const original = h.create.getMockImplementation()!
  h.create.mockImplementation(async (...args: Parameters<typeof original>) => {
    await original(...args)
    h.panels = []
  })
  await expect(getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: 'Read' })).rejects.toThrow('Worker panel closed before startup completed')
  expect(h.prompt).not.toHaveBeenCalled()
  const { codingManager } = await import('../../agent/main/codingManager')
  expect(codingManager.dispose).toHaveBeenCalled()
})
test('T-U-003 records the goal before the first worker turn', async () => {
  const worker = await getSpawnService().spawnWorker(caller, { role: 'researcher', goal: '  Research sources  ', task: 'Read' })
  const actor = h.actors!.getActor(worker.actorId)!
  expect(actor.goal).toBe('Research sources')
  expect(actor.goalSetAt).toBe(actor.createdAt)
})

test('T-U-078 worker identity sent to the panel includes the Pi session file', async () => {
  await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: 'Read' })
  expect(h.forwarded).toContainEqual(expect.objectContaining({ args: expect.objectContaining({ sessionFile: expect.stringMatching(/^\/sessions\/.+\.jsonl$/) }) }))
})

describe('task + cardIds against a real board store', () => {
  async function workBoard(owner: SpawnCaller = caller, visibility: 'workspace' | 'private' = 'workspace') {
    const board = (await boardOps.create(owner, h.boards!, { name: 'Work', visibility, columns: ['Todo', 'Doing', 'Done'] })).board!
    const first = (await boardOps.add(owner, h.boards!, { board: board.id, title: 'First source' })).card!
    const second = (await boardOps.add(owner, h.boards!, { board: board.id, title: 'Second source' })).card!
    const other = (await boardOps.add(owner, h.boards!, { board: board.id, title: 'Not for the worker' })).card!
    return { board, first, second, other }
  }
  const assignee = async (id: string) => (await h.boards!.resolveCard(id).readCard(id)).assignee
  const brief = 'Read both sources and report what disagrees.'

  it('assigns every card, leads the first prompt with the task, and lets the worker move its cards', async () => {
    const { board, first, second, other } = await workBoard()
    const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: brief, cardIds: [first.id, second.id] })
    await expect(assignee(first.id)).resolves.toBe(worker.actorId)
    await expect(assignee(second.id)).resolves.toBe(worker.actorId)
    await expect(assignee(other.id)).resolves.toBeNull()
    expect(h.boards!.resolveBoard(board.id).read().board.participants).toContain(worker.actorId)
    expect(h.prompt).toHaveBeenCalledOnce()
    const prompt = (h.prompt.mock.calls[0] as unknown as [string, string])[1]
    expect(prompt.startsWith(brief)).toBe(true)
    for (const text of ['Your assigned cards', 'First source', 'Second source']) expect(prompt).toContain(text)
    expect(prompt).not.toContain('Not for the worker')
    // The reported failure: the worker could not move cards named only in its task text.
    const workerCaller = { actor: h.actors!.getActor(worker.actorId)!, workspaceId: 'ws', sessionKey: worker.actorId }
    const doing = h.boards!.resolveBoard(board.id).read().board.columns.find(column => column.name === 'Doing')!.id
    await boardOps.move(workerCaller, h.boards!, { cards: [first.id, second.id], column: doing })
    expect((await h.boards!.resolveCard(first.id).readCard(first.id)).status).toBe(doing)
    await expect(boardOps.move(workerCaller, h.boards!, { card: other.id, column: doing })).rejects.toMatchObject({ code: 'not-card-holder' })
  })

  it('a task-only worker does not hold the cards its text names (the old behaviour this replaces)', async () => {
    const { board, first } = await workBoard()
    const worker = await getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: `${brief} Your card is ${first.id}.` })
    await expect(assignee(first.id)).resolves.toBeNull()
    await boardOps.invite(caller, h.boards!, { board: board.id, actor: worker.actorId })
    const workerCaller = { actor: h.actors!.getActor(worker.actorId)!, workspaceId: 'ws', sessionKey: worker.actorId }
    await expect(boardOps.move(workerCaller, h.boards!, { card: first.id, column: 'Doing' })).rejects.toMatchObject({ code: 'not-card-holder' })
  })

  it('rejects a non-owner caller with owner-only and creates nothing', async () => {
    const { first } = await workBoard()
    const other = h.actors!.registerPi('ws', 'other', 'Other'); h.caps!.grantCapability(other.id, 'spawn')
    await expect(getSpawnService().spawnWorker({ ...caller, actor: other }, { goal: 'Read sources', role: 'researcher', task: brief, cardIds: [first.id] })).rejects.toMatchObject({ code: 'owner-only' })
    expect(h.create).not.toHaveBeenCalled(); expect(h.prompt).not.toHaveBeenCalled()
    await expect(assignee(first.id)).resolves.toBeNull()
  })

  it('rejects cards on a private board the caller cannot read with no-such-card, without leaking them', async () => {
    const human = { actor: h.actors!.actorForSession('human:process')!, workspaceId: 'ws', sessionKey: 'human:process' }
    const { first } = await workBoard(human, 'private')
    await expect(getSpawnService().spawnWorker(caller, { goal: 'Read sources', role: 'researcher', task: brief, cardIds: [first.id] })).rejects.toMatchObject({ code: 'no-such-card' })
    expect(h.create).not.toHaveBeenCalled(); expect(h.forwarded).toStrictEqual([])
    await expect(assignee(first.id)).resolves.toBeNull()
  })

  it('releases the cards of a worker that failed to start, and keeps those of a worker that started', async () => {
    const { first, second } = await workBoard()
    h.prompt.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('prompt failed'))
    const result = await getSpawnService().spawnBatch(caller, [
      { goal: 'Read first', role: 'researcher', task: brief, cardIds: [first.id] },
      { goal: 'Read second', role: 'researcher', task: brief, cardIds: [second.id] },
    ])
    expect(result.results.map(item => item.started)).toStrictEqual([true, false])
    expect(result.results[1].reason).toBe('prompt failed')
    await expect(assignee(first.id)).resolves.toBe(result.workers[0].actorId)
    await expect(assignee(second.id)).resolves.toBeNull()
  })

  it('rejects the whole batch when one worker spec is invalid, before creating or assigning anything', async () => {
    const { board, first } = await workBoard()
    const result = await getSpawnService().spawnBatch(caller, [
      { goal: 'Read first', role: 'researcher', task: brief, cardIds: [first.id] },
      { goal: 'Pull the rest', role: 'researcher', task: brief, board: board.id },
    ])
    expect(result.workers).toStrictEqual([])
    expect(result.results.every(item => !item.started && item.code === 'bad-args')).toBe(true)
    expect(result.commentary).toMatch(/board on its own/)
    expect(h.create).not.toHaveBeenCalled()
    await expect(assignee(first.id)).resolves.toBeNull()
  })
})


test('Pi can spawn a terminal worker when terminal-agent input permission is off', async () => {
  h.terminalInput = false
  rememberInvocation(caller, { caller:'cate-agent', ownerWebContents:{id:4}, forward:async () => 'pty', workspaceId:'ws', extensionId:'cate-agent', grantedScopes:['terminal'] } as never)
  await expect(getSpawnService().spawnWorker(caller, { goal:'Read sources',role:'researcher',host:'terminal',task:'Read' })).resolves.toMatchObject({ actorId:expect.any(String) })
})

test('terminal and extension callers are refused a terminal worker while Terminal Control is off',async()=>{
 h.terminalInput=false
 rememberInvocation(caller,{caller:'terminal',ownerWebContents:{id:4},workspaceId:'ws',extensionId:'cate-agent',grantedScopes:['terminal']} as never)
 await expect(getSpawnService().spawnWorker(caller,{goal:'Read',role:'researcher',host:'terminal',task:'Read'})).rejects.toMatchObject({code:'disabled',message:expect.stringContaining('Enable Terminal → Control')})
 expect(h.create).not.toHaveBeenCalled()
 // The person's own Spawn dialog is exempt, but an extension caller is still refused.
 rememberInvocation(caller, { caller: 'extension', ownerWebContents: { id: 4 }, workspaceId: 'ws',
   extensionId: 'made-up.terminal-tools', grantedScopes: ['terminal'] } as never)
 const extensionSpawn = { goal: 'Read', role: 'researcher', host: 'terminal', task: 'Read' } as const
 await expect(getSpawnService().spawnWorker(caller, extensionSpawn)).rejects.toMatchObject({
   code: 'disabled', message: expect.stringContaining('Enable Terminal → Control'),
 })
 expect(h.events).not.toContain('spawn')
 expect(h.create).not.toHaveBeenCalled()
})

test('phase17 a person\'s own Spawn dialog bypasses terminal-agent input permission',async()=>{
 h.terminalInput=false
 const human={...caller,actor:h.actors!.actorForSession('human:process')!,sessionKey:'human:process'}
 rememberInvocation(human,{caller:'first-party',forward:async()=> 'pty',ownerWebContents:{id:4},workspaceId:'ws',extensionId:'cate-agent',grantedScopes:['terminal']} as never)
 await expect(getSpawnService().spawnWorker(human,{goal:'Read',role:'researcher',host:'terminal',task:'Read'})).resolves.toMatchObject({actorId:expect.any(String)})
})

// Always-On Server T-I-23.2.50 (REQ-026 AC5): a workspace joined to a server app gets no worker
// from this computer's spawn, by any door: its terminals get no session here, so the wait would
// run 30 s and fail. Refused at once, before any panel opens.
test('T-I-23.2.50 a workspace joined to a server app: refused at once, nothing created here', async () => {
  h.connection = { kind: 'server', serverId: 'srv-1', host: 'home-mac' }
  const started = Date.now()
  const result = await getSpawnService().spawnBatch(caller, [{ goal: 'Read sources', role: 'researcher', host: 'terminal', task: 'Read' }])
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(result.workers).toStrictEqual([])
  expect(result.results[0]).toMatchObject({ started: false, code: 'spawn-host-unavailable', reason: 'This workspace is joined to a server, so its workers start there.' })
  expect(h.scopes).toStrictEqual([])
  expect(h.create).not.toHaveBeenCalled()
})
