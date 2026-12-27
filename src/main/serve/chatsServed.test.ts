// Served chats — chat lifecycle through a joined screen
// NO-TRACE: Includes regression checks without dedicated plan cases.
// Test Plans: always-on-server §4.2.1, provenance-foundations §4
// The server app's REAL
// chat driver (CodingManager) running REAL Pi processes with the scripted faux
// provider, served to joined screens through a REAL join server on a Unix socket;
// each screen joins with the joining app's own client code (joinOverChannel,
// RuntimeRpcClient, RemoteRuntime.serve). The back end itself is not needed here:
// only the server app's services travel on the channel.
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-006 AC1, AC2, AC3; INV-02. Test
// Plan §4.2.1 (T-I-23.2.08, T-I-23.2.09):
// always-on-server
vi.mock('../../agent/main/installKanban', () => ({ installKanbanExtension: vi.fn() }))
vi.mock('../../agent/main/installLock', () => ({ installLockExtension: vi.fn() }))
vi.mock('../../agent/main/installTerminal', () => ({ installTerminalExtension: vi.fn() }))
vi.mock('../../agent/main/installBrowser', () => ({ installBrowserExtension: vi.fn() }))
vi.mock('../../agent/main/installWorkspace', () => ({ installWorkspaceExtension: vi.fn() }))
vi.mock('../../agent/main/installAgentWait', () => ({ installAgentWaitExtension: vi.fn() }))
vi.mock('../../agent/main/installTeam', () => ({ installTeamExtension: vi.fn(), installWorkerTeamExtension: vi.fn() }))
import { describe, it, expect, vi, afterEach } from 'vitest'

const actorStore = vi.hoisted(() => ({
  actorForSession: vi.fn(() => ({ id: 'human:one', displayName: 'Matt', kind: 'human', createdAt: '2026-12-08T12:00:00.000Z' })),
  getActor: vi.fn(),
  updateMetadata: vi.fn(),
  registerPi: vi.fn((workspaceId: string, panelId: string) => ({ id: `cate-agent:${workspaceId}:${panelId}`, displayName: 'Cate Agent', kind: 'agent', createdAt: '' })),
  bind: vi.fn(),
  unbind: vi.fn(),
  endSession: vi.fn(),
}))
const openWorkspace = vi.hoisted(() => ({ root: '' }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => { throw new Error('Harness requires an injected store') } }))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null }, app: { getPath: () => '/test-user-data', getAppPath: () => process.cwd() } }))
vi.mock('../../agent/main/profileMirror', () => ({ mirrorProfile: vi.fn(async () => '/agent/profile/system-prompt.md'), resolveSpawnRole: vi.fn() }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn(), broadcastToAllExcept: vi.fn() }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: vi.fn() } }))
vi.mock('../workspaceFileRuntime', () => ({
  workspaceFileRuntime: (root: string) => ({ runtime: runtimes.resolve('local'), path: root, workspaceId: 'server-ws' }),
}))
vi.mock('../workspaceManager', async original => ({ ...await original<typeof import('../workspaceManager')>(), getWorkspaceInfo: (id: string) => ({ id, rootPath: openWorkspace.root }) }))
vi.mock('../../shared/runtimeLocator', async original => {
  const real = await original<typeof import('../../shared/runtimeLocator')>()
  return { ...real, formatLocator: vi.fn(({ path }: { path: string }) => path) }
})
vi.mock('../../agent/main/piRpcClient', () => ({ PiRpcClient: vi.fn() }))
vi.mock('../../agent/main/installPlanMode', () => ({ installPlanModeExtension: vi.fn() }))
vi.mock('../../agent/main/installFileObservation', () => ({ installFileObservationExtension: vi.fn() }))
vi.mock('../../agent/main/installMap', () => ({ installMapExtension: vi.fn() }))
vi.mock('../../agent/main/installArtifact', () => ({ installArtifactExtension: vi.fn() }))
vi.mock('../../agent/main/installData', () => ({ installDataExtension: vi.fn() }))
vi.mock('../../agent/main/installExtensions', () => ({ installExtensionsExtension: vi.fn() }))
vi.mock('../../agent/main/installCanvasMode', () => ({ installCanvasModeExtension: vi.fn() }))
vi.mock('../../agent/main/installAskUser', () => ({ installAskUserExtension: vi.fn() }))
vi.mock('../../agent/main/installOrchestrator', () => ({ installOrchestratorExtension: vi.fn() }))
vi.mock('../../agent/main/codingDir', () => ({
  hostCodingDir: vi.fn(() => '/agent'),
  prepareCodingDir: vi.fn(),
  watchWorkspaceAuth: vi.fn(),
  pushSharedToWorkspace: vi.fn(),
  CODING_AGENT_DIR: 'cate-agent',
  hostJoin: vi.fn((_rt: string, ...segs: string[]) => segs.join('/')),
}))
vi.mock('../../agent/main/customModels', () => ({ mirrorModelsToWorkspace: vi.fn(), readCustomOpenAIProviders: vi.fn(async () => []) }))
vi.mock('../../skills/main/skillsMirror', () => ({ syncWorkspaceSkills: vi.fn() }))
vi.mock('../extensions/workspaceHostApi', () => ({
  workspaceCateApi: { ensureCateAgentEndpoint: vi.fn().mockResolvedValue(null), claimCateAgentPanel: vi.fn().mockResolvedValue({ ok: true }), disposeCateAgentEndpoint: vi.fn() },
}))
vi.mock('../extensions/extensionHostHandlers', () => ({ stopCodingAgentsForMission: vi.fn(async () => {}) }))
vi.mock('../workspaceStateStore', () => ({ isProjectTrusted: vi.fn(() => false) }))
vi.mock('../actorStore', () => ({ actorStore }))
vi.mock('../actorActivity', () => ({ actorActivity: { arm: vi.fn(), clear: vi.fn() } }))
vi.mock('../actorOperations', () => ({ actorOperations: { requireSpawn: vi.fn() } }))
vi.mock('../settingsFile', () => ({ getSetting: vi.fn(() => null) }))

import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { attachedChatDirectory, cleanStaleAttachedChats } from '../../agent/main/attachedChats'
import { hostCodingDir } from '../../agent/main/codingDir'
import { CodingManager } from '../../agent/main/codingManager'
import { PiRpcClient } from '../../agent/main/piRpcClient'
import { startPi, type PiHarness } from '../../test/piHarness/harness'
import { beforeEach } from 'vitest'
import { chatFiles } from '../../test/chatFiles'
import { provenance } from '../../runtime/provenance'
import type { FauxStep } from '../../test/piHarness/fauxExtension'
import type { AuthManager } from '../../agent/main/authManager'
import { runtimes } from '../runtime/runtimeManager'
import { workspaceCateApi } from '../extensions/workspaceHostApi'
import { createInterruptStore, type InterruptStore } from '../interrupts/interruptStore'
import { createJoinServer, type JoinServer } from './joinServer'
import { joinOverChannel } from './joinClient'
import { ensureServerId } from './serverIdentity'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import type { RuntimeChannel } from '../runtime/transports/transport'
import type { Runtime, ServeEvent } from '../runtime/types'
import { createScreenServices, SERVE_CHATS_EVENT, SERVE_QUESTIONS_EVENT, SERVE_TERMINAL_PLACED_EVENT, SERVE_TRIAL_EVENT, type ServeAnswer } from './chatsServed'
import { createTerminalHub } from '../workspaceModel/terminals'
import { AUTH_CHANGED, CODING_EVENT } from '../../shared/ipc-channels'
import * as truncateChat from '../../agent/main/truncateChat'
import * as projectChats from '../projectChatsStore'
import type { Interrupt } from '../../shared/types'
import { startFakeOpenAi } from '../../test/piHarness/fakeOpenAi'
import { PROJECT_DIR } from '../../shared/brandFolders'
import type { Chat } from '../../shared/types'

// Unix-domain sockets: the join channel is macOS and Linux only (INV-06, INV-12).
const posixOnly = process.platform === 'win32'

const fakeAuthManager = { setOnChange: vi.fn(), listAvailableModels: vi.fn(async () => []) } as unknown as AuthManager
const questions = [{ question: 'Choose?', options: [{ label: 'Alpha' }, { label: 'Beta' }] }]
const LONG = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')

interface Screen {
  events: ServeEvent[]
  /** The joined back end, as the joining app's main reaches it (its file writes). */
  runtime: Runtime
  call(service: string, method: string, args: unknown[]): Promise<ServeAnswer>
  leave(): Promise<void>
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!().catch(() => {}) })

/** A server app: its chat driver and interrupt store, serving one folder on a socket. */
async function serverApp(scripts: Array<{ steps: FauxStep[]; tokensPerSecond?: number; args?: string[]; configFiles?: Record<string, string> }>) {
  vi.clearAllMocks()
  vi.mocked(workspaceCateApi.claimCateAgentPanel).mockResolvedValue({ ok: true })
  actorStore.registerPi.mockImplementation((ws: string, panel: string) => ({ id: `cate-agent:${ws}:${panel}`, displayName: 'Cate Agent', kind: 'agent', createdAt: '' }))
  const { PiRpcClient: RealClient } = await vi.importActual<typeof import('../../agent/main/piRpcClient')>('../../agent/main/piRpcClient')
  vi.mocked(PiRpcClient).mockImplementation(((...args: ConstructorParameters<typeof RealClient>) => new RealClient(...args)) as never)
  const pis: PiHarness[] = []
  for (const script of scripts) {
    const pi = await startPi(script.steps, { tokensPerSecond: script.tokensPerSecond, tokenSize: 1, ...(script.args ? { args: script.args } : {}), ...(script.configFiles ? { configFiles: script.configFiles } : {}) })
    vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
    pis.push(pi)
  }
  const queue = [...pis]
  vi.mocked(PiRpcClient).mockImplementation((() => queue.shift()!.client) as never)
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-chats-'))
  const folder = await fs.realpath(pis[0]?.dir ?? base)
  openWorkspace.root = folder
  vi.mocked(runtimes.resolve).mockReturnValue({ id: 'local', file: {
    ...chatFiles,
    mkdir: (dir: string) => fs.mkdir(dir, { recursive: true }),
    remove: (dir: string) => fs.rm(dir, { recursive: true }),
    readDir: async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }))
      .map(entry => ({ name: entry.name, isDirectory: entry.isDirectory() })),
    readRange: async (file:string, offset:number, length:number) => {
      const bytes = await fs.readFile(file)
      return { data: bytes.subarray(offset,offset+length), size: bytes.length }
    },
    provenance: (root:string, op:Parameters<typeof provenance>[1]) => provenance(root,op,async file=>file),
  }, validatePathStrict: async (p: string) => p, agent: { ensurePi: async () => {} } } as never)
  const serveRoot = path.join(base, 'serve')
  // INV-13: the serve folder is a temporary one, set the way the app reads it.
  vi.stubEnv('CATE_SERVE_ROOT', serveRoot)
  const userData = path.join(base, 'user-data')
  await fs.mkdir(userData, { recursive: true })
  const store: InterruptStore = createInterruptStore({ userData })
  const manager = new CodingManager(fakeAuthManager, store)
  const server: JoinServer = createJoinServer({
    root: serveRoot,
    serverId: ensureServerId(serveRoot),
    release: '9.9.9-test',
    socketPath: path.join(base, 's.sock'),
    // Only a screen's file writes reach this back end: the folder's own disk, as the server's back end writes it.
    backEnd: () => ({ id: 'local', file: { writeFile: (file: string, content: string) => fs.writeFile(file, content), stat: (file: string) => fs.stat(file), mkdir: (dir: string) => fs.mkdir(dir, { recursive: true }).then(() => {}) } }) as unknown as Runtime,
    backEndScope: 'local',
    bridgeProgram: { node: process.execPath, program: path.join(base, 'unused.cjs') },
    async ensureWorkspace() {},
    services: screen => createScreenServices(screen, {
      chats: manager as never,
      diagnostics: async (root: string) => ({ name: root === folder ? 'Here' : 'Elsewhere' }),
      loadChatReads: projectChats.loadChatReads,
      workspaceFor: async root => ({ id: 'server-ws', rootPath: root }),
      questions: () => store,
      onChatsChanged: listener => projectChats.subscribeChats(listener),
      chatListWritten: rootPath => projectChats.tellChatListChanged(rootPath),
    }),
  })
  await server.start()
  cleanups.push(async () => {
    for (const panelId of ['cate-direct:c1', 'worker']) await manager.dispose(panelId).catch(() => {})
    await server.stop()
    store.dispose()
    for (const pi of pis) await pi.stop()
    await fs.rm(base, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  let joins = 0
  /** A joining app's screen on the folder, as the joining app's main joins it. */
  async function join(): Promise<Screen> {
    const runtimeId = `srv_screen${++joins}`
    const socket = net.createConnection(server.socketPath)
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()))
    const raw: RuntimeChannel = {
      write: line => { if (!socket.destroyed) socket.write(line) },
      onData: cb => { socket.on('data', cb) },
      onClose: cb => { socket.once('close', () => cb({ code: 0 })) },
      kill: () => { socket.destroy() },
    }
    const joined = await joinOverChannel(raw, { folder, screen: { name: `screen ${joins}`, kind: 'computer' }, runtimeId }, { timeoutMs: 10_000 })
    const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
    joined.channel.onData(chunk => rpc.handleChunk(chunk))
    joined.channel.onClose(() => rpc.dispose())
    await rpc.ready
    const runtime = new RemoteRuntime(runtimeId, rpc)
    const events: ServeEvent[] = []
    await runtime.serve.subscribe(event => events.push(event))
    return {
      events,
      runtime,
      call: (service, method, args) => runtime.serve.call(service, method, args) as Promise<ServeAnswer>,
      async leave() { rpc.dispose(); joined.channel.kill(); await closed },
    }
  }
  return { pis, folder, manager, store, server, join }
}

const chatEvents = (screen: Screen) => screen.events.filter(event => event.channel === CODING_EVENT)
  .map(event => (event.args[0] as { panelId: string; event: Record<string, unknown> }))
const textOf = (message: unknown) => ((message as { content?: Array<{ type: string; text?: string }> })?.content ?? [])
  .filter(part => part.type === 'text').map(part => part.text).join('')

async function sessionEntries(manager: CodingManager, panelId: string) {
  const state = await manager.getState(panelId) as { sessionFile?: string }
  const lines = (await fs.readFile(state.sessionFile!, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  return lines.filter(line => line.type === 'message').map(line => line.message as { role: string })
    .filter(message => message.role === 'user' || message.role === 'assistant')
}

describe.skipIf(posixOnly)('Always-On Server: chats run in the server app (REQ-006)', () => {
  // AC2
// Requirement: REQ-020: A joining screen shall receive its server workspace's diagnostics.
  it('T-U-976 the server chooses the diagnostic root from the joined workspace', async () => {
    const app = await serverApp([])
    const screen = await app.join()
    await expect(screen.call('chat', 'diagnostics', [false, '/unexpected'])).resolves.toMatchObject({ok:true,value:{name:'Here'}})
  })

  it('T-I-25.1.32 records the joined screen’s file read in the server workspace', async () => {
    const app = await serverApp([{steps:[{type:'tool',name:'read',args:{path:'orbit.md'},resultIncludes:'violet',then:'done'}]}])
    await fs.writeFile(path.join(app.folder,'orbit.md'),'violet')
    const screen = await app.join()
    const screenStore = vi.spyOn(screen.runtime.file, 'provenance')
    const cwd = 'cooperate-runtime://srv_screen1'+app.folder
    await expect(screen.call('chat','create',[{panelId:'cate-direct:c1',workspaceId:'screen',cwd,workspaceRoot:cwd}])).resolves.toMatchObject({ok:true,value:{ok:true}})
    await screen.call('chat','prompt',['cate-direct:c1','read'])
    await vi.waitFor(async () => await expect(provenance(app.folder,{list:{}},async file=>file)).resolves.toMatchObject([
      {agent:'cate-agent:server-ws:cate-direct:c1',source:{kind:'file',path:'orbit.md'}}
    ]),{timeout:10000})
    await expect(screen.call('chat','reads',['c1'])).resolves.toMatchObject({ok:true,value:[{source:{kind:'file',path:'orbit.md'}}]})
    await expect(screen.call('chat','reads',['other'])).resolves.toMatchObject({ok:true,value:[]})
    expect(screenStore).not.toHaveBeenCalled()
    await screen.leave()
  })

  it('T-I-26.2.15 archives the joined selection outcome with its original answer',async()=>{
    const app=await serverApp([])
    const source={chatId:'source',entryId:'persisted',instruction:'Make a board',quote:'Tomorrow'}
    const outcome={line:'Made Launch',made:{kind:'board',id:'brd_123456',name:'Launch'}}
    await projectChats.saveChats(app.folder,[{id:'source',title:'Orbit',createdAt:1,updatedAt:1}])
    const screen=await app.join()
    await expect(screen.call('chat','quickAct',['panel',source])).resolves.toMatchObject({ok:true,value:{quickSource:source}})
    const child=(await projectChats.loadChats(app.folder)).find(c=>c.quick)!
    await projectChats.updateProjectChats(app.folder,chats=>chats.map(c=>c.quick?{...c,lastMessageAt:10}:c))
    await expect(screen.call('chat','quickClose',['panel',{chatId:child.id,outcome}])).resolves.toMatchObject({ok:true})
    await screen.leave()
    const saved=await projectChats.loadChats(app.folder)
    expect(saved.find(c=>c.id===child.id)).toMatchObject({archivedAt:expect.any(Number),quickSource:source,quickOutcome:outcome})
  })

  it('T-I-26.2.06 joined quick chats list in order, close independently and expose newest to older screens', async () => {
    const app = await serverApp([])
    const screen = await app.join()
    const args = ['editor', { kind: 'file', id: 'orbit.md', name: 'orbit.md' }]
    for (let i = 0; i < 3; i++) await expect(screen.call('chat', 'quickOpenNew', args)).resolves.toMatchObject({ ok: true })
    const saved = await projectChats.loadChats(app.folder)
    expect(saved).toHaveLength(3)
    const rows = saved.map(({ id }) => ({ id }))
    await expect(screen.call('chat', 'quickList', ['editor'])).resolves.toMatchObject({ ok: true, value: rows })
    await expect(screen.call('chat', 'quickOpen', args)).resolves.toMatchObject({ ok: true, value: rows[2] })
    await screen.call('chat', 'quickClose', ['editor', saved[1].id])
    await expect(screen.call('chat', 'quickList', ['editor'])).resolves.toMatchObject({ ok: true, value: [rows[0], rows[2]] })
    for (const i of [0, 2]) await screen.call('chat', 'quickClose', ['editor', saved[i].id])
    await screen.leave()
  })

  // Requirement: REQ-021 AC6: Closing from a joined screen shall discard only the empty quick chat and its folder.
  it('T-I-25.2.02 discards an unused quick chat and keeps the first message on the server', async () => {
    const { previousQuickChats } = await import('../../shared/chatHistory')
    const app = await serverApp([])
    vi.mocked(hostCodingDir).mockReturnValue(path.join(app.folder, PROJECT_DIR, 'agent'))
    cleanups.push(async () => { vi.mocked(hostCodingDir).mockReturnValue('/agent') })
    const screen = await app.join()
    const subject = { kind: 'file', id: 'memo.md', name: 'memo.md' } as const
    try {
      async function closeMemo(sent: boolean) {
        await expect(screen.call('chat', 'quickOpen', ['memo', subject])).resolves.toMatchObject({ ok: true })
        const [chat] = await projectChats.loadChats(app.folder)
        const folder = attachedChatDirectory('local', app.folder, chat)
        await fs.mkdir(folder, { recursive: true })
        const sessionFile = path.join(folder, 'memo.jsonl')
        await fs.writeFile(sessionFile, sent ? JSON.stringify({ type: 'message', message: { role: 'user', content: 'Read memo' } }) : '')
        await projectChats.updateProjectChats(app.folder, chats => chats.map(c => ({ ...c, sessionFile, lastMessageAt: sent ? 10 : 0 })))
        await expect(screen.call('chat', 'quickClose', ['memo', chat.id])).resolves.toMatchObject({ ok: true, value: false })
        return { folder, sessionFile, id: chat.id }
      }
      const empty = await closeMemo(false)
      await expect(projectChats.loadChats(app.folder)).resolves.toStrictEqual([])
      await expect(fs.stat(empty.folder)).rejects.toMatchObject({ code: 'ENOENT' })

      const written = await closeMemo(true)
      const saved = await projectChats.loadChats(app.folder)
      expect(previousQuickChats(saved, subject)).toMatchObject([{ id: written.id, archivedAt: expect.any(Number) }])
      await expect(fs.readFile(written.sessionFile, 'utf8')).resolves.toContain('Read memo')
    } finally { await screen.leave() }
  })

  it('T-I-25.1.05 the joined screen opens and archives its quick chat on the server', async () => {
    const app = await serverApp([])
    vi.mocked(hostCodingDir).mockReturnValue(path.join(app.folder, PROJECT_DIR, 'agent'))
    cleanups.push(async () => { vi.mocked(hostCodingDir).mockReturnValue('/agent') })
    const screen = await app.join()
    const result = await screen.call('chat','quickOpen',['note', { kind: 'file', id: 'orbit.md', name: 'orbit.md' }])
    expect(result).toMatchObject({ ok:true, value:{ quick:true } })
    const [chat] = await projectChats.loadChats(app.folder)
    expect(chat.quickSubject?.name).toBe('orbit.md')
    const folder = attachedChatDirectory('local', app.folder, chat)
    const panelId = 'cate-direct:' + chat.id
    // The harness starts its process before CodingManager.create, so supply its session directory here.
    const { PiRpcClient: Client } = await vi.importActual<typeof import('../../agent/main/piRpcClient')>('../../agent/main/piRpcClient')
    vi.mocked(PiRpcClient).mockImplementationOnce((...args) => new Client(...args))
    const pi = await startPi([{ type: 'message', text: 'Synthetic' }], { rootDir: app.folder, args: ['--session-dir', folder] })
    app.pis.push(pi)
    vi.spyOn(pi.client, 'start').mockResolvedValue(undefined)
    vi.mocked(PiRpcClient).mockReturnValueOnce(pi.client)
    const cwd = 'cooperate-runtime://srv_screen1' + app.folder
    await expect(screen.call('chat', 'create', [{ panelId, workspaceId: 'screen', cwd, workspaceRoot: cwd, attachedChat: true }])).resolves
      .toMatchObject({ ok: true, value: { ok: true } })
    await expect(screen.call('chat', 'prompt', [panelId, 'go'])).resolves.toMatchObject({ ok: true })
    await pi.waitFor('agent_settled')
    await vi.waitFor(() => expect(app.manager.isAttachedChatBusy(panelId)).toBe(false))
    const [live] = await projectChats.loadChats(app.folder)
    expect(path.dirname(live.sessionFile!)).toBe(folder)
    const transcript = await fs.readFile(live.sessionFile!, 'utf8')
    expect(transcript).toContain('Synthetic')
    await expect(screen.call('chat', 'quickClose', ['note', chat.id])).resolves.toMatchObject({ ok: true, value: false })
    await expect(fs.readFile(live.sessionFile!, 'utf8')).resolves.toBe(transcript)
    const archived = await projectChats.loadChats(app.folder)
    expect(archived).toEqual([{ ...live, quickResumePanelId: undefined, archivedAt: expect.any(Number) }])
    await cleanStaleAttachedChats(app.folder)
    await expect(fs.readFile(live.sessionFile!, 'utf8')).resolves.toBe(transcript)
    await expect(projectChats.loadChats(app.folder)).resolves.toEqual(archived)
    await screen.leave()
  })

  it('T-I-23.2.08 a chat started from a screen keeps answering after the screen leaves mid-answer; a screen that joins mid-answer gets the rest live, and the saved transcript holds the answer once', async () => {
    const app = await serverApp([{ steps: [{ type: 'message', text: LONG }], tokensPerSecond: 40 }])
    const first = await app.join()
    const created = await first.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: `cooperate-runtime://srv_screen1${app.folder}`, workspaceRoot: `cooperate-runtime://srv_screen1${app.folder}` }])
    expect(created).toEqual({ ok: true, value: { ok: true } })
    // The chat runs in the server's workspace, not the screen's (ids differ between the apps).
    expect(app.manager.callerForPanel('cate-direct:c1')).toMatchObject({ workspaceId: 'server-ws' })
    await expect(first.call('chat', 'prompt', ['cate-direct:c1', 'go'])).resolves.toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(chatEvents(first).some(e => e.event.type === 'message_update')).toBe(true), { timeout: 10_000 })

    // The screen leaves mid-answer (the laptop closes).
    await first.leave()
    const leftAt = Date.now()
    expect(app.manager.getLifecycle('cate-direct:c1')?.state).toBe('working')

    // A new screen joins while the answer is still coming and opens the same chat.
    const second = await app.join()
    await expect(second.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws-2', cwd: `cooperate-runtime://srv_screen2${app.folder}` }])).resolves.toEqual({ ok: true, value: { ok: true } })
    await app.pis[0].waitFor('agent_settled')
    expect(Date.now() - leftAt).toBeGreaterThan(0)
    await vi.waitFor(() => expect(chatEvents(second).some(e => e.event.type === 'agent_settled')).toBe(true), { timeout: 10_000 })

    // It is told the chat's state first, then gets the rest of the answer live.
    const seen = chatEvents(second)
    expect(seen[0].event).toMatchObject({ type: 'cate_agent_state', state: 'working' })
    const ends = seen.filter(e => e.event.type === 'message_end' && (e.event.message as { role?: string }).role === 'assistant')
    expect(ends).toHaveLength(1)
    expect(textOf(ends[0].event.message)).toBe(LONG)
    // The first screen got nothing after it left.
    expect(chatEvents(first).some(e => e.event.type === 'agent_settled')).toBe(false)

    // The server's record of the chat: the question and the whole answer, once each.
    const entries = await sessionEntries(app.manager, 'cate-direct:c1')
    expect(entries.map(entry => entry.role)).toEqual(['user', 'assistant'])
    expect(textOf(entries[1])).toBe(LONG)
    await second.leave()
  }, 60_000)

  it('T-I-23.2.08 a chat that finished with nobody joined is there, finished, for the next screen; a screen cannot reach a chat of another workspace', async () => {
    const app = await serverApp([{ steps: [{ type: 'message', text: 'all done' }] }])
    const first = await app.join()
    await first.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: app.folder }])
    await first.call('chat', 'prompt', ['cate-direct:c1', 'go'])
    await first.leave()
    await app.pis[0].waitFor('agent_settled')
    expect(app.manager.getLifecycle('cate-direct:c1')?.state).toBe('settled')

    const second = await app.join()
    await second.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: app.folder }])
    await vi.waitFor(() => expect(chatEvents(second)[0]?.event).toMatchObject({ type: 'cate_agent_state', state: 'settled' }))
    expect((await sessionEntries(app.manager, 'cate-direct:c1')).map(entry => entry.role)).toEqual(['user', 'assistant'])

    // Failure cases: an unknown method, a chat this screen's workspace doesn't hold.
    const unknown = await second.call('chat', 'eraseEverything', ['cate-direct:c1'])
    expect(unknown.ok).toBe(false)
    vi.spyOn(app.manager, 'callerForPanel').mockReturnValueOnce({ actorId: 'x', workspaceId: 'another-ws' })
    const other = await second.call('chat', 'getState', ['cate-direct:c1'])
    expect(other).toMatchObject({ ok: false, error: { code: 'not-found' } })
    await second.leave()
  }, 60_000)

  it('T-I-23.2.08 a joined screen removes later history of the server\'s chat and moves it to another panel: both reach the server\'s chat; a screen not showing it, or a chat that is gone, gets words with no id (GAP-008, GAP-009)', async () => {
    const app = await serverApp([{ steps: [{ type: 'message', text: 'first answer' }] }])
    const screen = await app.join()
    await screen.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: app.folder }])
    await screen.call('chat', 'prompt', ['cate-direct:c1', 'go'])
    await app.pis[0].waitFor('agent_settled')
    await vi.waitFor(() => expect(app.manager.getLifecycle('cate-direct:c1')?.state).toBe('settled'))
    const before = (await app.manager.getState('cate-direct:c1') as { sessionFile: string }).sessionFile
    // The cut copy of the chat (only its header line), as stageChatHistory writes it.
    const cutPath = before.replace(/\.jsonl$/, '-cut-test.jsonl')
    await fs.writeFile(cutPath, `${(await fs.readFile(before, 'utf8')).split('\n')[0]}\n`)
    const stage = vi.spyOn(truncateChat, 'stageChatHistory').mockResolvedValue({ path: cutPath, file: cutPath, messages: [], lastMessageAt: 1, rollback: async () => {} })
    const commit = vi.spyOn(projectChats, 'replaceProjectChatHistory').mockResolvedValue(true as never)
    cleanups.push(async () => { stage.mockRestore(); commit.mockRestore() })

    const cut = await screen.call('chat', 'truncateHistory', ['cate-direct:c1', 'entry-1', 'rev-1'])
    expect(cut).toMatchObject({ ok: true, value: { sessionFile: cutPath } })
    // The server's own chat now runs on the shortened history.
    expect((await app.manager.getState('cate-direct:c1') as { sessionFile: string }).sessionFile).toBe(cutPath)

    // Moved into another panel on the screen: the server's session records it; no window here claims it.
    vi.mocked(workspaceCateApi.claimCateAgentPanel).mockClear()
    await expect(screen.call('chat', 'setHostPanel', ['cate-direct:c1', 'panel-two'])).resolves.toEqual({ ok: true, value: true })
    expect(app.manager.callerForPanel('cate-direct:c1')).toMatchObject({ physicalPanelId: 'panel-two' })
    expect(workspaceCateApi.claimCateAgentPanel).not.toHaveBeenCalled()

    // Failure cases: a screen that doesn't show the chat, and a chat that is gone.
    const other = await app.join()
    const refused = await other.call('chat', 'truncateHistory', ['cate-direct:c1', 'entry-1', 'rev-1'])
    expect(refused.ok).toBe(false)
    const gone = await screen.call('chat', 'truncateHistory', ['cate-direct:none', 'entry-1', 'rev-1'])
    expect(gone.ok).toBe(false)
    for (const answer of [refused, gone]) expect(JSON.stringify(answer)).not.toMatch(/cate-direct|srv_|panel-two/)
    await other.leave()
    await screen.leave()
  }, 60_000)

  it('T-I-23.2.09 a question asked while nobody is joined waits; a sub-agent carries on; the next screen sees the question and its answer reaches the agent', async () => {
    const app = await serverApp([
      { steps: [{ type: 'tool', name: 'ask_user', args: { questions }, resultIncludes: '', then: 'finished' }], args: ['-e', path.resolve('src/agent/extensions/cooperate-ask-user/index.ts')] },
      { steps: [{ type: 'message', text: LONG }], tokensPerSecond: 60 },
    ])
    const first = await app.join()
    await first.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: app.folder }])
    await first.leave()
    // The chat is asked to go on by the server itself (a team result, a schedule): nobody is joined.
    await app.manager.prompt('cate-direct:c1', 'ask me')
    await vi.waitFor(() => expect(app.store.listAllPending()).toHaveLength(1), { timeout: 15_000 })
    expect(app.manager.getLifecycle('cate-direct:c1')).toMatchObject({ state: 'waiting' })

    // A sub-agent started meanwhile keeps working while the question waits.
    await app.manager.create({ panelId: 'worker', workspaceId: 'server-ws', cwd: app.pis[1].dir }, { id: 99, isDestroyed: () => false, send: () => {} })
    await app.manager.prompt('worker', 'work')
    await app.pis[1].waitFor('agent_settled')
    expect(app.manager.getLifecycle('worker')?.state).toBe('settled')
    expect(app.manager.getLifecycle('cate-direct:c1')).toMatchObject({ state: 'waiting' })
    const waiting = app.store.listAllPending()[0]

    // The next screen is shown what waits, as soon as it follows the server.
    const second = await app.join()
    await vi.waitFor(() => expect(second.events.some(event => event.channel === SERVE_QUESTIONS_EVENT
      && (event.args[0] as Interrupt[]).some(record => record.id === waiting.id))).toBe(true))
    expect((await second.call('questions', 'list', [])).ok && (await second.call('questions', 'list', [])) ).toMatchObject({ value: [{ id: waiting.id, source: 'ask_user' }] })

    // Failure cases: an answer to no question, an answer the question doesn't offer.
    await expect(second.call('questions', 'respond', [{ id: 'nope', resolution: 'accept' }])).resolves.toMatchObject({ ok: false, error: { code: 'not-pending' } })
    await expect(second.call('questions', 'respond', [{ id: waiting.id, resolution: 'reply' }])).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } })

    await expect(second.call('questions', 'respond', [{ id: waiting.id, resolution: 'accept', answer: { choices: [['Alpha']] } }])).resolves.toEqual({ ok: true, value: null })
    const result = await app.pis[0].waitFor('tool_execution_end')
    expect(JSON.stringify(result.result)).toContain('Alpha')
    expect(app.store.get(waiting.id)).toMatchObject({ state: 'answered', answeredBy: expect.stringMatching(/^screen:/) })
    await app.pis[0].waitFor('agent_settled')
    await vi.waitFor(() => expect(second.events.some(event => event.channel === SERVE_QUESTIONS_EVENT && (event.args[0] as Interrupt[]).length === 0)).toBe(true))
    await second.leave()
  }, 90_000)
})

describe('the browser-pictures trial passes through only under E2E (REQ-024 AC4, T-M-23.2.08)', () => {
  const screen = { screenId: 's1', slot: 1, name: 'laptop', kind: 'computer' as const, folder: '/w' }
  const noChats = {} as Parameters<typeof createScreenServices>[1]['chats']

  it('a trial handler gets the call and sends this screen its events', async () => {
    const services = createScreenServices(screen, {
      chats: noChats,
      workspaceFor: async folder => ({ id: 'w', rootPath: folder }),
      trial: () => async (method, args, emit) => { emit({ channel: SERVE_TRIAL_EVENT, args: [method, ...args] }); return 'done' },
    })
    const events: ServeEvent[] = []
    await services.subscribe(event => { if (event.channel === SERVE_TRIAL_EVENT) events.push(event) })
    await expect(services.call('trial', 'open', [1])).resolves.toEqual({ ok: true, value: 'done' })
    expect(events).toEqual([{ channel: SERVE_TRIAL_EVENT, args: ['open', 1] }])
  })

  it('with no handler (a real app) the trial service is unknown', async () => {
    const services = createScreenServices(screen, { chats: noChats, workspaceFor: async folder => ({ id: 'w', rootPath: folder }) })
    await expect(services.call('trial', 'open', [])).resolves.toMatchObject({ ok: false, error: { code: 'unknown' } })
  })
})

// Always-On Server Fixes REQ-006 AC4 (Test Plan §4.2.2):
// always-on-server-fixes
describe('T-U-23.3.07 a model-server change reaches every joined screen', () => {
  const noChats = {} as Parameters<typeof createScreenServices>[1]['chats']
  /** The server app's model servers: a save or remove runs the sync, which tells its listeners. */
  function serverModels() {
    const listeners = new Set<() => void>()
    const changed = () => { for (const listener of listeners) listener() }
    return {
      models: { list: async () => [], save: vi.fn(async () => changed()), remove: vi.fn(async () => changed()), lookup: vi.fn() },
      onModelsChanged: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      /** A save from the server's own Settings (not a screen). */
      changed,
      listeners,
    }
  }
  const screenOn = (id: string) => ({ screenId: id, slot: 1, name: id, kind: 'computer' as const, folder: '/w' })

  it('a save or remove from one screen, or from the server\'s own Settings, sends each screen the models event', async () => {
    const server = serverModels()
    const deps = { chats: noChats, workspaceFor: async (folder: string) => ({ id: 'w', rootPath: folder }), models: server.models as never, onModelsChanged: server.onModelsChanged }
    const first = createScreenServices(screenOn('s1'), deps)
    const second = createScreenServices(screenOn('s2'), deps)
    const events: Record<string, number> = { s1: 0, s2: 0 }
    await first.subscribe(event => { if (event.channel === AUTH_CHANGED) events.s1++ })
    await second.subscribe(event => { if (event.channel === AUTH_CHANGED) events.s2++ })

    await expect(first.call('models', 'save', [{ id: 'custom-openai-home', name: 'Home', baseUrl: 'http://10.0.0.2/v1', apiKey: '', models: [] }])).resolves.toMatchObject({ ok: true })
    expect(events).toEqual({ s1: 1, s2: 1 })
    await expect(second.call('models', 'remove', ['custom-openai-home'])).resolves.toMatchObject({ ok: true })
    expect(events).toEqual({ s1: 2, s2: 2 })
    server.changed()
    expect(events).toEqual({ s1: 3, s2: 3 })
  })

  it('a screen that left hears nothing more', async () => {
    const server = serverModels()
    const services = createScreenServices(screenOn('s1'), { chats: noChats, workspaceFor: async folder => ({ id: 'w', rootPath: folder }), models: server.models as never, onModelsChanged: server.onModelsChanged })
    await services.subscribe(() => {})
    expect(server.listeners.size).toBe(1)
    services.release?.()
    expect(server.listeners.size).toBe(0)
  })
})

// Always-On Server Fixes REQ-001 AC3, AC6 (Test Plan §4.1.1).
describe('T-U-23.3.01 the chat-list event goes to every screen of the folder, and to no other', () => {
  const noChats = {} as Parameters<typeof createScreenServices>[1]['chats']
  function serverChats() {
    const listeners = new Set<(rootPath: string) => void>()
    return {
      onChatsChanged: (listener: (rootPath: string) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      /** A save of `rootPath`'s chat list here (projectChatsStore's writes, whoever made them). */
      saved: (rootPath: string) => { for (const listener of listeners) listener(rootPath) },
      listeners,
    }
  }
  const screenOn = (id: string, folder: string) => ({ screenId: id, slot: 1, name: id, kind: 'computer' as const, folder })
  const deps = (chats: ReturnType<typeof serverChats>) => ({ chats: noChats, workspaceFor: async (folder: string) => ({ id: folder, rootPath: folder }), onChatsChanged: chats.onChatsChanged })
  const counted = async (services: ReturnType<typeof createScreenServices>) => {
    const seen = { count: 0 }
    await services.subscribe(event => { if (event.channel === SERVE_CHATS_EVENT) seen.count++ })
    return seen
  }

  // Each change goes through the server's real chat store (projectChatsStore) on a temporary
  // folder, as the server's window, its agent or a screen's save makes it; the store's own
  // watch (`subscribeChats`) tells the screens, as `joinServerWiring` wires it.
  describe('each change through the server\'s chat store', () => {
    const made: string[] = []
    beforeEach(() => { vi.mocked(runtimes.resolve).mockReturnValue({id:'local',file:chatFiles} as never) })
    afterEach(async () => { await Promise.all(made.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))) })
    const chat = (id: string, more: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, ...more })
    it('T-I-25.1.14 a joined archive is saved and both screens hear it', async () => {
      const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-server-')))
      made.push(folder)
      await projectChats.saveChats(folder, [chat('one')])
      const services = ['a','b'].map(id => createScreenServices(screenOn(id,folder), {
        chats: { ...noChats, isAttachedChatBusy: () => false }, workspaceFor: async () => ({ id:'ws',rootPath:folder }), onChatsChanged: projectChats.subscribeChats,
      }))
      try {
        const seen = await Promise.all(services.map(counted))
        await expect(services[0].call('chat','archive',['one'])).resolves.toMatchObject({ok:true,value:{ok:true}})
        await vi.waitFor(() => expect(seen.map(s=>s.count)).toEqual([1,1]))
        expect((await projectChats.loadChats(folder))[0].archivedAt).toBeGreaterThan(0)
      } finally { services.forEach(s=>s.release?.()) }
    })
    const changes: Array<[string, (folder: string, chats: Chat[]) => Promise<void>, (saved: Chat[]) => void]> = [
      ['a chat made at the server window', (folder, chats) => projectChats.saveChats(folder, [...chats, chat('new', { hostPanelId: 'panel-new' })]),
        saved => expect(saved.map(c => c.id)).toEqual(['one', 'new'])],
      ['a chat made by the agent', (folder, chats) => projectChats.saveChats(folder, [...chats, chat('worker', { workerManaged: true })]),
        saved => expect(saved.find(c => c.id === 'worker')?.workerManaged).toBe(true)],
      ['a chat made by another screen', async folder => {
        // The screen's save reaches the file through the back end; the server is told after it.
        const file = path.join(folder, PROJECT_DIR, 'chats.json')
        const list = JSON.parse(await fs.readFile(file, 'utf8')) as { chats: Chat[] }
        await fs.writeFile(file, JSON.stringify({ ...list, chats: [...list.chats, chat('screen')] }))
        projectChats.tellChatListChanged(folder)
      }, saved => expect(saved.map(c => c.id)).toEqual(['one', 'screen'])],
      ['a host move', (folder, chats) => projectChats.saveChats(folder, chats.map(c => ({ ...c, hostPanelId: 'panel-two' }))),
        saved => expect(saved[0].hostPanelId).toBe('panel-two')],
      ['a rename', (folder, chats) => projectChats.saveChats(folder, chats.map(c => ({ ...c, title: 'Renamed' }))),
        saved => expect(saved[0].title).toBe('Renamed')],
      ['a close', (folder, chats) => projectChats.saveChats(folder, chats.map(({ hostPanelId: _gone, ...c }) => c)),
        saved => expect(saved[0].hostPanelId).toBeUndefined()],
      ['T-I-26.1.01 choosing Shown and Wide', (folder, chats) => projectChats.saveChats(folder, chats.map(c => ({ ...c, view: { details: 'shown', width: 'wide' } }))),
        saved => expect(saved[0].view).toEqual({ details: 'shown', width: 'wide' })],
      ['a model change', (folder, chats) => projectChats.saveChats(folder, chats.map(c => ({ ...c, model: { provider: 'openai', model: 'gpt-4o-mini' } }))),
        saved => expect(saved[0].model).toMatchObject({ model: 'gpt-4o-mini' })],
    ]
    for (const [change, make, check] of changes) {
      it(`${change}: each screen of the folder hears it once; a screen of another folder hears nothing`, async () => {
        const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'chat-list-')))
        const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'chat-list-other-')))
        made.push(folder, elsewhere)
        await projectChats.saveChats(folder, [chat('one', { hostPanelId: 'panel-one' })])
        const storeDeps = { chats: noChats, workspaceFor: async (dir: string) => ({ id: dir, rootPath: dir }), onChatsChanged: (listener: (rootPath: string) => void) => projectChats.subscribeChats(listener) }
        const services = [screenOn('a', folder), screenOn('b', folder), screenOn('c', elsewhere)].map(screen => createScreenServices(screen, storeDeps))
        const [a, b, other] = await Promise.all(services.map(counted))
        try {
          await make(folder, await projectChats.loadChats(folder))
          await vi.waitFor(() => expect([a.count, b.count]).toEqual([1, 1]))
          check(await projectChats.loadChats(folder))
          await new Promise(resolve => setTimeout(resolve, 50))
          expect([a.count, b.count, other.count]).toEqual([1, 1, 0])
        } finally {
          for (const each of services) each.release?.()
        }
      })
    }
  })

  // REQ-001 AC1: the list reaches a screen before the server's session is registered, so a
  // screen that asked "is it running?" then asks again when the chat starts.
  it('a chat that starts running here tells each screen of its folder, and no other; a screen that left is no longer told', async () => {
    const starts = serverChats()
    const startDeps = { chats: noChats, workspaceFor: async (folder: string) => ({ id: folder, rootPath: folder }), onChatStarted: starts.onChatsChanged }
    const services = [screenOn('a', '/srv/project'), screenOn('b', '/srv/project'), screenOn('c', '/srv/other')].map(screen => createScreenServices(screen, startDeps))
    const [a, b, other] = await Promise.all(services.map(counted))
    starts.saved('/srv/project')
    await vi.waitFor(() => expect([a.count, b.count]).toEqual([1, 1]))
    expect(other.count).toBe(0)
    for (const each of services) each.release?.()
    expect(starts.listeners.size).toBe(0)
  })

  it('a server without the watch (an older server) sends nothing new, and a screen that left is no longer told', async () => {
    const chats = serverChats()
    const old = await counted(createScreenServices(screenOn('a', '/srv/project'), { chats: noChats, workspaceFor: async folder => ({ id: folder, rootPath: folder }) }))
    const services = createScreenServices(screenOn('b', '/srv/project'), deps(chats))
    await services.subscribe(() => {})
    chats.saved('/srv/project')
    expect(old.count).toBe(0)
    services.release?.()
    expect(chats.listeners.size).toBe(0)
  })
})

// Agent UI Redesign REQ-045, GAP-034: closing a joined screen's quick chat while it asks
// must reach the server's chat as a close, so the question is recorded as closed there.
describe('AUX-joined-close-cause a joined screen\'s stop reaches the server chat with its cause', () => {
  const screen = { screenId: 's1', slot: 1, name: 's1', kind: 'computer' as const, folder: '/w' }
  function servedWith() {
    const stop = vi.fn(async () => null)
    const chats = { callerForPanel: () => ({ workspaceId: 'w' }), stop, recordPersonAbort: vi.fn() } as unknown as Parameters<typeof createScreenServices>[1]['chats']
    const services = createScreenServices(screen, { chats, workspaceFor: async (folder: string) => ({ id: 'w', rootPath: folder }) })
    return { services, stop }
  }

  it('a close passes its cause to the server chat', async () => {
    const { services, stop } = servedWith()
    await expect(services.call('chat', 'stop', ['quick-1', 'close'])).resolves.toMatchObject({ ok: true })
    expect(stop).toHaveBeenCalledWith('quick-1', 'close')
  })

  it('a plain Stop, or an unknown cause, reaches it without one', async () => {
    const { services, stop } = servedWith()
    await services.call('chat', 'stop', ['quick-1'])
    await services.call('chat', 'stop', ['quick-1', 'something-else'])
    expect(stop.mock.calls).toEqual([['quick-1'], ['quick-1']])
  })
})

// Always-On Server Fixes REQ-022 (Test Plan §4.1): a terminal placed in a panel of a
// screen's folder (the server restoring its session after a restart) is told to that screen,
// so a panel there that rejoined before it follows it.
describe('T-U-23.3.30 a terminal placed in a panel is told to each screen of its folder', () => {
  const noChats = {} as Parameters<typeof createScreenServices>[1]['chats']
  const screenOn = (id: string, folder: string) => ({ screenId: id, slot: 1, name: id, kind: 'computer' as const, folder })

  it('each screen of the folder hears the panel id; another folder\'s screen hears nothing; a screen that left is no longer told', async () => {
    const hub = createTerminalHub()
    const deps = { chats: noChats, workspaceFor: async (folder: string) => ({ id: folder, rootPath: folder }), terminals: hub }
    const heard: Record<string, string[]> = { a: [], b: [], c: [] }
    const services = [screenOn('a', '/srv/project'), screenOn('b', '/srv/project'), screenOn('c', '/srv/other')].map(screen => createScreenServices(screen, deps))
    await Promise.all(services.map((each, i) => each.subscribe(event => {
      if (event.channel === SERVE_TERMINAL_PLACED_EVENT) heard['abc'[i]].push(String(event.args[0]))
    })))
    hub.place('pty-1', { folder: '/srv/project', panelId: 'panel-a' })
    expect(heard).toEqual({ a: ['panel-a'], b: ['panel-a'], c: [] })
    services[0].release?.()
    hub.place('pty-2', { folder: '/srv/project/', panelId: 'panel-b' })
    expect(heard).toEqual({ a: ['panel-a'], b: ['panel-a', 'panel-b'], c: [] })
    services[1].release?.()
    services[2].release?.()
  })

  it('a server with no terminals to tell (an older server) sends nothing', async () => {
    const hub = createTerminalHub()
    const services = createScreenServices(screenOn('a', '/srv/project'), { chats: noChats, workspaceFor: async folder => ({ id: folder, rootPath: folder }) })
    const heard: ServeEvent[] = []
    await services.subscribe(event => { if (event.channel === SERVE_TERMINAL_PLACED_EVENT) heard.push(event) })
    hub.place('pty-1', { folder: '/srv/project', panelId: 'panel-a' })
    expect(heard).toEqual([])
    services.release?.()
  })
})

// Always-On Server Fixes REQ-005 AC1, AC2 (Test Plan §4.2.1):
// always-on-server-fixes
// The keyed provider is OpenAI's entry pointed at a fake model server on 127.0.0.1 (the agent's
// models.json), so no request can reach a real service; its key is a made-up one in the agent's
// own auth.json, written only for AC2.
describe.skipIf(posixOnly)('T-I-23.3.06 a joined chat whose model\'s key the server lacks sends nothing, and sends on that model once the key is there', () => {
  const OPENAI = { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' as const }

  async function keyedApp() {
    const fake = await startFakeOpenAi()
    const config = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-keyed-'))
    const models = path.join(config, 'models.json')
    await fs.writeFile(models, JSON.stringify({ providers: { openai: { baseUrl: fake.baseUrl, api: 'openai-completions', models: [{ id: OPENAI.model }] } } }))
    vi.stubEnv('OPENAI_API_KEY', '')
    const app = await serverApp([{ steps: [{ type: 'message', text: 'the other model answered' }], configFiles: { 'models.json': models } }])
    // The server's own sign-ins: none for OpenAI until the key is saved.
    let saved = false
    Object.assign(fakeAuthManager, { connectionType: vi.fn(async (provider: string) => provider === 'openai' && saved ? 'api_key' : undefined) })
    cleanups.push(async () => { await fake.close(); await fs.rm(config, { recursive: true, force: true }); delete (fakeAuthManager as { connectionType?: unknown }).connectionType })
    const screen = await app.join()
    const root = `cooperate-runtime://srv_screen1${app.folder}`
    await expect(screen.call('chat', 'create', [{ panelId: 'cate-direct:c1', workspaceId: 'laptop-ws', cwd: root, workspaceRoot: root }])).resolves.toEqual({ ok: true, value: { ok: true } })
    const saveKey = async () => {
      saved = true
      await fs.writeFile(path.join(app.pis[0].agentDir, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'sk-made-up-for-tests' } }))
      await app.pis[0].client.refreshCredentials()
    }
    return { app, screen, fake, saveKey }
  }
  const asked = (screen: Screen) => chatEvents(screen).filter(e => e.event.type === 'agent_start' || e.event.type === 'message_start')

  it('the switch is refused as a missing key, the prompt is refused the same way, and no model is asked', async () => {
    const { app, screen, fake } = await keyedApp()
    const switched = await screen.call('chat', 'setModel', ['cate-direct:c1', OPENAI])
    expect(switched).toMatchObject({ ok: false, error: { code: 'authFailed' } })
    const refused = await screen.call('chat', 'prompt', ['cate-direct:c1', 'go'])
    expect(refused).toMatchObject({ ok: false, error: { code: 'authFailed' } })
    // Each refusal reaches the screen as the chat's error, with the composer held.
    const errors = chatEvents(screen).filter(e => e.event.type === 'error')
    expect(errors.map(e => [e.event.code, e.event.modelUnavailable])).toEqual([['authFailed', true], ['authFailed', true]])
    // Neither the chat's earlier model nor the chosen one was asked.
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(asked(screen)).toEqual([])
    expect(app.pis[0].wire.some(frame => frame.type === 'agent_start')).toBe(false)
    expect(fake.requests).toEqual([])
    await screen.leave()
  }, 60_000)

  it('a model the agent doesn\'t have at all is still "no longer available", and is held the same way', async () => {
    const { screen, fake } = await keyedApp()
    await expect(screen.call('chat', 'setModel', ['cate-direct:c1', { provider: 'custom-openai-lab', model: 'gone-model', method: 'custom' }])).resolves
      .toMatchObject({ ok: false, error: { code: 'modelGone' } })
    await expect(screen.call('chat', 'prompt', ['cate-direct:c1', 'go'])).resolves.toMatchObject({ ok: false, error: { code: 'modelGone' } })
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(asked(screen)).toEqual([])
    expect(fake.requests).toEqual([])
    await screen.leave()
  }, 60_000)

  it('once the key is saved there, the chosen model is set and the prompt goes to it, never to the other model', async () => {
    const { screen, fake, saveKey } = await keyedApp()
    await expect(screen.call('chat', 'setModel', ['cate-direct:c1', OPENAI])).resolves.toMatchObject({ ok: false })
    await saveKey()
    await expect(screen.call('chat', 'setModel', ['cate-direct:c1', OPENAI])).resolves.toEqual({ ok: true, value: null })
    await expect(screen.call('chat', 'prompt', ['cate-direct:c1', 'go'])).resolves.toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(chatEvents(screen).some(e => e.event.type === 'agent_settled')).toBe(true), { timeout: 15_000 })
    expect(fake.requests.map(request => request.body.model)).toEqual([OPENAI.model])
    const answer = chatEvents(screen).filter(e => e.event.type === 'message_end' && (e.event.message as { role?: string }).role === 'assistant')
    expect(answer.map(e => textOf(e.event.message))).toEqual(['custom provider works'])
    await screen.leave()
  }, 60_000)

  it('once the key is saved there, the next prompt asks the refused switch again by itself and goes to the chosen model', async () => {
    const { screen, fake, saveKey } = await keyedApp()
    await expect(screen.call('chat', 'setModel', ['cate-direct:c1', OPENAI])).resolves.toMatchObject({ ok: false, error: { code: 'authFailed' } })
    await saveKey()
    await expect(screen.call('chat', 'prompt', ['cate-direct:c1', 'go'])).resolves.toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(chatEvents(screen).some(e => e.event.type === 'agent_settled')).toBe(true), { timeout: 15_000 })
    expect(fake.requests.map(request => request.body.model)).toEqual([OPENAI.model])
    // The screen sees the initial model and the model accepted when the prompt retries the switch.
    expect(chatEvents(screen).filter(e => e.event.type === 'cate_model_changed').map(e => e.event.model)).toEqual([
      { provider: 'faux', model: 'faux-1' },
      OPENAI,
    ])
    await screen.leave()
  }, 60_000)
})

// Always-On Server Fixes REQ-001 AC1, AC2, AC6 (Test Plan §4.1.1):
// always-on-server-fixes
// Screen A makes the chat as the joining app does: it writes the folder's chat list through the
// back end, then starts the chat on the server. Screen B only listens, then opens what its list shows.
describe.skipIf(posixOnly)('T-I-23.3.01 a chat started for one screen\'s panel reaches another screen of the folder, live, once', () => {
  const PANEL = 'cate-direct:c1'
  const toolCalls = (screen: Screen) => chatEvents(screen).filter(e => e.event.type === 'tool_execution_end')
  const answers = (screen: Screen) => chatEvents(screen).filter(e => e.event.type === 'message_end' && (e.event.message as { role?: string }).role === 'assistant')
  const listEvents = (screen: Screen) => screen.events.filter(event => event.channel === SERVE_CHATS_EVENT).length
  /** Screen A's new chat in the folder's list, written through the back end as projectChatsStore's remote save does. */
  async function writeList(screen: Screen, folder: string) {
    const dir = path.join(folder, PROJECT_DIR)
    await fs.mkdir(dir, { recursive: true })
    const chat = { id: 'c1', title: 'New chat', titleIsDefault: true, createdAt: 1, updatedAt: 1, hostPanelId: PANEL }
    await screen.runtime.file.writeFile(path.join(dir, 'chats.json'), `${JSON.stringify({ version: 1, chats: [chat] }, null, 2)}\n`)
  }

  it('B hears the list change, opens the chat, and gets the reply and its tool call once each', async () => {
    const app = await serverApp([{ steps: [{ type: 'read', path: 'notes.md', then: 'made-up notes' }], tokensPerSecond: 80 }])
    await fs.writeFile(path.join(app.folder, 'notes.md'), '# made-up notes\n')
    const a = await app.join()
    const b = await app.join()
    await writeList(a, app.folder)
    await expect(a.call('chat', 'create', [{ panelId: PANEL, workspaceId: 'laptop-ws', cwd: app.folder }])).resolves.toEqual({ ok: true, value: { ok: true } })
    // B's relay is told the folder's list changed (the joining side reads it again, PROJECT_CHATS_CHANGED).
    await vi.waitFor(() => expect(listEvents(b)).toBeGreaterThan(0), { timeout: 5_000 })
    // B opens the chat its list now shows; a list reload makes its panel open it again.
    for (let i = 0; i < 2; i++) await expect(b.call('chat', 'create', [{ panelId: PANEL, workspaceId: 'laptop-ws-2', cwd: app.folder }])).resolves.toEqual({ ok: true, value: { ok: true } })
    await expect(a.call('chat', 'prompt', [PANEL, 'read the notes'])).resolves.toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(chatEvents(b).some(e => e.event.type === 'agent_settled')).toBe(true), { timeout: 15_000 })
    // Streamed to B while it came: deltas before the end.
    const types = chatEvents(b).map(e => e.event.type)
    expect(types.indexOf('message_update')).toBeGreaterThan(-1)
    expect(types.lastIndexOf('message_update')).toBeLessThan(types.lastIndexOf('message_end'))
    // Once each, on both screens: one tool call, one final answer.
    for (const screen of [a, b]) {
      expect(toolCalls(screen)).toHaveLength(1)
      expect(toolCalls(screen)[0].event).toMatchObject({ toolName: 'read', isError: false })
      expect(answers(screen).map(e => textOf(e.event.message)).filter(Boolean)).toEqual(['tool-result-observed:made-up notes'])
      expect(chatEvents(screen).filter(e => e.event.type === 'agent_settled')).toHaveLength(1)
    }
    await a.leave()
    await b.leave()
  }, 60_000)

  it('a screen\'s write of another file, or of a chats.json outside the project folder, tells no screen', async () => {
    const app = await serverApp([{ steps: [{ type: 'message', text: 'unused' }] }])
    const a = await app.join()
    const b = await app.join()
    const settled = () => new Promise(resolve => setTimeout(resolve, 300))
    await settled()
    const before = listEvents(b)
    await fs.mkdir(path.join(app.folder, PROJECT_DIR), { recursive: true })
    await a.runtime.file.writeFile(path.join(app.folder, PROJECT_DIR, 'notes.json'), '{}')
    await a.runtime.file.writeFile(path.join(app.folder, 'chats.json'), '{}')
    await settled()
    expect(listEvents(b)).toBe(before)
    await a.leave()
    await b.leave()
  }, 30_000)
})
