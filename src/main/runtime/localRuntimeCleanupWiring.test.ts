// Phase 20 (CoOperate Rename), REQ-024 criteria 1, 4, 5. Test Plan:
// cooperate-rename
// The local daemon's start runs the install cleanup (keeping its own install)
// and the runtime-cache prune, once per app run; a cleanup failure never
// stops the daemon from coming up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  cleanup: vi.fn(async () => ({ removed: [], kept: [], failed: [] })),
  prune: vi.fn(async () => [] as string[]),
  warn: vi.fn(),
  installDir: '/runtime-root/1.2.3/darwin-arm64-abc',
}))

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() } }))
vi.mock('./localRuntimeCleanup', () => ({ cleanupLocalRuntimes: h.cleanup }))
vi.mock('./runtimeArtifacts', async (original) => ({ ...(await original<object>()), pruneRuntimeCache: h.prune }))
vi.mock('./transports/localTransport', () => ({
  LocalSubprocessTransport: { forLocalHost: () => ({ kind: 'local', installDir: async () => h.installDir }) },
}))

import { RuntimeManager } from './runtimeManager'
import { RUNTIME_VERSION } from '../../runtime/version'

let manager: RuntimeManager
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.clearAllMocks()
  manager = new RuntimeManager()
})
afterEach(() => { vi.restoreAllMocks() })

describe('local runtime cleanup on daemon start', () => {
  it('T-U-20.1.46 a started daemon cleans the runtime root around its own install, and prunes the cache to its version', async () => {
    vi.spyOn(manager, 'connect').mockResolvedValue({} as never)
    manager.ensureLocalRuntime({ root: '/home' })
    await vi.waitFor(() => expect(h.prune).toHaveBeenCalled())
    expect(h.cleanup).toHaveBeenCalledExactlyOnceWith('/runtime-root', h.installDir, expect.objectContaining({ warn: expect.any(Function) }))
    expect(h.prune).toHaveBeenCalledExactlyOnceWith(RUNTIME_VERSION)
    expect(h.cleanup.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(manager.connect).mock.invocationCallOrder[0])
  })

  it('T-U-20.1.46 it runs once per app run, not again on a reconnect', async () => {
    vi.spyOn(manager, 'connect').mockResolvedValue({} as never)
    manager.ensureLocalRuntime({ root: '/home' })
    await vi.waitFor(() => expect(h.prune).toHaveBeenCalled())
    ;(manager as unknown as { runtimes: Map<string, unknown> }).runtimes.clear()
    manager.ensureLocalRuntime({ root: '/home' })
    await settle(); await settle()
    expect(h.cleanup).toHaveBeenCalledTimes(1)
  })

  it('T-U-20.1.50 a failing cleanup is logged and the daemon start is unaffected', async () => {
    const connected = vi.fn()
    vi.spyOn(manager, 'connect').mockImplementation(async () => { connected(); return {} as never })
    h.cleanup.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    manager.ensureLocalRuntime({ root: '/home' })
    await vi.waitFor(() => expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('cleanup of old local runtimes failed'), expect.stringContaining('EACCES')))
    expect(connected).toHaveBeenCalledTimes(1)
    expect(h.prune).not.toHaveBeenCalled()
  })

  it('T-U-20.1.46 a daemon that fails to start cleans nothing', async () => {
    vi.spyOn(manager, 'connect').mockRejectedValue(new Error('spawn failed'))
    vi.spyOn(manager as unknown as { scheduleLocalReconnect: () => void }, 'scheduleLocalReconnect').mockImplementation(() => {})
    manager.ensureLocalRuntime({ root: '/home' })
    await settle(); await settle()
    expect(h.cleanup).not.toHaveBeenCalled()
    expect(h.prune).not.toHaveBeenCalled()
  })
})
