// Always-On Server REQ-030 AC6, Gaps GAP-057: a program that the server restarts after a crash
// (or a Reload), or gives up on past the crash budget, is followed by every panel holding it.
// The manager says so (`onChange`), and this app's own windows' panels of that program load
// again (`reloadWindowPanels`: EXTENSION_PANEL_RELOAD with `follow`, so a broken panel asks for
// no restart of its own). A joined screen's panels hear it through its extensions service
// (extensionsServed.test.ts). Real manager, fake runtime, fake time.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const serverStart = vi.fn()
const serverStop = vi.fn()
const exits: Array<(id: string, code: number | null, signal: string | null) => void> = []

const fakeRuntime = {
  id: 'local',
  server: { start: serverStart, stop: serverStop },
  tunnel: { open: vi.fn(), write: vi.fn(), close: vi.fn(), listen: vi.fn(async () => ({ port: 54321 })), stopListen: vi.fn() },
}

vi.mock('electron', () => ({}))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => fakeRuntime } }))
vi.mock('../../shared/runtimeLocator', () => ({ parseLocator: () => ({ runtimeId: 'local', path: '/ws' }) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/ws' }) }))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    getManifest: () => ({ id: 'cate.echo', name: 'Echo', panels: [{ id: 'main', label: 'Echo' }], server: { command: 'node server.js', readyPath: '/health', portEnv: 'PORT' } }),
    ensureProvisioned: async () => '/fake/ext/cate.echo',
    isEnabled: () => true,
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ExtensionServerManager, reloadWindowPanels, type ProgramChange } from './ExtensionServerManager'
import { EXTENSION_PANEL_RELOAD } from '../../shared/ipc-channels'
import { refOf } from '../../shared/i18n/messageError'
import { messageText } from '../../shared/i18n'

const EXT = 'cate.echo'
const WS = 'ws1'

function window(id: number) {
  return { id, isDestroyed: () => false, send: vi.fn() }
}
const asOwner = (w: ReturnType<typeof window>) => w as unknown as Electron.WebContents

describe('GAP-057 a program\'s restart and give-up reach every panel holding it', () => {
  let manager: ExtensionServerManager
  let changes: ProgramChange[]
  let pid: number

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    exits.length = 0
    pid = 100
    serverStart.mockImplementation(async (opts, _out, onExit) => {
      exits.push(onExit)
      return { id: opts.id, pid: ++pid, port: 5000 }
    })
    manager = new ExtensionServerManager()
    changes = []
    manager.onChange(change => changes.push(change))
  })
  afterEach(() => { vi.useRealTimers() })

  const crash = async () => {
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
  }

  it('a crash restarted within the budget says restarted; past the budget, failed; a Reload that starts it, restarted', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    await crash()
    expect(changes).toStrictEqual([{ extensionId: EXT, workspaceId: WS, kind: 'restarted' }])
    await crash()
    expect(changes.at(-1)?.kind).toBe('restarted')
    await crash()
    expect(manager.getState(EXT, WS)).toBe('ERROR')
    expect(changes.at(-1)).toStrictEqual({ extensionId: EXT, workspaceId: WS, kind: 'failed' })
    expect(changes).toHaveLength(3)
    await expect(manager.restart(EXT, WS)).resolves.toStrictEqual({ ok: true })
    expect(changes.at(-1)).toStrictEqual({ extensionId: EXT, workspaceId: WS, kind: 'restarted' })
  })

  it('a restart that can\'t start the program says failed', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    serverStart.mockRejectedValueOnce(new Error('ready probe timed out'))
    await crash()
    expect(manager.getState(EXT, WS)).toBe('ERROR')
    expect(changes).toStrictEqual([{ extensionId: EXT, workspaceId: WS, kind: 'failed' }])
  })

  it('nothing is said while the program runs, nor for a stop after the grace', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    manager.leavePanel(EXT, WS, 'p1', asOwner(window(1)))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).toHaveBeenCalledTimes(1)
    expect(changes).toStrictEqual([])
  })

  it('each window showing panels of the program loads its own again, with follow; a screen\'s hold and another workspace\'s panel are not this window\'s', async () => {
    const one = window(1)
    const two = window(2)
    // Another workspace's program first: the crash below is this workspace's (the last started).
    await manager.joinPanel(EXT, 'ws-other', 'p9', asOwner(one))
    await manager.joinPanel(EXT, WS, 'p1', asOwner(one))
    await manager.joinPanel(EXT, WS, 'p2', asOwner(one))
    await manager.joinPanel(EXT, WS, 'p3', asOwner(two))
    await manager.joinPanel(EXT, WS, 'screen:a/p1', { screenId: 'a' })
    manager.onChange(change => reloadWindowPanels(manager, change))
    await crash()
    expect(one.send).toHaveBeenCalledTimes(1)
    expect(one.send).toHaveBeenCalledWith(EXTENSION_PANEL_RELOAD, { extensionId: EXT, panelIds: ['p1', 'p2'], follow: true })
    expect(two.send).toHaveBeenCalledWith(EXTENSION_PANEL_RELOAD, { extensionId: EXT, panelIds: ['p3'], follow: true })
  })

  it('past the budget a window\'s panel loading again (keepError, as its proxy asks) gets the error and starts nothing; Reload starts it', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    await crash()
    await crash()
    await crash()
    expect(serverStart).toHaveBeenCalledTimes(3)
    await expect(manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)), { keepError: true })).rejects.toThrow(/stopped several times/)
    expect(serverStart).toHaveBeenCalledTimes(3)
    expect((await manager.restart(EXT, WS)).ok).toBe(true)
    expect(serverStart).toHaveBeenCalledTimes(4)
  })

  it('past the budget the proxy\'s request path answers the error and starts nothing; Reload starts it (GAP-063)', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    await crash()
    await crash()
    await crash()
    expect(manager.getState(EXT, WS)).toBe('ERROR')
    expect(serverStart).toHaveBeenCalledTimes(3)
    // A page's late asset or WebSocket reconnect on the panel's route.
    await expect(manager.ensureServer(EXT, WS)).rejects.toThrow(/stopped several times/)
    expect(serverStart).toHaveBeenCalledTimes(3)
    expect(manager.getState(EXT, WS)).toBe('ERROR')
    expect((await manager.restart(EXT, WS)).ok).toBe(true)
    expect((await manager.ensureServer(EXT, WS)).port).toBe(5000)
    expect(serverStart).toHaveBeenCalledTimes(4)
  })

  it('a closed window is skipped', async () => {
    const gone = { ...window(1), isDestroyed: () => true }
    await manager.joinPanel(EXT, WS, 'p1', asOwner(gone))
    manager.onChange(change => reloadWindowPanels(manager, change))
    await crash()
    expect(gone.send).not.toHaveBeenCalled()
  })

  it('names the extension\'s program, not the server, in the crash and give-up messages, as resources a screen shows in its own language (DGAP-028)', async () => {
    serverStart.mockImplementation(async (opts, out, onExit) => {
      exits.push(onExit)
      out(opts.id, 'stderr', 'TypeError: boom\n')
      return { id: opts.id, pid: ++pid, port: 5000 }
    })
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    exits.at(-1)!('x', null, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(0)
    await crash()
    await crash()
    expect(manager.getState(EXT, WS)).toBe('ERROR')
    const error = await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)), { keepError: true }).catch((thrown: unknown) => thrown)
    const ref = refOf(error)
    expect(ref).toMatchObject({ key: 'extensions:serverProcess.gaveUpWithOutput', params: { name: 'Echo' } })
    expect(String(ref?.params?.output)).toContain('TypeError: boom')
    const text = messageText(ref!)
    expect(text.split('\n')[0]).toBe('Echo\'s program stopped several times, so CoOperate stopped restarting it.')
    expect(text).toContain('TypeError: boom')
    expect(text).not.toMatch(/\bserver\b|the app|\bPi\b/i)
    // The proxy's request path answers the same resource.
    expect(refOf(await manager.ensureServer(EXT, WS).catch((thrown: unknown) => thrown))?.key).toBe('extensions:serverProcess.gaveUpWithOutput')
    // A Reload clears it.
    expect((await manager.restart(EXT, WS)).ok).toBe(true)
    expect((await manager.ensureServer(EXT, WS)).port).toBe(5000)
  })

  it('a give-up with no output says only the sentence; an exit names the program and its code (DGAP-028)', async () => {
    await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)))
    serverStart.mockRejectedValueOnce(new Error('ready probe timed out'))
    await crash()
    // The restart's own failure names the program too, as a resource (DGAP-033).
    expect(refOf(await manager.ensureServer(EXT, WS).catch((thrown: unknown) => thrown))).toStrictEqual({ key: 'extensions:serverProcess.didNotStart', params: { name: 'Echo' } })
    await expect(manager.restart(EXT, WS)).resolves.toStrictEqual({ ok: true })
    await crash()
    await crash()
    await crash()
    const ref = refOf(await manager.ensureServer(EXT, WS).catch((thrown: unknown) => thrown))
    expect(ref).toStrictEqual({ key: 'extensions:serverProcess.gaveUp', params: { name: 'Echo' } })
    expect(messageText({ key: 'extensions:serverProcess.exited', params: { name: 'Echo', code: '1' } })).toBe('Echo\'s program stopped (exit code 1).')
  })

  it('a program that fails to start is named, in the screen\'s language, never with the runtime\'s own words; its output is the detail (DGAP-033)', async () => {
    // The runtime's two start failures: the program exits before it's ready, or its ready probe times out.
    serverStart.mockImplementationOnce(async (opts, out) => {
      out(opts.id, 'stderr', 'Error: Cannot find module \'express\'\n')
      throw new Error('server exited before ready (code 1, signal null): Error: Cannot find module')
    })
    const exited = await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)), { keepError: true }).catch((thrown: unknown) => thrown)
    const ref = refOf(exited)
    expect(ref).toMatchObject({ key: 'extensions:serverProcess.didNotStartWithOutput', params: { name: 'Echo' } })
    expect(String(ref?.params?.output)).toContain('Cannot find module \'express\'')
    const text = messageText(ref!)
    expect(text.split('\n')[0]).toBe('Echo\'s program didn\'t start.')
    expect(text).not.toMatch(/\bserver\b|exited before ready|the app|\bPi\b/i)
    // A screen opening it again (keepError, as the server's extensions service asks) gets the same resource.
    expect(refOf(await manager.joinPanel(EXT, WS, 'p1', asOwner(window(1)), { keepError: true }).catch((thrown: unknown) => thrown))?.key).toBe('extensions:serverProcess.didNotStartWithOutput')

    const other = new ExtensionServerManager()
    serverStart.mockRejectedValueOnce(new Error('server ready probe timed out after 15000ms'))
    const timedOut = await other.joinPanel(EXT, WS, 'p1', asOwner(window(1))).catch((thrown: unknown) => thrown)
    expect(refOf(timedOut)).toStrictEqual({ key: 'extensions:serverProcess.didNotStart', params: { name: 'Echo' } })
    expect(messageText(refOf(timedOut)!)).toBe('Echo\'s program didn\'t start.')
    expect((timedOut as Error).message).not.toMatch(/probe timed out/)
  })
})
