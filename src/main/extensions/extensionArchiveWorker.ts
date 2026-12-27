import { parentPort, workerData } from 'node:worker_threads'
import { ArchiveFailure, decode, pack, type ArchiveJob } from './extensionArchive'

// JSON, base64 and compression can be large. Keep them off Electron's main thread.
const job: ArchiveJob = workerData
try {
  parentPort!.postMessage(job.action === 'pack' ? pack(job.files) : decode(job.bytes))
} catch (error) {
  parentPort!.postMessage({ error: (error as Error).message, file: error instanceof ArchiveFailure ? error.file : '' })
}
