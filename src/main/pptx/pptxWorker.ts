import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-002: the deck worker's entry (built to dist/main/pptxWorker.js).
// One request per worker. It touches no files and no network: bytes come in
// and go out as messages, and readImage asks main.
import nodePath from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { toPptxFailure } from './pptxErrors'
import { htmlOp, outlineOp, runOp } from './worker/deckOps'
import { lockDownThisThread } from './worker/lockdown'
import type { WorkerReply, WorkerRequest, WorkerToMain, MainToWorker } from './workerProtocol'

if (!parentPort) throw new Error(englishT('officeFiles:deckWorker.wrongThread'))
const port = parentPort

// No file or network access for scripts or the library they drive (INV-03, INV-06).
// Imports above have all loaded by now.
// The built code lives in dist/ (this file is dist/main/pptxWorker.js); reads there stay open for module loading.
lockDownThisThread(nodePath.resolve(__dirname, '..'))

// One request per worker, so any unhandled rejection belongs to the script.
let floating: unknown
process.on('unhandledRejection', reason => { if (floating === undefined) floating = reason ?? new Error(englishT('officeFiles:deckWorker.promiseRejected')) })

let nextImageId = 1
const pendingImages = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }>()

port.on('message', (message: MainToWorker) => {
  if (message.type !== 'image') return
  const pending = pendingImages.get(message.id)
  if (!pending) return
  pendingImages.delete(message.id)
  if (message.bytes) pending.resolve(message.bytes)
  else pending.reject(Object.assign(new Error(message.error ?? englishT('officeFiles:deckWorker.imageUnreadable')), { code: message.code ?? 'pptx/not-found' }))
})

function readImage(path: string): Promise<Uint8Array> {
  if (typeof path !== 'string' || !path) return Promise.reject(Object.assign(new Error(englishT('officeFiles:deckWorker.imagePathRequired')), { code: 'pptx/bad-arguments' }))
  const id = nextImageId++
  return new Promise((resolve, reject) => {
    pendingImages.set(id, { resolve, reject })
    port.postMessage({ type: 'readImage', id, path } satisfies WorkerToMain)
  })
}

async function handle(request: WorkerRequest): Promise<WorkerReply> {
  try {
    switch (request.op) {
      case 'outline':
        return { ok: true, result: await outlineOp(request.deckBytes, request.deckPath, request.cursor) }
      case 'run':
        return { ok: true, result: await runOp({ ...request, readImage, floatingRejection: () => floating }) }
      case 'html':
        return { ok: true, result: await htmlOp(request.deckBytes) }
    }
  } catch (error) {
    return { ok: false, ...toPptxFailure(error, 'pptx/worker-failed') }
  }
}

void handle(workerData as WorkerRequest).then(reply => port.postMessage({ type: 'reply', reply } satisfies WorkerToMain))
