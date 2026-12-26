// IPC calls counted per channel, both ways, with their bytes estimated without serializing and the
// time they took (REQ-073 AC1). Made-up channels and payloads only.
// Test Plan: journal-improvements §3.1
import { EventEmitter } from 'node:events'
import { expect, vi, test } from 'vitest'
import { BYTES_WALK_NODES, countedHandler, countListeners, countSends, estimateBytes } from './ipcCounting'

function counters(on = true) {
  const calls: Array<{ channel: string; bytes: number; ms: number }> = []
  return { calls, on, ipc: (channel: string, bytes: number, ms: number) => { calls.push({ channel, bytes, ms }) } }
}

test('T-U-24.3.16 bytes are estimated by a bounded walk: strings by length, binary by size, no serialization', () => {
  const stringify = vi.spyOn(JSON, 'stringify')
  expect(estimateBytes(['synthetic'])).toBe(9)
  expect(estimateBytes([Buffer.alloc(4096)])).toBe(4096)
  expect(estimateBytes([new Uint8Array(100)])).toBe(100)
  expect(estimateBytes([{ id: 'abc', n: 1, ok: true, none: null }])).toBe(2 + 3 + 1 + 8 + 2 + 4 + 4)
  expect(estimateBytes([[1, 2, 3]])).toBe(24)
  expect(estimateBytes(['skipped-event', 'counted'], 1)).toBe(7)
  // A huge or circular payload costs no more than the walk's limit.
  const circular: Record<string, unknown> = { a: 'x' }
  circular.self = circular
  expect(estimateBytes([circular])).toBeGreaterThan(0)
  let reads = 0
  const wide = new Proxy(Array.from({ length: 100_000 }, () => ({ text: 'synthetic' })), {
    get(target, key) { reads += 1; return Reflect.get(target, key) as unknown },
  })
  expect(estimateBytes([wide])).toBeGreaterThan(0)
  // Each step of the walk reads the list's length and one entry.
  expect(reads).toBeLessThanOrEqual(2 * BYTES_WALK_NODES + 2)
  expect(BYTES_WALK_NODES).toBe(256)
  expect(stringify).not.toHaveBeenCalled()
  stringify.mockRestore()
})

test('T-U-24.3.16 an invoke handler is counted with its arguments\' bytes (not the event) and its time, even when it throws', async () => {
  const count = counters()
  const handler = countedHandler(count, 'synthetic:read', async (_event: unknown, text: string) => text.length)
  await expect(handler({ sender: { big: 'x'.repeat(5000) } }, 'synthetic')).resolves.toBe(9)
  const failing = countedHandler(count, 'synthetic:fail', (_event: unknown) => { throw new Error('synthetic') })
  expect(() => failing({})).toThrow('synthetic')
  expect(count.calls).toStrictEqual([{ channel: 'synthetic:read', bytes: 9, ms: expect.any(Number) }, { channel: 'synthetic:fail', bytes: 0, ms: expect.any(Number) }])
  count.on = false
  await handler({}, 'synthetic')
  expect(count.calls).toHaveLength(2)
})

test('T-U-24.3.16 sends from a window are counted, and a listener can still be removed and run once', () => {
  const count = counters()
  const host = new EventEmitter()
  countListeners(host, count)
  const seen: string[] = []
  const listener = (_event: unknown, text: string) => { seen.push(text) }
  host.on('synthetic:sync', listener)
  host.emit('synthetic:sync', {}, 'one')
  host.removeListener('synthetic:sync', listener)
  host.emit('synthetic:sync', {}, 'two')
  host.once('synthetic:once', listener)
  host.emit('synthetic:once', {}, 'three')
  host.emit('synthetic:once', {}, 'four')
  host.once('synthetic:never', listener)
  host.removeListener('synthetic:never', listener)
  host.emit('synthetic:never', {}, 'never')
  host.addListener('synthetic:off', listener)
  host.off('synthetic:off', listener)
  host.emit('synthetic:off', {}, 'five')
  expect(seen).toStrictEqual(['one', 'three'])
  expect(host.listenerCount('synthetic:sync') + host.listenerCount('synthetic:once') + host.listenerCount('synthetic:never') + host.listenerCount('synthetic:off')).toBe(0)
  expect(count.calls.map(call => `${call.channel}:${call.bytes}`)).toStrictEqual(['synthetic:sync:3', 'synthetic:once:5'])
})

test('T-U-24.3.16 sends from main to a window are counted once each, and still sent as they were', () => {
  const count = counters()
  const sent: unknown[][] = []
  class Contents { send(channel: string, ...args: unknown[]) { sent.push([channel, ...args]); return 'sent' } }
  countSends(Contents.prototype, count)
  countSends(Contents.prototype, count)
  expect(new Contents().send('synthetic:state', { id: 'abc' })).toBe('sent')
  expect(sent).toStrictEqual([['synthetic:state', { id: 'abc' }]])
  expect(count.calls).toStrictEqual([{ channel: 'synthetic:state', bytes: 5, ms: expect.any(Number) }])
  count.on = false
  new Contents().send('synthetic:state', 'x')
  expect(count.calls).toHaveLength(1)
  expect(sent).toHaveLength(2)
})
