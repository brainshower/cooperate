// Test Plans: remote-connection §4.5.1, always-on-server-fixes §4.6.2
import path from 'path'
import { beforeEach, describe, expect, vi, it } from 'vitest'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import { serializeFrame } from '../../runtime/jsonl'
import { Methods } from '../../runtime/protocol'
import { formatLocator, panelFilePath, sameLocatedFile } from '../../shared/runtimeLocator'

// The daemon runtime owns the OS watcher. Here we mock the Runtime boundary and
// verify the IPC layer adds only per-window routing/debounce and teardown.

interface Captured {
  prefix: string
  onChange: (p: string, t: string) => void
  unsub: ReturnType<typeof vi.fn>
  access?: { ownerWindowId?: number; scopeId?: string }
}

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  captured: [] as Captured[],
  /** The live runtime of the remote workspace `srv_watch`, swapped on a reconnect. */
  remote: null as unknown,
  connected: [] as Array<(id: string, runtime: unknown) => void>,
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      mockState.handlers.set(channel, fn)
    },
  },
}))

vi.mock('../runtime/runtimeManager', () => {
  const runtime = {
    file: {
      watch: vi.fn((prefix: string, onChange: (p: string, t: string) => void, access?: Captured['access']) => {
      const unsub = vi.fn()
      mockState.captured.push({ prefix, onChange, unsub, access })
      return unsub
    }),
    },
  }
  const REMOTE = 'cooperate-runtime://srv_watch'
  return {
    resolveLocator: (locator: string) => locator.startsWith(REMOTE)
      ? { runtime: mockState.remote, runtimeId: 'srv_watch', path: decodeURIComponent(locator.slice(REMOTE.length)) }
      : { runtime, runtimeId: 'local', path: locator },
    runtimes: {
      resolve: (id: string) => id === 'srv_watch' ? mockState.remote : runtime,
      has: (id: string) => id !== 'srv_watch' || !!mockState.remote,
      onConnected: (cb: (id: string, runtime: unknown) => void) => { mockState.connected.push(cb) },
    },
  }
})

const sentEvents: unknown[] = []
vi.mock('../windowRegistry', () => ({
  windowFromEvent: () => ({ id: 1 }),
  sendToWindow: (_id: number, _channel: string, event: unknown) => sentEvents.push(event),
}))

const { registerHandlers, stopWatchersForWindow } = await import('./filesystem')
const { FS_WATCH_START, FS_WATCH_STOP } = await import('../../shared/ipc-channels')

registerHandlers()
const watchStart = mockState.handlers.get(FS_WATCH_START)!
const watchStop = mockState.handlers.get(FS_WATCH_STOP)!
const fakeEvent = { sender: {} } as unknown
const root = path.resolve('/repo')

describe('filesystem watch wiring', () => {
  beforeEach(async () => {
    await Promise.resolve(watchStop(fakeEvent, root)).catch(() => {})
    mockState.captured.length = 0
    sentEvents.length = 0
  })

  it('FS_WATCH_START subscribes through the runtime; FS_WATCH_STOP unsubscribes it', async () => {
    await watchStart(fakeEvent, root, 'workspace-1')
    expect(mockState.captured).toHaveLength(1)
    expect(mockState.captured[0].prefix).toBe(root)
    expect(mockState.captured[0].access).toStrictEqual({ ownerWindowId: 1, scopeId: 'workspace-1' })

    await watchStop(fakeEvent, root)
    expect(mockState.captured[0].unsub).toHaveBeenCalledTimes(1)
  })

  it('stopWatchersForWindow tears down every watch owned by the window', async () => {
    await watchStart(fakeEvent, root)
    const { unsub } = mockState.captured[0]
    stopWatchersForWindow(1)
    expect(unsub).toHaveBeenCalledTimes(1)
  })

  it('runtime events are forwarded to the owning window', async () => {
    await watchStart(fakeEvent, root)
    const file = path.join(root, 'a.ts')
    mockState.captured[0].onChange(file, 'create')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sentEvents).toContainEqual({ path: file, type: 'create' })
  })
})

// Phase 23 INV-09 (T-U-23.1.23): a remote folder's watch ends when its connection
// closes, and is watched again once the workspace reconnects, so the file tree,
// git status and editors keep hearing about changes. A real RemoteRuntime over a
// RuntimeRpcClient whose "server" answers every request; the drop is the
// client's dispose, as the transport's close does.
describe('a remote watch after a reconnect', () => {
  const remoteRoot = 'cooperate-runtime://srv_watch/home/p'

  /** A client whose server answers each request; `starts` counts watch starts. */
  function server() {
    const starts: unknown[][] = []
    const client: RuntimeRpcClient = new RuntimeRpcClient((line) => {
      const frame = JSON.parse(line) as { id: number; method: string; params: unknown[] }
      if (frame.method === Methods.fileWatchStart) starts.push(frame.params)
      queueMicrotask(() => client.handleChunk(serializeFrame({ t: 'res', id: frame.id, ok: true, data: frame.method === Methods.fileWatchStart ? 'w1' : null })))
    }, { helloTimeoutMs: 60_000 })
    return { client, starts, change: (changedPath: string) => client.handleChunk(serializeFrame({ t: 'evt', streamId: 'w1', payload: { changedPath, type: 'update' } })) }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  const reconnect = (runtime: unknown) => { mockState.remote = runtime; for (const cb of mockState.connected) cb('srv_watch', runtime) }

  beforeEach(async () => {
    await Promise.resolve(watchStop(fakeEvent, remoteRoot)).catch(() => {})
    sentEvents.length = 0
  })

  it('T-U-23.1.23 a watch ended by a closed connection is watched again on the reconnected runtime, and its events reach the window', async () => {
    const first = server()
    mockState.remote = new RemoteRuntime('srv_watch', first.client)
    await watchStart(fakeEvent, remoteRoot, 'ws-r')
    await settle()
    first.change('/home/p/before.ts')
    await settle()
    expect(sentEvents).toContainEqual({ path: formatLocator({ runtimeId: 'srv_watch', path: '/home/p/before.ts' }), type: 'update' })

    // The connection drops; nothing is connected until the reconnect.
    first.client.dispose()
    mockState.remote = null

    const second = server()
    reconnect(new RemoteRuntime('srv_watch', second.client))
    await settle()
    expect(second.starts).toStrictEqual([['/home/p', expect.objectContaining({ ownerWindowId: 1, scopeId: 'ws-r' }), true]])
    sentEvents.length = 0
    second.change('/home/p/after.ts')
    await settle()
    expect(sentEvents).toStrictEqual([{ path: formatLocator({ runtimeId: 'srv_watch', path: '/home/p/after.ts' }), type: 'update' }])
  })

  it('T-U-23.3.36 a watch asked for before its server ever connected starts at the first connect, and its events reach the window', async () => {
    // A joined workspace restored at startup: the window watches its folder first.
    mockState.remote = null
    await expect(Promise.resolve(watchStart(fakeEvent, remoteRoot, 'ws-r'))).resolves.not.toThrow()
    const live = server()
    reconnect(new RemoteRuntime('srv_watch', live.client))
    await settle()
    expect(live.starts).toStrictEqual([['/home/p', expect.objectContaining({ ownerWindowId: 1, scopeId: 'ws-r' }), true]])
    sentEvents.length = 0
    live.change('/home/p/early.ts')
    await settle()
    expect(sentEvents).toStrictEqual([{ path: formatLocator({ runtimeId: 'srv_watch', path: '/home/p/early.ts' }), type: 'update' }])
  })

  it('T-U-23.3.36 a waiting watch stopped before the connect is not started', async () => {
    mockState.remote = null
    await watchStart(fakeEvent, remoteRoot, 'ws-r')
    await watchStop(fakeEvent, remoteRoot)
    const live = server()
    reconnect(new RemoteRuntime('srv_watch', live.client))
    await settle()
    expect(live.starts).toStrictEqual([])
  })

  // Always-On Server Fixes REQ-012, GAP-028 (T-I-23.3.25): what main sends for a change on the
  // server names the file the way a joined panel names it (panelFilePath), so an editor matches it.
  it('T-I-23.3.25 a change on the server reaches the window as the file\'s panel locator, with a space in its path', async () => {
    const root = 'cooperate-runtime://srv_watch/srv%20home/p'
    const live = server()
    mockState.remote = new RemoteRuntime('srv_watch', live.client)
    await watchStart(fakeEvent, root, 'ws-r')
    await settle()
    expect(live.starts).toStrictEqual([['/srv home/p', expect.objectContaining({ ownerWindowId: 1, scopeId: 'ws-r' }), true]])
    live.change('/srv home/p/my notes.txt')
    await settle()
    const panelFile = panelFilePath(root, 'my notes.txt')
    expect(sentEvents).toHaveLength(1)
    expect(sameLocatedFile((sentEvents[0] as { path: string }).path, panelFile)).toBe(true)
    await watchStop(fakeEvent, root)
  })

  it('T-U-23.1.23 a watch that did not end, or was stopped, is not watched again', async () => {
    const first = server()
    mockState.remote = new RemoteRuntime('srv_watch', first.client)
    await watchStart(fakeEvent, remoteRoot, 'ws-r')
    await settle()
    // Connected again without a drop (an Edit's probe, say): the live watch stays.
    const same = server()
    reconnect(new RemoteRuntime('srv_watch', same.client))
    await settle()
    expect(same.starts).toStrictEqual([])

    // Stopped by the window, then the connection drops: nobody watches it again.
    await watchStop(fakeEvent, remoteRoot)
    first.client.dispose()
    const second = server()
    reconnect(new RemoteRuntime('srv_watch', second.client))
    await settle()
    expect(second.starts).toStrictEqual([])
  })
})
