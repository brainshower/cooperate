// Always-On Server T-U-23.2.33 (REQ-030 AC5): holds on a program counted per screen and
// panel. A joined screen's panel is an owner of its own kind beside the server's windows:
// one panel id held by two screens and the window is three holds; a screen leaving drops
// only its own; the 30 s grace starts only when the last hold anywhere goes.
// Test Plan: always-on-server §4.11.1
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const serverStart = vi.fn()
const serverStop = vi.fn()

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

import { ExtensionServerManager, extensionGraceMs } from './ExtensionServerManager'

const EXT = 'cate.echo'
const WS = 'ws1'
const windowOwner = (id: number) => ({ id }) as unknown as Electron.WebContents

describe('T-U-23.2.33 holds counted per screen and panel', () => {
  let mgr: ExtensionServerManager
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    let pid = 100
    serverStart.mockImplementation(async opts => ({ id: opts.id, pid: ++pid, port: 5000 }))
    mgr = new ExtensionServerManager()
  })
  afterEach(() => { vi.useRealTimers() })

  async function threeHolds() {
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7))
    await mgr.joinPanel(EXT, WS, 'screen:a/p1', { screenId: 'a' })
    await mgr.joinPanel(EXT, WS, 'screen:b/p1', { screenId: 'b' })
  }

  it('one panel id on two screens and the window is three holds on one program', async () => {
    await threeHolds()
    expect(mgr.holdCount(EXT, WS)).toBe(3)
    expect(serverStart).toHaveBeenCalledTimes(1)
  })

  it('a screen leaving drops only its own holds, and the program keeps running', async () => {
    await threeHolds()
    await mgr.joinPanel(EXT, WS, 'screen:a/p2', { screenId: 'a' })
    mgr.disposeForScreen('a')
    expect(mgr.holdCount(EXT, WS)).toBe(2)
    expect(mgr.getState(EXT, WS)).toBe('READY')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).not.toHaveBeenCalled()
  })

  it('a window closing never drops a screen\'s hold', async () => {
    await threeHolds()
    mgr.disposeForWebContents(7)
    expect(mgr.holdCount(EXT, WS)).toBe(2)
    expect(mgr.getState(EXT, WS)).toBe('READY')
  })

  it('the grace starts only when the last hold anywhere goes, and stops the program at its end', async () => {
    await threeHolds()
    mgr.disposeForScreen('a')
    mgr.disposeForWebContents(7)
    expect(mgr.getState(EXT, WS)).toBe('READY')
    mgr.disposeForScreen('b')
    expect(mgr.getState(EXT, WS)).toBe('GRACE')
    await vi.advanceTimersByTimeAsync(29_999)
    expect(serverStop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(serverStop).toHaveBeenCalledTimes(1)
    expect(mgr.getState(EXT, WS)).toBeNull()
  })

  it('a screen\'s new hold during the grace keeps the same program', async () => {
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7))
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7))
    expect(mgr.getState(EXT, WS)).toBe('GRACE')
    await vi.advanceTimersByTimeAsync(10_000)
    await mgr.joinPanel(EXT, WS, 'screen:a/p1', { screenId: 'a' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStart).toHaveBeenCalledTimes(1)
    expect(serverStop).not.toHaveBeenCalled()
    expect(mgr.getState(EXT, WS)).toBe('READY')
  })

  it('a remount whose new mount opened first keeps the program when the old mount\'s close lands late', async () => {
    // Mount A shows the panel; mount B (the same panel in the same window, remounted) opens
    // before A's close arrives.
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-a' })
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-b' })
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-a')
    expect(mgr.holdCount(EXT, WS)).toBe(1)
    expect(mgr.getState(EXT, WS)).toBe('READY')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).not.toHaveBeenCalled()
    // A close again from an older mount changes nothing; B's own close lets go.
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-a')
    expect(mgr.getState(EXT, WS)).toBe('READY')
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-b')
    expect(mgr.getState(EXT, WS)).toBe('GRACE')
  })

  it('a window\'s opens reaching the hold out of order: a closed mount\'s late open takes no hold and starts nothing, and an older open never takes the hold from a newer mount (GAP-070)', async () => {
    // Mount A opened (order 1) and closed; mount B opened (order 2). B's open reaches the hold
    // first; A's lands after it, already closed: B's hold is untouched, and A's close changes nothing.
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-b', order: 2, closed: () => false })
    await expect(mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-a', order: 1, closed: () => true })).resolves.toBeNull()
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-a')
    expect(mgr.holdCount(EXT, WS)).toBe(1)
    expect(mgr.getState(EXT, WS)).toBe('READY')
    // A's open not yet closed when it lands after B's (its close comes later): B keeps the hold,
    // so A's close still changes nothing; B's own close lets go.
    await expect(mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-a', order: 1, closed: () => false })).resolves.not.toBeNull()
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-a')
    expect(mgr.holdCount(EXT, WS)).toBe(1)
    expect(serverStart).toHaveBeenCalledTimes(1)
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-b')
    expect(mgr.getState(EXT, WS)).toBe('GRACE')
    // A closed mount's open for a program nothing holds: no session, nothing started.
    await expect(mgr.joinPanel(EXT, 'ws2', 'p1', windowOwner(7), { mount: 'mount-z', order: 3, closed: () => true })).resolves.toBeNull()
    expect(mgr.getState(EXT, 'ws2')).toBeNull()
    expect(serverStart).toHaveBeenCalledTimes(1)
  })

  it('a mount that never closed (its window\'s page reloaded) is replaced by the next: that one\'s close lets the program go', async () => {
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-a' })
    // The window's page reloads: mount A's close never comes; mount C opens the same panel.
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7), { mount: 'mount-c' })
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7), 'mount-c')
    expect(mgr.holdCount(EXT, WS)).toBe(0)
    expect(mgr.getState(EXT, WS)).toBe('GRACE')
  })

  it('one panel id shown in two windows is two holds: one window\'s close keeps the program for the other', async () => {
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7))
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(8))
    expect(mgr.holdCount(EXT, WS)).toBe(2)
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7))
    expect(mgr.holdCount(EXT, WS)).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).not.toHaveBeenCalled()
    expect(mgr.windowHolds(EXT, WS).map(({ panelId, owner }) => [panelId, owner.id])).toStrictEqual([['p1', 8]])
    // A close with no owner is a screen's hold key: it drops no window's hold.
    mgr.leavePanel(EXT, WS, 'p1')
    expect(mgr.holdCount(EXT, WS)).toBe(1)
  })

  it('a screen that held nothing changes nothing when it leaves', async () => {
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7))
    mgr.disposeForScreen('nobody')
    expect(mgr.holdCount(EXT, WS)).toBe(1)
  })
})

// The E2E-only grace (Always-On Server Test Plan §4.11): a test run may shorten the 30 s so an
// E2E case sees the program stop after its last panel; outside a test run, or with a value that
// isn't a positive whole number of ms, the grace stays 30 s.
describe('the E2E grace switch (CATE_E2E_EXTENSION_GRACE_MS)', () => {
  let mgr: ExtensionServerManager
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    serverStart.mockImplementation(async opts => ({ id: opts.id, pid: 300, port: 5000 }))
    mgr = new ExtensionServerManager()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

  it('in a test run the program stops at the shorter grace after its last hold goes, not before', async () => {
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_EXTENSION_GRACE_MS', '500')
    await mgr.joinPanel(EXT, WS, 'screen:a/p1', { screenId: 'a' })
    mgr.disposeForScreen('a')
    await vi.advanceTimersByTimeAsync(499)
    expect(serverStop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(serverStop).toHaveBeenCalledTimes(1)
    expect(mgr.getState(EXT, WS)).toBeNull()
  })

  it('outside a test run the variable is ignored: the grace is 30 s', async () => {
    vi.stubEnv('CATE_E2E', '')
    vi.stubEnv('VITEST', '')
    vi.stubEnv('CATE_E2E_EXTENSION_GRACE_MS', '500')
    expect(extensionGraceMs()).toBe(30_000)
    await mgr.joinPanel(EXT, WS, 'p1', windowOwner(7))
    mgr.leavePanel(EXT, WS, 'p1', windowOwner(7))
    await vi.advanceTimersByTimeAsync(29_999)
    expect(serverStop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(serverStop).toHaveBeenCalledTimes(1)
  })

  it.each(['', '0', '-5', 'abc', '1.5', '20ms'])('a value of "%s" keeps 30 s', value => {
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_EXTENSION_GRACE_MS', value)
    expect(extensionGraceMs()).toBe(30_000)
  })

  it('unset, the grace is 30 s', () => {
    vi.stubEnv('CATE_E2E', '1')
    delete process.env.CATE_E2E_EXTENSION_GRACE_MS
    expect(extensionGraceMs()).toBe(30_000)
  })
})
