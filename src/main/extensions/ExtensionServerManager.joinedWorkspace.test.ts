// Always-On Server T-I-23.2.25 (REQ-026 AC5, GAP-046): a server-backed extension in a
// workspace joined to a server app. Its extensions are the server's, so this computer
// provisions nothing onto the server, binds no reverse API endpoint (its URL and token
// never reach the server) and starts no extension server there; the panel gets the
// translated "works only in local workspaces" line it shows in any workspace not on
// this computer. A workspace on this computer, or on a back end of its own (Remote
// Connection), still starts its server as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceInfo } from '../../shared/types'

const { serverStart, provision, workspace, runtime } = vi.hoisted(() => {
  const serverStart = vi.fn(async () => ({ id: 'srv-1', pid: 42, port: 7001 }))
  return {
    serverStart,
    provision: vi.fn(async () => '/fake/ext/cate.echo'),
    workspace: { info: null as WorkspaceInfo | null },
    runtime: { id: 'rt', server: { start: serverStart, stop: vi.fn() } },
  }
})

vi.mock('electron', () => ({}))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => runtime } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => workspace.info }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    getManifest: () => ({ id: 'cate.echo', name: 'Echo', panels: [], server: { command: 'node server.js' } }),
    ensureProvisioned: provision,
    isEnabled: () => true,
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ExtensionServerManager } from './ExtensionServerManager'
import { installJoinedRuntimeCheck } from '../serve/joinedRuntimes'
import { ENV_NAMES } from '../../shared/processEnvNames'
import type { CateApiEndpointManager } from './extensionHostEndpointManager'
import { formatLocator } from '../../shared/runtimeLocator'

const EXT = 'cate.echo'
const WS = 'ws1'

function endpoints() {
  const ensure = vi.fn(async () => ({ port: 4100, token: 'laptop-token' }))
  const dispose = vi.fn()
  return { ensure, dispose, manager: { ensure, dispose } as unknown as CateApiEndpointManager }
}

const sender = { id: 1 } as unknown as Electron.WebContents

/** A workspace joined to a server app, known by its connection record. */
const joinedRecord: WorkspaceInfo = {
  id: WS, name: 'p', color: '', rootPath: formatLocator({ runtimeId: 'srv_a', path: '/home/m/p' }),
  connection: { kind: 'server', runtimeId: 'srv_a', host: 'nas.local', user: 'm', remotePath: '/home/m/p', serverId: 'server-1' },
}

beforeEach(() => {
  serverStart.mockClear()
  provision.mockClear()
  installJoinedRuntimeCheck(() => false, () => false)
})
afterEach(() => { workspace.info = null })

describe('an extension server for a workspace joined to a server app', () => {
  it('the attack case: a panel opens in a joined workspace; nothing is provisioned, no endpoint is bound, no server starts, and the panel is told why', async () => {
    workspace.info = joinedRecord
    const { ensure, manager } = endpoints()
    const servers = new ExtensionServerManager(manager)
    const refused = await servers.joinPanel(EXT, WS, 'panel-1', sender).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'joined-server', ref: { key: 'extensions:states.localOnly.title', params: { name: 'Echo' } } })
    expect(provision).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
    expect(serverStart).not.toHaveBeenCalled()
    expect(servers.getState(EXT, WS)).toBe('ERROR')
  })

  it('joined while the server can\'t be reached is known by its runtime too: a join with no record yet is refused the same way', async () => {
    workspace.info = { id: WS, name: 'p', color: '', rootPath: formatLocator({ runtimeId: 'srv_join', path: '/home/m/p' }) }
    installJoinedRuntimeCheck(() => false, id => id === 'srv_join')
    const { ensure, manager } = endpoints()
    await expect(new ExtensionServerManager(manager).joinPanel(EXT, WS, 'panel-1', sender)).rejects.toMatchObject({ code: 'joined-server' })
    expect(ensure).not.toHaveBeenCalled()
    expect(serverStart).not.toHaveBeenCalled()
  })

  it('a restart (the panel\'s retry) is refused the same way and starts nothing', async () => {
    workspace.info = joinedRecord
    const { ensure, manager } = endpoints()
    const servers = new ExtensionServerManager(manager)
    await servers.joinPanel(EXT, WS, 'panel-1', sender).catch(() => {})
    const result = await servers.restart(EXT, WS)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Echo works only in local workspaces.')
    expect(ensure).not.toHaveBeenCalled()
    expect(serverStart).not.toHaveBeenCalled()
  })

  it('the normal case: a workspace on this computer starts its server with its endpoint, as before', async () => {
    workspace.info = { id: WS, name: 'p', color: '', rootPath: '/home/m/p' }
    const { ensure, manager } = endpoints()
    const endpoint = await new ExtensionServerManager(manager).joinPanel(EXT, WS, 'panel-1', sender)
    expect(endpoint.port).toBe(7001)
    expect(ensure).toHaveBeenCalledTimes(1)
    const env = (serverStart.mock.calls[0] as unknown as [{ env: Record<string, string> }])[0].env
    expect(env[ENV_NAMES.API]).toBe('http://127.0.0.1:4100')
    expect(env[ENV_NAMES.TOKEN]).toBe('laptop-token')
  })

  it('a back end of its own (Remote Connection, not a server app) is not joined: its server starts there as before', async () => {
    workspace.info = {
      id: WS, name: 'p', color: '', rootPath: formatLocator({ runtimeId: 'srv_own', path: '/home/m/p' }),
      connection: { kind: 'server', runtimeId: 'srv_own', host: 'box', user: 'm', remotePath: '/home/m/p' },
    }
    const { ensure, manager } = endpoints()
    await new ExtensionServerManager(manager).joinPanel(EXT, WS, 'panel-1', sender)
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(serverStart).toHaveBeenCalledTimes(1)
  })
})
