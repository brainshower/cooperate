import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}))
import { execFile, spawn } from 'node:child_process'
import { runSpec } from '../perf-run.mjs'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
it('T-U-033 terminates the owned process group and returns 137 over the RAM cap', async () => {
  vi.useFakeTimers()
  vi.stubEnv('CATE_E2E_MAX_RAM_MB', '10')
  const child = Object.assign(new EventEmitter(), { pid: 54321, exitCode: null })
  spawn.mockReturnValue(child)
  execFile.mockImplementation((_cmd, _args, cb) => cb(null, '54321 1 54321 100\n54322 54321 54321 20000'))
  const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    if (signal === 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    child.exitCode = 1; child.emit('exit', 1); return true
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const result = runSpec({ profile: 'quick', out: '/tmp', label: 'watchdog-test' })
  await vi.advanceTimersByTimeAsync(1000)
  expect(await result).toBe(137)
  expect(kill).toHaveBeenCalledWith(-54321, 'SIGTERM')
})

it('kills a resistant helper after the Playwright leader has exited', async () => {
  vi.useFakeTimers(); vi.stubEnv('CATE_E2E_MAX_RAM_MB', '10')
  const child = Object.assign(new EventEmitter(), { pid: 54321, exitCode: null })
  spawn.mockReturnValue(child)
  // Playwright launches Electron as a separate process-group leader.
  execFile.mockImplementation((_cmd, _args, cb) => cb(null, '54321 1 54321 100\n54322 54321 54322 20000'))
  let alive = true
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (signal === 0 && (pid === -54321 || !alive)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    if (signal === 'SIGTERM' && child.exitCode === null) { child.exitCode = 1; child.emit('exit', 1) }
    if (signal === 'SIGKILL' && pid === -54322) alive = false
    return true
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const result = runSpec({ profile: 'quick', out: '/tmp', label: 'watchdog-test' })
  await vi.advanceTimersByTimeAsync(7000)
  expect(await result).toBe(137)
  expect(kill).toHaveBeenCalledWith(-54322, 'SIGKILL')
  expect(alive).toBe(false)
})
