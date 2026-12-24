import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-002: start one deck worker per call, answer its
// readImage requests, and stop it on reply, crash or timeout.
import nodePath from 'node:path'
import { Worker } from 'node:worker_threads'
import { app } from 'electron'
import { PptxError } from './pptxErrors'
import type { MainToWorker, WorkerRequest, WorkerResultFor, WorkerToMain } from './workerProtocol'

export const SCRIPT_TIMEOUT_MS = 60_000
export const TIMEOUT_GRACE_MS = 5_000
export const WORKER_MEMORY_MB = 1024

/** The part of a worker the client uses, so tests can inject a fake. */
export interface DeckWorker {
  on(event: 'message', listener: (message: WorkerToMain) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  postMessage(message: MainToWorker): void
  terminate(): Promise<number> | void
}

export type WorkerFactory = (request: WorkerRequest) => DeckWorker

export interface WorkerClientDeps {
  createWorker?: WorkerFactory
  /** Read an image for a script; throw a PptxError to refuse. */
  readImage: (path: string) => Promise<Uint8Array>
  timeoutMs?: number
}

/**
 * dist/main/pptxWorker.js under the app root. Not beside this module: the
 * bundler may put this code in dist/main/chunks/.
 */
export function workerScriptPath(appPath: string | undefined = app?.getAppPath?.()): string {
  return appPath ? nodePath.join(appPath, 'dist', 'main', 'pptxWorker.js') : nodePath.join(__dirname, 'pptxWorker.js')
}

export const defaultWorkerFactory: WorkerFactory = request => new Worker(workerScriptPath(), {
  workerData: request,
  env: {},
  resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
}) as unknown as DeckWorker

export function runInWorker<R extends WorkerRequest>(request: R, deps: WorkerClientDeps): Promise<WorkerResultFor<R>> {
  const createWorker = deps.createWorker ?? defaultWorkerFactory
  const limit = (deps.timeoutMs ?? SCRIPT_TIMEOUT_MS) + TIMEOUT_GRACE_MS
  return new Promise((resolve, reject) => {
    let settled = false
    let worker: DeckWorker
    const finish = (outcome: { result: unknown } | { error: PptxError }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { void worker?.terminate() } catch { /* already gone */ }
      if ('error' in outcome) reject(outcome.error)
      else resolve(outcome.result as WorkerResultFor<R>)
    }
    const timer = setTimeout(() => finish({ error: new PptxError('pptx/timeout', englishT('officeFiles:deckWorkerClient.timedOut', { seconds: String(Math.round((deps.timeoutMs ?? SCRIPT_TIMEOUT_MS) / 1000)) })) }), limit)
    try {
      worker = createWorker(request.op === 'run' ? { ...request, timeoutMs: deps.timeoutMs ?? SCRIPT_TIMEOUT_MS } : request)
    } catch (error) {
      finish({ error: new PptxError('pptx/worker-failed', englishT('officeFiles:deckWorkerClient.startFailed', { detail: String(error instanceof Error ? error.message : String(error)) })) })
      return
    }
    worker.on('message', (message: WorkerToMain) => {
      if (message.type === 'readImage') {
        deps.readImage(message.path).then(
          bytes => { if (!settled) worker.postMessage({ type: 'image', id: message.id, bytes }) },
          (error: unknown) => {
            if (settled) return
            const code = error instanceof PptxError ? error.code : 'pptx/not-found'
            worker.postMessage({ type: 'image', id: message.id, error: error instanceof Error ? error.message : String(error), code })
          })
        return
      }
      const reply = message.reply
      if (reply.ok) finish({ result: reply.result })
      else finish({ error: new PptxError(reply.code, reply.message) })
    })
    worker.on('error', (error: Error) => finish({ error: new PptxError('pptx/worker-failed', englishT('officeFiles:deckWorkerClient.workerFailed', { detail: String(error.message) })) }))
    worker.on('exit', (code: number) => finish({ error: new PptxError('pptx/worker-failed', englishT('officeFiles:deckWorkerClient.exitedBeforeAnswer', { exitCode: String(code) })) }))
  })
}
