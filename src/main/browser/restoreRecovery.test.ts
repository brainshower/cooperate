import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { armRestore, pendingRetry, cancelRestore } from './restoreRecovery'

const url = 'https://docs.example/private?q=secret'
function guest(target = url) {
  const events = new EventEmitter()
  const start = () => events.emit('did-start-navigation', {}, target, false, true)
  const reload = vi.fn(start)
  const record = vi.fn()
  const contents = Object.assign(events, { reload, isDestroyed: () => false }) as unknown as Electron.WebContents
  armRestore(contents, target, record)
  start()
  const fail = (code = -7, main = true) => events.emit('did-fail-load', {}, code, 'failure', target, main)
  return { events, contents, reload, record, fail }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

test.each([-7, -118, -101, -100, -21, -106])('bounds retries for %s and ignores duplicate failures', code => {
  const g = guest()
  g.fail(code)
  g.fail(code)
  expect(pendingRetry(g.contents)).toBe(1)
  vi.advanceTimersByTime(1999)
  expect(g.reload).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  g.fail(code)
  expect(pendingRetry(g.contents)).toBe(2)
  vi.advanceTimersByTime(4999)
  expect(g.reload).toHaveBeenCalledExactlyOnceWith()
  vi.advanceTimersByTime(1)
  g.fail(code)
  vi.runAllTimers()
  expect(g.reload).toHaveBeenCalledTimes(2)
  expect(pendingRetry(g.contents)).toBeUndefined()
  expect(g.record.mock.calls.map(([data]) => data)).toStrictEqual(['attempt', 'attempt', 'exhausted'].map((code, i) =>
    ({ host: 'docs.example', code, attempt: Math.min(i + 1, 2) })))
})

test.each([-3, -105, -6, -200, -130, -111, -102, -2])('leaves %s alone', code => {
  const g = guest()
  g.fail(code)
  vi.runAllTimers()
  expect(g.reload).not.toHaveBeenCalled()
})

test.each(['file:///document', 'about:blank', 'data:text/plain,hello'])('excludes %s', target => {
  const g = guest(target)
  g.fail()
  vi.runAllTimers()
  expect(g.reload).not.toHaveBeenCalled()
})

test.each(['destroyed', 'render-process-gone', 'did-navigate', 'manual', 'replacement'])('cancels pending work on %s', reason => {
  const g = guest()
  g.fail()
  if (reason === 'manual') cancelRestore(g.contents)
  else if (reason === 'replacement') g.events.emit('did-start-navigation', {}, 'https://other.example', false, true)
  else g.events.emit(reason)
  vi.runAllTimers()
  expect(g.reload).not.toHaveBeenCalled()
  expect(g.events.listenerCount('did-fail-load')).toBe(0)
})

test('keeps one owner per guest, ignores subframes and stops after recovery', () => {
  const a = guest()
  const b = guest()
  a.fail(-7, false)
  b.events.emit('did-navigate')
  b.fail()
  vi.runAllTimers()
  expect(a.reload).not.toHaveBeenCalled()
  expect(b.reload).not.toHaveBeenCalled()
  a.fail()
  armRestore(a.contents, url, vi.fn())
  vi.runAllTimers()
  a.events.emit('did-navigate')
  a.fail()
  vi.runAllTimers()
  expect(a.reload).toHaveBeenCalledExactlyOnceWith()
  expect(a.record).toHaveBeenLastCalledWith({ host: 'docs.example', code: 'recovered', attempt: 1 })
})

test('does not apply a stale failure to a different navigation', () => {
  const g = guest()
  g.events.emit('did-fail-load', {}, -7, 'timeout', 'https://stale.example/', true)
  vi.runAllTimers()
  expect(g.reload).not.toHaveBeenCalled()
  g.fail()
  vi.runAllTimers()
  expect(g.reload).toHaveBeenCalledExactlyOnceWith()
})
