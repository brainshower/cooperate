import { describe, expect, it, vi } from 'vitest'
import { SteeringDelivery } from './steeringDelivery'

function fixture() {
  const publish = vi.fn()
  const tracker = new SteeringDelivery(publish)
  const queue = (...steering: string[]) => tracker.onEvent({ type: 'queue_update', steering, followUp: [] })
  const deliver = (text: string) => tracker.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, { type: 'image', data: 'image' }] } })
  const states = () => publish.mock.calls.map(([event]) => [event.messageId, event.status])
  return { tracker, queue, deliver, states }
}

describe('Cate steering delivery correlation', () => {
  it('tracks expanded text and delivery before the acknowledgement', async () => {
    const f = fixture()
    let acknowledge!: () => void
    const sent = f.tracker.enqueue(() => {
      f.queue('Expanded skill and context')
      return new Promise<void>(resolve => { acknowledge = resolve })
    }, 'u1')
    expect(f.states()).toStrictEqual([['u1', 'queued']])
    f.queue()
    expect(f.states()).toStrictEqual([['u1', 'queued']])
    f.deliver('Expanded skill and context')
    acknowledge(); await sent
    expect(f.states()).toStrictEqual([['u1', 'queued'], ['u1', 'delivered']])
  })

  it('serializes overlapping enqueues and preserves identical internal and user occurrences', async () => {
    const f = fixture()
    let acknowledge!: () => void
    const first = f.tracker.enqueue(() => {
      f.queue('same')
      return new Promise<void>(resolve => { acknowledge = resolve })
    })
    const secondSend = vi.fn(async () => { f.queue('same', 'same') })
    const second = f.tracker.enqueue(secondSend, 'u1')
    const third = f.tracker.enqueue(async () => { f.queue('same', 'same', 'same') }, 'u2')
    expect(secondSend).not.toHaveBeenCalled()
    acknowledge(); await Promise.all([first, second, third])
    expect(f.states()).toStrictEqual([['u1', 'queued'], ['u2', 'queued']])
    f.queue('same', 'same'); f.deliver('same')
    expect(f.states()).toHaveLength(2)
    f.queue('same'); f.deliver('same')
    f.queue(); f.deliver('same')
    expect(f.states().slice(2)).toStrictEqual([['u1', 'delivered'], ['u2', 'delivered']])
  })

  it('handles all-at-once draining and ignores unrelated message events', async () => {
    const f = fixture()
    await f.tracker.enqueue(async () => { f.queue('a') }, 'a')
    await f.tracker.enqueue(async () => { f.queue('a', 'b') }, 'b')
    f.queue(); f.deliver('unrelated')
    f.tracker.onEvent({ type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } })
    expect(f.states()).toHaveLength(2)
    f.deliver('a'); f.deliver('b'); f.deliver('b')
    expect(f.states().slice(2)).toStrictEqual([['a', 'delivered'], ['b', 'delivered']])
  })

  it('cancels only returned Stop entries and preserves already delivered duplicates', async () => {
    const f = fixture()
    await f.tracker.enqueue(async () => { f.queue('same') }, 'delivered')
    await f.tracker.enqueue(async () => { f.queue('same', 'same') }, 'cancelled')
    f.queue('same'); f.deliver('same')
    const result = await f.tracker.stop(async () => { f.queue(); return { steering: ['same'], followUp: ['later'] } })
    f.deliver('same')
    expect(result).toStrictEqual({ steering: ['same'], followUp: ['later'] })
    expect(f.states().slice(2)).toStrictEqual([['delivered', 'delivered'], ['cancelled', 'cancelled']])
  })

  it('serializes Stop between pending enqueues', async () => {
    const f = fixture()
    let acknowledge!: () => void
    const first = f.tracker.enqueue(() => { f.queue('a'); return new Promise<void>(resolve => { acknowledge = resolve }) }, 'a')
    const clear = vi.fn(async () => { f.queue(); return { steering: ['a'] } })
    const stopped = f.tracker.stop(clear)
    const later = f.tracker.enqueue(async () => { f.queue('b') }, 'b')
    expect(clear).not.toHaveBeenCalled()
    acknowledge(); await Promise.all([first, stopped, later])
    expect(f.states()).toStrictEqual([['a', 'queued'], ['a', 'cancelled'], ['b', 'queued']])
  })

  it('reports rejection and allows the next submission', async () => {
    const f = fixture()
    await expect(f.tracker.enqueue(async () => { throw new Error('extension commands cannot steer') }, 'bad')).rejects.toThrow('cannot steer')
    await f.tracker.enqueue(async () => { f.queue('good') }, 'good')
    expect(f.states()).toStrictEqual([['bad', 'failed'], ['good', 'queued']])
  })

  it('does not overwrite delivery when a late acknowledgement fails', async () => {
    const f = fixture()
    await expect(f.tracker.enqueue(async () => {
      f.queue('a'); f.queue(); f.deliver('a'); throw new Error('connection lost')
    }, 'a')).rejects.toThrow('connection lost')
    expect(f.states()).toStrictEqual([['a', 'queued'], ['a', 'delivered']])
  })

  it('fails queued and waiting submissions on exit without sending waiting work', async () => {
    const f = fixture()
    let acknowledge!: () => void
    const first = f.tracker.enqueue(() => { f.queue('a'); return new Promise<void>(resolve => { acknowledge = resolve }) }, 'a')
    const nextSend = vi.fn(async () => {})
    const next = f.tracker.enqueue(nextSend, 'b')
    const rejected = expect(next).rejects.toThrow('session ended')
    f.tracker.fail(); f.tracker.fail()
    acknowledge(); await first; await rejected
    expect(nextSend).not.toHaveBeenCalled()
    expect(f.states()).toStrictEqual([['a', 'queued'], ['a', 'failed'], ['b', 'failed']])
  })

  it('normal settling is not delivery evidence', async () => {
    const f = fixture()
    await f.tracker.enqueue(async () => { f.queue('a') }, 'a')
    f.tracker.onEvent({ type: 'agent_settled' })
    expect(f.states()).toStrictEqual([['a', 'queued']])
  })

  it('handles a reentrant enqueue from the first send without corrupting attribution', async () => {
    const f = fixture()
    let nested!: Promise<void>
    await f.tracker.enqueue(async () => {
      nested = f.tracker.enqueue(async () => { f.queue('first', 'second') }, 'second')
      f.queue('first')
    }, 'first')
    await nested
    f.queue('second'); f.deliver('first')
    f.queue(); f.deliver('second')
    expect(f.states()).toStrictEqual([['first', 'queued'], ['second', 'queued'], ['first', 'delivered'], ['second', 'delivered']])
  })

  it('delivers image-only steering even when Pi leaves empty text in its display queue', async () => {
    const f = fixture()
    await f.tracker.enqueue(async () => { f.queue('') }, 'image1')
    await f.tracker.enqueue(async () => { f.queue('', '') }, 'image2')
    f.deliver(''); f.deliver('')
    await f.tracker.stop(async () => { f.queue(); return { steering: ['', ''] } })
    expect(f.states()).toStrictEqual([['image1', 'queued'], ['image2', 'queued'], ['image1', 'delivered'], ['image2', 'delivered']])
  })

})
