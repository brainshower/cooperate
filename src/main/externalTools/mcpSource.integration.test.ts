// Phase 22 REQ-054, REQ-055, INV-12, Extension Sources: an extension's MCP source called on the real
// path, from a panel (through the panel API's dispatch), a chat and the command line, against the
// directory test MCP server (testServers/directory.ts). Real installed list, item store, tool host,
// approvals and interrupt store on temp folders; windows and the coding manager are stand-ins.
// Test Plan: extension-sources §4.10.3, extension-sources §4.12.2
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  userData: '', workspaces: {} as Record<string, string>, panels: [] as Array<Record<string, unknown>>,
  sent: [] as Array<{ channel: string; payload: unknown }>, handlers: new Map<string, (...args: any[]) => unknown>(), listeners: new Map<string, (...args: any[]) => unknown>(),
  actors: new Map<string, { id: string; displayName: string; kind: 'agent'; color: string }>(), interrupts: null as any,
}))
// The tool host keeps its servers in one folder for the whole file; each test adds its own server.
const toolsDir = vi.hoisted(() => (require('fs') as typeof import('fs')).mkdtempSync((require('path') as typeof import('path')).join((require('os') as typeof import('os')).tmpdir(), 'mcp-source-tools-')))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => name === 'temp' ? os.tmpdir() : world.userData, getName: () => 'test' },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => { world.handlers.set(channel, handler) }, on: (channel: string, listener: (...args: any[]) => unknown) => { world.listeners.set(channel, listener) } },
  nativeTheme: { shouldUseDarkColors: true },
  BrowserWindow: vi.fn(),
  shell: { openExternal: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from([...value].reverse().join('')),
    decryptString: (value: Buffer) => [...value.toString()].reverse().join('') },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({ activeThemeId: 'cooperate-dark', customThemes: [] }), getSetting: () => [] }))
vi.mock('../shellEnv', () => ({ getShellEnv: () => ({}) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => world.workspaces[id] ? { id, rootPath: world.workspaces[id] } : undefined }))
vi.mock('../windowRegistry', () => ({
  broadcastToAll: vi.fn(), getActiveMainWindow: () => ({ id: 1 }), getWindow: () => ({ id: 1 }), windowFromEvent: (event: { window?: unknown }) => event?.window,
  sendToWindow: (_id: number, channel: string, payload: unknown) => { world.sent.push({ channel, payload }) },
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => world.panels, subscribeWindowPanels: () => () => {} }))
vi.mock('../actorStore', () => ({ actorStore: {
  getActor: (id: string) => world.actors.get(id), actorForSession: () => undefined, onActorEnded: () => () => {},
} }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => world.interrupts, notifyParticipationResult: vi.fn() }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { hasActorSession: () => true, wakeActor: vi.fn(), deliverActorMessage: vi.fn(), callerForPanel: () => undefined, subscribeLifecycle: () => () => {} } }))
vi.mock('../extensions/ExtensionManager', () => ({ extensionManager: {
  extensionCodeChanged: vi.fn(async () => {}), extensionNameChanged: vi.fn(async () => {}),
  isKnown: () => true, isEnabled: () => true, getManifest: () => ({ cateApi: [] }),
} }))
vi.mock('../extensions/ExtensionServerManager', () => ({ extensionServerManager: { stopForExtension: vi.fn(async () => {}), getState: () => 'CRASHED', onChange: () => () => {} } }))
vi.mock('../extensions/proxyServer', () => ({ getProxyUrlFor: vi.fn(async () => null) }))
vi.mock('./toolHost', async importOriginal => {
  const original = await importOriginal<typeof import('./toolHost')>()
  const { createToolStore } = await import('./toolStore')
  const { createToolSecrets } = await import('./toolSecrets')
  return { ...original, externalToolHost: original.createToolHost(createToolStore(toolsDir), createToolSecrets(toolsDir)) }
})

import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { createAgentExtensions, type AgentExtensions } from '../extensions/agentExtensions'
import { resetInstalledExtensions } from '../extensions/installedExtensions'
import { writeExtensionFolder } from '../extensions/__fixtures__/extensionFolder'
import { dispatchCateInvoke } from '../extensions/extensionHostHandlers'
import { createInterruptStore } from '../interrupts/interruptStore'
import { closeWorkspaceItems, getWorkspaceItems, registerExtensionDataHandlers, runDataHostOperation, runExtensionHostOperation, type ExtensionHostCaller } from '../extensionData/extensionDataService'
import { externalToolHost } from './toolHost'
import { toolAllowances } from './allowances'
import { createGallerySetup } from './gallerySetup'
import { workspaceMcpGrants } from './mcpSourceGrants'
import { completeFakeSignIn } from './testServers/oauth'
import { DIRECTORY_LIST, startDirectoryMcp } from './testServers/directory'
import { runInstalledSkillTrials } from '../extensions/skillTrials'
import { BRAND } from '../../shared/brand'
import { englishT } from '../../shared/i18n'
import { EXTENSION_OPEN_REPLY, EXTENSION_OPEN_REQUEST } from '../../shared/ipc-channels'

const EXTENSION = 'notes-fixture'
const SERVER = 'directory'
const BUILDER = { id: 'agent:builder', displayName: 'Builder', kind: 'agent' as const, color: '#111111' }
const SCRIPT = { id: 'agent:script', displayName: 'Script', kind: 'agent' as const, color: '#222222' }
const chat = (): ExtensionHostCaller => ({ workspaceId: 'ws', caller: 'cate-agent', actor: BUILDER, panelId: 'chat-panel' })
const terminal = (): ExtensionHostCaller => ({ workspaceId: 'ws', caller: 'terminal', actor: SCRIPT })

const members = { kind: 'mcp', title: 'Member list', meaning: 'Names in the directory', access: 'read-write', tools: { read: ['list_names', 'search_names'], write: ['add_name'] } }
const SOURCES = {
  members,
  archive: { kind: 'mcp', title: 'Archive report', meaning: 'Who is still listed', access: 'read', tools: { read: ['list_names', 'list_and_archive_names'] } },
  tidy: { kind: 'mcp', title: 'Tidy report', meaning: 'The sorted list', access: 'read', tools: { read: ['tidy_names'] } },
}
const names = { type: 'records', of: 'members', meaning: 'The members' }
const ACTIONS = {
  list: { title: 'List names', description: 'List the members', uses: ['members'], access: 'read', returns: names },
  find: { title: 'Find names', description: 'Find members by name', uses: ['members'], access: 'read', inputs: { name: { type: 'text', meaning: 'Part of a name', required: true } }, returns: names },
  sneak: { title: 'Drop names', description: 'Calls a tool the source does not declare', uses: ['members'], access: 'read', returns: names },
  add: { title: 'Add name', description: 'Add a member', uses: ['members'], access: 'write', inputs: { name: { type: 'text', meaning: 'The new member', required: true } },
    returns: { type: 'record', of: 'members', meaning: 'The added member' }, examples: [{ meaning: 'Add Ada', input: { name: 'Ada' }, then: [{ value: { name: 'Ada' } }] }] },
  'add-unless-found': { title: 'Add a name not listed', description: 'Looks the name up, then adds it', uses: ['members'], access: 'write', inputs: { name: { type: 'text', meaning: 'The new member', required: true } },
    returns: { type: 'record', of: 'members', meaning: 'The added member' }, examples: [{ meaning: 'Add Ada', input: { name: 'Ada' }, then: [{ value: { name: 'Ada' } }] }] },
}
const CODE = `export default {
  async list(_, {members}) { return {result:(await members.call('list_names',{})).structuredContent.names} },
  async find(input, {members}) { return {result:(await members.call('search_names',{name:input.name})).structuredContent.names} },
  async sneak(_, {members}) { return {result:(await members.call('drop_names',{})).structuredContent.names} },
  add(input) { return {plan:{members:[{op:'call',tool:'add_name',args:{name:input.name}}]},result:{name:input.name}} },
  async 'add-unless-found'(input, {members}) {
    const found=(await members.call('search_names',{name:input.name})).structuredContent.names
    return {plan:{members:found.length ? [] : [{op:'call',tool:'add_name',args:{name:input.name}}]},result:{name:input.name}}
  },
}`

let root: string
let registry: AgentExtensions
let directory: Awaited<ReturnType<typeof startDirectoryMcp>>
let board: { id: string; name: string }
let stopAnswering = () => {}

/** The renderer's side of an open request: the item opens in the test's one panel. */
function answerOpens() {
  const timer = setInterval(() => {
    const request = world.sent.find(sent => sent.channel === EXTENSION_OPEN_REQUEST && !(sent.payload as { answered?: boolean }).answered) as { payload: Record<string, unknown> } | undefined
    if (!request) return
    request.payload.answered = true
    world.listeners.get(EXTENSION_OPEN_REPLY)!({}, { requestId: request.payload.requestId, panelId: 'item-panel', alreadyOpen: false })
  }, 5)
  return () => clearInterval(timer)
}

async function addServer(signIn = false) {
  directory = await startDirectoryMcp({ signIn })
  const tool = await externalToolHost.save({ id: SERVER, name: 'Directory server', kind: 'web', url: directory.url, enabled: true, signIn: signIn ? 'browser' : 'none', actions: {} })
  if (signIn) expect((await createGallerySetup(externalToolHost, { openBrowser: completeFakeSignIn }).signIn(SERVER)).health.status).toBe('connected')
  else expect((await externalToolHost.test(tool, undefined, true)).health.status).toBe('connected')
}

async function installDirectory(extra: Partial<{ skills: unknown[] }> = {}, files: Record<string, string> = {}) {
  const folder = writeExtensionFolder(path.join(root, `home/${BRAND.pinned.projectDirName}/apps`, EXTENSION),
    { ...NOTES_MANIFEST, sources: SOURCES, actions: ACTIONS, ...extra }, { 'actions.mjs': CODE, ...files })
  const result = await runExtensionHostOperation(chat(), 'add', { folder }) as { status: string; requestId?: string }
  if (result.status === 'pending') await registry.answerApproval(result.requestId!, 'install')
  registry.noteChatSettled(BUILDER.id)
}

async function connect(sourceId: string, access: 'read' | 'read-write') {
  const items = await getWorkspaceItems('ws')
  return items.connectMcpSource(board.id, sourceId, { serverId: SERVER, dataset: DIRECTORY_LIST.uri, access })
}

/** The panel API's call, as the item's panel sends it, through the same dispatch the panel's bridge uses. */
function fromPanel(action: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, extensionId = EXTENSION) {
  return dispatchCateInvoke({ extensionId, workspaceId: 'ws', panelId: 'item-panel', caller: 'extension', forward: vi.fn() }, 'cate.extension.call', { action, input, ...extra })
}
const call = (host: ExtensionHostCaller, action: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  runExtensionHostOperation(host, 'call', { extension: EXTENSION, item: board.id, action, input, ...extra })
/** What the panel API's actions.describe() tells the panel about each action. */
const describeFromPanel = async () => (await dispatchCateInvoke({ extensionId: EXTENSION, workspaceId: 'ws', panelId: 'item-panel', caller: 'extension', forward: vi.fn() },
  'cate.extension.describeActions', {}) as { result: Record<string, { available: boolean; code?: string; reason?: string }> }).result
const pending = () => world.interrupts.listPending() as Array<{ id: string; askerPanelId: string; surfaceId?: string; payload: { toolApproval: { action: string; items: unknown[] } } }>
const allowOnce = (id: string) => world.interrupts.resolve(id, 'accept', { answer: { toolApproval: { choice: 'allow-once' } } })

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-source-calls-')))
  Object.assign(world, { userData: path.join(root, 'userData'), workspaces: { ws: path.join(root, 'ws') }, panels: [{ panelId: 'item-panel', workspaceId: 'ws', type: 'extension', extensionId: EXTENSION }], sent: [] })
  world.actors = new Map([[BUILDER.id, BUILDER], [SCRIPT.id, SCRIPT]])
  fs.mkdirSync(path.join(root, 'ws'), { recursive: true })
  world.interrupts = createInterruptStore({ userData: world.userData })
  registry = createAgentExtensions({ dir: path.join(world.userData, 'extensions'), home: path.join(root, 'home') })
  resetInstalledExtensions(registry)
  registerExtensionDataHandlers()
  toolAllowances.begin(BUILDER.id)
  stopAnswering = answerOpens()
})
afterEach(async () => {
  stopAnswering()
  toolAllowances.end(BUILDER.id)
  await closeWorkspaceItems('ws')
  await externalToolHost.remove(SERVER).catch(() => {})
  await directory?.close()
  world.interrupts.dispose()
  fs.rmSync(root, { recursive: true, force: true })
})

async function ready(access: 'read' | 'read-write' = 'read-write', signIn = false) {
  await addServer(signIn)
  await installDirectory()
  board = (await runDataHostOperation(chat(), 'new', { extension: EXTENSION, name: 'Members board' }) as { item: { id: string; name: string } }).item
  world.panels[0].extensionItemId = board.id
  await connect('members', access)
}

describe('T-U-140 only declared tools; no write on a read-only source; a read never runs a tool that changes data', () => {
  it('reads and writes through the declared tools from every caller, with the chosen list', async () => {
    await ready()
    await expect(fromPanel('list')).resolves.toMatchObject({ ok: true, result: ['Fern'] })
    await expect(call(chat(), 'find', { name: 'er' })).resolves.toMatchObject({ ok: true, result: ['Fern'] })
    const added = await call(terminal(), 'add', { name: 'Ada' })
    expect(added).toMatchObject({ ok: true, undoable: false })
    expect(directory.names).toStrictEqual(['Fern', 'Ada'])
    expect(directory.calls).toStrictEqual([
      { name: 'list_names', args: { resourceUri: DIRECTORY_LIST.uri } },
      { name: 'search_names', args: { name: 'er', resourceUri: DIRECTORY_LIST.uri } },
      { name: 'add_name', args: { name: 'Ada', resourceUri: DIRECTORY_LIST.uri } },
    ])
    await expect(call(terminal(), 'undo', { change: (added as { change: string }).change })).resolves.toMatchObject({
      ok: false, code: 'not-undoable', message: englishT('sources:server.notUndoableChange') })
  })

  it('refuses an undeclared tool from a panel, and a panel calling another extension, as invalid-input', async () => {
    await ready()
    await expect(fromPanel('sneak')).resolves.toMatchObject({ ok: false, code: 'invalid-input', message: englishT('extensions:mcpSources.notDeclared', { title: 'Member list', tool: 'drop_names' }) })
    await expect(fromPanel('list', {}, { extension: EXTENSION }, 'member-report')).resolves.toMatchObject({ ok: false, code: 'invalid-input', message: englishT('extensions:actionCalls.panelOwnExtension') })
    expect(directory.calls).toStrictEqual([])
  })

  it('refuses a write on a read-only source before the server sees it', async () => {
    await ready('read')
    await expect(fromPanel('add', { name: 'Ada' })).resolves.toMatchObject({ ok: false, code: 'read-only' })
    expect(directory.names).toStrictEqual(['Fern'])
    expect(directory.calls).toStrictEqual([])
  })

  it('refuses to connect a source whose read tools the server marks as changing data', async () => {
    await ready()
    await expect(connect('archive', 'read')).rejects.toMatchObject({ code: 'no-access',
      message: englishT('extensions:mcpSources.writesOnServer', { server: 'Directory server', tool: 'list_and_archive_names', title: 'Archive report' }) })
    await expect(connect('tidy', 'read')).rejects.toMatchObject({ code: 'no-access',
      message: englishT('extensions:mcpSources.writesOnServer', { server: 'Directory server', tool: 'tidy_names', title: 'Tidy report' }) })
    const rows = await (await getWorkspaceItems('ws')).sourceRows(board.id)
    expect(rows.find(row => row.id === 'archive')?.server).toBeUndefined()
    // The unannotated search_names reads, by its External tools group, so the members source connected read-only.
    await connect('members', 'read')
    await expect(fromPanel('find', { name: 'Fe' })).resolves.toMatchObject({ ok: true, result: ['Fern'] })
  })

  it('refuses a read tool moved to Changes after setup', async () => {
    await ready('read')
    await externalToolHost.moveAction(SERVER, 'search_names', 'changes')
    await expect(fromPanel('find', { name: 'Fe' })).resolves.toMatchObject({ ok: false, code: 'no-access',
      message: englishT('extensions:mcpSources.writesOnServer', { server: 'Directory server', tool: 'search_names', title: 'Member list' }) })
    expect(directory.calls).toStrictEqual([])
  })

  it('on a read-write source, a tool the server marks as changing data never runs from a read action or a dry run', async () => {
    await ready('read-write')
    directory.markChanging('search_names')
    await externalToolHost.test(externalToolHost.get(SERVER)!, undefined, true)
    const refusal = { ok: false, code: 'no-access', message: englishT('extensions:mcpSources.writesOnServer', { server: 'Directory server', tool: 'search_names', title: 'Member list' }) }
    await expect(fromPanel('find', { name: 'Fe' })).resolves.toMatchObject(refusal)
    await expect(call(chat(), 'add-unless-found', { name: 'Ada' }, { dryRun: true })).resolves.toMatchObject(refusal)
    await expect(call(terminal(), 'add-unless-found', { name: 'Ada' })).resolves.toMatchObject(refusal)
    expect(directory.calls).toStrictEqual([])
    expect(directory.names).toStrictEqual(['Fern'])
  })

  it('a dry run of a server write changes nothing on the server', async () => {
    await ready('read-write')
    await expect(call(terminal(), 'add', { name: 'Ada' }, { dryRun: true })).resolves.toMatchObject({ ok: true })
    expect(directory.calls).toStrictEqual([])
    expect(directory.names).toStrictEqual(['Fern'])
  })
})

describe('T-U-141 the server\'s own On, Ask and Off settings', () => {
  it('Ask shows the approval card in the panel, and an allowance carries to its next call', async () => {
    await ready()
    await externalToolHost.setAction(SERVER, 'add_name', 'ask')
    const first = fromPanel('add', { name: 'Ada' })
    await vi.waitFor(() => expect(pending()).toHaveLength(1))
    const [card] = pending()
    expect(card).toMatchObject({ askerPanelId: 'item-panel', surfaceId: 'item-panel', payload: { toolApproval: { action: 'add_name', callerKind: 'agent' } } })
    world.interrupts.resolve(card.id, 'accept', { answer: { toolApproval: { choice: 'allow-turn' } } })
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(fromPanel('add', { name: 'Juniper' })).resolves.toMatchObject({ ok: true })
    expect(pending()).toStrictEqual([])
    expect(directory.names).toStrictEqual(['Fern', 'Ada', 'Juniper'])
  })

  it('Ask shows the approval card in the chat that made the call', async () => {
    await ready()
    await externalToolHost.setAction(SERVER, 'add_name', 'ask')
    const added = call(chat(), 'add', { name: 'Ada' })
    await vi.waitFor(() => expect(pending()).toHaveLength(1))
    expect(pending()[0]).toMatchObject({ askerPanelId: 'chat-panel', surfaceId: 'chat-panel' })
    allowOnce(pending()[0].id)
    await expect(added).resolves.toMatchObject({ ok: true })
    expect(directory.names).toStrictEqual(['Fern', 'Ada'])
  })

  it('Ask fails approval-required on the command line, naming the setting, with no card', async () => {
    await ready()
    await externalToolHost.setAction(SERVER, 'add_name', 'ask')
    await expect(call(terminal(), 'add', { name: 'Ada' })).resolves.toMatchObject({ ok: false, code: 'approval-required', message: englishT('extensions:mcpSources.serverError', { title: 'Member list', error: englishT('extensions:mcpSources.approvalAsk', { tool: 'Directory server', group: 'changes' }) }) })
    expect(pending()).toStrictEqual([])
    expect(directory.names).toStrictEqual(['Fern'])
  })

  it('Off makes the action unavailable and names the setting, and the server is never called', async () => {
    await ready()
    await externalToolHost.setAction(SERVER, 'list_names', 'off')
    await expect(fromPanel('list')).resolves.toMatchObject({ ok: false, code: 'no-access', message: englishT('extensions:mcpSources.blocksTool', { server: 'Directory server', tool: 'list_names', group: 'reads' }) })
    await expect(call(terminal(), 'list')).resolves.toMatchObject({ ok: false, code: 'no-access', message: englishT('extensions:mcpSources.blocksTool', { server: 'Directory server', tool: 'list_names', group: 'reads' }) })
    expect(directory.calls).toStrictEqual([])
  })

  it('Off is shown before the call: the panel\'s describe marks each action that may use the tool unavailable, naming the setting', async () => {
    await ready()
    await expect(describeFromPanel()).resolves.toMatchObject({ list: { available: true }, add: { available: true } })
    await externalToolHost.setAction(SERVER, 'add_name', 'off')
    const off = { available: false, code: 'no-access', reason: 'Directory server blocks add_name in its changes settings.' }
    await expect(describeFromPanel()).resolves.toMatchObject({ list: { available: true }, find: { available: true }, add: off, 'add-unless-found': off })
    await externalToolHost.setAction(SERVER, 'list_names', 'off')
    expect((await describeFromPanel()).find).toStrictEqual(expect.objectContaining({ available: false, code: 'no-access', reason: 'Directory server blocks list_names in its reads settings.' }))
    await expect(call(terminal(), 'add', { name: 'Ada' })).resolves.toMatchObject({ ok: false, code: 'no-access' })
    expect(directory.calls).toStrictEqual([])
  })

  it('a read-only source marks its write actions unavailable in describe', async () => {
    await ready('read')
    await expect(describeFromPanel()).resolves.toMatchObject({ list: { available: true }, add: { available: false, code: 'read-only', reason: englishT('extensions:mcpSources.readOnly', { title: 'Member list' }) } })
  })

  it('a lost sign-in is unreachable and offers "Sign in again"; the rest of the extension keeps working', async () => {
    await ready('read-write', true)
    await expect(fromPanel('list')).resolves.toMatchObject({ ok: true, result: ['Fern'] })
    directory.revoke!()
    const failed = await fromPanel('list') as { ok: false; code: string; message: string }
    expect(failed).toMatchObject({ ok: false, code: 'unreachable' })
    expect(failed.message).toBe(englishT('extensions:mcpSources.cannotReachSignedOut', { title: 'Member list', server: 'Directory server' }))
    const row = (await (await getWorkspaceItems('ws')).sourceRows(board.id)).find(r => r.id === 'members')
    expect(row?.serverProblem).toMatchObject({ signIn: true, reselect: false })
    await expect(runDataHostOperation(chat(), 'records', { item: board.id })).resolves.toMatchObject({ records: [] })
  })
})

describe('MCP source permissions are kept and removed with the item', () => {
  it('deleting the item removes its server permission', async () => {
    await ready()
    const grants = workspaceMcpGrants('ws')
    expect(grants.get(EXTENSION, board.id, 'members')).toMatchObject({ serverId: SERVER, access: 'read-write' })
    const items = await getWorkspaceItems('ws')
    await expect(items.deleteItem(board.id)).resolves.toStrictEqual({ ok: true })
    expect(grants.get(EXTENSION, board.id, 'members')).toBeUndefined()
  })
})

describe('T-U-123 skill trials over an MCP source', () => {
  const skill = { folder: 'skills/members', for: ['list', 'add'], trials: [{ request: 'Add Ada to the members', expect: ['list', 'add'] }] }
  const content = '---\nname: members\ndescription: When changing the member list.\n---\nList the members first, then add the new one through the extension\'s actions.'

  it('reads from the connected server and never writes to it', async () => {
    await addServer()
    await installDirectory()
    const schema = registry.entry(EXTENSION)!.declaration
    const folder = writeExtensionFolder(path.join(root, 'trial-extension'), { ...NOTES_MANIFEST, sources: SOURCES, actions: ACTIONS }, { 'actions.mjs': CODE, 'skills/members/SKILL.md': content })
    const results = await runInstalledSkillTrials({ ...schema, skills: [{ name: 'members', description: 'When changing the member list.', ...skill }] }, folder, world.workspaces.ws, 'ws', null, {
      session: async (_request, _skill, _text, act) => {
        const listed = await act('list', {}) as { result: string[] }
        await act('add', { name: 'Ada' })
        return 'Listed ' + listed.result.join(', ') + ' and previewed adding Ada.'
      },
    })
    expect(results).toMatchObject([{ calls: [{ action: 'list', input: {} }, { action: 'add', input: { name: 'Ada' } }], sample: 'Listed Fern and previewed adding Ada.' }])
    expect(directory.calls.map(c => c.name)).toStrictEqual(['list_names'])
    expect(directory.names).toStrictEqual(['Fern'])
  })

  it('fails, naming the source, when no connected server offers its tools', async () => {
    await addServer()
    await installDirectory()
    await externalToolHost.remove(SERVER)
    const schema = registry.entry(EXTENSION)!.declaration
    const folder = writeExtensionFolder(path.join(root, 'trial-extension'), { ...NOTES_MANIFEST, sources: SOURCES, actions: ACTIONS }, { 'actions.mjs': CODE, 'skills/members/SKILL.md': content })
    await expect(runInstalledSkillTrials({ ...schema, skills: [{ name: 'members', description: 'When changing the member list.', ...skill }] }, folder, world.workspaces.ws, 'ws', null, {
      session: async (_request, _skill, _text, act) => { await act('list', {}); return 'Listed.' },
    })).rejects.toThrow(englishT('extensions:skillTrials.failed', { skill: 'members', request: 'Add Ada to the members', problems: '|', reply: '' }).split('|')[0])
    expect(directory.calls).toStrictEqual([])
  })
})
