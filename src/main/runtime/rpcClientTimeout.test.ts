import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RuntimeRpcClient } from './rpcClient'
import { serializeFrame } from '../../runtime/jsonl'

// Exercises the per-call timeout option on RuntimeRpcClient.call(). Fake
// timers keep every case deterministic. A fresh client per test avoids the
// constructor's hello timer leaking between cases; `ready` has an
// internal .catch, so its rejection never surfaces as unhandled.
describe('RuntimeRpcClient call timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('default timeout rejects after 30s', async () => {
    const c = new RuntimeRpcClient(() => {})
    const p = c.call('m')
    const expectation = expect(p).rejects.toThrow(/timed out/)
    vi.advanceTimersByTime(30_000)
    await expectation
  })

  test('AUX-3.1.05 default hello deadline tolerates a healthy 25s cold start', async () => {
    const c = new RuntimeRpcClient(() => {})
    vi.advanceTimersByTime(25_000)
    c.handleChunk(serializeFrame({
      t: 'hello',
      runtimeVersion: 'test',
      protocolVersion: 1,
      node: { version: 'test', modules: 1 },
      os: { platform: 'darwin', arch: 'x64', libc: 'unknown' },
    }))
    await expect(c.ready).resolves.toMatchObject({ t: 'hello' })
  })

  test('custom short timeout rejects sooner', async () => {
    const c = new RuntimeRpcClient(() => {})
    const p = c.call('m', [], { timeoutMs: 5000 })
    const expectation = expect(p).rejects.toThrow(/timed out/)
    vi.advanceTimersByTime(5000)
    await expectation
  })

  test('timeoutMs: 0 disables the timeout and stays pending', async () => {
    const c = new RuntimeRpcClient(() => {})
    const p = c.call('m', [], { timeoutMs: 0 })

    let settled = false
    p.then(
      () => { settled = true },
      () => { settled = true },
    )

    // Flush microtasks, then advance far past any default deadline.
    await Promise.resolve()
    await Promise.resolve()
    vi.advanceTimersByTime(600_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    // The call is still alive: a late response resolves it.
    c.handleChunk(serializeFrame({ t: 'res', id: 1, ok: true, data: 'ok' }))
    await expect(p).resolves.toBe('ok')
  })

  test('a response before the timeout resolves and clears the timer', async () => {
    const c = new RuntimeRpcClient(() => {})
    const p = c.call('m')
    c.handleChunk(serializeFrame({ t: 'res', id: 1, ok: true, data: 42 }))
    await expect(p).resolves.toBe(42)
    // Timer was cleared on resolve, so advancing past the deadline is a no-op
    // and must not produce an unhandled rejection.
    vi.advanceTimersByTime(60_000)
    await Promise.resolve()
  })

  test('constructor requestTimeoutMs default is overridable', async () => {
    const c = new RuntimeRpcClient(() => {}, { requestTimeoutMs: 1000 })
    const p = c.call('m')
    const expectation = expect(p).rejects.toThrow(/timed out/)
    vi.advanceTimersByTime(1000)
    await expectation
  })
})

test('T-U-24.1.35 tells of a timed-out or failed request, never of the rejections a closed connection causes', async () => {
  vi.useFakeTimers()
  try {
    const failed: Array<[string, string | undefined]> = []
    const c = new RuntimeRpcClient(() => {}, { onFailure: (method, error) => failed.push([method, (error as { code?: string }).code]) })
    const slow = c.call('slow.method', [], { timeoutMs: 1000 })
    const slowSeen = expect(slow).rejects.toThrow(/timed out/)
    vi.advanceTimersByTime(1000)
    await slowSeen
    const answered = c.call('failing.method')
    c.handleChunk(serializeFrame({ t: 'res', id: 2, ok: false, error: 'Synthetic daemon failure' }))
    await expect(answered).rejects.toThrow('Synthetic daemon failure')
    const open = c.call('open.method')
    c.dispose()
    await expect(open).rejects.toMatchObject({ code: 'runtime-connection-closed' })
    expect(failed).toStrictEqual([['slow.method', 'runtime-request-timeout'], ['failing.method', undefined]])
  } finally { vi.useRealTimers() }
})
