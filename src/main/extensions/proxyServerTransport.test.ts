// A CoOperate extension process reached over the runtime tunnel and the real proxy.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import type { Runtime } from '../runtime/types'

const state = vi.hoisted(() => ({ runtime: null as Runtime | null, workspace: '' }))
const dispatch = vi.hoisted(() => vi.fn())
const extensionId = 'cooperate.transport-test'
const workspaceId = 'transport-workspace'

vi.mock('electron', () => ({}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: state.workspace }) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => state.runtime } }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    isKnown: (id: string) => id === extensionId,
    isEnabled: (id: string) => id === extensionId,
    getManifest: () => ({
      id: extensionId,
      name: 'CoOperate transport test',
      panels: [{ id: 'main', label: 'Main' }],
      server: { command: 'node transportServer.cjs' },
    }),
    ensureProvisioned: async () => path.join(__dirname, '__fixtures__'),
  },
}))
vi.mock('./installedExtensions', () => ({ installedExtensions: () => ({ installed: () => undefined }) }))
vi.mock('./extensionHostHandlers', () => ({ authorizeCateInvoke: () => null, dispatchCateInvoke: dispatch }))

import { buildDaemonRuntime } from '../../runtime/capabilities'
import { loopbackRuntime } from '../runtime/testHarness'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { extensionServerManager } from './ExtensionServerManager'
import { getProxyUrlFor } from './proxyServer'

describe('CoOperate extension server transport', () => {
  const daemon = buildDaemonRuntime({ id: `extension-transport-test-${process.pid}` })
  let proxy: URL
  let server: URL

  beforeAll(async () => {
    state.workspace = mkdtempSync(path.join(os.tmpdir(), 'cooperate-ext-transport-'))
    state.runtime = loopbackRuntime(daemon.runtime, LOCAL_RUNTIME_ID)
    const result = await getProxyUrlFor({ extensionId, workspaceId, panelId: 'main' })
    if (!result || !('url' in result)) throw new Error(`No proxy route: ${JSON.stringify(result)}`)
    proxy = new URL(result.url)
    // The page's program is held for the test, as a panel's open holds it (the request path starts none).
    const endpoint = await extensionServerManager.joinPanel(extensionId, workspaceId, 'main', { screenId: 'transport-test' })
    server = new URL(`http://127.0.0.1:${endpoint.port}/`)
  })

  afterAll(async () => {
    try {
      await extensionServerManager.disposeAll()
    } finally {
      daemon.killAll()
      if (state.workspace) rmSync(state.workspace, { recursive: true, force: true })
    }
  })

  it('starts the server when its health route is ready and requires a bearer for application routes', async () => {
    const ready = await fetch(new URL('health', server))
    expect(ready.status).toBe(200)
    await expect(ready.text()).resolves.toBe('ready')
    expect((await fetch(new URL('host', server))).status).toBe(401)
  })

  it('supplies the server token and forwards HTTP method, query, body and response status', async () => {
    const reply = await fetch(new URL('echo?probe=through-proxy', proxy), {
      method: 'POST',
      headers: { authorization: 'Bearer caller-value' },
      body: 'CoOperate transport test',
    })
    expect(reply.status).toBe(200)
    expect(reply.headers.get('x-echo-query')).toBe('through-proxy')
    await expect(reply.text()).resolves.toBe('CoOperate transport test')
    expect((await fetch(new URL('missing', proxy))).status).toBe(404)
  })

  it('carries a WebSocket upgrade and messages through the authenticated tunnel', async () => {
    const url = new URL('socket', proxy)
    url.protocol = 'ws:'
    const socket = new WebSocket(url, { handshakeTimeout: 3000 })
    try {
      const result = await new Promise<string>((resolve, reject) => {
        socket.once('error', reject)
        socket.once('close', () => reject(new Error('WebSocket closed before delivering the echo')))
        socket.once('open', () => socket.send('extension message'))
        socket.once('message', data => resolve(data.toString()))
      })
      expect(result).toBe('extension message')
    } finally {
      socket.terminate()
    }
  })

  it('lets the spawned extension call back into its own CoOperate workspace through the reverse API', async () => {
    dispatch.mockResolvedValueOnce({ rootPath: state.workspace })
    const reply = await fetch(new URL('host', proxy))
    expect(reply.status).toBe(200)
    await expect(reply.json()).resolves.toStrictEqual({ result: { rootPath: state.workspace } })
    expect(dispatch.mock.calls).toStrictEqual([[expect.objectContaining({ extensionId, workspaceId }), 'cate.workspace.get', undefined]])
  })
})
