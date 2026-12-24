import { afterEach, expect, vi, test } from 'vitest'
import { IdleAgentProcess, sleepDelayMs, canSleepChat } from './agentSleep'

afterEach(() => vi.useRealTimers())

test('uses one idle deadline, cancels on work and does not poll a blocked chat', async () => {
  vi.useFakeTimers()
  let idle = true
  const sleep = vi.fn(async () => true)
  const process = new IdleAgentProcess({ delayMs: () => 100, eligible: () => idle, sleep, wake: async () => {}, wakeFailed: () => {} })
  process.refresh(); process.refresh()
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(99)
  idle = false; process.refresh()
  await vi.advanceTimersByTimeAsync(1000)
  expect(sleep).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
  idle = true; process.refresh()
  await vi.advanceTimersByTimeAsync(100)
  expect(process.sleeping).toBe(true); expect(sleep).toHaveBeenCalledOnce()
  process.dispose()
})

test('shares a wake and delivers requests in order; a failed wake rejects every queued request visibly', async () => {
  vi.useFakeTimers()
  for (const fails of [false, true]) {
    let ready!: () => void
    const wake = vi.fn(() => new Promise<void>((resolve, reject) => { ready = () => fails ? reject(new Error('offline')) : resolve() }))
    const wakeFailed = vi.fn()
    const process = new IdleAgentProcess({ delayMs: () => 1, eligible: () => true, sleep: async () => true, wake, wakeFailed })
    process.refresh(); await vi.advanceTimersByTimeAsync(1)
    const delivered: number[] = []
    const one = process.run(async () => { delivered.push(1) })
    const two = process.run(async () => { delivered.push(2) })
    const results = Promise.allSettled([one, two])
    await Promise.resolve(); ready()
    const settled = await results
    expect(wake).toHaveBeenCalledOnce()
    expect(delivered).toStrictEqual(fails ? [] : [1, 2])
    expect(settled.map(r => r.status)).toStrictEqual(fails ? ['rejected', 'rejected'] : ['fulfilled', 'fulfilled'])
    expect(wakeFailed).toHaveBeenCalledTimes(fails ? 1 : 0)
    process.dispose()
  }
})

test('a request at the checkpoint boundary cancels sleeping, and disposal does not wake', async () => {
  vi.useFakeTimers()
  let checkpoint!: () => void
  const wake = vi.fn(async () => {})
  const process = new IdleAgentProcess({ delayMs: () => 1, eligible: () => true,
    sleep: valid => new Promise<boolean>(resolve => { checkpoint = () => resolve(valid()) }), wake, wakeFailed: () => {} })
  process.refresh(); await vi.advanceTimersByTimeAsync(1)
  const work = process.run(async () => 'accepted')
  checkpoint(); await expect(work).resolves.toBe('accepted'); expect(wake).not.toHaveBeenCalled()
  process.dispose(); await vi.advanceTimersByTimeAsync(100)
  expect(wake).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
})

test.each(['worker', 'voice', 'background', 'working', 'waiting', 'dialog', 'question', 'queued', 'disposing'])(
  'blocks sleeping for %s', condition => {
    const input = { worker: false, voice: false, background: false, state: 'settled', dialogs: 0, pendingQuestion: false, queued: false, disposing: false }
    if (condition === 'working' || condition === 'waiting') input.state = condition
    else if (condition === 'dialog') input.dialogs = 1
    else if (condition === 'question') input.pendingQuestion = true
    else input[condition as 'worker' | 'voice' | 'background' | 'queued' | 'disposing'] = true
    expect(canSleepChat(input)).toBe(false)
    expect(canSleepChat({ ...input, worker: false, voice: false, background: false, state: 'settled', dialogs: 0, pendingQuestion: false, queued: false, disposing: false })).toBe(true)
  },
)

test('validates the test override and setting, including an explicit disabled value', () => {
  expect(sleepDelayMs(5, undefined)).toBe(300000)
  expect(sleepDelayMs(5, '30')).toBe(30)
  expect(sleepDelayMs(5, 'bad')).toBe(300000)
  expect(sleepDelayMs(0, undefined)).toBe(0)
  expect(sleepDelayMs(-1, undefined)).toBe(300000)
})

test('dispatches cancellation after wake without waiting for the previous long RPC response', async () => {
  vi.useFakeTimers()
  const process = new IdleAgentProcess({ delayMs: () => 1, eligible: () => true, sleep: async () => true, wake: async () => {}, wakeFailed: vi.fn() })
  process.refresh(); await vi.advanceTimersByTimeAsync(1)
  let finish!: () => void
  const sent: string[] = []
  const compact = process.run(() => { sent.push('compact'); return new Promise<void>(resolve => { finish = resolve }) })
  const abort = process.run(async () => { sent.push('abort'); finish() })
  await Promise.all([compact, abort])
  expect(sent).toStrictEqual(['compact', 'abort'])
  process.dispose()
})

test('does not sleep after the setting is disabled during an already armed deadline', async () => {
  vi.useFakeTimers()
  let delay = 10
  const sleep = vi.fn(async () => true)
  const process = new IdleAgentProcess({ delayMs: () => delay, eligible: () => true, sleep, wake: async () => {}, wakeFailed: vi.fn() })
  process.refresh(); delay = 0
  await vi.advanceTimersByTimeAsync(10)
  expect(sleep).not.toHaveBeenCalled()
  process.dispose()
})
