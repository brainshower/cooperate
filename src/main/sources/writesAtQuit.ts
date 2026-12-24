// Quitting while a connected source is being written (Matt: "wait, then quit"). Once the quit
// has passed its confirmations, no new write starts, and the quit waits for every write already
// under way to finish: its swaps, its landed check and its change's journal. A write stuck in the
// write worker ends on the worker's own timeout and is put back (writeWorker.ts). A crash or a
// force-quit still leaves its change pending, and the next launch puts it back (snapshots.ts).
import { AsyncLocalStorage } from 'node:async_hooks'
import { SourceError } from './fileSafety'

const inside = new AsyncLocalStorage<true>()
const underWay = new Set<Promise<unknown>>()
let quitting = false

/** Runs one write (an action, a batch or an undo). A write begun inside another, such as a
 *  batch's own steps, is part of it. Once the quit has begun, a new write is refused. */
export function sourceWrite<T>(work: () => Promise<T>): Promise<T> {
  if (inside.getStore()) return work()
  // Nothing is changed, and the words say why (Matt, 2026-11-27).
  if (quitting) return Promise.reject(new SourceError('quitting', { key: 'sources:safeWrite.quitting' }))
  const running = inside.run(true, work)
  underWay.add(running)
  const done = () => { underWay.delete(running) }
  running.then(done, done)
  return running
}

/** The quit has begun: no new write starts. Resolves once every write under way has finished,
 *  however it ended. */
export async function finishSourceWritesForQuit(): Promise<void> {
  quitting = true
  while (underWay.size) await Promise.allSettled([...underWay])
}

/** Whether a write is under way (tests, and the quit's log). */
export const sourceWritesUnderWay = () => underWay.size

/** Tests only: writes may start again. */
export function resetSourceWritesForTests() { quitting = false }
