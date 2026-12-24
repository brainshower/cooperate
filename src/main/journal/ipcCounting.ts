// IPC calls counted per channel, both ways (REQ-073 AC1): a window's invoke and send, and main's
// sends to its windows. Each call's bytes are estimated by a bounded walk of its arguments, never by
// serializing them a second time, and its time is what the handler (or the send) took. Counting is
// one boolean while capture is off.
import type { WorkCounters } from './workCounters'

/** The most values the byte estimate looks at in one call; past it the estimate is a lower bound. */
export const BYTES_WALK_NODES = 256

type Counting = Pick<WorkCounters, 'on' | 'ipc'>

/** About how many bytes the arguments from `from` on take: a string by its length, binary data by
 *  its size, a number 8, a boolean 4, and an object or array by its keys and values. */
export function estimateBytes(args: readonly unknown[], from = 0): number {
  let budget = BYTES_WALK_NODES
  let total = 0
  const walk = (value: unknown, depth: number): void => {
    if (budget-- <= 0) return
    switch (typeof value) {
      case 'string': total += value.length; return
      case 'number': case 'bigint': total += 8; return
      case 'boolean': total += 4; return
      case 'object': {
        if (value === null) return
        if (ArrayBuffer.isView(value)) { total += value.byteLength; return }
        if (value instanceof ArrayBuffer) { total += value.byteLength; return }
        if (depth > 8) return
        if (Array.isArray(value)) { for (let i = 0; i < value.length && budget > 0; i++) walk(value[i], depth + 1); return }
        for (const key in value) {
          if (budget <= 0) return
          total += key.length
          walk((value as Record<string, unknown>)[key], depth + 1)
        }
        return
      }
      default: return
    }
  }
  for (let i = from; i < args.length && budget > 0; i++) walk(args[i], 0)
  return total
}

/** An invoke handler, counted with its arguments (after the event) and the time it took. */
export function countedHandler<A extends unknown[], R>(counters: Counting, channel: string, listener: (...args: A) => R): (...args: A) => R {
  return (...args: A): R => {
    if (!counters.on) return listener(...args)
    const started = performance.now()
    const bytes = estimateBytes(args, 1)
    let result: R
    try { result = listener(...args) } catch (failure) { counters.ipc(channel, bytes, performance.now() - started); throw failure }
    if (result instanceof Promise) {
      const done = () => { counters.ipc(channel, bytes, performance.now() - started) }
      result.then(done, done)
    } else counters.ipc(channel, bytes, performance.now() - started)
    return result
  }
}

type Listener = (...args: any[]) => void
export interface ListenerHost {
  on(channel: string, listener: Listener): unknown
  addListener(channel: string, listener: Listener): unknown
  removeListener(channel: string, listener: Listener): unknown
  off(channel: string, listener: Listener): unknown
}

/** Counts every send from a window to main's listeners (ipcMain.on, and `once`, which registers
 *  through `on`): each listener registered from now on is wrapped, and removing the original
 *  removes its wrapper. */
export function countListeners(host: ListenerHost, counters: Counting): void {
  const wrapped = new WeakMap<Listener, Map<string, Listener[]>>()
  const wrap = (channel: string, listener: Listener): Listener => {
    const counted: Listener = (...args) => {
      if (!counters.on) return listener(...args)
      const started = performance.now()
      try { return listener(...args) } finally { counters.ipc(channel, estimateBytes(args, 1), performance.now() - started) }
    }
    // `once` registers its own wrapper through `on`; removing the original still finds it by `.listener`.
    const inner = (listener as { listener?: Listener }).listener
    if (inner) (counted as { listener?: Listener }).listener = inner
    let byChannel = wrapped.get(listener)
    if (!byChannel) wrapped.set(listener, (byChannel = new Map()))
    byChannel.set(channel, [...(byChannel.get(channel) ?? []), counted])
    return counted
  }
  /** The wrapper of `listener` on `channel` (the first, or the given one), no longer listed. */
  const unwrap = (channel: string, listener: Listener, which?: Listener): Listener => {
    const byChannel = wrapped.get(listener)
    const list = byChannel?.get(channel)
    if (!list) return listener
    const index = which ? list.indexOf(which) : 0
    const [found] = index >= 0 ? list.splice(index, 1) : []
    if (!list.length) byChannel!.delete(channel)
    return found ?? listener
  }
  const on = host.on.bind(host), addListener = host.addListener.bind(host)
  const removeListener = host.removeListener.bind(host), off = host.off.bind(host)
  host.on = (channel, listener) => on(channel, wrap(channel, listener))
  host.addListener = (channel, listener) => addListener(channel, wrap(channel, listener))
  host.removeListener = (channel, listener) => removeListener(channel, unwrap(channel, listener))
  host.off = (channel, listener) => off(channel, unwrap(channel, listener))
}

const counted = new WeakSet<object>()

/** Counts every send from main to a window or page (`webContents.send`), once per prototype. */
export function countSends(proto: { send(channel: string, ...args: unknown[]): unknown }, counters: Counting): void {
  if (counted.has(proto)) return
  counted.add(proto)
  const send = proto.send
  proto.send = function (this: unknown, channel: string, ...args: unknown[]) {
    if (!counters.on) return send.call(this, channel, ...args)
    const started = performance.now()
    try { return send.call(this, channel, ...args) } finally { counters.ipc(channel, estimateBytes(args), performance.now() - started) }
  }
}
