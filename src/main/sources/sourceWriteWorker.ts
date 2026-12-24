// The write worker's entry (built to dist/main/sourceWriteWorker.js): it runs the safe-write
// steps of one write action at a time off the main thread (writeJobs.ts), which keeps the file
// holds and the change's journal (writeWorker.ts). Its asks to the main thread go out with the
// other messages; the main thread answers a blocking ask on `answers` and then wakes it on `flag`.
import { parentPort, receiveMessageOnPort, workerData, type MessagePort } from 'node:worker_threads'
import { SourceError } from './fileSafety'
import { fromPlainFailure, runWriteRequest, type PlainFailure, type WriteHost, type WriteRequest } from './writeJobs'

type Answer = { ask: number; ok: true } | { ask: number; ok: false; error: PlainFailure }
const port = parentPort
const { answers, flag } = (workerData ?? {}) as { answers?: MessagePort; flag?: Int32Array }
let nextAsk = 0
const asked = new Map<number, (answer: Answer) => void>()

function failure(answer: Answer & { ok: false }) {
  // Marked, so the main thread can hand its caller the very error its own check threw.
  return Object.assign(fromPlainFailure(answer.error), { asked: answer.ask })
}
const host: WriteHost = {
  ask(call, kind, args) {
    const ask = ++nextAsk
    return new Promise<void>((resolve, reject) => {
      asked.set(ask, answer => answer.ok ? resolve() : reject(failure(answer)))
      port!.postMessage({ ask, call, kind, args })
    })
  },
  askNow(call, kind, args) {
    const ask = ++nextAsk
    Atomics.store(flag!, 0, 0)
    port!.postMessage({ ask, call, kind, args, now: true })
    // The main thread answers between its other work; the wait only ever ends with its answer.
    while (Atomics.wait(flag!, 0, 0, 1000) === 'timed-out') { /* still answering */ }
    const answer = receiveMessageOnPort(answers!)?.message as Answer | undefined
    if (!answer || answer.ask !== ask) throw new SourceError('write-failed', { key: 'sources:writeWorker.noAnswer' })
    if (!answer.ok) throw failure(answer)
  },
}

// Outside a worker thread there is no one to answer, so it does nothing.
port?.on('message', async (message: WriteRequest | Answer) => {
  if ('ask' in message) { asked.get(message.ask)?.(message); asked.delete(message.ask); return }
  const reply = await runWriteRequest(message, host)
  // A reply that can't be sent goes as a failure, so the call never waits for nothing.
  try { port.postMessage(reply) } catch (error) {
    port.postMessage({ id: message.id, ok: false, error: { kind: 'other', message: String(error) } })
  }
})
