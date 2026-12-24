// Always-On Server T-I-23.2.50 (REQ-026 AC5; REQ-020 rule 4): the Spawn workers dialog in a
// workspace joined to a server app, the joining app's main. The dialog's IPC is driven as the
// renderer does, the join channel is a stand-in `serve` host. With the server's `spawn`
// feature the options and the request go to the server and this computer's spawn service is
// never asked (so nothing here waits 30 s for a terminal it gives no session); a refusal for
// a screen not in control nudges the windows; an older server or one that can't be reached
// is refused at once, with a line that names it; a local workspace keeps this computer's spawn.
// Test Plan: always-on-server §4.7.1
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
  info: null as null | { rootPath: string; connection?: unknown },
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawnBatch: vi.fn(async () => ({ workers: [{ actorId: 'agent:local', panelId: 'p-local', displayName: 'local' }], results: [] })),
  broadcast: vi.fn(),
  remember: vi.fn(),
  windowScope: vi.fn(() => ({ extensionId: 'cate-agent', workspaceId: 'ws-1', fromServerWindows: true })),
  options: { roles: [{ name: 'researcher', description: 'Reads', host: 'pi' }], models: [{ provider: 'fake', id: 'model-1' }] },
}))

vi.mock('electron', () => ({ app: { getAppPath: () => '/nowhere', getPath: () => '/nowhere' }, ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler) } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => h.info }))
vi.mock('./joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('not-reachable')), 50))]) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { backEndHello: () => (h.features ? { features: h.features } : null), resolve: () => ({}) } }))
vi.mock('./joinedRuntimes', () => ({ joinedServerApp: () => false }))
vi.mock('./joinedServer', () => ({
  joinedServeFor: (workspaceId: string) => ({ runtimeId: 'rt-1', workspaceId, serve: { call: h.serveCall } }),
  callServer: async (joined: { serve: { call: (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string; code?: string } }> } }, service: string, method: string, args: unknown[]) => {
    const answer = await joined.serve.call(service, method, args)
    if (answer.ok) return answer.value
    throw Object.assign(new Error(answer.error?.message ?? 'failed'), { code: answer.error?.code })
  },
}))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: () => 'human:window' }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => ({ id: 'human:one', kind: 'human', displayName: 'Me' }) } }))
vi.mock('../settingsFile', () => ({ getSetting: () => undefined, setSetting: vi.fn() }))
vi.mock('../runtime/withFileAccess', () => ({ withFileAccess: (runtime: unknown) => runtime }))
vi.mock('../../agent/main/authManager', () => ({ authManager: { listAvailableModels: async () => h.options.models } }))
vi.mock('../../agent/main/profileMirror', () => ({ mirrorProfile: vi.fn(async () => {}), readProfileRoles: async () => h.options.roles,
  resolveSpawnRole: async (_r: unknown, _p: unknown, name: string) => ({ name, description: 'Reads', host: 'pi' }) }))
vi.mock('../../agent/main/profileSeed', () => ({ profileFolder: () => '/nowhere' }))
vi.mock('../../agent/main/extensionInstall', () => ({ findSourceDir: () => '/profile' }))
vi.mock('../extensions/extensionHostHandlers', () => ({ forwardToOwner: vi.fn() }))
vi.mock('../agents/spawnRuntime', () => ({ getSpawnService: () => ({ spawnBatch: h.spawnBatch }), rememberInvocation: h.remember, windowScopeFor: h.windowScope }))

import { registerSpawnHandlers, spawnAsPerson } from '../agents/ipcSpawn'
import { CONTROL_NUDGE, TEAM_SPAWN, TEAM_SPAWN_OPTIONS } from '../../shared/ipc-channels'
import { refOf } from '../../shared/i18n/messageError'

const JOINED = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'cate-e2e-loopback', user: 'e2e', serverName: 'home-mac' } }
const LOCAL = { rootPath: '/work/repo' }
const REQUEST = { workspaceId: 'ws-1', panelId: 'panel-1', count: 1, spec: { role: 'researcher', goal: 'Read the notes', task: 'Read them', model: 'fake/model-1' } }
const SERVER_OPTIONS = { roles: [{ name: 'server-role', description: 'The server\'s' }], models: [{ provider: 'server', id: 'm' }] }
const event = { sender: { id: 7 } }
const ipc = (channel: string, ...args: unknown[]) => h.handlers.get(channel)!(event, ...args)

registerSpawnHandlers()

beforeEach(() => {
  h.features = ['pty.attach', 'serve.services', 'serve.spawn']
  h.info = JOINED
  h.serveCall.mockReset()
  h.spawnBatch.mockClear()
  h.broadcast.mockClear()
  h.remember.mockClear()
})

describe('T-I-23.2.50 the Spawn workers dialog in a joined workspace is the server\'s', () => {
  it('reads the server\'s roles and models, not this computer\'s, marked joined (no boards read here, GAP-075)', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: SERVER_OPTIONS })
    await expect(ipc(TEAM_SPAWN_OPTIONS, { workspaceId: 'ws-1' })).resolves.toStrictEqual({ ...SERVER_OPTIONS, joined: true })
    expect(h.serveCall).toHaveBeenCalledWith('spawn', 'options', [])
  })

  it('sends the request to the server and answers with its workers; this computer starts nothing', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { ok: true, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] } })
    const started = Date.now()
    await expect(ipc(TEAM_SPAWN, REQUEST)).resolves.toStrictEqual({ ok: true, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(h.serveCall).toHaveBeenCalledWith('spawn', 'start', [REQUEST])
    expect(h.spawnBatch).not.toHaveBeenCalled()
  })

  it('a screen not in control: refused with the usual line, and the windows are nudged', async () => {
    h.serveCall.mockResolvedValue({ ok: false, error: { message: "This screen isn't in control, so nothing changed.", code: 'not-in-control' } })
    const reply = await ipc(TEAM_SPAWN, REQUEST) as { ok: boolean; code?: string; messageRef?: { key: string } }
    expect(reply).toMatchObject({ ok: false, code: 'not-in-control', messageRef: { key: 'main:serve.notInControl' } })
    expect(h.broadcast).toHaveBeenCalledWith(CONTROL_NUDGE, { workspaceId: 'ws-1' })
    expect(h.spawnBatch).not.toHaveBeenCalled()
  })

  it('the server\'s own refusal reaches the dialog as it is', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { ok: false, code: 'no-such-role', message: 'Role not found', messageRef: { key: 'context:spawn.errors.roleNotFound' } } })
    await expect(ipc(TEAM_SPAWN, REQUEST)).resolves.toMatchObject({ ok: false, code: 'no-such-role', messageRef: { key: 'context:spawn.errors.roleNotFound' } })
    expect(h.spawnBatch).not.toHaveBeenCalled()
  })

  it('an older server (no `serve.spawn`): refused at once with a line naming it; nothing asked, nothing started here', async () => {
    h.features = ['pty.attach', 'serve.services', 'serve.keys']
    const reply = await ipc(TEAM_SPAWN, REQUEST) as { ok: boolean; code?: string; messageRef?: { key: string; params?: Record<string, unknown> } }
    expect(reply).toMatchObject({ ok: false, code: 'server-too-old', messageRef: { key: 'context:spawn.errors.olderServer', params: { server: 'home-mac' } } })
    await expect(ipc(TEAM_SPAWN_OPTIONS, { workspaceId: 'ws-1' })).rejects.toSatisfy((error: unknown) => refOf(error)?.key === 'context:spawn.errors.olderServer')
    expect(h.serveCall).not.toHaveBeenCalled()
    expect(h.spawnBatch).not.toHaveBeenCalled()
    // With no computer name from the last join, the server is named by its address.
    h.info = { ...JOINED, connection: { kind: 'server', serverId: 'srv-1', host: 'cate-e2e-loopback', user: 'e2e' } }
    await expect(ipc(TEAM_SPAWN, REQUEST)).resolves.toMatchObject({ messageRef: { params: { server: 'e2e@cate-e2e-loopback' } } })
  })

  it('a server that can\'t be reached (no hello, or no answer): refused with a line naming it, never this computer\'s spawn', async () => {
    h.features = undefined
    await expect(ipc(TEAM_SPAWN, REQUEST)).resolves.toMatchObject({ ok: false, code: 'server-unreachable', messageRef: { key: 'context:spawn.errors.serverUnreachable', params: { server: 'home-mac' } } })
    h.features = ['pty.attach', 'serve.services', 'serve.spawn']
    h.serveCall.mockReturnValue(new Promise(() => {}))
    await expect(ipc(TEAM_SPAWN_OPTIONS, { workspaceId: 'ws-1' })).rejects.toSatisfy((error: unknown) => refOf(error)?.key === 'context:spawn.errors.serverUnreachable')
    expect(h.spawnBatch).not.toHaveBeenCalled()
  })

  it('a local workspace: this computer\'s own options and spawn, the server never asked', async () => {
    h.info = LOCAL
    const local = await ipc(TEAM_SPAWN_OPTIONS, { workspaceId: 'ws-1' })
    expect(local).toMatchObject({ roles: [{ name: 'researcher' }] })
    expect(local).not.toHaveProperty('joined')
    await expect(ipc(TEAM_SPAWN, REQUEST)).resolves.toMatchObject({ ok: true, workers: [{ actorId: 'agent:local' }] })
    expect(h.spawnBatch).toHaveBeenCalledTimes(1)
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('a screen\'s request served here starts from this app\'s own windows\' scope, never an earlier dialog\'s window; a dialog here from its own window', async () => {
    h.info = LOCAL
    await expect(spawnAsPerson(REQUEST as never)).resolves.toMatchObject({ ok: true })
    expect(h.remember).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: 'ws-1' }), expect.objectContaining({ fromServerWindows: true }))
    await ipc(TEAM_SPAWN, REQUEST)
    expect(h.remember).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ ownerWebContents: event.sender }))
  })
})
