import { afterEach, beforeEach, expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => void>(),
  monitor: vi.fn(), watch: vi.fn(() => () => {}), debug: vi.fn(), send: vi.fn(),
}))
vi.mock('electron', () => ({ app: { on: vi.fn() }, ipcMain: { on: (name: string, handler: (...args: any[]) => void) => h.handlers.set(name, handler) } }))
vi.mock('../logger', () => ({ default: { debug: h.debug, warn: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ sendToWindow: h.send, windowFromEvent: () => ({ id: 1 }), isAnyWindowFocused: () => true }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ vcs: { monitorStatus: h.monitor }, file: { watch: h.watch } }) } }))
import { registerHandlers, stopMonitorsForWindow } from './git-monitor'
import { GIT_MONITOR_START } from '../../shared/ipc-channels'
beforeEach(() => { vi.useFakeTimers(); h.monitor.mockReset(); h.debug.mockClear(); h.send.mockClear(); registerHandlers() })
afterEach(() => { stopMonitorsForWindow(1); vi.useRealTimers() })
test('discards a stopped poll rejection without logging or scheduling another timer', async () => {
  let reject!: (error: Error) => void
  h.monitor.mockReturnValue(new Promise((_, fail) => { reject = fail }))
  h.handlers.get(GIT_MONITOR_START)!({}, 'ws', '/tmp')
  stopMonitorsForWindow(1)
  reject(new Error('Runtime disposed'))
  await vi.advanceTimersByTimeAsync(0)
  expect(h.debug).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
test('discards a replaced monitor and preserves the new monitor timer', async () => {
  let reject!: (error: Error) => void
  h.monitor.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    .mockResolvedValue({ branch: 'main', dirty: false, branches: ['main'] })
  h.handlers.get(GIT_MONITOR_START)!({}, 'ws', '/tmp')
  h.handlers.get(GIT_MONITOR_START)!({}, 'ws', '/tmp')
  reject(new Error('old poll failed'))
  await vi.advanceTimersByTimeAsync(0)
  expect(h.debug).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(1)
  expect(h.send).toHaveBeenCalledOnce()
})
test('still reports failures of the active poll', async () => {
  h.monitor.mockRejectedValue(new Error('permission denied'))
  h.handlers.get(GIT_MONITOR_START)!({}, 'ws', '/tmp')
  await vi.advanceTimersByTimeAsync(0)
  expect(h.debug).toHaveBeenCalledWith(expect.any(String), '/tmp', 'permission denied')
  expect(vi.getTimerCount()).toBe(1)
})
