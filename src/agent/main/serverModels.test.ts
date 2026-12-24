// Model servers are the server's, checked from the server (Always-On Server Test
// Plan §2.4): the joining app's REAL Connections handlers (ipcCoding.ts) for a
// workspace joined through a REAL join server on a Unix socket, answered by the
// server app's model-server service (chatsServed.ts) over its REAL list
// (customModels.ts on a temporary userData) and its REAL address lookup
// (remoteModels.ts) against fake model servers on 127.0.0.1. The joining
// computer's own list and lookup are spies, so a call that ran here is seen.
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-013 AC1–AC4. Test Plan §4.2
// (T-I-23.2.17, T-I-23.2.18):
// always-on-server
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  laptopList: vi.fn(async () => [] as unknown[]),
  laptopSave: vi.fn(async () => {}),
  laptopDelete: vi.fn(async () => {}),
  laptopLookup: vi.fn(async () => ({ result: 'ok', models: ['laptop-model'] })),
  runtimes: new Map<string, unknown>(),
  hellos: new Map<string, unknown>(),
  workspaces: new Map<string, { id: string; name: string; rootPath: string; connection: unknown }>(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => h.userData, getAppPath: () => process.cwd() },
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => h.handlers.set(channel, handler), on: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}))
vi.mock('../../main/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
vi.mock('../../main/analytics', () => ({ sendEvent: vi.fn() }))
// This computer's own list and lookup (the server's are the real modules, below).
vi.mock('./customModels', async original => ({ ...await original<typeof import('./customModels')>(),
  readCustomOpenAIProviders: h.laptopList, saveCustomOpenAIProvider: h.laptopSave, deleteCustomOpenAIProvider: h.laptopDelete }))
vi.mock('../../main/remoteModels', () => ({ listRemoteModels: h.laptopLookup }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: {
  resolve: (id: string) => h.runtimes.get(id),
  backEndHello: (id: string) => h.hellos.get(id) ?? null,
  onConnected: vi.fn(),
} }))
vi.mock('../../main/workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => h.workspaces.get(id),
  listWorkspaces: () => [...h.workspaces.values()],
}))
vi.mock('../../main/windowRegistry', async original => ({ ...await original<typeof import('../../main/windowRegistry')>(), broadcastToAll: vi.fn() }))

import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { registerCodingHandlers } from './ipcCoding'
import { mirrorModelsToWorkspace } from './customModels'
import { createScreenServices } from '../../main/serve/chatsServed'
import { installJoinedRuntimeCheck } from '../../main/serve/joinedRuntimes'
import { servesChats } from '../../main/serve/joinedServer'
import { formatLocator } from '../../shared/runtimeLocator'
import { serveFolder } from '../../test/serveHarness/servedFolder'
import { CODING_CUSTOM_MODELS_DELETE, CODING_CUSTOM_MODELS_GET, CODING_CUSTOM_MODELS_LIST_REMOTE, CODING_CUSTOM_MODELS_SAVE } from '../../shared/ipc-channels'
import type { AuthManager } from './authManager'
import type { CodingManager } from './codingManager'
import type { CustomOpenAIProvider } from '../../shared/types'
import type { Runtime } from '../../main/runtime/types'

const posixOnly = process.platform === 'win32'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!().catch(() => {})
  h.runtimes.clear(); h.hellos.clear(); h.workspaces.clear(); h.handlers.clear()
  vi.clearAllMocks()
})

/** A model server on this machine listing `models`, and an address nobody answers on. */
async function modelServers(models: string[]) {
  /** The Authorization header of each request this server got ('' for none). */
  const authorization: string[] = []
  const server = http.createServer((request, response) => {
    authorization.push(request.headers.authorization ?? '')
    if (request.url === '/v1/models') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ data: models.map(id => ({ id })) })); return }
    response.statusCode = 404; response.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const closed = net.createServer()
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
  const nobodyPort = (closed.address() as net.AddressInfo).port
  await new Promise<void>(resolve => closed.close(() => resolve()))
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
  return { reached: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`, unreached: `http://127.0.0.1:${nobodyPort}/v1`, authorization }
}

/** A server app serving a folder with its own model servers; the joining app's handlers; one screen joined. */
async function setup() {
  const real = await vi.importActual<typeof import('./customModels')>('./customModels')
  const { listRemoteModels } = await vi.importActual<typeof import('../../main/remoteModels')>('../../main/remoteModels')
  const serverLookup = vi.fn(listRemoteModels)
  const synced = vi.fn(async () => {})
  const served = await serveFolder(screen => createScreenServices(screen, {
    chats: {} as never,
    workspaceFor: async root => ({ id: 'server-ws', rootPath: root }),
    models: {
      list: () => real.readCustomOpenAIProviders(),
      save: async cfg => { await real.saveCustomOpenAIProvider(cfg); await synced() },
      remove: async id => { await real.deleteCustomOpenAIProvider(id); await synced() },
      lookup: (baseUrl, apiKey) => serverLookup(baseUrl, apiKey),
    },
  }))
  cleanups.push(() => served.stop())
  h.userData = path.join(served.base, 'server-user-data')
  await fs.mkdir(h.userData, { recursive: true })

  registerCodingHandlers({} as AuthManager, { syncCustomModelsToOpenSessions: vi.fn(async () => {}) } as unknown as CodingManager)
  const invoke = (channel: string, ...args: unknown[]) => h.handlers.get(channel)!({ sender: { id: 7 } }, ...args)
  const screen = await served.join('srv_laptop')
  h.runtimes.set('srv_laptop', screen.runtime)
  h.hellos.set('srv_laptop', screen.hello)
  h.workspaces.set('laptop-ws', { id: 'laptop-ws', name: 'work', rootPath: formatLocator({ runtimeId: 'srv_laptop', path: served.folder }),
    connection: { kind: 'server', runtimeId: 'srv_laptop', host: 'home-mac', user: 'matt', port: 22, remotePath: served.folder } })
  h.workspaces.set('own-ws', { id: 'own-ws', name: 'mine', rootPath: '/Users/someone/mine', connection: { kind: 'local' } })
  return { real, served, screen, invoke, serverLookup, synced }
}

const HOME: CustomOpenAIProvider = { id: 'custom-openai-home', name: 'Home models', baseUrl: '', apiKey: 'sk-model', models: ['served-model'] }

describe.skipIf(posixOnly)('Always-On Server: model servers are the server\'s (REQ-013)', () => {
  it('T-I-23.2.17 a lookup from a joined workspace runs in the server app: an address the server reaches lists its models; one only this computer reaches is unreachable, never "Connected"', async () => {
    const app = await setup()
    const addresses = await modelServers(['served-model'])

    await expect(app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: addresses.reached, workspaceId: 'laptop-ws' })).resolves.toMatchObject({ result: 'ok', models: ['served-model'] })
    // This computer would reach the other address (its lookup says so); the server can't, and that is the answer.
    h.laptopLookup.mockResolvedValue({ result: 'ok', models: ['laptop-model'] })
    await expect(app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: addresses.unreached, workspaceId: 'laptop-ws' })).resolves.toStrictEqual({ result: 'unreachable' })
    expect(app.serverLookup.mock.calls.map(call => call[0])).toStrictEqual([addresses.reached, addresses.unreached])
    expect(h.laptopLookup).not.toHaveBeenCalled()

    // This computer's own workspace still looks up from here.
    await expect(app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: addresses.unreached, workspaceId: 'own-ws' })).resolves.toStrictEqual({ result: 'ok', models: ['laptop-model'] })
    expect(h.laptopLookup).toHaveBeenCalledTimes(1)

    // The screen gone: the lookup fails; it never falls back to this computer.
    await app.screen.leave()
    await expect(app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: addresses.reached, workspaceId: 'laptop-ws' })).rejects.toThrow()
    expect(h.laptopLookup).toHaveBeenCalledTimes(1)
  })

  it('T-I-23.2.18 a model server added from a joined workspace is saved on the server and used there with nobody joined; this computer\'s list is neither changed nor mirrored there', async () => {
    const app = await setup()
    const addresses = await modelServers(['served-model'])
    h.laptopList.mockResolvedValue([{ id: 'custom-openai-laptop', name: 'Laptop models', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-laptop', models: ['laptop-model'] }])

    await app.invoke(CODING_CUSTOM_MODELS_SAVE, { ...HOME, baseUrl: addresses.reached }, 'laptop-ws')
    expect(h.laptopSave).not.toHaveBeenCalled()
    expect(app.synced).toHaveBeenCalledTimes(1)
    // The screen sees the server's list, without its keys.
    await expect(app.invoke(CODING_CUSTOM_MODELS_GET, 'laptop-ws')).resolves.toStrictEqual([{ ...HOME, baseUrl: addresses.reached, apiKey: '', speechModels: [] }])
    // A saved server's key is used for its lookup there, though the screen never had it.
    await app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: addresses.reached, providerId: HOME.id, workspaceId: 'laptop-ws' })
    expect(app.serverLookup).toHaveBeenLastCalledWith(addresses.reached, 'sk-model')
    expect(addresses.authorization.at(-1)).toBe('Bearer sk-model')
    // An edited address with no key typed: the form's lookup while typing reaches it without the
    // saved key; the person's own act (leaving the field, Refresh list) takes the key along there
    // (Voice Models Decision 9, GAP-035).
    const edited = await modelServers(['served-model'])
    await app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: edited.reached, providerId: HOME.id, workspaceId: 'laptop-ws' })
    expect(app.serverLookup).toHaveBeenLastCalledWith(edited.reached, undefined)
    expect(edited.authorization).toStrictEqual([''])
    await app.invoke(CODING_CUSTOM_MODELS_LIST_REMOTE, { baseUrl: edited.reached, providerId: HOME.id, workspaceId: 'laptop-ws', explicit: true })
    expect(app.serverLookup).toHaveBeenLastCalledWith(edited.reached, 'sk-model')
    expect(edited.authorization).toStrictEqual(['', 'Bearer sk-model'])

    // Nobody joined: the server's agent gets the model server from the server's list.
    await app.screen.leave()
    await expect(app.real.readCustomOpenAIProviders()).resolves.toStrictEqual([{ ...HOME, baseUrl: addresses.reached, speechModels: [] }])
    const written = new Map<string, string>()
    const serverRuntime = { id: 'local', file: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async (file: string, data: string) => { written.set(file, data) }) } } as unknown as Runtime
    await mirrorModelsToWorkspace(serverRuntime, app.served.folder)
    expect([...written.values()].join('')).toContain('custom-openai-home')
    expect([...written.values()].join('')).not.toContain('custom-openai-laptop')

    // This computer never writes its list into the joined workspace.
    installJoinedRuntimeCheck(servesChats)
    const screenAgain = await app.served.join('srv_laptop_2')
    h.runtimes.set('srv_laptop_2', screenAgain.runtime); h.hellos.set('srv_laptop_2', screenAgain.hello)
    const joinedRuntime = { id: 'srv_laptop_2', file: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } } as unknown as Runtime
    await mirrorModelsToWorkspace(joinedRuntime, app.served.folder)
    expect(joinedRuntime.file.writeFile).not.toHaveBeenCalled()

    // Removing it from a screen removes it on the server.
    h.workspaces.set('laptop-ws', { ...h.workspaces.get('laptop-ws')!, rootPath: formatLocator({ runtimeId: 'srv_laptop_2', path: app.served.folder }),
      connection: { kind: 'server', runtimeId: 'srv_laptop_2', host: 'home-mac', user: 'matt', port: 22, remotePath: app.served.folder } })
    await app.invoke(CODING_CUSTOM_MODELS_DELETE, HOME.id, 'laptop-ws')
    await expect(app.real.readCustomOpenAIProviders()).resolves.toStrictEqual([])
    expect(h.laptopDelete).not.toHaveBeenCalled()
  })
})
