// Asking the parse worker (sourceParseWorker.ts, parseJobs.ts) to parse connected sources off the
// main thread: this thread keeps the result by the fingerprint of the bytes the worker parsed, so
// its own read of the same bytes needn't parse them. Anything that goes wrong in the worker is left
// to this thread's own read, which parses as before and reports the problem itself.
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import log from '../logger'
import { formulaKey } from './engines/spreadsheet/formulaResults'
import { target } from './fileSafety'
import { trustedFolderFingerprint } from './folderObservation'
import { openFileSource } from './formats'
import { forDisplay, isParsed, keepParsed, noteSeen, readNoted, settledSince, swapMark, trustedFingerprint } from './parsedSources'
import { parsesInWorker, withFormulas, type ParseJob, type ParseReply } from './parseJobs'

const IDLE_MS = 30_000
const JOB_MS = 120_000
let script: string | null | undefined
let worker: Worker | undefined
let idle: NodeJS.Timeout | undefined
let next = 0
const waiting = new Map<number, (reply: ParseReply) => void>()

/** The worker's script: dist/main/sourceParseWorker.js under the app root. Null parses on this thread. */
export function useParseWorker(path: string | null | undefined) { script = path; void worker?.terminate(); worker = undefined }
function scriptPath() {
  if (script === undefined) {
    // Only inside the app is there an app path (and an Electron to ask); elsewhere, no worker.
    const appPath = process.versions.electron ? (require('electron') as typeof import('electron')).app?.getAppPath?.() : undefined
    const built = appPath ? join(appPath, 'dist', 'main', 'sourceParseWorker.js') : undefined
    script = built && existsSync(built) ? built : null
  }
  return script
}

function stopAll(thread: Worker) {
  if (worker !== thread) return
  for (const done of waiting.values()) done({ ok: false })
  waiting.clear()
  worker = undefined
  void thread.terminate()
}
function started(path: string) {
  if (worker) return worker
  const thread = new Worker(path, { resourceLimits: { maxOldGenerationSizeMb: 4096 } })
  let answered = false
  thread.on('message', ({ id, reply }: { id: number; reply: ParseReply }) => { answered = true; waiting.get(id)?.(reply); waiting.delete(id) })
  // A reply that can't be read, a crash or an exit: every waiting read parses on its own thread.
  thread.on('messageerror', error => { log.warn('[sources] the parse worker sent a reply that could not be read', error); stopAll(thread) })
  thread.on('error', error => {
    log.warn('[sources] the parse worker stopped', error)
    // One that never answered didn't load: sources are parsed on the main thread from then on.
    if (!answered) script = null
    stopAll(thread)
  })
  thread.on('exit', () => stopAll(thread))
  // After the listeners, which would otherwise hold the process open: the worker never keeps
  // CoOperate from quitting.
  thread.unref()
  worker = thread
  return thread
}

function ask(job: ParseJob): Promise<ParseReply> {
  const path = scriptPath()
  if (!path) return Promise.resolve({ ok: false })
  if (idle) clearTimeout(idle)
  const thread = started(path)
  const id = ++next
  return new Promise<ParseReply>(resolve => {
    const timer = setTimeout(() => {
      log.warn(`[sources] the parse worker took longer than ${JOB_MS / 1000} s for ${job.path}`)
      waiting.delete(id)
      resolve({ ok: false })
    }, JOB_MS)
    waiting.set(id, reply => { clearTimeout(timer); resolve(reply) })
    thread.postMessage({ id, job })
  }).finally(() => {
    if (waiting.size) return
    idle = setTimeout(() => { if (!waiting.size) { void worker?.terminate(); worker = undefined } }, IDLE_MS)
    idle.unref()
  })
}

/** Whether this thread has the source parsed as it is now. A file is hashed here if its signature
 *  can't stand for it (cheap beside parsing); a folder of pages is left to the worker. */
function alreadyParsed(job: ParseJob) {
  try {
    const key = (openFileSource(job.path, job.source, job.contract) as unknown as { parsedKey?: () => string }).parsedKey?.()
    if (!key) return true
    const folder = statSync(job.path).isDirectory()
    const known = forDisplay(() => folder ? trustedFolderFingerprint(job.path) : trustedFingerprint(target(job.path)))
    const fp = known ?? (folder ? undefined : readNoted(job.path).fp)
    return !!fp && isParsed(key, fp) && (!withFormulas(job) || isParsed(formulaKey(job.path), fp))
  } catch { return true }
}

/** Parse these sources in the worker and keep what it found, so reads on this thread find them
 *  parsed. Never throws, and does nothing without the worker (tests run without it). */
export async function warmParsedSources(jobs: ParseJob[]): Promise<void> {
  if (!scriptPath()) return
  await Promise.all(jobs.filter(job => parsesInWorker(job.source)).map(async job => {
    if (alreadyParsed(job)) return
    // What the worker parsed while a write swapped this source may be neither before nor after it.
    const mark = swapMark(job.path)
    const reply = await ask(job)
    if (!reply.ok || !settledSince(job.path, mark)) return
    noteSeen(reply.seen)
    for (const { key, fp, value, weight } of reply.parsed) keepParsed(key, fp, value, weight)
  }))
}
