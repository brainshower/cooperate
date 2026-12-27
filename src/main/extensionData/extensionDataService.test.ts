// Extension data service — workspace data and installed extension IPC
// Test Plans: extensions §4, extension-import-export §2
// NO-TRACE: Additional host and workspace integration regressions.
// The service that wires extension data and the extension commands to the app:
// real item stores on temp folders, the real installed list and interrupt
// store; windows, panels and the remote runtime are stand-ins.
import fs from 'fs'
import { createExtensionTransfer } from '../extensions/extensionTransfer'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  userData: '', workspaces: {} as Record<string, string>, panels: [] as Array<Record<string, unknown>>, sent: [] as Array<{ channel: string; payload: any }>,
  broadcasts: [] as Array<{ channel: string; payload: any }>, handlers: new Map<string, (...args: any[]) => unknown>(), listeners: new Map<string, (...args: any[]) => unknown>(),
  actors: new Map<string, { id: string; displayName: string; kind: 'agent'; color: string }>(), interrupts: null as any, notified: [] as any[],
  window: { id: 1, webContents: { id: 10 } } as { id: number; webContents: { id: number } } | undefined, actorEnded: [] as Array<(actor: { id: string }) => void>, remoteHost: null as any, remoteVcs: null as any, chatSessions: new Set<string>(),
}))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => name === 'temp' ? os.tmpdir() : world.userData },
  dialog: { showSaveDialog: vi.fn(async () => ({ canceled: true })), showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => { world.handlers.set(channel, handler) }, on: (channel: string, listener: (...args: any[]) => unknown) => { world.listeners.set(channel, listener) } },
  nativeTheme: { shouldUseDarkColors: true },
  BrowserWindow: vi.fn(),
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({ activeThemeId: 'cooperate-dark', customThemes: [] }), getSetting: () => [] }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => world.workspaces[id] ? { id, rootPath: world.workspaces[id] } : undefined }))
vi.mock('../windowRegistry', () => ({
  broadcastToAll: (channel: string, payload: unknown) => { world.broadcasts.push({ channel, payload }) },
  getActiveMainWindow: () => world.window, getWindow: () => world.window, windowFromEvent: (event: { window?: unknown }) => event?.window,
  sendToWindow: (_id: number, channel: string, payload: unknown) => { world.sent.push({ channel, payload }) },
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => world.panels, subscribeWindowPanelRemoved: () => () => {}, subscribeWindowPanels: () => () => {} }))
// The window showing the workspace is the stand-in window, when there is one; with none, the
// item's panel goes into the workspace's layout (recorded here).
const layoutOpens = vi.hoisted(() => ({ placed: [] as Array<{ workspaceId: string; viewer: unknown; options: unknown }> }))
vi.mock('../workspaceModel/viewerOpen', () => ({
  windowShowingWorkspace: () => world.window,
  openViewerInLayout: async (workspaceId: string, viewer: unknown, options: unknown) => {
    layoutOpens.placed.push({ workspaceId, viewer, options })
    return { panelId: `layout-${layoutOpens.placed.length}`, alreadyOpen: false }
  },
}))
vi.mock('../actorStore', () => ({ actorStore: {
  getActor: (id: string) => world.actors.get(id), actorForSession: () => undefined,
  onActorEnded: (listener: (actor: { id: string }) => void) => { world.actorEnded.push(listener); return () => {} },
} }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ id: 'srv_test', file: world.remoteHost, vcs: world.remoteVcs }) } }))
// Always-On Server GAP-032: the workspace 'joined' is joined to a server app; 'remote' is a back end of its own.
vi.mock('../serve/joinedWorkspace', () => ({ workspaceJoinedToServerApp: (id: string) => id === 'joined' }))
// Always-On Server REQ-030 (mirroring step 5): 'joined' is served by its server's `extensions` service
// when `served.on`; its stand-ins record what goes to the server.
const served = vi.hoisted(() => ({
  on: false,
  item: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: 'itm_5e4e01', name: 'Server board', extension: 'server-only' })),
  items: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => [{ id: 'itm_5e4e01' }]),
  action: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true })),
  linkTarget: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
}))
vi.mock('../serve/joinedExtensions', () => ({
  servesItems: (id: string) => served.on && id === 'joined',
  itemOnServer: served.item, itemsOnServer: served.items, linkTargetOnServer: served.linkTarget,
  itemActionOnServer: async (request: unknown, nudge?: () => void) => {
    const answer = await served.action(request) as { error?: string }
    if (answer?.error === 'not-in-control') nudge?.()
    return answer
  },
}))
vi.mock('../runtime/withFileAccess', () => ({ withFileAccess: (runtime: unknown) => runtime }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => world.interrupts, notifyParticipationResult: vi.fn(async (record: unknown) => { world.notified.push(record) }) }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { hasActorSession: (id: string) => world.chatSessions.has(id), wakeActor: vi.fn(), deliverActorMessage: vi.fn(), subscribeLifecycle: () => () => {} } }))
vi.mock('../extensions/ExtensionManager', () => ({ extensionManager: { extensionCodeChanged: vi.fn(async () => {}), extensionNameChanged: vi.fn(async () => {}) } }))
vi.mock('../extensions/ExtensionServerManager', () => ({ extensionServerManager: { stopForExtension: vi.fn(async () => {}), getState: () => 'CRASHED' } }))
vi.mock('../extensions/proxyServer', () => ({ getProxyUrlFor: vi.fn(async () => null) }))
// The off-screen render itself is extensionScreenshot.test.ts's; here it is whatever the test does while it runs.
const rendering = vi.hoisted(() => ({ during: null as null | (() => Promise<void>) }))
const focusOffers = vi.hoisted(() => ({
  offerFocusedPanelAction: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
  offerPanelActionToWindow: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
}))
vi.mock('../extensions/extensionHostHandlers', () => focusOffers)
vi.mock('../extensions/extensionScreenshot', async importOriginal => ({
  ...await importOriginal<typeof import('../extensions/extensionScreenshot')>(),
  renderExtensionScreenshot: vi.fn(async (request: { outPath: string; width: number }) => { await rendering.during?.(); return { path: request.outPath, width: request.width, height: 800, errors: [], loadFailures: [], outline: '', timedOut: false } }),
}))

import { DASHBOARD_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, SERVER_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { EXTENSION_APPROVAL_ANSWER, EXTENSION_EDIT, EXTENSION_REMOVE, EXTENSION_ITEM_ACTION, EXTENSION_ITEMS, EXTENSION_OPEN_REPLY, EXTENSION_OPEN_REQUEST, EXTENSION_FRAME_TARGET, EXTENSION_PANEL_RELOAD, EXTENSION_PANEL_RELOAD_REPLY, EXTENSIONS_CHANGED, EXTENSION_ITEMS_CHANGED, CATE_HOST_THEME_SYNC, EXTENSION_PANEL_LOG, EXTENSION_SOURCE_UNDO } from '../../shared/ipc-channels'
import { createAgentExtensions, type AgentExtensions } from '../extensions/agentExtensions'
import { resetInstalledExtensions, setApprovalRequests } from '../extensions/installedExtensions'
import { extensionChangeNotes, noteExtensionChanges } from '../extensions/extensionChangeNotes'
import { writeExtensionFolder } from '../extensions/__fixtures__/extensionFolder'
import { recordPersistentGrant } from '../grantedPathStore'
import { clearPanelSubscribers, subscribePanel } from '../extensions/panelEvents'
import { extensionLogs } from '../extensions/extensionLogs'
import { createInterruptStore } from '../interrupts/interruptStore'
import { resolveJoinRequest } from '../interrupts/participation'
import {
  applyItemJoinApproval, closeWorkspaceItems, getWorkspaceItems, hasItemJoinMembership, registerExtensionDataHandlers, runDataHostOperation,
  extensionCatalogue, itemJoinRefused, runExtensionHostOperation, runPanelHostOperation, validateItemJoinApproval, type ExtensionHostCaller,
  upgradeExtensionItems, getWorkspaceData, setScreenPanelItem, itemActionForScreen, itemForScreen, itemsForScreen, linkTargetForScreen, openJoinedRecordLink,
  SCREEN_RELOAD_TIMEOUT_MS,
} from './extensionDataService'
import { NOTES_UPGRADE, folderSnapshot } from './testWorkspace'
import { resetAgentDrawingForTests, windowChangeOrigin } from '../workspaceModel/agentDrawing'
import { BRAND } from '../../shared/brand'
import { englishT } from '../../shared/i18n'
import { Value } from 'typebox/value'
import { DATA_COMMANDS } from '../../shared/dataCommands'
import { commandParameters } from '../../agent/extensions/cooperate-data/index'
import { appTempFolder } from '../../shared/appTempFolder'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

let root: string
let registry: AgentExtensions
const BUILDER = { id: 'agent:builder', displayName: 'Builder', kind: 'agent' as const, color: '#111111' }
const OTHER = { id: 'agent:other', displayName: 'Contract review', kind: 'agent' as const, color: '#222222' }
const chat = (actor = BUILDER, extra: Partial<ExtensionHostCaller> = {}): ExtensionHostCaller => ({ workspaceId: 'ws', caller: 'cate-agent', actor, panelId: 'chat-panel', ...extra })
const terminal = (actor = OTHER): ExtensionHostCaller => ({ workspaceId: 'ws', caller: 'terminal', actor })
const panel = (extensionId: string, panelId = 'ext-panel', workspaceId = 'ws'): ExtensionHostCaller => ({ workspaceId, caller: 'extension', extensionId, panelId })
const app = (id: string) => path.join(root, `home/${TEST_PROJECT_DIR}/apps`, id)

/** Install a fixture as the building chat, answering Install; `ready` also shows it. */
async function install(manifest: { id: string }, ready = true, files: Record<string, string> = {}) {
  const result = await runExtensionHostOperation(chat(), 'add', { folder: writeExtensionFolder(app(manifest.id), manifest, files) }) as { status: string; requestId?: string }
  if (result.status === 'pending') await registry.answerApproval(result.requestId!, 'install')
  if (ready) registry.noteChatSettled(BUILDER.id)
}
/** The renderer's side of an open request: a new panel, or the one already showing the item. */
function answerOpens() {
  let count = 0
  const timer = setInterval(() => {
    const request = world.sent.find(sent => sent.channel === EXTENSION_OPEN_REQUEST && !sent.payload.answered)
    if (!request) return
    request.payload.answered = true
    const existing = world.panels.find(open => open.extensionItemId === request.payload.itemId)
    const panelId = (existing?.panelId as string | undefined) ?? `pnl_${++count}`
    if (!existing) world.panels.push({ panelId, workspaceId: request.payload.workspaceId, type: 'extension', extensionId: request.payload.extensionId, extensionItemId: request.payload.itemId, ownerWindowId: 1 })
    world.listeners.get(EXTENSION_OPEN_REPLY)!({}, {
      requestId: request.payload.requestId, panelId, alreadyOpen: !!existing,
      ...(request.payload.focus ? { focused: true } : {}),
      ...(request.payload.fit ? { fit: { status: 'fitted', capped: true } } : {}),
    })
  }, 5)
  return () => clearInterval(timer)
}
let stopAnswering: () => void

beforeEach(async () => {
  focusOffers.offerFocusedPanelAction.mockReset().mockResolvedValue(null)
  focusOffers.offerPanelActionToWindow.mockReset().mockResolvedValue(null)
  root = fs.realpathSync(makeTestTemp('ext-service-'))
  Object.assign(world, { userData: path.join(root, 'userData'), workspaces: { ws: path.join(root, 'ws'), remote: `cooperate-runtime://srv_test${path.join(root, 'remote')}` }, panels: [], sent: [], broadcasts: [], notified: [], window: { id: 1, webContents: { id: 10 } }, actorEnded: [] })
  layoutOpens.placed.length = 0
  resetAgentDrawingForTests()
  world.handlers.clear(); world.listeners.clear(); world.chatSessions = new Set([BUILDER.id])
  world.actors = new Map([[BUILDER.id, BUILDER], [OTHER.id, OTHER]])
  fs.mkdirSync(path.join(root, 'ws'), { recursive: true }); fs.mkdirSync(path.join(root, 'remote'), { recursive: true })
  world.interrupts = createInterruptStore({ userData: world.userData })
  world.remoteHost = {
    readFile: (file: string) => fsp.readFile(file, 'utf8'), readBinary: (file: string) => fsp.readFile(file),
    writeFile: async (file: string, content: string) => { await fsp.writeFile(file, content); return file }, writeBinary: async (file: string, data: Buffer) => { await fsp.writeFile(file, data); return file },
    readDir: async (dir: string) => (await fsp.readdir(dir, { withFileTypes: true })).map(entry => ({ name: entry.name, isDirectory: entry.isDirectory() })),
    stat: async (file: string) => { const stat = await fsp.stat(file); return { isDirectory: stat.isDirectory(), isFile: stat.isFile() } },
    remove: (file: string) => fsp.rm(file, { recursive: true }), rename: async (from: string, to: string) => { await fsp.rename(from, to); return to },
    mkdir: async (dir: string) => { await fsp.mkdir(dir, { recursive: true }) }, watch: () => () => {},
  }
  // The remote host's git: a folder is a repository when it holds a `.git`.
  world.remoteVcs = {
    isRepo: async (dir: string) => fs.existsSync(path.join(dir, '.git')),
    monitorStatus: async () => ({ branch: null, dirty: false, branches: [] }),
  }
  registry = createAgentExtensions({ dir: path.join(world.userData, 'extensions'), home: path.join(root, 'home'),
    openApprovalRequest: approval => approvalRows?.open(approval), closeApprovalRequest: (id, outcome) => approvalRows?.close(id, outcome),
    // As the app wires it (installedExtensions.ts): a replace looks at the extension's items again.
    upgradeItems: id => upgradeExtensionItems(id) })
  resetInstalledExtensions(registry)
  clearPanelSubscribers(); extensionLogs.clear()
  registerExtensionDataHandlers()
  await new Promise(resolve => setTimeout(resolve, 0))
  stopAnswering = answerOpens()
})
let approvalRows: Parameters<typeof setApprovalRequests>[0] | null = null
vi.mock('../extensions/installedExtensions', async importOriginal => {
  const original = await importOriginal<typeof import('../extensions/installedExtensions')>()
  return { ...original, setApprovalRequests: (rows: Parameters<typeof setApprovalRequests>[0]) => { approvalRows = rows } }
})
afterEach(async () => {
  stopAnswering()
  await closeWorkspaceItems('ws'); await closeWorkspaceItems('remote')
  fs.rmSync(root, { recursive: true, force: true })
})

async function newBoard(name = 'Vendor renewal', host = chat()) {
  return (await runDataHostOperation(host, 'new', { extension: 'notes-fixture', name }) as { item: { id: string; name: string } }).item
}

describe('extension commands', () => {
  async function installFileSources() {
    const source = { title: 'Customers', meaning: 'customers', kind: 'spreadsheet', formats: ['csv'], access: 'read', contract: 'contacts.json' }
    const contract = { format: 'csv', delimiter: ',', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } }
    await install({ ...NOTES_MANIFEST, sources: { customers: source, suppliers: { ...source, title: 'Suppliers', meaning: 'suppliers' } } } as typeof NOTES_MANIFEST,
      true, { 'contacts.json': JSON.stringify(contract) })
  }

  async function installNativeGroup() {
    const action = {title:'Add a group',description:'Adds a group to this board.',access:'write',uses:['group'],returns:{type:'nothing',meaning:'The group is saved.'},examples:[
      {meaning:'Add a group',input:{},expect:'ok',then:[{added:{name:'From an action'},in:'group'}]}
    ]}
    await install({...NOTES_MANIFEST,actions:{'add-group':action}} as typeof NOTES_MANIFEST,true,{
      'actions.mjs':"export default {'add-group':()=>({plan:{group:[{op:'add',id:'native-entry',fields:{name:'From an action'}}]}})}"
    })
  }

  it('T-U-106 lets ordinary data commands read and edit an action record; its history and guarded undo use the same id', async () => {
    await installNativeGroup()
    const board=await newBoard()
    const call=(action:string,input:Record<string,unknown>={})=>runExtensionHostOperation(chat(),'call',{extension:'notes-fixture',item:board.id,action,input})
    const result=await call('add-group') as {change:string}
    expect(result).toMatchObject({ok:true,changed:['group:native-entry']})
    const record={item:board.id,record:'native-entry'}
    expect(await runDataHostOperation(chat(),'read',record)).toMatchObject({id:'native-entry',kind:'group',fields:{name:'From an action'}})
    expect(await runDataHostOperation(chat(),'edit',{...record,set:{name:'Edited via data'}})).not.toHaveProperty('ok',false)
    expect(await call('undo',{change:result.change})).toMatchObject({code:'changed-since'})
    expect(await runDataHostOperation(chat(),'read',record)).toMatchObject({fields:{name:'Edited via data'}})
    const history=await runDataHostOperation(chat(),'history',record) as {entries:Array<{change?:string}>}
    expect(history.entries).toStrictEqual(expect.arrayContaining([expect.objectContaining({change:result.change,changes:[{action:'add',kind:'group',record:'native-entry'}]})]))
  })

  it('T-U-016 refuses source and undo requests that come from no window, naming where to act', async () => {
    await installFileSources()
    const board = await newBoard()
    const fromNowhere = (request: Record<string, unknown>) => world.handlers.get(EXTENSION_ITEM_ACTION)!({}, { workspaceId: 'ws', itemId: board.id, sourceId: 'customers', ...request })
    const expected: Array<[Record<string, unknown>, string]> = [
      [{ action: 'undoSourceChange', change: 'ch_0000000000000000' }, englishT('extensions:dataRefusals.undoIn')],
      [{ action: 'refreshSources' }, englishT('extensions:dataRefusals.refreshIn')],
      [{ action: 'serverQuestionChoices' }, englishT('extensions:dataRefusals.chooseServerIn')],
      [{ action: 'mcpChoices' }, englishT('extensions:dataRefusals.chooseServerIn')],
      [{ action: 'connectMcpSource' }, englishT('extensions:dataRefusals.chooseServerIn')],
      [{ action: 'connectSource' }, englishT('extensions:dataRefusals.chooseSourcesIn')],
      [{ action: 'switchToLookAlikeSheet', sheet: 'Contacts Dec 2026' }, englishT('extensions:dataRefusals.chooseSourcesIn')],
      [{ action: 'keepSheet', sheet: 'Contacts Dec 2026' }, englishT('extensions:dataRefusals.chooseSourcesIn')],
    ]
    for (const [request, message] of expected) expect(await fromNowhere(request)).toStrictEqual({ ok: false, code: 'bad-args', message })
    // From a window, a sheet never offered is refused with its reason (T-U-159).
    expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: world.window }, { workspaceId: 'ws', itemId: board.id, sourceId: 'customers', action: 'switchToLookAlikeSheet', sheet: 'Contacts Dec 2026' }))
      .toStrictEqual({ ok: false, code: 'bad-args', message: englishT('extensions:itemSources.lookAlikeNotOffered', { sheet: 'Contacts Dec 2026', title: 'Customers' }) })
    expect(await runDataHostOperation(panel('notes-fixture'), 'set', { item: board.id, sources: {} })).toMatchObject({ ok: false, code: 'bad-args', message: englishT('extensions:dataRefusals.chooseFilesIn') })
  })

  it('T-U-075 preserves the completed change and its server acknowledgement if refreshing the panel fails',async()=>{
    await installNativeGroup()
    const board=await newBoard()
    const items=await getWorkspaceItems('ws')
    const action=await import('../actions/workspaceAction')
    const reply={ok:true as const,action:'add-group',changed:['remote:send'],change:'server_1234567890abcdef',undoable:false,
      serverChanges:['remote:send'],message:'Changes made on the server cannot be undone here.'}
    const completed=vi.spyOn(action,'workspaceAction').mockResolvedValueOnce(reply)
    const notification=vi.spyOn(items,'clearSourceNotice').mockImplementationOnce(()=>{throw Error('Notification failed.')})
    try{
      const result=await runExtensionHostOperation(chat(),'call',{extension:'notes-fixture',item:board.id,action:'add-group'})
      expect(result).toMatchObject({...reply,message:'Changes made on the server cannot be undone here. '+englishT('extensions:actionCalls.savedRefresh')})
      expect(completed).toHaveBeenCalledTimes(1)
      expect(notification).toHaveBeenCalledOnce()
    }finally{completed.mockRestore();notification.mockRestore()}
  })

  it('connects a server source the user chose in the agent\'s server question, from the data_new tool\'s own arguments', async () => {
    const crm = { kind: 'mcp', title: 'Contacts', meaning: 'the people we work with', access: 'read', tools: { read: ['list_people'] } }
    await install({ ...NOTES_MANIFEST, sources: { crm } } as typeof NOTES_MANIFEST)
    const chosen = { serverId: 'srv_contacts', dataset: 'people', access: 'read' }
    const question = { actor: BUILDER, workspaceId: 'ws', source: 'ask_user', state: 'answered', resolution: 'accept', resolvedAt: 5,
      payload: { questions: [{ text: 'Which contacts?', serverSource: { ...crm, sourceId: 'crm', extensionTitle: 'Notes Fixture' } }] },
      answer: { choices: [[JSON.stringify(chosen)]] } }
    const store = world.interrupts
    world.interrupts = { ...store, list: () => [question] }
    const items = await getWorkspaceItems('ws')
    const connect = vi.spyOn(items, 'connectMcpSource').mockResolvedValue(undefined as never)
    try {
      const parameters = commandParameters(DATA_COMMANDS.new)
      const args = { extension: 'notes-fixture', name: 'Clients', sources: { crm: { serverId: 'srv_contacts', dataset: 'people' } } }
      expect(Value.Check(parameters, args)).toBe(true)
      const made = await runDataHostOperation(chat(), 'new', args) as { item: { id: string } }
      expect(connect).toHaveBeenCalledWith(made.item.id, 'crm', chosen)
      // Another server or data than the user chose is refused, and nothing is connected.
      const other = { extension: 'notes-fixture', name: 'Others', sources: { crm: { serverId: 'srv_contacts', dataset: 'companies' } } }
      expect(Value.Check(parameters, other)).toBe(true)
      expect(await runDataHostOperation(chat(), 'new', other)).toMatchObject({ ok: false, code: 'approval-required' })
      expect(connect).toHaveBeenCalledTimes(1)
    } finally { connect.mockRestore(); world.interrupts = store }
  })

  it('reads a source contract only from inside the installed extension: a contract symlinked outside it is not read', async () => {
    const source = { title: 'Customers', meaning: 'customers', kind: 'spreadsheet', formats: ['csv'], access: 'read', contract: 'contacts.json' }
    const contract = { format: 'csv', delimiter: ',', identifier: 'email', fields: { email: { column: 'Email', type: 'text' } } }
    const greet = { title: 'Greet', description: 'Greets a customer.', access: 'read', uses: ['customers'], inputs: { who: { type: 'record', in: 'customers', meaning: 'Who to greet', required: true } },
      returns: { type: 'nothing', meaning: 'Nothing.' } }
    await install({ ...NOTES_MANIFEST, sources: { customers: source }, actions: { greet } } as typeof NOTES_MANIFEST, true, { 'contacts.json': JSON.stringify(contract) })
    const usage = async () => (await runExtensionHostOperation(chat(), 'describe', { extension: 'notes-fixture', action: 'greet' }) as { usage: string }).usage
    const read = () => extensionCatalogue.get('notes-fixture')!.readSourceContract!('contacts.json')
    expect(await usage()).toBe('greet --who <email>')
    expect(JSON.parse((await read())!)).toStrictEqual(contract)
    const installed = path.join(await registry.ensureCode(registry.installed('notes-fixture')!), 'contacts.json')
    const outside = path.join(root, 'private.json')
    await fsp.writeFile(outside, JSON.stringify({ ...contract, identifier: 'secret' }))
    await fsp.rm(installed)
    await fsp.symlink(outside, installed)
    expect(await usage()).toBe('greet --who <id>')
    expect(await read()).toBeNull()
  })

  it('T-U-014 refuses an unchosen file from an agent and the terminal before creating an item', async () => {
    await installFileSources()
    const unchosen = path.join(root, 'private.csv')
    await fsp.writeFile(unchosen, 'private')
    const items = await getWorkspaceItems('ws')
    for (const host of [chat(), terminal(BUILDER)]) {
      const result = await runDataHostOperation(host, 'new', { extension: 'notes-fixture', name: 'Private', sources: { customers: unchosen } })
      expect(result).toMatchObject({ ok: false, code: 'approval-required', message: expect.stringContaining('choose Customers') })
    }
    expect(await items.listViews('notes-fixture')).toHaveLength(0)
    expect(await fsp.readFile(unchosen, 'utf8')).toBe('private')
  })

  async function refreshFixture() {
    await installFileSources()
    const board = await newBoard()
    const items = await getWorkspaceItems('ws')
    const opened = await runExtensionHostOperation(chat(), 'open', { target: board.id }) as { panelId: string }
    const files = { customers: path.join(root, 'customers.csv'), suppliers: path.join(root, 'suppliers.csv') }
    for (const [source, file] of Object.entries(files)) {
      await fsp.writeFile(file, 'ID,Name\none,Initial\n')
      await recordPersistentGrant(file)
      await items.connectSource(board.id, source, file, 'read')
    }
    const events: Array<{payload:{sources:unknown}}> = []
    subscribePanel({ wc: { send: (_channel: string, event: typeof events[number]) => events.push(event), isDestroyed: () => false } as never,
      extensionId: 'notes-fixture', workspaceId: 'ws', panelId: opened.panelId, topic: 'data.change' })
    const refresh = (host: ExtensionHostCaller) => runExtensionHostOperation(host, 'call', { extension: 'notes-fixture', item: board.id, action: 'refresh' })
    return { board, items, opened, files, events, refresh }
  }

  it('T-U-084 refresh re-reads every source of the item from the notice, the panel, extension_call and the command line, and clears the notice; T-U-158 only the user\'s looks for look-alike sheets', async () => {
    const { board, items, opened, files, events, refresh } = await refreshFixture()
    const offers = vi.spyOn(items, 'offerLookAlikeSheets')
    const callers = [
      () => world.handlers.get(EXTENSION_ITEM_ACTION)!({window:world.window}, {workspaceId:'ws',itemId:board.id,action:'refreshSources'}),
      () => refresh(panel('notes-fixture', opened.panelId)), () => refresh(chat()), () => refresh(terminal(BUILDER)),
    ]
    for (const [i, invoke] of callers.entries()) {
      for (const [source, file] of Object.entries(files)) await fsp.writeFile(file, 'ID,Name\none,' + source + i + '\n')
      await vi.waitFor(async () => expect((await items.sourceRows(board.id)).filter(row => row.outsideChange).map(row => row.id).sort()).toStrictEqual(['customers','suppliers']))
      const expected = Object.fromEntries(Object.keys(files).map(source => [source, {rows:[{id:'one',fields:{name:source+i}}]}]))
      const before = events.length
      expect(await invoke()).toMatchObject({ok:true,action:'refresh',result:expected})
      expect(events).toHaveLength(before + 1)
      expect(events.at(-1)?.payload.sources).toMatchObject(expected)
      expect((await items.sourceRows(board.id)).every(row => !row.outsideChange)).toBe(true)
      expect(offers).toHaveBeenCalledTimes(Math.min(i + 1, 2))
    }
  })

  it('T-U-085 a refresh never reloads the panel, only sends the data-change event; a refresh of a missing source gives the missing state', async () => {
    const { board, items, files, events, refresh } = await refreshFixture()
    await fsp.writeFile(files.customers, 'ID,Name\none,Changed\n')
    const before = events.length
    expect(await refresh(chat())).toMatchObject({ok:true,action:'refresh'})
    expect(events).toHaveLength(before + 1)
    expect(events.at(-1)?.payload.sources).toMatchObject({customers:{rows:[{id:'one',fields:{name:'Changed'}}]}})
    const count = events.length
    await fsp.unlink(files.suppliers)
    expect(await refresh(chat())).toMatchObject({ok:false,code:'source-missing',message:englishT('sources:item.cantFind',{extension:'Notes Fixture',file:'suppliers.csv'})})
    expect((await items.sourceRows(board.id)).find(row => row.id === 'suppliers')?.state).toBe('missing')
    expect(events).toHaveLength(count)
    expect([...world.sent,...world.broadcasts].some(event => event.channel === EXTENSION_PANEL_RELOAD)).toBe(false)
  })

  it('T-U-100 scopes a panel to its own extension and items; T-U-115 lists choices when an item is required', async () => {
    await install(NOTES_MANIFEST)
    const first = await newBoard('First')
    const second = await newBoard('Second')
    const refresh = {action:'refresh', extension:'notes-fixture'}
    expect(await runExtensionHostOperation(panel('other'), 'call', {...refresh,item:first.id})).toMatchObject({ok:false,code:'invalid-input',message:englishT('extensions:actionCalls.panelOwnExtension')})
    expect(await runExtensionHostOperation(panel('notes-fixture'), 'call', {...refresh,item:'another-extension-item'})).toMatchObject({ok:false,code:'invalid-input'})
    const ambiguous = await runExtensionHostOperation(terminal(), 'call', refresh)
    expect(ambiguous).toMatchObject({ok:false,code:'item-required',details:{items:expect.arrayContaining([{id:first.id,name:'First'},{id:second.id,name:'Second'}])}})
    expect(ambiguous).toMatchObject({message:expect.stringContaining(`First (${first.id})`)})
    expect(ambiguous).toMatchObject({message:expect.stringContaining(`Second (${second.id})`)})
    for (const item of [first.id, 'Second']) expect(await runExtensionHostOperation(terminal(), 'call', {...refresh,item})).toMatchObject({ok:true,action:'refresh'})
  })

  it('T-U-100 a panel runs actions only on its own item, named or not; the agent and the command line can name any item', async () => {
    await install(NOTES_MANIFEST)
    const first = await newBoard('First')
    const second = await newBoard('Second')
    world.panels.push({ panelId: 'first-panel', workspaceId: 'ws', type: 'extension', extensionId: 'notes-fixture', extensionItemId: first.id, ownerWindowId: 1 })
    const refresh = (host: ExtensionHostCaller, named: Record<string, unknown> = {}) => runExtensionHostOperation(host, 'call', { action: 'refresh', ...named })
    const refused = { ok: false, code: 'invalid-input', message: englishT('extensions:actionCalls.panelOwnItem') }
    for (const item of [second.id, 'Second']) {
      expect(await refresh(panel('notes-fixture', 'first-panel'), { item })).toStrictEqual({ ...refused, details: {} })
      expect(await runExtensionHostOperation(panel('notes-fixture', 'first-panel'), 'describeActions', { item })).toMatchObject(refused)
    }
    // A panel showing no item can't name one either.
    expect(await refresh(panel('notes-fixture', 'no-item-panel'), { item: first.id })).toMatchObject(refused)
    for (const named of [{}, { item: first.id }, { item: 'First' }]) expect(await refresh(panel('notes-fixture', 'first-panel'), named)).toMatchObject({ ok: true, action: 'refresh' })
    for (const host of [chat(), terminal()]) for (const item of [first.id, second.id, 'Second']) expect(await refresh(host, { extension: 'notes-fixture', item })).toMatchObject({ ok: true, action: 'refresh' })
  })

  it('reports a resolved instance while a command runs and a newly created instance once known', async () => {
    await install(NOTES_MANIFEST)
    const seen: Array<{ id: string; name: string }> = []
    const created = await runDataHostOperation(chat(), 'new', { extension: 'notes-fixture', name: 'Activity board' }, item => seen.push(item)) as { item: { id: string; name: string } }
    expect(seen).toStrictEqual([{ id: created.item.id, name: 'Activity board' }])
    seen.length = 0
    await runDataHostOperation(chat(), 'show', { item: created.item.id }, item => seen.push(item))
    expect(seen[0]).toStrictEqual({ id: created.item.id, name: 'Activity board' })
  })

  it('T-U-071: describe names the source, version and access for any agent and ignores unreferenced guide files; unknown or removed is no-such-extension', async () => {
    await install(NOTES_MANIFEST)
    const described = await runExtensionHostOperation(terminal(), 'describe', { extension: 'Notes Fixture' }) as Record<string, any>
    expect(described).toMatchObject({
      extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1 }, item: null,
      source: `~/${TEST_PROJECT_DIR}/apps/notes-fixture`, version: 1,
      access: ['Read files in your workspaces', 'Save notes and groups in the folders it creates', 'Show notifications'],
    })
    expect(described).not.toHaveProperty('guideFile')
    expect(described).not.toHaveProperty('guide')
    expect(described.itemKinds).toStrictEqual([{ kind: 'board', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, recordKinds: ['note', 'group'] }])
    expect(Object.keys(described.recordKinds)).toStrictEqual(['note', 'group'])

    expect(await runExtensionHostOperation(terminal(), 'describe', { extension: 'nothing' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(await runExtensionHostOperation(terminal(), 'describe', {})).toMatchObject({ ok: false, code: 'bad-args' })
    await registry.remove('notes-fixture')
    expect(await runExtensionHostOperation(terminal(), 'describe', { extension: 'notes-fixture' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(await runExtensionHostOperation(terminal(), 'list', {})).toStrictEqual({ extensions: [] })
  })

  it('T-U-024 T-U-070: a checking extension is usable by the chat that built it and unknown to everyone else', async () => {
    await install(NOTES_MANIFEST, false)
    expect((await runExtensionHostOperation(chat(), 'list', {}) as { extensions: unknown[] }).extensions).toHaveLength(1)
    expect(await runExtensionHostOperation(terminal(), 'list', {})).toStrictEqual({ extensions: [] })
    expect(await runExtensionHostOperation(chat(OTHER), 'describe', { extension: 'notes-fixture' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(await runExtensionHostOperation(chat(OTHER), 'logs', { extension: 'notes-fixture' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(await runDataHostOperation(chat(OTHER), 'new', { extension: 'notes-fixture', name: 'Mine' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    // The building chat makes the first item and adds to it while it checks.
    const board = await newBoard()
    expect(await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'First' })).toMatchObject({ record: { kind: 'note' } })
    expect(await runExtensionHostOperation(chat(), 'logs', { extension: 'notes-fixture' })).toStrictEqual({ entries: [], server: null })
  })

  it('T-U-025 T-U-149: the building chat\'s extension open makes it ready and says so once; later opens reveal the same panel', async () => {
    await install(NOTES_MANIFEST, false)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0
    // The chat's tool asks for what its cards use: that this open made the extension ready comes under labels.
    const first = await runExtensionHostOperation(chat(), 'open', { target: board.id, withLabels: true })
    expect(first).toStrictEqual({ panelId: 'pnl_2', item: { id: board.id, name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false, labels: { madeReady: true } })
    expect(registry.installed('notes-fixture')!.state).toBe('ready')
    expect(world.broadcasts).toContainEqual({ channel: EXTENSIONS_CHANGED, payload: { id: 'notes-fixture', kind: 'ready' } })
    // Beside the chat, never focused.
    expect(world.sent[0]).toMatchObject({ channel: EXTENSION_OPEN_REQUEST, payload: { workspaceId: 'ws', extensionId: 'notes-fixture', extensionPanelId: 'board', itemId: board.id, itemName: 'Vendor renewal', recordId: null, actorId: BUILDER.id, focus: false } })

    const again = await runExtensionHostOperation(chat(OTHER), 'open', { target: 'Vendor renewal' })
    expect(again).toStrictEqual({ panelId: 'pnl_2', item: { id: board.id, name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: true })
    expect(world.panels).toHaveLength(1)
    // An open that made nothing ready has no labels, asked for or not.
    expect(Object.keys(await runExtensionHostOperation(chat(OTHER), 'open', { target: board.id, withLabels: true }) as object)).toStrictEqual(['panelId', 'item', 'record', 'focused', 'alreadyOpen'])
  })

  it('T-U-025: an open that makes the extension ready answers a caller that asked for no labels with the reference\'s five keys', async () => {
    await install(NOTES_MANIFEST, false)
    const board = await newBoard()
    const opened = await runExtensionHostOperation(chat(), 'open', { target: board.id }) as Record<string, unknown>
    expect(Object.keys(opened)).toStrictEqual(['panelId', 'item', 'record', 'focused', 'alreadyOpen'])
    expect(registry.installed('notes-fixture')!.state).toBe('ready')
  })

  it('passes the agent fit request to the owning renderer and returns its result without focusing the item', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const reply = await runExtensionHostOperation(chat(), 'open', { target: board.id, fit: true })
    expect(world.sent.findLast(sent => sent.channel === EXTENSION_OPEN_REQUEST)?.payload).toMatchObject({ fit: true, focus: false })
    expect(reply).toMatchObject({ focused: false, fit: { status: 'fitted', capped: true } })
    const guest = await runExtensionHostOperation(panel('notes-fixture'), 'open', { target: board.id, fit: true })
    expect(world.sent.findLast(sent => sent.channel === EXTENSION_OPEN_REQUEST)?.payload).not.toHaveProperty('fit')
    expect(guest).not.toHaveProperty('fit')
  })

  it('T-U-016 T-U-021: extension add answers with the reference\'s keys; the icon, the card\'s access list and Needs input come only under labels, when asked for', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    const plain = await runExtensionHostOperation(chat(), 'add', { folder }) as Record<string, unknown>
    expect(Object.keys(plain)).toStrictEqual(['status', 'extension', 'installedVersion', 'newVersion', 'moreAccess', 'requestId'])
    expect(plain).toMatchObject({ status: 'pending', extension: { id: 'notes-fixture', name: 'Notes Fixture' }, installedVersion: null, newVersion: 1, moreAccess: [] })
    expect(Object.keys(plain.extension as object)).toStrictEqual(['id', 'name'])

    const forCard = await runExtensionHostOperation(chat(), 'add', { folder, withLabels: true }) as { labels: Record<string, unknown> }
    expect(Object.keys(forCard)).toStrictEqual(['status', 'extension', 'installedVersion', 'newVersion', 'moreAccess', 'requestId', 'labels'])
    expect(Object.keys(forCard.labels)).toStrictEqual(['extension', 'accessEntries'])
    expect(forCard.labels.extension).toStrictEqual({ id: 'notes-fixture', name: 'Notes Fixture', icon: 'note-pencil' })
    expect((forCard.labels.accessEntries as Array<{ id: string }>).map(entry => entry.id)).toStrictEqual(['scope:workspace.read', 'own', 'scope:ui.notify'])

    // A caller with no chat: its request is under Needs input, which only the labels say.
    const fromTerminal = await runExtensionHostOperation(terminal(), 'add', { folder, withLabels: true }) as { labels: Record<string, unknown> }
    expect(fromTerminal.labels.needsInput).toBe(true)
    expect(Object.keys(await runExtensionHostOperation(terminal(), 'add', { folder }) as object)).toStrictEqual(['status', 'extension', 'installedVersion', 'newVersion', 'moreAccess', 'requestId'])
    // A refusal is passed on as it is.
    expect(await runExtensionHostOperation(chat(), 'add', { folder: app('nothing-there'), withLabels: true })).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-026: when the building chat ends while its extension is being checked, the extension becomes ready; another chat ending changes nothing', async () => {
    await install(NOTES_MANIFEST, false)
    expect(registry.installed('notes-fixture')).toMatchObject({ state: 'checking', buildChat: BUILDER.id })
    expect(world.actorEnded).toHaveLength(1)
    // The actor store says a chat is gone (deleted, or its session ended): not the one that built it.
    for (const ended of world.actorEnded) ended({ id: OTHER.id })
    expect(registry.installed('notes-fixture')!.state).toBe('checking')
    expect(await runExtensionHostOperation(terminal(), 'list', {})).toStrictEqual({ extensions: [] })
    world.broadcasts.length = 0
    for (const ended of world.actorEnded) ended({ id: BUILDER.id })
    expect(registry.installed('notes-fixture')!.state).toBe('ready')
    expect(world.broadcasts).toContainEqual({ channel: EXTENSIONS_CHANGED, payload: { id: 'notes-fixture', kind: 'ready' } })
    expect((await runExtensionHostOperation(terminal(), 'list', {}) as { extensions: Array<{ id: string }> }).extensions.map(row => row.id)).toStrictEqual(['notes-fixture'])
  })

  it('T-U-124: Remove leaves the item folders, their change logs, the backups and the item registry exactly as they are', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Keep me' })
    // A replace that raises the format, so the item has a backup from before its upgrade.
    writeExtensionFolder(app('notes-fixture'), NOTES_V2_MANIFEST, { 'upgrade.js': NOTES_UPGRADE })
    expect(await runExtensionHostOperation(chat(), 'add', { folder: app('notes-fixture') })).toMatchObject({ status: 'installed', newVersion: 2 })
    expect(await runDataHostOperation(chat(), 'show', { item: board.id })).toMatchObject({ formatVersion: 2 })
    expect((await runDataHostOperation(chat(), 'backups', { item: board.id }) as { backups: unknown[] }).backups).toHaveLength(1)
    await closeWorkspaceItems('ws')

    const data = path.join(root, `ws/${TEST_PROJECT_DIR}/extensions`)
    const before = await folderSnapshot(data)
    const files = Object.keys(before)
    expect(files).toContain('registry.json')
    expect(files.some(file => file.startsWith(`notes-fixture/${board.id}/records/`))).toBe(true)
    expect(files.some(file => file.startsWith(`notes-fixture/${board.id}/.history/`))).toBe(true)
    expect(files.some(file => file.startsWith(`notes-fixture/.backups/${board.id}/`))).toBe(true)
    const source = await folderSnapshot(app('notes-fixture'))

    expect(await world.handlers.get(EXTENSION_REMOVE)!({}, 'notes-fixture')).toStrictEqual({ ok: true })
    expect(registry.installed('notes-fixture')).toBeUndefined()
    expect(await folderSnapshot(data)).toStrictEqual(before)
    expect(await folderSnapshot(app('notes-fixture'))).toStrictEqual(source)
    // Opening the workspace afterwards and reading the item changes nothing either; the item is still listed.
    expect(await runDataHostOperation(terminal(), 'list', {})).toMatchObject({ items: [{ id: board.id, name: 'Vendor renewal', extension: { id: 'notes-fixture', installed: false } }] })
    expect(await runDataHostOperation(terminal(), 'records', { item: board.id })).toMatchObject({ records: [{ summary: 'Keep me', fields: { due: '2026-12-01' } }] })
    expect((await runDataHostOperation(terminal(), 'backups', { item: board.id }) as { backups: unknown[] }).backups).toHaveLength(1)
    await closeWorkspaceItems('ws')
    expect(await folderSnapshot(data)).toStrictEqual(before)
    // Removing what isn't installed, or nothing, is refused and touches nothing.
    expect(await world.handlers.get(EXTENSION_REMOVE)!({}, 'notes-fixture')).toStrictEqual({ ok: false })
    expect(await world.handlers.get(EXTENSION_REMOVE)!({}, undefined)).toStrictEqual({ ok: false })
    expect(await folderSnapshot(data)).toStrictEqual(before)
  })

  it('T-U-041: --record lands a new and an already-open panel on the record; an unknown record opens nothing', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Land here' }) as { record: { id: string } }).record
    expect(await runExtensionHostOperation(chat(), 'open', { target: board.id, record: 'note_ffffff' })).toMatchObject({ ok: false, code: 'no-such-record' })
    expect(world.sent).toStrictEqual([])

    const opened = await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id }) as { panelId: string }
    expect(opened).toMatchObject({ record: note.id, alreadyOpen: false })
    expect(world.sent[0]!.payload.recordId).toBe(note.id)
    expect(await runPanelHostOperation(panel('notes-fixture', opened.panelId), 'cate.panel.context')).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: note.id, readOnly: null })

    // Just opened: its page wasn't there to hear the record. It hears it once, when it starts listening.
    const events: unknown[] = []
    const page = { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never
    const listen = (wc: never, topic: 'panel.record' | 'panel.context') => subscribePanel({ wc, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: opened.panelId, topic })
    listen(page, 'panel.context')
    expect(events).toStrictEqual([])
    listen(page, 'panel.record')
    expect(events).toStrictEqual([{ panelId: opened.panelId, topic: 'panel.record', payload: { record: note.id } }])
    // Not again: not to the same page asking twice, and not to the page a reload puts in its place.
    listen(page, 'panel.record')
    const reloaded: unknown[] = []
    listen({ send: (_channel: string, event: unknown) => { reloaded.push(event) }, isDestroyed: () => false } as never, 'panel.record')
    expect(events).toHaveLength(1)
    expect(reloaded).toStrictEqual([])

    // Already open: the panel hears the record as it is opened at it, once per page.
    events.length = 0
    const other = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 3, y: 4 }, body: 'Then here' }) as { record: { id: string } }).record
    expect(await runExtensionHostOperation(chat(), 'open', { target: board.id, record: other.id })).toMatchObject({ alreadyOpen: true, record: other.id })
    expect(events).toStrictEqual([{ panelId: opened.panelId, topic: 'panel.record', payload: { record: other.id } }])
    expect(reloaded).toStrictEqual([{ panelId: opened.panelId, topic: 'panel.record', payload: { record: other.id } }])
  })

  it('shows a record only when its own panel confirms the reveal', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Show me' }) as { record: { id: string } }).record
    const opened = await runExtensionHostOperation(chat(), 'open', { target: board.id }) as { panelId: string }
    const events: Array<{ payload: { requestId: string; record: string } }> = []
    let shown = true
    let bounds: unknown
    const page = { send: (_channel: string, event: unknown) => {
      const message = event as { payload: { requestId: string; record: string } }
      events.push(message)
      void runPanelHostOperation(panel('notes-fixture', opened.panelId), 'cate.panel.revealRecordResult', { requestId: message.payload.requestId, shown, bounds })
    }, isDestroyed: () => false } as never
    subscribePanel({ wc: page, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: opened.panelId, topic: 'panel.revealRecord' })
    expect(await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id, show: true })).toMatchObject({ focused: true, recordShown: true })
    expect(events).toHaveLength(1)
    expect(events[0].payload.record).toBe(note.id)
    expect(world.sent.at(-1)?.payload.focus).toBe(true)
    bounds = { x: 20, y: 30, width: 100, height: 80, viewportWidth: 600, viewportHeight: 400 }
    await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id, show: true })
    expect(world.sent.filter(value => value.channel === EXTENSION_FRAME_TARGET).at(-1)?.payload).toStrictEqual({ workspaceId: 'ws', panelId: opened.panelId, bounds })
    bounds = { x: -1, y: 0, width: 100, height: 80, viewportWidth: 600, viewportHeight: 400 }
    await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id, show: true })
    expect(world.sent.filter(value => value.channel === EXTENSION_FRAME_TARGET)).toHaveLength(1)
    shown = false
    expect(await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id, show: true })).toMatchObject({ focused: true, recordShown: false })
  })

  it('T-U-041: a panel opened with no record hears none, and one opened again with no record forgets the one it had', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Land here' }) as { record: { id: string } }).record
    const plain = await runExtensionHostOperation(chat(), 'open', { target: board.id }) as { panelId: string }
    const events: unknown[] = []
    const listen = () => subscribePanel({ wc: { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: plain.panelId, topic: 'panel.record' })
    listen()
    expect(events).toStrictEqual([])
    expect((await runPanelHostOperation(panel('notes-fixture', plain.panelId), 'cate.panel.context') as { record: unknown }).record).toBeNull()

    // Opened at a record before any page listened, then opened again without one: nothing is left to hear.
    clearPanelSubscribers()
    await runExtensionHostOperation(chat(), 'open', { target: board.id, record: note.id })
    await runExtensionHostOperation(chat(), 'open', { target: board.id })
    listen()
    expect(events).toStrictEqual([])
    expect((await runPanelHostOperation(panel('notes-fixture', plain.panelId), 'cate.panel.context') as { record: unknown }).record).toBeNull()
  })

  it('REQ-030 a joined screen\'s panel, which no window here reports, is told the item and record of its layout record, at once', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Land here' }) as { record: { id: string } }).record
    world.panels.length = 0
    const onScreen = { ...panel('notes-fixture', 'screen-only'), shownOnScreen: { itemId: board.id, recordId: note.id } }
    // Waiting for a window's report looks again every 100 ms.
    const timer = vi.spyOn(globalThis, 'setTimeout')
    expect(await runPanelHostOperation(onScreen, 'cate.panel.attach')).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: note.id, readOnly: null })
    expect(timer).not.toHaveBeenCalledWith(expect.any(Function), 100)
    timer.mockRestore()
    expect(await runPanelHostOperation(onScreen, 'cate.panel.context')).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: note.id, readOnly: null })
    // Without the layout record, the same panel id shows nothing (no window here reports it).
    expect(await runPanelHostOperation(panel('notes-fixture', 'screen-only'), 'cate.panel.context')).toStrictEqual({ item: null, record: null, readOnly: null })
  })

  it('T-U-046: a panel restored with the record it was last opened at is told that record; what this run did since then wins', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Land here' }) as { record: { id: string } }).record
    // As a window reports a panel it restored from the saved workspace: main never opened it in this run.
    world.panels.length = 0
    world.panels.push({ panelId: 'restored', workspaceId: 'ws', type: 'extension', extensionId: 'notes-fixture', extensionItemId: board.id, extensionRecordId: note.id, ownerWindowId: 1 })
    const restored = panel('notes-fixture', 'restored')
    expect(await runPanelHostOperation(restored, 'cate.panel.context')).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: note.id, readOnly: null })
    // A restored panel that was opened at no record has none.
    world.panels.push({ panelId: 'plain', workspaceId: 'ws', type: 'extension', extensionId: 'notes-fixture', extensionItemId: board.id, ownerWindowId: 1 })
    expect((await runPanelHostOperation(panel('notes-fixture', 'plain'), 'cate.panel.context') as { record: unknown }).record).toBeNull()

    // Opened again with no record: none, even while the window still reports the old one.
    expect(await runExtensionHostOperation(chat(), 'open', { target: board.id })).toMatchObject({ panelId: 'restored', alreadyOpen: true, record: null })
    expect((await runPanelHostOperation(restored, 'cate.panel.context') as { record: unknown }).record).toBeNull()
    // Opened at another record: that one.
    const other = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 3, y: 4 }, body: 'Then here' }) as { record: { id: string } }).record
    await runExtensionHostOperation(chat(), 'open', { target: board.id, record: other.id })
    expect((await runPanelHostOperation(restored, 'cate.panel.context') as { record: unknown }).record).toBe(other.id)
  })

  it('T-U-042: open <extension> opens a single kind\'s one item; for any other extension it is bad-args naming data new', async () => {
    await install(NOTES_MANIFEST); await install(TRACKER_MANIFEST); await install(DASHBOARD_MANIFEST)
    const dashboard = await runExtensionHostOperation(chat(), 'open', { target: 'dashboard-fixture' }) as { item: { id: string; name: string } }
    expect(dashboard).toMatchObject({ item: { name: 'Dashboard Fixture' }, alreadyOpen: false })
    expect(await runExtensionHostOperation(chat(), 'open', { target: 'Dashboard Fixture' })).toMatchObject({ item: { id: dashboard.item.id }, alreadyOpen: true })
    expect(await runExtensionHostOperation(chat(), 'open', { target: 'notes-fixture' })).toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('data new') })
    expect(await runExtensionHostOperation(chat(), 'open', {})).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await runExtensionHostOperation(chat(), 'open', { target: 'itm_ffffff' })).toMatchObject({ ok: false })
  })

  it('T-U-059: reload drops cached files, tells every window, and lists the reloaded panels and the version; with none open, nothing else happens', async () => {
    await install(NOTES_MANIFEST)
    const { extensionManager } = await import('../extensions/ExtensionManager')
    const none = await runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' }) as Record<string, unknown>
    expect(none).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: [] })
    expect(Object.keys(none)).toStrictEqual(['extension', 'version', 'reloaded'])
    expect(extensionManager.extensionCodeChanged).toHaveBeenCalledWith('notes-fixture')
    expect(world.broadcasts.filter(sent => sent.channel === EXTENSION_PANEL_RELOAD)).toStrictEqual([])

    const one = await newBoard('One'); const two = await newBoard('Two')
    expect(world.panels.map(open => open.extensionItemId)).toStrictEqual([one.id, two.id])
    // The CLI's line names the extension: its name comes under labels, when asked for.
    const reload = runExtensionHostOperation(terminal(), 'reload', { extension: 'Notes Fixture', withLabels: true })
    const requests = () => world.sent.filter(event => event.channel === EXTENSION_PANEL_RELOAD)
    await vi.waitFor(() => expect(requests()).toHaveLength(1))
    const [{ payload }] = requests()
    expect(payload).toMatchObject({ extensionId: 'notes-fixture', panelIds: ['pnl_1', 'pnl_2'], preserveFocus: true })
    for (const panelId of payload.panelIds) {
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId: payload.requestId, panelId, status: 'ready' })
    }
    expect(await reload).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: ['pnl_1', 'pnl_2'], labels: { name: 'Notes Fixture' } })
  })

  // Always-On Server Fixes REQ-004 AC3, AC4 (Test Plan §4.1.4):
  // always-on-server-fixes
  describe('T-U-23.3.05 an update\'s checked reload includes the panels joined screens hold', () => {
    /** A joined screen holding a panel of the notes fixture: its own extensions service, as a join makes it. */
    async function screenHolding(screenId: string, panelId: string) {
      const { createExtensionsService } = await import('../serve/extensionsServed')
      const events: Array<Record<string, unknown>> = []
      const view = { id: 'notes-fixture', name: 'Notes Fixture', icon: null, version: 1, state: 'ready', removed: false, whenToUse: '', serverBacked: false, itemKinds: [], recordKinds: [], origin: 'agent', howTo: null, access: [], buildChat: null, buildWorkspace: null, declared: { name: '', icon: null, whenToUse: '' } }
      const service = createExtensionsService({
        screenId, here: async () => ({ id: 'ws', rootPath: '/server/project' }),
        emit: event => { events.push(event.args[0] as Record<string, unknown>) },
        extensions: {
          views: async () => [view as never], refusal: async () => null,
          routes: { open: async () => ({ proxyPort: 1, routePath: `/screen/${screenId}/` }), close: () => {}, releaseScreen: () => {} },
          programs: { joinPanel: async () => null, leavePanel: () => {}, restart: async () => ({ ok: true }), disposeForScreen: () => {} },
        },
      })
      expect(await service.call('open', [{ extensionId: 'notes-fixture', panelId }])).toMatchObject({ proxyPort: 1 })
      const asked = () => events.filter(event => event.topic === 'panels.reload')
      const answer = (requestId: string, status: string) => service.call('reloadReply', [{ requestId, panelId, status }])
      return { service, asked, answer }
    }
    const windowRequests = () => world.sent.filter(event => event.channel === EXTENSION_PANEL_RELOAD)

    it('a screen\'s panel is asked with the request id and its answer is counted: the reload waits for it, as for a window\'s', async () => {
      await install(NOTES_MANIFEST)
      await newBoard('One')
      const laptop = await screenHolding('laptop', 'pnl_1')
      let done = false
      const reload = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' }).then(result => { done = true; return result })
      await vi.waitFor(() => expect(windowRequests()).toHaveLength(1))
      const { requestId } = windowRequests()[0].payload as { requestId: string }
      expect(laptop.asked()).toStrictEqual([{ topic: 'panels.reload', payload: { extensionId: 'notes-fixture', panelIds: ['pnl_1'], requestId } }])
      // The window's panel is ready; the screen's, with the same panel id, is still loading.
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId, panelId: 'pnl_1', status: 'ready' })
      await laptop.answer(requestId, 'accepted')
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(done).toBe(false)
      // Another request's answer, or one for a panel the screen wasn't asked about, counts for nothing.
      await laptop.answer('another-request', 'ready')
      expect(await laptop.service.call('reloadReply', [{ requestId, panelId: 'pnl_9', status: 'ready' }])).toBeNull()
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(done).toBe(false)
      await laptop.answer(requestId, 'ready')
      expect(await reload).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: ['pnl_1'] })
      laptop.service.release()
    })

    it('a screen leaving mid-reload counts as deferred: the update finishes for the rest, with no wait for it', async () => {
      await install(NOTES_MANIFEST)
      await newBoard('One')
      const laptop = await screenHolding('laptop', 'pnl_1')
      const started = Date.now()
      const reload = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' })
      await vi.waitFor(() => expect(windowRequests()).toHaveLength(1))
      const { requestId } = windowRequests()[0].payload as { requestId: string }
      await laptop.answer(requestId, 'accepted')
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId, panelId: 'pnl_1', status: 'ready' })
      laptop.service.release()
      expect(await reload).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: ['pnl_1'] })
      expect(Date.now() - started).toBeLessThan(3_000)
    })

    it('a screen that answers and then hangs counts as deferred within the screen\'s bound, not the window\'s full minute', async () => {
      await install(NOTES_MANIFEST)
      await newBoard('One')
      const laptop = await screenHolding('laptop', 'pnl_1')
      let done = false
      const reload = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' }).then(result => { done = true; return result })
      await vi.waitFor(() => expect(windowRequests()).toHaveLength(1))
      const { requestId } = windowRequests()[0].payload as { requestId: string }
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId, panelId: 'pnl_1', status: 'ready' })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        // Its first word, then nothing more.
        await laptop.answer(requestId, 'accepted')
        await vi.advanceTimersByTimeAsync(SCREEN_RELOAD_TIMEOUT_MS - 1_000)
        expect(done).toBe(false)
        await vi.advanceTimersByTimeAsync(1_001)
        expect(done).toBe(true)
        expect(SCREEN_RELOAD_TIMEOUT_MS).toBeLessThan(60_000)
      } finally {
        vi.useRealTimers()
      }
      expect(await reload).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: ['pnl_1'] })
      laptop.service.release()
    })

    it('a screen\'s own failure doesn\'t fail the update; only a screen holding the extension is asked', async () => {
      await install(NOTES_MANIFEST)
      await newBoard('One')
      const laptop = await screenHolding('laptop', 'pnl_1')
      const { createExtensionsService } = await import('../serve/extensionsServed')
      const idle: unknown[] = []
      const other = createExtensionsService({ screenId: 'tablet', here: async () => ({ id: 'ws' }), emit: event => { idle.push(event) }, extensions: { views: async () => [], refusal: async () => null, routes: { open: async () => ({ proxyPort: 1, routePath: '/' }), close: () => {}, releaseScreen: () => {} }, programs: { joinPanel: async () => null, leavePanel: () => {}, restart: async () => ({ ok: true }), disposeForScreen: () => {} } } })
      const reload = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' })
      await vi.waitFor(() => expect(windowRequests()).toHaveLength(1))
      const { requestId } = windowRequests()[0].payload as { requestId: string }
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId, panelId: 'pnl_1', status: 'ready' })
      await laptop.service.call('reloadReply', [{ requestId, panelId: 'pnl_1', status: 'failed', error: 'the page did not load there' }])
      expect(await reload).toStrictEqual({ extension: 'notes-fixture', version: 1, reloaded: ['pnl_1'] })
      expect(idle).toStrictEqual([])
      laptop.service.release()
      other.release()
    })
  })

  it('waits for checks and mounted panels across windows, while deferring unmounted panels', async () => {
    await install(NOTES_MANIFEST)
    fs.writeFileSync(path.join(app('notes-fixture'), 'update.js'), 'new code')
    expect(await registry.add(app('notes-fixture'), { workspaceId: 'ws', local: true, actorId: BUILDER.id, chat: true })).toMatchObject({ status: 'installed' })
    world.panels.push({ panelId: 'one', workspaceId: 'ws', type: 'extension', extensionId: 'notes-fixture', ownerWindowId: 1 },
      { panelId: 'two', workspaceId: 'other', type: 'extension', extensionId: 'notes-fixture', ownerWindowId: 2 },
      { panelId: 'background', workspaceId: 'background', type: 'extension', extensionId: 'notes-fixture', ownerWindowId: 1 })
    const run = (command: 'reload' | 'screenshot' | 'logs', args = {}) =>
      runExtensionHostOperation(chat(), command, { extension: 'notes-fixture', ...args })
    expect(await run('reload')).toStrictEqual({
      ok: false, code: 'bad-args', checkedWidths: [], logsChecked: false, requiredWidths: 2,
      message: 'No screenshot checks have passed for this version. Run extension_screenshot twice at different widths before reloading. Call extension_logs before reloading.',
    })
    const { getProxyUrlFor } = await import('../extensions/proxyServer')
    vi.mocked(getProxyUrlFor).mockResolvedValue({ url: 'http://127.0.0.1:9/ext/tok/', preloadPath: '/p/extensionHost.js' })
    await run('screenshot', { width: 800 })
    expect(await run('reload')).toMatchObject({
      checkedWidths: [800], logsChecked: false,
      message: 'Screenshot checks passed at 800 px. Run extension_screenshot at a different width before reloading. Call extension_logs before reloading.',
    })
    await runExtensionHostOperation(chat(OTHER), 'screenshot', { extension: 'notes-fixture', width: 400 })
    await runExtensionHostOperation(chat(OTHER), 'logs', { extension: 'notes-fixture' })
    expect(await runExtensionHostOperation(chat(OTHER), 'reload', { extension: 'notes-fixture' })).toMatchObject({
      checkedWidths: [400], logsChecked: true,
      message: 'Screenshot checks passed at 400 px. The logs have been read. Run extension_screenshot at a different width before reloading.',
    })
    await run('screenshot', { width: 400 })
    expect(await run('reload')).toMatchObject({
      checkedWidths: [400, 800], logsChecked: false,
      message: 'Screenshot checks passed at 400, 800 px. Call extension_logs before reloading.',
    })
    await run('logs')
    let done = false
    const requests = () => world.sent.filter(item => item.channel === EXTENSION_PANEL_RELOAD).map(item => item.payload)
    const reply = (owner: number, payload: unknown) => world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: owner } }, payload)
    const reload = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' }).then(result => { done = true; return result })
    await vi.waitFor(() => expect(requests()).toHaveLength(2))
    const [{ requestId }] = requests()
    expect(requests()).toStrictEqual([
      { extensionId: 'notes-fixture', requestId, panelIds: ['one', 'background'], preserveFocus: true },
      { extensionId: 'notes-fixture', requestId, panelIds: ['two'], preserveFocus: true },
    ])
    reply(1, { requestId, panelId: 'one', status: 'ready' })
    reply(1, { requestId, panelId: 'background', status: 'deferred' })
    reply(1, { requestId, panelId: 'two', status: 'ready' })
    await Promise.resolve()
    expect(done).toBe(false)
    expect(registry.installed('notes-fixture')?.updatePendingVersion).toBe(2)
    reply(2, { requestId, panelId: 'two', status: 'failed', error: 'page failed' })
    expect(await reload).toMatchObject({ ok: false, code: 'host-unavailable' })
    expect(registry.installed('notes-fixture')).toMatchObject({ updatePendingVersion: 2, updateError: 'page failed' })
    vi.useFakeTimers()
    try {
      const retry = runExtensionHostOperation(chat(), 'reload', { extension: 'notes-fixture' })
      await vi.waitFor(() => expect(requests()).toHaveLength(4))
      const retryId = requests()[2].requestId
      reply(1, { requestId: retryId, panelId: 'background', status: 'deferred' })
      reply(1, { requestId: retryId, panelId: 'one', status: 'ready' })
      reply(2, { requestId: retryId, panelId: 'two', status: 'accepted' })
      await vi.advanceTimersByTimeAsync(54_000)
      reply(2, { requestId: retryId, panelId: 'two', status: 'address' })
      reply(2, { requestId: retryId, panelId: 'two', status: 'navigating' })
      await vi.advanceTimersByTimeAsync(15_100)
      reply(2, { requestId: retryId, panelId: 'two', status: 'ready' })
      expect(await retry).toMatchObject({ extension: 'notes-fixture', version: 2, reloaded: ['one', 'two'] })
    } finally {
      vi.useRealTimers()
    }
    expect(registry.installed('notes-fixture')?.updatePendingVersion).toBeUndefined()
    fs.writeFileSync(path.join(app('notes-fixture'), 'update.js'), 'another version')
    expect(await registry.add(app('notes-fixture'), { workspaceId: 'ws', local: true, actorId: BUILDER.id, chat: true })).toMatchObject({ status: 'installed' })
    expect(await run('reload')).toMatchObject({ code: 'bad-args', checkedWidths: [], logsChecked: false, requiredWidths: 2 })
  })

  it('reloads idle panels first and waits for the user before reloading the panel in use', async () => {
    await install(NOTES_MANIFEST)
    await newBoard('Editing'); await newBoard('Idle')
    let apply: ((panelId: string) => Promise<boolean>) | undefined
    focusOffers.offerFocusedPanelAction.mockImplementationOnce(async (_workspace, _kind, run) => {
      apply = run as NonNullable<typeof apply>
      return 'pnl_1'
    })
    const requests = () => world.sent.filter(event => event.channel === EXTENSION_PANEL_RELOAD)
    const acknowledge = (payload: { requestId: string }, panelId: string) => {
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId: payload.requestId, panelId, status: 'ready' })
    }
    const reload = runExtensionHostOperation(terminal(), 'reload', { extension: 'notes-fixture' })
    await vi.waitFor(() => expect(requests()).toHaveLength(1))
    expect(requests()[0].payload.panelIds).toStrictEqual(['pnl_2'])
    acknowledge(requests()[0].payload, 'pnl_2')
    expect(await reload).toMatchObject({ reloaded: ['pnl_2'], deferred: ['pnl_1'] })
    const approval = apply!('pnl_1')
    await vi.waitFor(() => expect(requests()).toHaveLength(2))
    expect(requests()[1].payload.panelIds).toStrictEqual(['pnl_1'])
    acknowledge(requests()[1].payload, 'pnl_1')
    expect(await approval).toBe(true)
  })

  it('leaves a shared extension server running until the user accepts the update', async () => {
    await install(SERVER_MANIFEST)
    const { extensionServerManager } = await import('../extensions/ExtensionServerManager')
    const stop = vi.mocked(extensionServerManager.stopForExtension)
    stop.mockClear()
    const extensionId = SERVER_MANIFEST.id
    world.panels.push({ panelId: 'editing', workspaceId: 'ws', type: 'extension', extensionId, ownerWindowId: 1 },
      { panelId: 'idle', workspaceId: 'ws', type: 'extension', extensionId, ownerWindowId: 1 })
    let apply: ((panelId: string) => Promise<boolean>) | undefined
    focusOffers.offerFocusedPanelAction.mockImplementationOnce(async (_workspace, _kind, run) => {
      apply = run as NonNullable<typeof apply>
      return 'editing'
    })
    expect(await runExtensionHostOperation(chat(), 'reload', { extension: extensionId })).toMatchObject({ reloaded: [], deferred: ['editing', 'idle'] })
    expect(stop).not.toHaveBeenCalled()
    const approval = apply!('editing')
    await vi.waitFor(() => expect(world.sent.some(event => event.channel === EXTENSION_PANEL_RELOAD)).toBe(true))
    expect(stop).toHaveBeenCalledExactlyOnceWith(extensionId)
    const { payload } = world.sent.find(event => event.channel === EXTENSION_PANEL_RELOAD)!
    expect(payload.panelIds).toStrictEqual(['editing', 'idle'])
    for (const panelId of payload.panelIds) {
      world.listeners.get(EXTENSION_PANEL_RELOAD_REPLY)!({ window: { id: 1 } }, { requestId: payload.requestId, panelId, status: 'ready' })
    }
    expect(await approval).toBe(true)
  })

  it('T-U-074: logs returns what panels reported through the bridge, with the server\'s state for a server-backed extension', async () => {
    await install(NOTES_MANIFEST); await install(SERVER_MANIFEST)
    world.listeners.get(EXTENSION_PANEL_LOG)!({}, { extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'pnl_1', level: 'error', message: 'TypeError: x', file: 'main.jsx', line: 12 })
    world.listeners.get(EXTENSION_PANEL_LOG)!({}, { extensionId: 'notes-fixture', panelId: 'pnl_1', level: 'chatter', message: 'ignored' })
    expect(await runExtensionHostOperation(chat(), 'logs', { extension: 'notes-fixture' })).toStrictEqual({
      entries: [{ at: expect.any(String), source: { kind: 'panel', panelId: 'pnl_1' }, level: 'error', message: 'TypeError: x', file: 'main.jsx', line: 12 }], server: null })
    expect(await runExtensionHostOperation(chat(), 'logs', { extension: 'server-fixture' })).toStrictEqual({ entries: [], server: { state: 'crashed' } })
    // Over the most is read as the most; a limit that is no count is refused.
    expect(await runExtensionHostOperation(chat(), 'logs', { extension: 'notes-fixture', limit: 500 })).toMatchObject({ entries: [{ message: 'TypeError: x' }] })
    expect(await runExtensionHostOperation(chat(), 'logs', { extension: 'notes-fixture', limit: 0 })).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-I-005: a panel that asks to open an item while it is rendered for a screenshot is answered, and nothing opens for the user', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0
    const { getProxyUrlFor } = await import('../extensions/proxyServer')
    let shotPanel = ''
    vi.mocked(getProxyUrlFor).mockImplementationOnce(async ({ panelId }) => { shotPanel = panelId; return { url: 'http://127.0.0.1:9/ext/tok/', preloadPath: '/p/extensionHost.js' } })
    const answers: unknown[] = []
    rendering.during = async () => {
      const mine = panel('notes-fixture', shotPanel)
      const shown = await runPanelHostOperation(mine, 'cate.panel.context') as { item: { id: string } }
      answers.push(await runExtensionHostOperation(mine, 'open', { target: shown.item.id }))
      answers.push(await runExtensionHostOperation(mine, 'open', { target: 'itm_ffffff' }))
    }
    try {
      expect(await runExtensionHostOperation(chat(), 'screenshot', { extension: 'notes-fixture', item: board.id })).toMatchObject({ timedOut: false })
    } finally { rendering.during = null }
    expect(shotPanel).toMatch(/^shot_/)
    expect(answers[0]).toStrictEqual({ panelId: null, item: { id: board.id, name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false })
    expect(answers[1]).toMatchObject({ ok: false })
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toStrictEqual([])
    expect(world.panels).toStrictEqual([])

    // Once the render is over, that panel id opens nothing either; a panel the user has open still does.
    expect(await runExtensionHostOperation(panel('notes-fixture', shotPanel), 'open', { target: board.id })).toMatchObject({ ok: false, code: 'host-unavailable' })
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toStrictEqual([])
    expect(await runExtensionHostOperation(panel('notes-fixture', 'pnl_real'), 'open', { target: board.id })).toMatchObject({ item: { id: board.id }, alreadyOpen: false })
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toHaveLength(1)
  })

  it('T-U-072: screenshot refuses a bad width, theme or item before anything is rendered', async () => {
    await install(NOTES_MANIFEST)
    expect(await runExtensionHostOperation(chat(), 'screenshot', { extension: 'notes-fixture', width: 100 })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await runExtensionHostOperation(chat(), 'screenshot', { extension: 'notes-fixture', theme: 'neon' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await runExtensionHostOperation(chat(), 'screenshot', { extension: 'notes-fixture', item: 'itm_ffffff' })).toMatchObject({ ok: false })
    expect(fs.readdirSync(appTempFolder()).filter(name => name.startsWith('extension-shot-'))).toStrictEqual([])
  })
})

// Related data is one item with several sources, so one action writes both (REQ-027, REQ-030, REQ-038).
// The sources are two files, or two sheets of one workbook.
for (const layout of ['two files', 'one workbook'] as const) describe(`one item with a contacts source and a suppliers source in ${layout}`, () => {
  const format = layout === 'two files' ? 'csv' : 'xlsx'
  const source = (title: string, meaning: string, contract: string) => ({ title, meaning, kind: 'spreadsheet', formats: [format], access: 'read-write', contract })
  const CRM_MANIFEST = { ...NOTES_MANIFEST,
    sources: { contacts: source('Contacts', 'the people we buy from', 'contacts.json'), suppliers: source('Suppliers', 'the firms they work for', 'suppliers.json') },
    actions: { 'add-contact': { title: 'Add contact', description: 'Adds a contact, and their supplier when it is new.', access: 'write', uses: ['contacts', 'suppliers'],
      inputs: { email: { type: 'text', required: true, meaning: 'Their email' }, name: { type: 'text', required: true, meaning: 'Their name' },
        supplier: { type: 'text', required: true, meaning: 'The firm they work for' }, country: { type: 'text', meaning: 'The firm\'s country, when it is new' } },
      returns: { type: 'nothing', meaning: 'The contact is saved.' },
      examples: [{ meaning: 'Adds a contact and their new supplier', input: { email: 'bo@example.test', name: 'Bo Sample', supplier: 'Bolt Works', country: 'FR' },
        then: [{ added: { name: 'Bo Sample', supplier: 'Bolt Works' }, in: 'contacts' }, { added: { country: 'FR' }, in: 'suppliers' }] }] } },
  } as typeof NOTES_MANIFEST
  const contract = (sheet: string, identifier: string, fields: Record<string, unknown>) =>
    JSON.stringify(format === 'csv' ? { format, delimiter: ',', identifier, fields } : { format, sheet, headerRow: 1, identifier, fields })
  const FILES = {
    'contacts.json': contract('Contacts', 'email', { email: { column: 'Email', type: 'text' }, name: { column: 'Name', type: 'text', required: true }, supplier: { column: 'Supplier', type: 'text' } }),
    // The rule a supplier row must keep: its country is one the business trades with.
    'suppliers.json': contract('Suppliers', 'name', { name: { column: 'Name', type: 'text' }, country: { column: 'Country', type: 'choice', allowed: ['UK', 'FR'], required: true } }),
    'actions.mjs': `export default { async 'add-contact'({ email, name, supplier, country }, { suppliers }) {
      const known = (await suppliers.read()).some(row => String(row.id).toLowerCase() === supplier.toLowerCase())
      return { plan: { contacts: [{ op: 'add', fields: { email, name, supplier } }], ...(!known && { suppliers: [{ op: 'add', fields: { name: supplier, country } }] }) } }
    } }`,
  }
  const CONTACT = { id: 'ada@example.test', fields: { email: 'ada@example.test', name: 'Ada Example', supplier: 'Acme Parts' } }
  const SUPPLIER = { id: 'Acme Parts', fields: { name: 'Acme Parts', country: 'UK' } }
  let board: { id: string }, files: { contacts: string; suppliers: string }, panelId: string, before: Buffer[]

  async function writeFiles() {
    if (format === 'csv') {
      files = { contacts: path.join(root, 'contacts.csv'), suppliers: path.join(root, 'suppliers.csv') }
      await fsp.writeFile(files.contacts, 'Email,Name,Supplier\nada@example.test,Ada Example,Acme Parts\n')
      await fsp.writeFile(files.suppliers, 'Name,Country\nAcme Parts,UK\n')
      return
    }
    const XLSX = createRequire(import.meta.url)('xlsx-populate')
    const workbook = await XLSX.fromBlankAsync()
    workbook.sheet(0).name('Contacts').cell('A1').value([['Email', 'Name', 'Supplier'], ['ada@example.test', 'Ada Example', 'Acme Parts']])
    workbook.addSheet('Suppliers').cell('A1').value([['Name', 'Country'], ['Acme Parts', 'UK']])
    const file = path.join(root, 'purchasing.xlsx')
    await workbook.toFileAsync(file)
    files = { contacts: file, suppliers: file }
  }
  beforeEach(async () => {
    await install(CRM_MANIFEST, true, FILES)
    board = await newBoard('Purchasing')
    panelId = (await runExtensionHostOperation(chat(), 'open', { target: board.id }) as { panelId: string }).panelId
    await writeFiles()
    const items = await getWorkspaceItems('ws')
    for (const [id, file] of Object.entries(files)) { await recordPersistentGrant(file); await items.connectSource(board.id, id, file, 'read-write') }
    before = await bytes()
  })
  const bytes = () => Promise.all([...new Set(Object.values(files))].map(file => fsp.readFile(file)))
  const call = (host: ExtensionHostCaller, action: string, input: Record<string, unknown> = {}) =>
    runExtensionHostOperation(host, 'call', { ...(host.caller !== 'extension' && { extension: 'notes-fixture', item: board.id }), action, input }) as Promise<Record<string, any>>
  /** What the sources hold now, read the way every caller reads them. */
  const rows = async () => {
    const { result } = await call(chat(), 'refresh')
    return { contacts: result.contacts.rows, suppliers: result.suppliers.rows }
  }
  const callers: Array<[string, () => ExtensionHostCaller]> = [['the panel', () => panel('notes-fixture', panelId)], ['the agent', () => chat()], ['the command line', () => terminal(BUILDER)]]
  const NEW = { email: 'cy@example.test', name: 'Cy Invented', supplier: 'Cog Supply', country: 'UK' }
  const undoNotices = () => world.broadcasts.filter(event => event.channel === EXTENSION_SOURCE_UNDO)

  for (const [who, host] of callers) {
    it(`T-U-073 T-U-077 one Add contact from ${who} writes the contact and its new supplier as one change, and one Undo takes both back`, async () => {
      const added = await call(host(), 'add-contact', NEW)
      expect(added).toMatchObject({ ok: true, change: expect.any(String), changed: expect.arrayContaining(['contacts:cy@example.test', 'suppliers:Cog Supply']) })
      expect(await rows()).toStrictEqual({
        contacts: [CONTACT, { id: 'cy@example.test', fields: { email: 'cy@example.test', name: 'Cy Invented', supplier: 'Cog Supply' } }],
        suppliers: [SUPPLIER, { id: 'Cog Supply', fields: { name: 'Cog Supply', country: 'UK' } }] })
      if (who === 'the panel') {
        // The panel offers one Undo, for the one change; the user's Undo takes back both sources.
        expect(undoNotices()).toStrictEqual([{ channel: EXTENSION_SOURCE_UNDO, payload: expect.objectContaining({ itemId: board.id, panelId, change: added.change }) }])
        expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: world.window }, { workspaceId: 'ws', itemId: board.id, action: 'undoSourceChange', change: added.change })).toMatchObject({ ok: true })
      } else {
        expect(undoNotices()).toStrictEqual([])
        expect(await call(host(), 'undo', { change: added.change })).toMatchObject({ ok: true })
      }
      expect(await bytes()).toStrictEqual(before)
    })

    it(`T-U-073 from ${who}, a supplier row that breaks its rule leaves both sources as they were`, async () => {
      expect(await call(host(), 'add-contact', { ...NEW, country: 'Atlantis' })).toMatchObject({ ok: false, code: 'contract' })
      expect(await bytes()).toStrictEqual(before)
      expect(undoNotices()).toStrictEqual([])
    })

    it(`T-U-074 from ${who}, a suppliers write that fails after the contacts were written puts the contacts back`, async () => {
      const { SourceChange } = await import('../sources/snapshots')
      const realSwap = SourceChange.prototype.beforeSwap
      const swap = vi.spyOn(SourceChange.prototype, 'beforeSwap').mockImplementation(function (this: InstanceType<typeof SourceChange>, source: string) {
        if (source !== 'suppliers') return realSwap.call(this, source)
        return () => { throw Object.assign(new Error('The suppliers could not be replaced.'), { code: 'write-failed' }) }
      })
      try {
        expect(await call(host(), 'add-contact', NEW)).toMatchObject({ ok: false, code: 'write-failed', details: { putBack: ['contacts'], notPutBack: [] } })
      } finally { swap.mockRestore() }
      expect(await bytes()).toStrictEqual(before)
      expect(undoNotices()).toStrictEqual([])
    })
  }

  it('T-U-073 a contact of a supplier already listed is added on its own, and the suppliers are not touched', async () => {
    const added = await call(chat(), 'add-contact', { ...NEW, supplier: 'Acme Parts', country: undefined })
    expect(added).toMatchObject({ ok: true, changed: ['contacts:cy@example.test'] })
    expect((await rows()).suppliers).toStrictEqual([SUPPLIER])
    if (format === 'csv') expect(await fsp.readFile(files.suppliers)).toStrictEqual(before[1])
  })
})

describe('who may do what', () => {
  it('T-U-023: no extension or data command answers an approval, removes an extension or deletes an item', async () => {
    const pending = await runExtensionHostOperation(chat(), 'add', { folder: writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST) }) as { requestId: string }
    for (const command of ['approve', 'answer', 'install', 'answerApproval', 'approval', 'accept']) {
      expect(await runExtensionHostOperation(chat(), command, { extension: 'notes-fixture', requestId: pending.requestId, answer: 'install' }), command).toMatchObject({ ok: false })
      expect(await runDataHostOperation(chat(), command, { requestId: pending.requestId }), command).toMatchObject({ ok: false })
    }
    expect(registry.approval(pending.requestId)).toMatchObject({ state: 'pending' })
    expect(registry.installed('notes-fixture')).toBeUndefined()
    for (const command of ['remove', 'delete', 'uninstall']) expect(await runExtensionHostOperation(chat(), command, { extension: 'notes-fixture' })).toMatchObject({ ok: false, code: 'human-only' })

    // The one way in is the window's own channel, and it refuses a sender that is not a window.
    const answer = world.handlers.get(EXTENSION_APPROVAL_ANSWER)!
    expect(await answer({}, { requestId: pending.requestId, answer: 'install' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await answer({ window: {} }, { requestId: pending.requestId, answer: 'maybe' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await answer({ window: {} }, { requestId: pending.requestId, answer: 'install' })).toStrictEqual({ ok: true, state: 'approved' })
    expect(registry.installed('notes-fixture')).toMatchObject({ version: 1 })

    registry.noteChatSettled(BUILDER.id)
    const board = await newBoard()
    for (const command of ['delete', 'deleteItem', 'remove-item']) expect(await runDataHostOperation(chat(), command, { item: board.id }), command).toMatchObject({ ok: false, code: 'human-only' })
  })

  it('T-U-148: a terminal caller\'s request is a Needs input row with the card\'s content; a chat caller\'s makes none; answering the row installs', async () => {
    const asked = await runExtensionHostOperation(terminal(), 'add', { folder: writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST) }) as { requestId: string }
    const rows = world.interrupts.listPending()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ reason: 'authorize', actor: { id: OTHER.id }, workspaceId: 'ws', affordances: { accept: true, decline: true },
      payload: { extensionApproval: { requestId: asked.requestId, kind: 'install', name: 'Notes Fixture', newVersion: 1, installedVersion: null } } })
    expect(rows[0].payload.extensionApproval.accessEntries.map((entry: { id: string }) => entry.id)).toStrictEqual(['scope:workspace.read', 'own', 'scope:ui.notify'])

    await runExtensionHostOperation(chat(), 'add', { folder: writeExtensionFolder(app('tracker-fixture'), TRACKER_MANIFEST) })
    expect(world.interrupts.listPending()).toHaveLength(1)

    await world.handlers.get(EXTENSION_APPROVAL_ANSWER)!({ window: {} }, { requestId: asked.requestId, answer: 'install' })
    expect(world.interrupts.listPending()).toStrictEqual([])
    expect(world.interrupts.get(rows[0].id)).toMatchObject({ state: 'answered' })
    expect(registry.installed('notes-fixture')).toMatchObject({ state: 'ready' })
  })

  it('T-U-148: extension add needs an identity', async () => {
    expect(await runExtensionHostOperation({ workspaceId: 'ws', caller: 'terminal' }, 'add', { folder: app('x') })).toMatchObject({ ok: false, code: 'no-actor' })
    expect(await runDataHostOperation({ workspaceId: 'ws', caller: 'terminal' }, 'list', {})).toMatchObject({ ok: false, code: 'no-actor' })
  })

  it('T-U-063: a panel acts as the user on its own items; undeclared data is not-declared; another\'s item can\'t be archived, restored or deleted from a panel', async () => {
    await install(NOTES_MANIFEST); await install(TRACKER_MANIFEST); await install(DASHBOARD_MANIFEST)
    const board = await newBoard()
    const pipeline = (await runDataHostOperation(chat(), 'new', { extension: 'tracker-fixture', name: 'Enterprise renewals', kind: 'pipeline' }) as { item: { id: string } }).item
    const deal = (await runDataHostOperation(chat(), 'add', { item: pipeline.id, kind: 'deal', set: { name: 'Northwind renewal' } }) as { record: { id: string } }).record

    // Its own item: no control needed, recorded as the user.
    const added = await runDataHostOperation(panel('notes-fixture'), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'From the panel' }) as { record: { fields: { updatedBy: unknown } } }
    expect(added.record.fields.updatedBy).toStrictEqual({ kind: 'user' })
    // The dashboard declared reading and changing deals: through it.
    const edited = await runDataHostOperation(panel('dashboard-fixture'), 'edit', { item: pipeline.id, record: deal.id, set: { value: 1200 } }) as { record: { fields: { updatedBy: unknown } } }
    expect(edited.record.fields.updatedBy).toStrictEqual({ kind: 'user', through: 'dashboard-fixture' })
    expect(await runDataHostOperation(panel('dashboard-fixture'), 'records', { item: board.id, kind: 'note' })).toMatchObject({ total: 1 })
    // Notes are read-only to it; the tracker declared nothing.
    expect(await runDataHostOperation(panel('dashboard-fixture'), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'not-declared' })
    expect(await runDataHostOperation(panel('tracker-fixture'), 'records', { item: board.id })).toMatchObject({ ok: false, code: 'not-declared' })
    for (const command of ['archive', 'restore']) expect(await runDataHostOperation(panel('dashboard-fixture'), command, { item: pipeline.id })).toMatchObject({ ok: false, code: 'action-not-allowed' })
    expect(await runDataHostOperation(panel('dashboard-fixture'), 'delete', { item: pipeline.id })).toMatchObject({ ok: false })
    // A panel opens items; it doesn't manage extensions.
    for (const command of ['list', 'add', 'reload', 'screenshot', 'logs', 'describe']) expect(await runExtensionHostOperation(panel('dashboard-fixture'), command, { extension: 'notes-fixture', folder: app('notes-fixture') }), command).toMatchObject({ ok: false, code: 'action-not-allowed' })
    expect(await runExtensionHostOperation(panel('dashboard-fixture'), 'open', { target: pipeline.id, record: deal.id })).toMatchObject({ item: { id: pipeline.id }, record: deal.id, focused: false })
  })

  it('T-U-063: a panel can\'t make the host read a file by path: attach with a file is bad-args and its bytes never come back', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'With a file' }) as { record: { id: string } }).record
    const outside = path.join(root, 'id_rsa.txt'); fs.writeFileSync(outside, 'a private key')
    const inside = path.join(root, 'ws/notes.txt'); fs.writeFileSync(inside, 'in the workspace')
    for (const file of [outside, inside, 'notes.txt', '~/.ssh/id_rsa']) {
      expect(await runDataHostOperation(panel('notes-fixture'), 'attach', { item: board.id, record: note.id, file }), file).toMatchObject({ ok: false, code: 'bad-args' })
    }
    for (const name of ['id_rsa.txt', 'notes.txt', 'id_rsa']) expect(await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', { item: board.id, record: note.id, name })).toMatchObject({ ok: false })
    expect((await runDataHostOperation(chat(), 'read', { item: board.id, record: note.id }) as { attachments: unknown[] }).attachments).toStrictEqual([])
    // Bytes the panel already has are still attached, and come back to it.
    expect(await runDataHostOperation(panel('notes-fixture'), 'attach', { item: board.id, record: note.id, name: 'dropped.txt', data: Buffer.from('dropped').toString('base64') })).toMatchObject({ attachment: { name: 'dropped.txt', bytes: 7 } })
    const url = await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', { item: board.id, record: note.id, name: 'dropped.txt' }) as string
    expect(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString()).toBe('dropped')
  })

  it('T-U-086: a symbolic link among a record\'s files is not served to a panel', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'With a file' }) as { record: { id: string } }).record
    const secret = path.join(root, 'id_rsa.txt'); fs.writeFileSync(secret, 'a private key')
    const files = path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'files', note.id)
    fs.mkdirSync(files, { recursive: true }); fs.symlinkSync(secret, path.join(files, 'x.txt'))
    expect(await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', { item: board.id, record: note.id, name: 'x.txt' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect((await runDataHostOperation(panel('notes-fixture'), 'read', { item: board.id, record: note.id }) as { attachments: unknown[] }).attachments).toStrictEqual([])
  })

  it('T-U-086: an attachment reaches the item\'s own panel and a declared reader, and no other extension', async () => {
    await install(NOTES_MANIFEST); await install(TRACKER_MANIFEST); await install(DASHBOARD_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'With a file' }) as { record: { id: string } }).record
    const file = path.join(root, 'pricing.txt'); fs.writeFileSync(file, 'twelve percent')
    expect(await runDataHostOperation(chat(), 'attach', { item: board.id, record: note.id, file })).toMatchObject({ attachment: { name: 'pricing.txt', bytes: 14 } })
    const request = { item: board.id, record: note.id, name: 'pricing.txt' }
    const url = await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', request) as string
    expect(url).toMatch(/^data:text\/plain[^,]*;base64,/)
    expect(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString()).toBe('twelve percent')
    expect(await runDataHostOperation(panel('dashboard-fixture'), 'attachmentUrl', request)).toBe(url)
    expect(await runDataHostOperation(panel('tracker-fixture'), 'attachmentUrl', request)).toMatchObject({ ok: false, code: 'not-declared' })
    expect(await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', { ...request, name: 'other.txt' })).toMatchObject({ ok: false })
    expect(await runDataHostOperation(panel('notes-fixture'), 'attachmentUrl', { item: board.id })).toMatchObject({ ok: false, code: 'bad-args' })
  })
})

describe('panels', () => {
  it('T-U-057: a panel\'s context follows its item: renamed, archived (read-only, with the reason) and restored, and the panel is told', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const mine = panel('notes-fixture', 'pnl_1')
    expect(await runPanelHostOperation(mine, 'cate.panel.attach')).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: null, readOnly: null })
    const events: any[] = []
    subscribePanel({ wc: { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'pnl_1', topic: 'panel.context' })
    subscribePanel({ wc: { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'pnl_1', topic: 'data.change' })

    const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
    expect(await act({}, { action: 'rename', workspaceId: 'ws', itemId: board.id, name: 'Northwind renewal' })).toStrictEqual({ ok: true })
    expect(await act({}, { action: 'archive', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    await vi.waitFor(() => expect(events.filter(event => event.topic === 'panel.context').at(-1)?.payload).toStrictEqual({ item: { id: board.id, name: 'Northwind renewal', kind: 'board' }, record: null, readOnly: 'archived' }))
    expect(world.broadcasts).toContainEqual({ channel: EXTENSION_ITEMS_CHANGED, payload: { workspaceId: 'ws', itemId: board.id, kind: 'changed' } })
    // The panel's own writes are refused with the reason.
    expect(await runDataHostOperation(mine, 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'read-only', reason: 'archived' })
    // The user's changes reached the panel as the user's.
    expect(events.filter(event => event.topic === 'data.change').map(event => event.payload.by)).toStrictEqual([{ kind: 'user' }, { kind: 'user' }])

    expect(await act({}, { action: 'restore', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    await vi.waitFor(() => expect(events.filter(event => event.topic === 'panel.context').at(-1)?.payload.readOnly).toBeNull())
    expect(await act({}, { action: 'rename', workspaceId: 'ws', itemId: board.id, name: '  ' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await act({}, { action: 'rename' })).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-23.2.35 (REQ-030, mirroring step 5): a data change reaches a panel only a joined screen shows, by its layout record, in order; another item\'s panel hears nothing', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const other = await newBoard('Other board')
    const events: Array<{ panelId: string; topic: string; payload: any }> = []
    const sink = (into: typeof events) => ({ send: (_channel: string, event: any) => { into.push(event) }, isDestroyed: () => false }) as never
    // No window here reports either panel: they are a screen's, known only by the layout's records.
    const shows: Record<string, string> = { 'screen-pnl': board.id, 'screen-other': other.id }
    const reads: string[] = []
    setScreenPanelItem(async (workspaceId, shown) => { reads.push(`${workspaceId} ${shown.panelId}`); await new Promise(resolve => setTimeout(resolve, 5)); return shows[shown.panelId] ?? null })
    try {
      const otherEvents: typeof events = []
      subscribePanel({ wc: sink(events), extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'screen-pnl', topic: 'data.change', screen: true })
      subscribePanel({ wc: sink(otherEvents), extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'screen-other', topic: 'data.change', screen: true })
      // A window's panel not reported yet: never read from the layout (no folder no screen joined is read).
      const windowEvents: typeof events = []
      subscribePanel({ wc: sink(windowEvents), extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'window-unreported', topic: 'data.change' })
      const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
      expect(await act({}, { action: 'rename', workspaceId: 'ws', itemId: board.id, name: 'First' })).toStrictEqual({ ok: true })
      expect(await act({}, { action: 'rename', workspaceId: 'ws', itemId: board.id, name: 'Second' })).toStrictEqual({ ok: true })
      await vi.waitFor(() => expect(events.filter(event => event.topic === 'data.change')).toHaveLength(2))
      expect(events.map(event => event.panelId)).toStrictEqual(['screen-pnl', 'screen-pnl'])
      expect(events.map(event => event.payload.item)).toStrictEqual([board.id, board.id])
      expect(otherEvents).toStrictEqual([])
      expect(windowEvents).toStrictEqual([])
      expect(reads).toContain('ws screen-pnl')
      expect(reads.some(read => read.endsWith('window-unreported'))).toBe(false)
    } finally { setScreenPanelItem(null) }
    // Without the layout's reader, as before step 5: a screen-only panel hears nothing.
    events.length = 0
    expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({}, { action: 'rename', workspaceId: 'ws', itemId: board.id, name: 'Third' })).toStrictEqual({ ok: true })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(events).toStrictEqual([])
  })

  /** Save an item's file as a newer version of its extension would have. */
  async function saveAtFormat(itemId: string, format: number, events: any[]) {
    const itemFile = path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, itemId, 'item.yaml')
    fs.writeFileSync(itemFile, fs.readFileSync(itemFile, 'utf8').replace('formatVersion: 1', `formatVersion: ${format}`))
    // The edit may be seen as a hand edit and announced; that is not the announcement under test.
    await new Promise(resolve => setTimeout(resolve, 500))
    events.length = 0; world.broadcasts.length = 0
    return itemFile
  }
  const contextEvents = (panelId: string) => {
    const events: any[] = []
    subscribePanel({ wc: { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never, extensionId: 'notes-fixture', workspaceId: 'ws', panelId, topic: 'panel.context' })
    return events
  }

  it('T-U-152: a replace that reaches the format an item was saved with clears "saved with a newer version" in its open panel, and the next reason shows', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const mine = panel('notes-fixture', 'pnl_1')
    const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
    expect(await act({}, { action: 'archive', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    const events = contextEvents('pnl_1')
    // Saved by a newer version than the one installed (format 2 under an install at format 1), and archived.
    await saveAtFormat(board.id, 2, events)
    expect(await runPanelHostOperation(mine, 'cate.panel.context')).toMatchObject({ readOnly: 'newer-version' })
    expect(await runDataHostOperation(mine, 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'read-only', reason: 'newer-version' })

    // The agent updates the extension, as the band asks: format 2 is now installed.
    writeExtensionFolder(app('notes-fixture'), NOTES_V2_MANIFEST, { 'upgrade.js': NOTES_UPGRADE })
    expect(await runExtensionHostOperation(chat(), 'add', { folder: app('notes-fixture') })).toMatchObject({ status: 'installed', newVersion: 2 })
    await vi.waitFor(() => expect(events.at(-1)?.payload).toStrictEqual({ item: { id: board.id, name: 'Vendor renewal', kind: 'board' }, record: null, readOnly: 'archived' }))
    // The frame re-reads the item on this, so its band changes too.
    expect(world.broadcasts).toContainEqual({ channel: EXTENSION_ITEMS_CHANGED, payload: { workspaceId: 'ws', itemId: board.id, kind: 'changed' } })
    expect(await runDataHostOperation(mine, 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'read-only', reason: 'archived' })
    // Nothing was upgraded: the item was already at the new format.
    expect((await runDataHostOperation(chat(), 'backups', { item: board.id }) as { backups: unknown[] }).backups).toStrictEqual([])

    expect(await act({}, { action: 'restore', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    await vi.waitFor(() => expect(events.at(-1)?.payload.readOnly).toBeNull())
  })

  it('T-U-152: a replace that stays behind the item\'s format leaves it "saved with a newer version", and the panel is told so again', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const events = contextEvents('pnl_1')
    const itemFile = await saveAtFormat(board.id, 9, events)

    writeExtensionFolder(app('notes-fixture'), NOTES_V2_MANIFEST, { 'upgrade.js': NOTES_UPGRADE })
    expect(await runExtensionHostOperation(chat(), 'add', { folder: app('notes-fixture') })).toMatchObject({ status: 'installed', newVersion: 2 })
    await vi.waitFor(() => expect(events.at(-1)?.payload).toMatchObject({ readOnly: 'newer-version' }))
    expect(world.broadcasts).toContainEqual({ channel: EXTENSION_ITEMS_CHANGED, payload: { workspaceId: 'ws', itemId: board.id, kind: 'changed' } })
    expect(await runDataHostOperation(panel('notes-fixture', 'pnl_1'), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'read-only', reason: 'newer-version' })
    expect(fs.readFileSync(itemFile, 'utf8')).toContain('formatVersion: 9')
  })

  it('T-U-052: the user\'s Delete removes the item; its panel\'s context is empty and a waiting control request is cancelled with the agent told', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    expect(await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'Add two clauses.' })).toMatchObject({ pending: true })
    const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
    expect(await act({}, { action: 'deleteInfo', workspaceId: 'ws', itemId: board.id })).toMatchObject({ name: 'Vendor renewal', kindLabel: 'board', savedIn: 'workspace', counts: [] })
    expect(await act({}, { action: 'delete', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    expect(fs.existsSync(path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id))).toBe(false)
    expect(await runPanelHostOperation(panel('notes-fixture', 'pnl_1'), 'cate.panel.context')).toStrictEqual({ item: null, record: null, readOnly: null })
    await vi.waitFor(() => expect(world.interrupts.listPending()).toStrictEqual([]))
    expect(world.notified).toHaveLength(1)
    expect(world.broadcasts).toContainEqual({ channel: EXTENSION_ITEMS_CHANGED, payload: { workspaceId: 'ws', itemId: board.id, kind: 'deleted' } })
  })

  it('T-U-061: a panel gets the active theme\'s variables before it paints, as an artifact frame does', async () => {
    const { artifactFrameTheme } = await import('../../shared/artifactTheme')
    const { BUILT_IN_THEMES } = await import('../../shared/themes')
    const event: { returnValue?: any } = {}
    world.listeners.get(CATE_HOST_THEME_SYNC)!(event, { panelId: 'pnl_1' })
    const dark = BUILT_IN_THEMES.find(theme => theme.id === 'cooperate-dark')!
    expect(event.returnValue).toMatchObject({ id: 'cooperate-dark', type: 'dark', vars: artifactFrameTheme(dark).vars })
    expect(event.returnValue.vars['--primary']).toBe(artifactFrameTheme(dark).vars['--primary'])
  })
})

describe('the user\'s create menus and Open… (REQ-051, REQ-052)', () => {
  const act = (request: Record<string, unknown>) => world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: {} }, request) as Promise<any>
  const listed = (workspaceId = 'ws', extensionId?: string) => world.handlers.get(EXTENSION_ITEMS)!({}, { workspaceId, extensionId }) as Promise<any[]>
  const log = (extension: string, id: string, workspace = 'ws') => {
    const folder = path.join(root, workspace, `${TEST_PROJECT_DIR}/extensions`, extension, id, '.history')
    return fs.readdirSync(folder).flatMap(file => fs.readFileSync(path.join(folder, file), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
  }

  it('T-U-130: New makes the item as the user, of the kind asked for, and asks no window to open it', async () => {
    await install(TRACKER_MANIFEST)
    const made = await act({ action: 'new', workspaceId: 'ws', extensionId: 'tracker-fixture', kind: 'contact-list', name: '  Northwind team ' })
    expect(made).toMatchObject({ name: 'Northwind team', kind: 'contact-list', extension: 'tracker-fixture', archived: false, missing: false, savedIn: 'workspace' })
    expect(log('tracker-fixture', made.id)[0]).toMatchObject({ by: { kind: 'user' }, changes: [{ action: 'new' }] })
    // The window that asked opens it where its menu was used: main sends no open request.
    expect(world.sent.filter(message => message.channel === EXTENSION_OPEN_REQUEST)).toStrictEqual([])
  })

  it('T-U-130: New is refused for a blank name, an unknown kind, a kind with one item per workspace, and a removed extension; nothing is made', async () => {
    await install(TRACKER_MANIFEST); await install(DASHBOARD_MANIFEST); await install(NOTES_MANIFEST)
    expect(await act({ action: 'new', workspaceId: 'ws', extensionId: 'tracker-fixture', kind: 'pipeline', name: '   ' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await act({ action: 'new', workspaceId: 'ws', extensionId: 'tracker-fixture', kind: 'spreadsheet', name: 'Q1' })).toMatchObject({ ok: false, code: 'no-such-kind' })
    expect(await act({ action: 'new', workspaceId: 'ws', extensionId: 'tracker-fixture', name: 'Q1' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await act({ action: 'new', workspaceId: 'ws', extensionId: 'dashboard-fixture', kind: 'dashboard', name: 'Second' })).toMatchObject({ ok: false, code: 'action-not-allowed' })
    await registry.remove('notes-fixture')
    expect(await act({ action: 'new', workspaceId: 'ws', extensionId: 'notes-fixture', kind: 'board', name: 'After' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect((await listed()).filter(item => item.extension !== 'dashboard-fixture')).toStrictEqual([])
  })

  it('T-U-127: a menu\'s Open for a kind with one item per workspace answers that item, made if need be; any other kind answers none', async () => {
    await install(DASHBOARD_MANIFEST); await install(NOTES_MANIFEST)
    const first = await act({ action: 'single', workspaceId: 'ws', extensionId: 'dashboard-fixture', kind: 'dashboard' })
    expect(first).toMatchObject({ kind: 'dashboard', name: 'Dashboard Fixture' })
    expect(await act({ action: 'single', workspaceId: 'ws', extensionId: 'dashboard-fixture', kind: 'dashboard' })).toMatchObject({ id: first.id })
    expect(await act({ action: 'single', workspaceId: 'ws', extensionId: 'notes-fixture', kind: 'board' })).toBeNull()
    expect(await act({ action: 'single', workspaceId: 'ws', extensionId: 'dashboard-fixture', kind: 'chart' })).toBeNull()
  })

  it('T-U-131: the items Open… lists carry when each last changed, archived or not, and a restore is the user\'s', async () => {
    await install(NOTES_MANIFEST)
    const older = await act({ action: 'new', workspaceId: 'ws', extensionId: 'notes-fixture', kind: 'board', name: 'Older' })
    const newer = await act({ action: 'new', workspaceId: 'ws', extensionId: 'notes-fixture', kind: 'board', name: 'Newer' })
    await new Promise(resolve => setTimeout(resolve, 5))
    await runDataHostOperation(panel('notes-fixture'), 'add', { item: older.id, kind: 'note', set: { x: 1, y: 1 }, body: 'Changed last' })
    expect(await act({ action: 'archive', workspaceId: 'ws', itemId: newer.id })).toStrictEqual({ ok: true })
    const items = await listed('ws', 'notes-fixture')
    expect(items.map(item => [item.name, item.archived])).toStrictEqual(expect.arrayContaining([['Older', false], ['Newer', true]]))
    for (const item of items) expect(Number.isNaN(Date.parse(item.updatedAt))).toBe(false)
    expect(await act({ action: 'restore', workspaceId: 'ws', itemId: newer.id })).toStrictEqual({ ok: true })
    expect(log('notes-fixture', newer.id).at(-1)).toMatchObject({ by: { kind: 'user' }, changes: [{ action: 'restore' }] })
    expect((await listed('ws', 'notes-fixture')).find(item => item.id === newer.id)).toMatchObject({ archived: false })
    // A workspace that is not open, or an extension with nothing saved, lists nothing.
    expect(await listed('nowhere')).toStrictEqual([])
    expect(await listed('ws', 'tracker-fixture')).toStrictEqual([])
  })

  it('T-U-130: in a remote workspace New makes a frontend-only extension\'s item on the host and refuses a server-backed one (REQ-013)', async () => {
    await install(NOTES_MANIFEST); await install(SERVER_MANIFEST)
    const made = await act({ action: 'new', workspaceId: 'remote', extensionId: 'notes-fixture', kind: 'board', name: 'On the host' })
    expect(made).toMatchObject({ name: 'On the host', kind: 'board' })
    expect(fs.existsSync(path.join(root, `remote/${TEST_PROJECT_DIR}/extensions/notes-fixture`, made.id))).toBe(true)
    expect(await act({ action: 'new', workspaceId: 'remote', extensionId: 'server-fixture', kind: 'log', name: 'Build log' })).toMatchObject({ ok: false, code: 'not-local' })
    expect((await listed('remote')).map(item => item.name)).toStrictEqual(['On the host'])
  })

  it('T-I-23.2.25 a workspace joined to a server app approves no source file from this computer\'s granted paths (REQ-026 AC5)', async () => {
    const file = path.join(root, 'home-sheet.csv')
    fs.writeFileSync(file, 'name,count\nA,1\n')
    await recordPersistentGrant(file)
    world.workspaces.joined = `cooperate-runtime://srv_test${path.join(root, 'remote')}`
    try {
      // Joined: this computer's grant is not the server's; nothing is approved (fail closed).
      await expect((await getWorkspaceData('joined')).items.fileSheets(file)).rejects.toMatchObject({ code: 'no-access' })
      // A back end of its own: this app's grants apply, as before.
      const own = await (await getWorkspaceData('remote')).items.fileSheets(file).then(() => null, (error: { code?: string }) => error.code)
      expect(own).not.toBe('no-access')
    } finally {
      await closeWorkspaceItems('joined')
    }
  })
})

describe('T-I-23.2.46 items in a joined workspace are the server\'s (REQ-030 AC4, mirroring step 5)', () => {
  beforeEach(() => {
    served.on = true
    world.workspaces.joined = `cooperate-runtime://srv_test${path.join(root, 'remote')}`
    for (const fn of [served.item, served.items, served.action, served.linkTarget]) fn.mockClear()
  })
  afterEach(async () => { served.on = false; await closeWorkspaceItems('joined') })
  const joinedFolder = () => path.join(root, `remote/${TEST_PROJECT_DIR}`)

  it('this computer\'s item, list and action for a joined workspace go to the server; its own data is never read or written', async () => {
    await install(NOTES_MANIFEST)
    expect(await world.handlers.get('extension:item')!({}, { workspaceId: 'joined', itemId: 'itm_5e4e01' })).toStrictEqual({ id: 'itm_5e4e01', name: 'Server board', extension: 'server-only' })
    expect(await world.handlers.get(EXTENSION_ITEMS)!({}, { workspaceId: 'joined', extensionId: 'server-only' })).toStrictEqual([{ id: 'itm_5e4e01' }])
    expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: world.window, sender: { isDestroyed: () => false, send: vi.fn() } }, { action: 'new', workspaceId: 'joined', extensionId: 'notes-fixture', kind: 'board', name: 'B' })).toStrictEqual({ ok: true })
    expect(served.item).toHaveBeenCalledWith('joined', 'itm_5e4e01')
    expect(served.items).toHaveBeenCalledWith('joined', 'server-only')
    expect(served.action.mock.calls[0][0]).toMatchObject({ action: 'new', workspaceId: 'joined', extensionId: 'notes-fixture' })
    // Nothing was made in the joined folder through this computer's data service.
    expect(fs.existsSync(path.join(joinedFolder(), 'extensions'))).toBe(false)
    // Not joined (or an older server): today's path, the server is never asked.
    served.on = false
    expect(await world.handlers.get(EXTENSION_ITEMS)!({}, { workspaceId: 'ws' })).toStrictEqual([])
    expect(served.items).toHaveBeenCalledTimes(1)
  })

  it('the server\'s control refusal nudges the window that asked; an action from no window is refused without asking', async () => {
    served.action.mockResolvedValueOnce({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.' })
    const sender = { isDestroyed: () => false, send: vi.fn() }
    expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: world.window, sender }, { action: 'delete', workspaceId: 'joined', itemId: 'itm_5e4e01' })).toMatchObject({ code: 'not-in-control' })
    expect(sender.send).toHaveBeenCalledWith('control:nudge', { workspaceId: 'joined' })
    expect(await world.handlers.get(EXTENSION_ITEM_ACTION)!({ sender }, { action: 'delete', workspaceId: 'joined', itemId: 'itm_5e4e01' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(served.action).toHaveBeenCalledTimes(1)
  })

  it('on the server: a screen\'s item calls answer from this app\'s data, as a window\'s; actions bound to a window or a disk are refused', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    expect(await itemForScreen('ws', board.id)).toMatchObject({ id: board.id, name: 'Vendor renewal' })
    expect(await itemForScreen('ws', '../escape')).toBeNull()
    expect((await itemsForScreen('ws', 'notes-fixture') as Array<{ id: string }>).map(item => item.id)).toStrictEqual([board.id])
    expect(await itemActionForScreen({ action: 'rename', workspaceId: 'ws', itemId: board.id, name: 'Renamed' })).toStrictEqual({ ok: true })
    // A window-only action is the screen's to ask for (no window of this app is needed).
    expect(await itemActionForScreen({ action: 'dismissInterruptedChanges', workspaceId: 'ws', itemId: board.id })).toStrictEqual({ ok: true })
    const picker = vi.mocked((await import('electron')).dialog.showOpenDialog)
    picker.mockClear()
    const opensBefore = world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST).length
    for (const action of ['pickFolder', 'showRecord', 'connectSource', 'acceptSourceSuggestion'] as const) {
      expect(await itemActionForScreen({ action, workspaceId: 'ws', itemId: board.id } as never)).toMatchObject({ ok: false, code: 'action-not-allowed' })
    }
    // Keep from a screen: a folder relative to the workspace (its folder browser's choice), never a path (REQ-036).
    for (const destination of ['/Users/me/plans', 'C:\\plans', '', undefined]) {
      expect(await itemActionForScreen({ action: 'keep', workspaceId: 'ws', itemId: board.id, destination } as never)).toMatchObject({ ok: false, code: 'not-local' })
    }
    expect(await itemActionForScreen({ action: 'keep', workspaceId: 'ws', itemId: board.id, destination: 'boards/vendor' })).toMatchObject({ ok: true })
    expect(picker).not.toHaveBeenCalled()
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toHaveLength(opensBefore)
    // A record link resolved as the panel's extension.
    expect(await linkTargetForScreen('ws', 'notes-fixture', board.id)).toStrictEqual({ item: { id: board.id, name: 'Renamed', kind: 'board', extension: 'notes-fixture' }, record: null, extensionPanelId: NOTES_MANIFEST.panels[0].id })
    expect(await linkTargetForScreen('ws', 'notes-fixture', 'itm_000000')).toMatchObject({ ok: false })
  })

  it('a joined panel\'s record link reads the server\'s data and list, opens here and lands the record through the server', async () => {
    // The extension is the server's only: this computer's list hasn't it.
    const target = { item: { id: 'itm_5e4e01', name: 'Server board', kind: 'board', extension: 'server-only' }, record: 'rec_1', extensionPanelId: 'main' }
    served.linkTarget.mockResolvedValueOnce(target)
    const answer = await openJoinedRecordLink({ workspaceId: 'joined', extensionId: 'server-only', panelId: 'origin-panel' }, 'itm_5e4e01', 'rec_1') as Record<string, unknown>
    expect(served.linkTarget).toHaveBeenCalledWith({ workspaceId: 'joined', extensionId: 'server-only', panelId: 'origin-panel', target: 'itm_5e4e01', record: 'rec_1' })
    const request = world.sent.find(sent => sent.channel === EXTENSION_OPEN_REQUEST)!.payload
    expect(request).toMatchObject({ workspaceId: 'joined', extensionId: 'server-only', extensionPanelId: 'main', itemId: 'itm_5e4e01', itemName: 'Server board', recordId: 'rec_1', focus: true })
    expect(answer).toMatchObject({ panelId: 'pnl_1', item: { id: 'itm_5e4e01', name: 'Server board' }, record: 'rec_1', alreadyOpen: false })
    expect(served.action).toHaveBeenCalledWith({ action: 'landOn', workspaceId: 'joined', itemId: 'itm_5e4e01', panelId: 'pnl_1', recordId: 'rec_1' })
    expect(fs.existsSync(path.join(joinedFolder(), 'extensions'))).toBe(false)
    // The server's refusal comes back as it is, and nothing opens.
    world.sent.length = 0
    served.linkTarget.mockResolvedValueOnce({ ok: false, code: 'no-such-item', message: 'gone' })
    expect(await openJoinedRecordLink({ workspaceId: 'joined', extensionId: 'server-only', panelId: 'origin-panel' }, 'itm_9a9a9a')).toMatchObject({ ok: false, code: 'no-such-item' })
    expect(world.sent).toStrictEqual([])
    // Not joined: undefined, today's path.
    expect(await openJoinedRecordLink({ workspaceId: 'ws', extensionId: 'notes-fixture', panelId: 'p' }, 'itm_abcdef')).toBeUndefined()
  })
})

describe('asking for control', () => {
  it('T-U-109: join makes one Needs input request with the item\'s words; Allow adds the agent to the item\'s controllers; Decline does not', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    expect(await runDataHostOperation(terminal(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'not-in-control', message: expect.stringContaining('data join') })
    const asked = await runDataHostOperation(terminal(), 'join', { item: 'Vendor renewal', narrative: 'The contract has two clauses that affect the renewal date.' }) as { requestId: string }
    expect(asked).toStrictEqual({ pending: true, item: { id: board.id, name: 'Vendor renewal' }, requestId: expect.any(String) })
    const record = world.interrupts.get(asked.requestId)
    expect(record).toMatchObject({ reason: 'join-request', state: 'pending', source: 'cate-ask', narrative: 'The contract has two clauses that affect the renewal date.', actor: { id: OTHER.id },
      payload: { itemId: board.id, itemName: 'Vendor renewal', extensionId: 'notes-fixture', recordPlural: 'notes and groups' }, affordances: { accept: true, decline: true, cancel: true } })
    // Asking again while it waits is the same request.
    expect(await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'Again' })).toMatchObject({ requestId: asked.requestId })
    expect(world.interrupts.listPending()).toHaveLength(1)

    expect(await hasItemJoinMembership(record)).toBe(false)
    await resolveJoinRequest(world.interrupts, record.id, 'accept', 'human:window:1', applyItemJoinApproval, { validate: validateItemJoinApproval, hasMembership: hasItemJoinMembership })
    expect(await hasItemJoinMembership(record)).toBe(true)
    expect(fs.readFileSync(path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'item.yaml'), 'utf8')).toContain(OTHER.id)
    expect(await runDataHostOperation(terminal(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'Clause 9.2' })).toMatchObject({ record: { kind: 'note' } })
    expect(await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'More' })).toMatchObject({ ok: false, code: 'already-in-control' })

    const second = await newBoard('Q1 planning')
    const declined = await runDataHostOperation(terminal(), 'join', { item: second.id, narrative: 'Tidy it.' }) as { requestId: string }
    await resolveJoinRequest(world.interrupts, declined.requestId, 'decline', 'human:window:1', applyItemJoinApproval)
    expect(await hasItemJoinMembership(world.interrupts.get(declined.requestId))).toBe(false)
    expect(await runDataHostOperation(terminal(), 'add', { item: second.id, kind: 'note', set: { x: 1, y: 1 }, body: 'No' })).toMatchObject({ ok: false, code: 'not-in-control' })
    expect(await runDataHostOperation(terminal(), 'join', { item: second.id })).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-109: Allow on an item saved with a newer version since the request is refused before anything is recorded; the request waits, and is granted once the item can be changed', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const asked = await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'Add two clauses.' }) as { requestId: string }
    const record = world.interrupts.get(asked.requestId)
    // While the request waits, the item is saved by a newer version of the extension (pulled from a colleague).
    const file = path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'item.yaml')
    const original = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, original.replace(/^formatVersion: \d+$/m, 'formatVersion: 9'))
    expect((await (await getWorkspaceItems('ws')).view(board.id))?.readOnly).toBe('newer-version')

    const allow = () => resolveJoinRequest(world.interrupts, record.id, 'accept', 'human:window:1', applyItemJoinApproval, { validate: validateItemJoinApproval, hasMembership: hasItemJoinMembership })
    await expect(allow()).rejects.toMatchObject({ code: 'read-only', reason: 'newer-version', message: expect.stringContaining('Vendor renewal was saved with a newer version') })
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'pending' })
    expect(world.interrupts.get(record.id).joinApproval).toBeUndefined()
    expect(await hasItemJoinMembership(record)).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).not.toContain(OTHER.id)
    // The grant on its own refuses too (an approval recorded just before a restart is finished through it).
    await expect(applyItemJoinApproval(record)).rejects.toMatchObject({ code: 'read-only' })
    expect(fs.readFileSync(file, 'utf8')).not.toContain(OTHER.id)

    // The item can be changed again: the request that waited is allowed.
    fs.writeFileSync(file, original)
    await allow()
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'answered', resolution: 'accept' })
    expect(await hasItemJoinMembership(record)).toBe(true)
  })

  it('T-U-109: an item that becomes read-only between the check and the grant: the Allow is not kept, a reopen grants nothing on its own, and a new Allow gives control', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const asked = await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'Add two clauses.' }) as { requestId: string }
    const record = world.interrupts.get(asked.requestId)
    const file = path.join(root, `ws/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'item.yaml')
    const original = fs.readFileSync(file, 'utf8')
    // The check passes; the item is saved by a newer version before the grant runs.
    const validate = async (current: typeof record) => {
      await validateItemJoinApproval(current)
      fs.writeFileSync(file, original.replace(/^formatVersion: \d+$/m, 'formatVersion: 9'))
    }
    await expect(resolveJoinRequest(world.interrupts, record.id, 'accept', 'human:window:1', applyItemJoinApproval, { validate, hasMembership: hasItemJoinMembership, refused: itemJoinRefused }))
      .rejects.toMatchObject({ code: 'read-only', reason: 'newer-version' })
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'pending' })
    expect(world.interrupts.get(record.id).joinApproval).toBeUndefined()

    // The item can be changed again, and the workspace is opened again: nothing gives control without a new Allow.
    fs.writeFileSync(file, original)
    await closeWorkspaceItems('ws')
    world.interrupts = createInterruptStore({ userData: world.userData })
    await getWorkspaceItems('ws')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'pending' })
    expect(await hasItemJoinMembership(record)).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).not.toContain(OTHER.id)
    // The request can still be declined; here the user allows it again.
    await resolveJoinRequest(world.interrupts, record.id, 'accept', 'human:window:1', applyItemJoinApproval, { validate: validateItemJoinApproval, hasMembership: hasItemJoinMembership, refused: itemJoinRefused })
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'answered', resolution: 'accept' })
    expect(await hasItemJoinMembership(record)).toBe(true)
  })

  it('T-I-010: a pending control request survives a restart and is still answerable', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const asked = await runDataHostOperation(terminal(), 'join', { item: board.id, narrative: 'Add two clauses.' }) as { requestId: string }
    await closeWorkspaceItems('ws')
    world.interrupts = createInterruptStore({ userData: world.userData })
    const record = world.interrupts.get(asked.requestId)
    expect(record).toMatchObject({ state: 'pending', reason: 'join-request', payload: { itemId: board.id } })
    await resolveJoinRequest(world.interrupts, record.id, 'accept', 'human:window:1', applyItemJoinApproval, { validate: validateItemJoinApproval })
    expect(await (await getWorkspaceItems('ws')).hasControl(board.id, OTHER.id)).toBe(true)
    expect(world.interrupts.get(record.id)).toMatchObject({ state: 'answered' })
  })
})

describe('the user\'s edit of an extension\'s name and when to use it', () => {
  it('the user\'s edit is what extension list and data describe say next; the id stays', async () => {
    await install(NOTES_MANIFEST)
    const save = world.handlers.get(EXTENSION_EDIT)!
    const { extensionManager } = await import('../extensions/ExtensionManager')
    vi.mocked(extensionManager.extensionCodeChanged).mockClear(); vi.mocked(extensionManager.extensionNameChanged).mockClear()
    world.broadcasts.length = 0
    expect(await save({ window: world.window }, { extensionId: 'notes-fixture', edit: { name: 'Loose notes', whenToUse: 'Ideas only. Not for tasks.' } }))
      .toMatchObject({ ok: true, extension: { id: 'notes-fixture', name: 'Loose notes', whenToUse: 'Ideas only. Not for tasks.', version: 1, declared: { name: 'Notes Fixture', whenToUse: NOTES_MANIFEST.whenToUse } } })
    expect(world.broadcasts.filter(sent => sent.channel === EXTENSIONS_CHANGED).map(sent => sent.payload)).toStrictEqual([{ id: 'notes-fixture', kind: 'edited' }])
    expect((await runExtensionHostOperation(terminal(), 'list', {}) as { extensions: unknown[] }).extensions).toStrictEqual([expect.objectContaining({ id: 'notes-fixture', name: 'Loose notes', whenToUse: 'Ideas only. Not for tasks.', version: 1 })])
    // What data describe says follows too.
    expect(await runDataHostOperation(terminal(), 'describe', { target: 'Loose notes' })).toMatchObject({ extension: { id: 'notes-fixture', whenToUse: 'Ideas only. Not for tasks.' } })
    // The panel platform re-reads its manifests for the new name; the code is not touched.
    await vi.waitFor(() => expect(extensionManager.extensionNameChanged).toHaveBeenCalledTimes(1))
    expect(extensionManager.extensionCodeChanged).not.toHaveBeenCalled()
    // Back to the extension's own wording.
    await save({ window: world.window }, { extensionId: 'notes-fixture', edit: { whenToUse: NOTES_MANIFEST.whenToUse } })
    expect(await runDataHostOperation(terminal(), 'describe', { target: 'Loose notes' })).toMatchObject({ extension: { whenToUse: NOTES_MANIFEST.whenToUse } })
  })

  it('T-U-109: a chat hears the user\'s edit of an extension\'s name or when to use it on its next turn', async () => {
    await install(NOTES_MANIFEST)
    // As installedExtensions() wires the app's own registry.
    const stop = noteExtensionChanges(registry, (actor, note) => extensionChangeNotes.deliver(actor, note))
    try {
      const index = async () => await runExtensionHostOperation(chat(), 'list', { forChatIndex: true }) as { changes?: string[]; changeCursor?: string }
      const before = await index()
      expect((await runExtensionHostOperation(chat(), 'list', { forChatIndex: true, changeCursor: before.changeCursor }) as { changes: string[] }).changes).toStrictEqual([])
      await world.handlers.get(EXTENSION_EDIT)!({ window: world.window }, { extensionId: 'notes-fixture', edit: { whenToUse: 'Ideas only. Not for tasks.' } })
      expect((await index()).changes).toStrictEqual([englishT('extensions:changeNotes.updated', { name: 'Notes Fixture' })])
    } finally { stop() }
  })

  it('T-U-126: only a window of the app saves an edit: a call with no window, or without an extension, changes nothing', async () => {
    await install(NOTES_MANIFEST)
    const save = world.handlers.get(EXTENSION_EDIT)!
    expect(await save({}, { extensionId: 'notes-fixture', edit: { name: 'Hijacked' } })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await save({ window: world.window }, { edit: { name: 'Nameless' } })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await save({ window: world.window }, { extensionId: 'notes-fixture', edit: { name: ' ' } })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await save({ window: world.window }, { extensionId: 'nothing', edit: { name: 'X' } })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(registry.installed('notes-fixture')!.user).toStrictEqual({})
    // No agent command edits one.
    for (const command of ['edit', 'rename', 'set']) expect(await runExtensionHostOperation(chat(), command, { extension: 'notes-fixture', name: 'Agent wording' })).toMatchObject({ ok: false })
    expect(registry.installed('notes-fixture')!.user).toStrictEqual({})
  })

})

describe('remote workspaces', () => {
  const remoteChat = (): ExtensionHostCaller => chat(BUILDER, { workspaceId: 'remote' })

  it('T-U-038: extension add from a remote workspace is refused', async () => {
    expect(await runExtensionHostOperation(remoteChat(), 'add', { folder: writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST) })).toStrictEqual({ ok: false, code: 'not-local', message: 'Extensions are built in local workspaces.' })
  })

  it('T-U-037: a frontend-only extension works in a remote workspace, its items saved on the remote host', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard('Remote board', remoteChat())
    await runDataHostOperation(remoteChat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'On the host' })
    expect(fs.readdirSync(path.join(root, `remote/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'records'))).toHaveLength(1)
    expect(fs.existsSync(path.join(root, `ws/${TEST_PROJECT_DIR}/extensions`))).toBe(false)
    expect(await runDataHostOperation(remoteChat(), 'list', {})).toMatchObject({ items: [{ id: board.id, name: 'Remote board', records: 1 }] })
    expect(await runExtensionHostOperation(remoteChat(), 'open', { target: board.id })).toMatchObject({ item: { id: board.id } })
  })

  it('T-U-037: a server-backed extension can\'t be opened or given a new item in a remote workspace, but data commands work on its items there', async () => {
    await install(SERVER_MANIFEST)
    expect(await runDataHostOperation(remoteChat(), 'new', { extension: 'server-fixture', name: 'Log' })).toMatchObject({ ok: false, code: 'not-local' })
    // An item of it already in the workspace (made locally, the folder then synced to the host).
    const made = (await runDataHostOperation(chat(), 'new', { extension: 'server-fixture', name: 'Build log' }) as { item: { id: string } }).item
    await closeWorkspaceItems('ws')
    fs.cpSync(path.join(root, 'ws/.cooperate'), path.join(root, 'remote/.cooperate'), { recursive: true })
    await closeWorkspaceItems('remote')
    expect(await runExtensionHostOperation(remoteChat(), 'open', { target: made.id })).toMatchObject({ ok: false, code: 'not-local' })
    expect(await runExtensionHostOperation(remoteChat(), 'screenshot', { extension: 'server-fixture' })).toMatchObject({ ok: false, code: 'not-local' })
    expect(await runDataHostOperation(remoteChat(), 'add', { item: made.id, kind: 'line', body: 'still plain text' })).toMatchObject({ record: { kind: 'line' } })
    expect(await runDataHostOperation(remoteChat(), 'records', { item: made.id })).toMatchObject({ total: 1 })
  })

  it('T-U-049: Keep in workspace… in a remote workspace is refused with its reason and no folder picker opens; a local one opens the picker', async () => {
    const { dialog } = await import('electron')
    const picker = vi.mocked(dialog.showOpenDialog)
    picker.mockClear()
    await install(NOTES_MANIFEST)
    const board = await newBoard('Remote board', remoteChat())
    const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
    expect(await act({}, { action: 'pickFolder', workspaceId: 'remote', itemId: board.id })).toMatchObject({ ok: false, code: 'not-local', reason: 'remote-workspace' })
    expect(picker).not.toHaveBeenCalled()
    // Nothing moved: the item is where it was, in the workspace's own storage on the host.
    expect(fs.existsSync(path.join(root, `remote/${TEST_PROJECT_DIR}/extensions/notes-fixture`, board.id, 'item.yaml'))).toBe(true)
    // An item that isn't there has nothing to pick a folder for, remote or not.
    expect(await act({}, { action: 'pickFolder', workspaceId: 'remote', itemId: 'itm_000000' })).toBeNull()
    expect(picker).not.toHaveBeenCalled()

    const local = await newBoard('Local board')
    expect(await act({}, { action: 'pickFolder', workspaceId: 'ws', itemId: local.id })).toBeNull()
    expect(picker).toHaveBeenCalledTimes(1)
  })

  it('T-U-051: Delete… in a remote workspace names the git folder when the host says the item\'s folder is in a repository, and not otherwise', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard('Remote board', remoteChat())
    const act = world.handlers.get(EXTENSION_ITEM_ACTION)!
    // In the workspace's own storage: never a git folder, even in a repository.
    fs.mkdirSync(path.join(root, 'remote/.git'))
    expect(await act({}, { action: 'deleteInfo', workspaceId: 'remote', itemId: board.id })).toMatchObject({ savedIn: 'workspace', gitFolder: null, folder: null })
    // Kept in a folder of a repository on the host.
    expect(await act({}, { action: 'keep', workspaceId: 'remote', itemId: board.id, destination: 'boards/remote-board' })).toStrictEqual({ ok: true, path: 'boards/remote-board' })
    expect(await act({}, { action: 'deleteInfo', workspaceId: 'remote', itemId: board.id })).toMatchObject({ savedIn: 'folder', gitFolder: 'boards/remote-board', folder: 'boards/remote-board' })
    // No repository on the host: the folder, and no git.
    fs.rmSync(path.join(root, 'remote/.git'), { recursive: true })
    expect(await act({}, { action: 'deleteInfo', workspaceId: 'remote', itemId: board.id })).toMatchObject({ savedIn: 'folder', gitFolder: null, folder: 'boards/remote-board' })
    // The host can't be asked: the same as no repository.
    world.remoteVcs = { isRepo: async () => { throw new Error('host offline') }, monitorStatus: async () => { throw new Error('host offline') } }
    expect(await act({}, { action: 'deleteInfo', workspaceId: 'remote', itemId: board.id })).toMatchObject({ savedIn: 'folder', gitFolder: null, folder: 'boards/remote-board' })
  })
})

describe('a search result opened at its record (REQ-053.3)', () => {
  const act = (request: Record<string, unknown>) => world.handlers.get(EXTENSION_ITEM_ACTION)!({ window: {} }, request) as Promise<any>
  const addNote = async (item: string, body: string) => (await runDataHostOperation(chat(), 'add', { item, kind: 'note', set: { x: 1, y: 2 }, body }) as { record: { id: string } }).record.id

  it('T-U-135: the target of a result is its item, its record and the extension\'s panel; a deleted record or item is refused', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = await addNote(board.id, 'Call Northwind')
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id, recordId: note })).toStrictEqual({
      item: { id: board.id, name: 'Vendor renewal', kind: 'board', extension: 'notes-fixture' }, record: note, extensionPanelId: NOTES_MANIFEST.panels[0]!.id })
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id, recordId: 'note_ffffff' })).toMatchObject({ ok: false, code: 'no-such-record' })
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: 'itm_ffffff', recordId: note })).toMatchObject({ ok: false, code: 'no-such-item' })
    // With no record the item itself is the target (a result for the item's own name): no record to land on.
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id })).toStrictEqual({
      item: { id: board.id, name: 'Vendor renewal', kind: 'board', extension: 'notes-fixture' }, record: null, extensionPanelId: NOTES_MANIFEST.panels[0]!.id })
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: 'itm_ffffff' })).toMatchObject({ ok: false, code: 'no-such-item' })
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id, recordId: 7 })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await act({ action: 'openTarget', workspaceId: 'ws' })).toMatchObject({ ok: false, code: 'bad-args' })
    // Removed: its item still has a panel to open in, which shows the removed state.
    await registry.remove('notes-fixture')
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id, recordId: note })).toMatchObject({ item: { id: board.id }, record: note, extensionPanelId: NOTES_MANIFEST.panels[0]!.id })
    expect(await act({ action: 'openTarget', workspaceId: 'ws', itemId: board.id })).toMatchObject({ item: { id: board.id }, record: null, extensionPanelId: NOTES_MANIFEST.panels[0]!.id })
  })

  it('T-U-135: a panel the user opened or revealed at a record hears the record, new or already open, and its context names it', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const first = await addNote(board.id, 'Land here')
    const second = await addNote(board.id, 'Then here')
    const events: unknown[] = []
    const listen = () => subscribePanel({ wc: { send: (_channel: string, event: unknown) => { events.push(event) }, isDestroyed: () => false } as never, extensionId: 'notes-fixture', workspaceId: 'ws', panelId: 'search-panel', topic: 'panel.record' })
    // Just opened by the window: no page is listening yet. It hears the record once it does.
    expect(await act({ action: 'landOn', workspaceId: 'ws', itemId: board.id, panelId: 'search-panel', recordId: first })).toStrictEqual({ ok: true })
    expect(await runPanelHostOperation(panel('notes-fixture', 'search-panel'), 'cate.panel.context')).toMatchObject({ item: { id: board.id }, record: first })
    listen()
    expect(events).toStrictEqual([{ panelId: 'search-panel', topic: 'panel.record', payload: { record: first } }])
    // Already open and listening: it hears the next record at once.
    await act({ action: 'landOn', workspaceId: 'ws', itemId: board.id, panelId: 'search-panel', recordId: second })
    expect(events.at(-1)).toStrictEqual({ panelId: 'search-panel', topic: 'panel.record', payload: { record: second } })
    expect((await runPanelHostOperation(panel('notes-fixture', 'search-panel'), 'cate.panel.context') as { record: unknown }).record).toBe(second)
    expect(await act({ action: 'landOn', workspaceId: 'ws', itemId: board.id, panelId: 'search-panel' })).toMatchObject({ ok: false, code: 'bad-args' })
    expect(events).toHaveLength(2)
  })
})

it('T-U-116 an unapproved install fails with instructions and leaves the existing request untouched', async()=>{
  const added = await runExtensionHostOperation(chat(), 'add', {folder:writeExtensionFolder(app(NOTES_MANIFEST.id),NOTES_MANIFEST)}) as {status:string;requestId:string}
  expect(added.status).toBe('pending')
  const requestsBefore=registry.approvals()
  for(const extension of [NOTES_MANIFEST.id,NOTES_MANIFEST.name]){
    const command={extension,action:'refresh'}
    expect(await runExtensionHostOperation(terminal(),'call',command)).toMatchObject({
      ok:false,code:'approval-required',message:englishT('extensions:actionCalls.approveInstall', { name: NOTES_MANIFEST.name }),
    })
    expect(await runExtensionHostOperation({...terminal(),workspaceId:'remote'},'call',command)).toMatchObject({ok:false,code:'not-found'})
  }
  expect(registry.approvals()).toStrictEqual(requestsBefore)
})

// Remote Works Like Local (T-U-23.4.39): `cooperate extension open` from a terminal a joined screen
// started is answered on the server. The open the agent or the CLI asked for is drawn as the agent's
// work, so it reaches the shared layout while the screen holds control; a person's click and an
// extension page's open stay a person's. With no window showing the workspace, the item's panel goes
// into the workspace's layout.
describe('T-U-23.4.39 an extension item the agent or the CLI opens', () => {
  it('the agent\'s and the CLI\'s open is marked the agent\'s, and that window\'s drawing is then taken as the agent\'s', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0; resetAgentDrawingForTests()
    const opened = await runExtensionHostOperation(terminal(), 'open', { target: board.id }) as { panelId: string }
    expect(opened.panelId).toBeTruthy()
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST).map(sent => sent.payload.byAgent)).toStrictEqual([true])
    // Not in control here (a joined screen is): that window's drawing goes as the agent's; another window's and a person's don't.
    expect(windowChangeOrigin('view-1', 'agent', 10, false)).toBe('agent:window:view-1')
    expect(windowChangeOrigin('view-2', 'agent', 20, false)).toBeNull()
    expect(windowChangeOrigin('view-1', 'person', 10, false)).toBeNull()
  })

  it('an extension page\'s open is a person\'s: not marked, and the window\'s drawing is not taken as the agent\'s', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0; resetAgentDrawingForTests()
    await runExtensionHostOperation(panel('notes-fixture'), 'open', { target: board.id })
    const request = world.sent.find(sent => sent.channel === EXTENSION_OPEN_REQUEST)
    expect(request?.payload).toBeDefined()
    expect(request!.payload).not.toHaveProperty('byAgent')
    expect(windowChangeOrigin('view-1', 'agent', 10, false)).toBeNull()
  })

  it('with no window showing the workspace, the item\'s panel goes into its layout, at the record asked for; nothing is sent to a window', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    const note = (await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 1 }, body: 'Call the vendor' }) as { record: { id: string } }).record.id
    world.panels.length = 0; world.sent.length = 0; layoutOpens.placed.length = 0; resetAgentDrawingForTests()
    world.window = undefined
    const opened = await runExtensionHostOperation(terminal(), 'open', { target: board.id, record: note })
    expect(opened).toMatchObject({ panelId: 'layout-1', item: { id: board.id, name: 'Vendor renewal' }, record: note, alreadyOpen: false })
    expect(layoutOpens.placed).toStrictEqual([{ workspaceId: 'ws', viewer: { type: 'extension', extensionId: 'notes-fixture', extensionPanelId: 'board', itemId: board.id, recordId: note }, options: { title: 'Vendor renewal' } }])
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toStrictEqual([])
    // The panel is landed at the record, so a screen showing it opens there.
    expect(await runPanelHostOperation(panel('notes-fixture', 'layout-1'), 'cate.panel.context')).toMatchObject({ item: { id: board.id }, record: note })
  })

  it('with no window showing the workspace, a person\'s open (an extension page\'s) places nothing in the layout', async () => {
    await install(NOTES_MANIFEST)
    const board = await newBoard()
    world.panels.length = 0; world.sent.length = 0; layoutOpens.placed.length = 0
    world.window = undefined
    expect(await runExtensionHostOperation(panel('notes-fixture'), 'open', { target: board.id })).toMatchObject({ panelId: null, alreadyOpen: false })
    expect(layoutOpens.placed).toStrictEqual([])
    expect(world.sent.filter(sent => sent.channel === EXTENSION_OPEN_REQUEST)).toStrictEqual([])
  })
})

// Requirement: REQ-004: Both native pickers shall use the initiating window and support cancellation.
it('T-I-18.90.03 native transfer dialogs return cancellation before changing the registry', async () => {
  const { dialog } = await import('electron')
  await install(NOTES_MANIFEST)
  const transfer = world.handlers.get('extension:transfer')!
  const event = { window: world.window }
  await expect(transfer(event, { action: 'export', id: 'notes-fixture' })).resolves.toStrictEqual({ kind: 'cancelled' })
  expect(dialog.showSaveDialog).toHaveBeenCalledWith(world.window, expect.objectContaining({ defaultPath: 'Notes Fixture.cooperate-extension' }))
  await expect(transfer(event, { action: 'pick' })).resolves.toStrictEqual({ kind: 'cancelled' })
  expect(dialog.showOpenDialog).toHaveBeenCalledWith(world.window, expect.objectContaining({ properties: ['openFile'] }))
  expect(registry.installed('notes-fixture')?.version).toBe(1)
})

// Covers: T-I-18.90.09
// Requirement: REQ-018: When replacing code from an archive, the app shall upgrade existing workspace items without discarding saved records.
it('an imported notes upgrade keeps workspace records and their backup', async () => {
  await install(NOTES_MANIFEST)
  const board = await newBoard()
  await runDataHostOperation(chat(), 'add', { item: board.id, kind: 'note', set: { x: 1, y: 2 }, body: 'Keep me' })
  const dir = path.join(root, 'sender')
  const sender = createAgentExtensions({ dir })
  const folder = writeExtensionFolder(path.join(root, 'v2'), NOTES_V2_MANIFEST, { 'upgrade.js': NOTES_UPGRADE })
  const added = await sender.add(folder, { workspaceId: 'ws', local: true, actorId: null, chat: false })
  if (typeof added.requestId !== 'string') throw new Error('Expected install request')
  await sender.answerApproval(added.requestId, 'install')
  const file = path.join(root, 'transfer.cooperate-extension')
  await createExtensionTransfer(sender, dir).exportTo('notes-fixture', file)
  const receiver = createExtensionTransfer(registry, path.join(world.userData, 'extensions'))
  const review = await receiver.inspect(1, file)
  if (review.kind !== 'review') throw new Error('Expected review')
  await receiver.finish(1, review.token, true)
  await expect(runDataHostOperation(chat(), 'show', { item: board.id })).resolves.toMatchObject({ formatVersion: 2 })
  await expect(runDataHostOperation(chat(), 'records', { item: board.id })).resolves.toMatchObject({ records: [{ summary: 'Keep me', fields: { due: '2026-12-01' } }] })
  await expect(runDataHostOperation(chat(), 'backups', { item: board.id })).resolves.toMatchObject({ backups: [expect.anything()] })
})
