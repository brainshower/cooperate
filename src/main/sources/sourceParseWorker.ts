// The parse worker's entry (built to dist/main/sourceParseWorker.js): it parses a connected source
// off the main thread, so opening a large one never holds up the windows. It reads the file
// itself and sends back what it parsed with the fingerprint of the bytes it parsed; the main
// thread keeps it under that fingerprint only (parsedSources.ts), so a read there finds it only
// if the file still has exactly those bytes. It never writes.
import { parentPort } from 'node:worker_threads'
import { parseSourceJob, type ParseJob } from './parseJobs'

// Outside a worker thread there is no one to answer, so it does nothing.
const port = parentPort
port?.on('message', async ({ id, job }: { id: number; job: ParseJob }) => {
  const reply = await parseSourceJob(job)
  // Something that can't be sent back is left to the main thread's own read.
  try { port.postMessage({ id, reply }) } catch { port.postMessage({ id, reply: { ok: false } }) }
})
