import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { __resetLoadQueueForTest, LOAD_HOLD_MS, noteInput, onLoadingChange, QUIET_MS, setOtherWindows, STILL_MS, trackLoad, whenItsTurn } from './loadQueue'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))

const ran: string[] = []
const add = (name: string, tier: 'open' | 'hidden' = 'open') => whenItsTurn(tier, () => { ran.push(name) })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers(); __resetLoadQueueForTest(); ran.length = 0 })
afterEach(() => { __resetLoadQueueForTest(); vi.useRealTimers() })

test('waits until nothing is loading, then runs one at a time, open windows before hidden ones', async () => {
  const ended = trackLoad()
  add('hidden', 'hidden'); add('one'); add('two')
  await pass(5_000); expect(ran).toEqual([])
  ended(); await pass(QUIET_MS - 1); expect(ran).toEqual([])
  await pass(1); expect(ran).toEqual(['one'])
  await pass(QUIET_MS); expect(ran).toEqual(['one', 'two'])
  await pass(QUIET_MS); expect(ran).toEqual(['one', 'two', 'hidden'])
})

test('the next one starts only once the one before has ended, even if that failed', async () => {
  let fail!: (error: Error) => void
  whenItsTurn('open', () => new Promise((_, reject) => { fail = reject }))
  add('after')
  await pass(10_000); expect(ran).toEqual([])
  fail(new Error('no')); await pass(QUIET_MS); expect(ran).toEqual(['after'])
})

test('a load that never ends holds things up for a while only; ending it twice or late does nothing', async () => {
  const ended = trackLoad()
  add('one')
  await pass(LOAD_HOLD_MS + QUIET_MS); expect(ran).toEqual(['one'])
  ended(); ended()
  const other = trackLoad(); ended(); add('two')
  await pass(1_000); expect(ran).toEqual(['one'])
  other(); await pass(QUIET_MS); expect(ran).toEqual(['one', 'two'])
})

test('hidden content waits until the user has been still; open windows do not', async () => {
  noteInput()
  add('hidden', 'hidden'); add('open')
  await pass(QUIET_MS); expect(ran).toEqual(['open'])
  for (let i = 0; i < 10; i++) { noteInput(); await pass(STILL_MS - 100) }
  expect(ran).toEqual(['open'])
  await pass(100); expect(ran).toEqual(['open', 'hidden'])
})

test('waits for the other windows: nothing while one loads, no hidden content while one is being used', async () => {
  setOtherWindows('loading'); add('open'); add('hidden', 'hidden')
  await pass(20_000); expect(ran).toEqual([])
  setOtherWindows('working'); await pass(5_000); expect(ran).toEqual(['open'])
  setOtherWindows('quiet'); await pass(QUIET_MS); expect(ran).toEqual(['open', 'hidden'])
})

test('what is taken out of the queue does not run', async () => {
  const leave = add('one'); add('two'); leave()
  await pass(10 * QUIET_MS); expect(ran).toEqual(['two'])
})

test('says what the window is doing, at the start and each time it changes', async () => {
  const said: string[] = []
  onLoadingChange(state => said.push(state))
  const ended = trackLoad(); noteInput(); ended()
  await pass(STILL_MS)
  expect(said).toEqual(['quiet', 'loading', 'working', 'quiet'])
})
