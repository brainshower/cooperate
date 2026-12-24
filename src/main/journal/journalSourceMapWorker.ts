// The source-map worker's entry (built to dist/main/journalSourceMapWorker.js): it parses a
// bundle's source map and resolves positions in it off the main thread (sourceResolver.ts), then
// the main thread ends it, so a window bundle's large map never stays in memory.
import { parentPort } from 'node:worker_threads'
import { runResolveJob, type ResolveJob } from './sourceMapJob'

const port = parentPort
port?.on('message', (job: ResolveJob) => {
  try { port.postMessage(runResolveJob(job)) } catch { port.postMessage([]) }
})
