// Writing connected xlsx, CSV and Markdown-folder sources off the main thread (writeJobs.ts runs
// in the worker, sourceWriteWorker.ts is its entry). A write action takes a lease on one worker
// and opens a connector there for each source it writes; what it gets back looks like the engine
// itself (ActionSource), so the action runner around it is unchanged: the file holds, the
// change's journal, the check of what was planned and the landed check stay on this thread, and
// run in the same order. Each lease has a worker of its own, so writes to different files run
// side by side. A worker that stops, or takes too long, mid-write is stopped for good before
// anyone looks at the file: its copies are swept away and the runner puts back, from the
// journal, whatever it had swapped (runner.ts). Its holds are then released as usual.
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'
import log from '../logger'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { SourceError } from './fileSafety'
import { keepParsed, latestParsed, swapEnded, swapStarted } from './parsedSources'
import { removeLeftoverCopies, SourceWriteStopped, writingElsewhere } from './safeWrite'
import { fromPlainFailure, NOT_SENT, openedSource, plainFailure, type PlainFailure, type WriteReply, type WriteRequest, type WriteSource } from './writeJobs'

const IDLE_MS = 30_000
let callMs = 120_000
let script: string | null | undefined
let extra: Record<string, unknown> | undefined

/** The worker's script: dist/main/sourceWriteWorker.js under the app root. Null writes on this
 *  thread. `callMs` is how long one step may go without a word from the worker; `workerData` is
 *  handed to the worker as it starts (tests). */
export function useWriteWorker(path: string | null | undefined, options: { callMs?: number; workerData?: Record<string, unknown> } = {}) {
  script = path
  callMs = options.callMs ?? 120_000
  extra = options.workerData
  for (const thread of idle.splice(0)) void thread.stop()
}
function scriptPath() {
  if (script === undefined) {
    // Only inside the app is there an app path (and an Electron to ask); elsewhere, no worker.
    const appPath = process.versions.electron ? (require('electron') as typeof import('electron')).app?.getAppPath?.() : undefined
    const built = appPath ? join(appPath, 'dist', 'main', 'sourceWriteWorker.js') : undefined
    script = built && existsSync(built) ? built : null
  }
  return script
}

/** Whether a source of this kind, at this path, is written in the worker: the engines CoOperate
 *  ships for xlsx, CSV and Markdown folders. A custom connector runs in its own sandbox. */
export function writesInWorker(source: FileSourceDeclaration, path: string) {
  if (source.connector || !scriptPath()) return false
  if (source.kind === 'markdown-folder') return true
  return source.kind === 'spreadsheet' && /\.(xlsx|csv|tsv)$/i.test(path)
}

type Hook = (...args: never[]) => unknown
interface Call { resolve(value: unknown): void; reject(error: unknown): void; hooks: Record<string, Hook | undefined>; thrown: Map<number, unknown>; timer?: NodeJS.Timeout }
type Ask = { ask: number; call: number; kind: string; args: unknown[]; now?: boolean }

class WriteThread {
  readonly worker: Worker
  private readonly answers: MessagePort
  private readonly flag = new Int32Array(new SharedArrayBuffer(4))
  private readonly calls = new Map<number, Call>()
  private next = 0
  private stopping?: Promise<void>
  answered = false
  /** The sources its open sessions write, so the leftover sweep passes their copies by. */
  readonly sources: string[] = []
  idleTimer?: NodeJS.Timeout

  constructor(path: string) {
    const { port1, port2 } = new MessageChannel()
    this.answers = port1
    this.worker = new Worker(path, { workerData: { ...extra, answers: port2, flag: this.flag }, transferList: [port2], resourceLimits: { maxOldGenerationSizeMb: 4096 } })
    this.worker.on('message', (message: WriteReply | Ask) => {
      this.answered = true
      if ('ask' in message) void this.answer(message)
      else this.settle(message)
    })
    this.worker.on('messageerror', error => { log.warn('[sources] the write worker sent a message that could not be read', error); void this.stop() })
    this.worker.on('error', error => {
      log.warn('[sources] the write worker stopped', error)
      // One that never answered didn't load: sources are written on this thread from then on.
      if (!this.answered) script = null
      void this.stop()
    })
    this.worker.on('exit', () => void this.stop())
    // The thread alone never keeps the process alive: a quit waits for the write using it
    // (writesAtQuit.ts), and a call waiting on it keeps its own timer.
    this.worker.unref()
  }

  get stopped() { return !!this.stopping }

  /** One step in the worker. `hooks` answer the worker's asks for it, on this thread. */
  call(request: Omit<WriteRequest, 'id'>, hooks: Call['hooks'] = {}): Promise<unknown> {
    if (this.stopping) return Promise.reject(stoppedError())
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const call: Call = { resolve, reject, hooks, thrown: new Map() }
      this.calls.set(id, call)
      this.wait(call)
      this.worker.postMessage({ ...request, id })
    })
  }

  /** The step may go `callMs` without a word from the worker; then the worker is stopped. */
  private wait(call: Call) {
    clearTimeout(call.timer)
    call.timer = setTimeout(() => {
      log.warn(`[sources] the write worker gave no answer for ${callMs / 1000} s, so it was stopped`)
      void this.stop()
    }, callMs)
  }

  private settle(reply: WriteReply) {
    const call = this.calls.get(reply.id)
    if (!call) return
    this.calls.delete(reply.id)
    clearTimeout(call.timer)
    if (reply.ok) return call.resolve(reply.value)
    // A failure this thread's own check threw reaches the caller as that very error.
    const asked = reply.error.asked
    call.reject(asked !== undefined && call.thrown.has(asked) ? call.thrown.get(asked) : fromPlainFailure(reply.error))
  }

  private async answer({ ask, call: id, kind, args, now }: Ask) {
    const call = this.calls.get(id)
    let error: PlainFailure | undefined
    if (call) clearTimeout(call.timer)
    try {
      const hook = call?.hooks[kind]
      if (!hook) throw new SourceError('write-failed', { key: 'sources:writeWorker.nothingToAnswer' })
      const done = (hook as (...a: unknown[]) => unknown)(...args)
      // A blocking ask is answered at once: the worker waits for it, mid-commit.
      if (!now) await done
    } catch (thrown) {
      call?.thrown.set(ask, thrown)
      error = plainFailure(thrown)
    }
    if (call && this.calls.has(id)) this.wait(call)
    const answer = error ? { ask, ok: false, error } : { ask, ok: true }
    if (this.stopping) return
    if (!now) return this.worker.postMessage(answer)
    this.answers.postMessage(answer)
    Atomics.store(this.flag, 0, 1)
    Atomics.notify(this.flag, 0)
  }

  /** Stops the worker for good: once it has stopped, its copies are swept away and every step
   *  waiting on it fails, so the runner can look at the files and put back what was swapped. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      clearTimeout(this.idleTimer)
      const at = idle.indexOf(this)
      if (at !== -1) idle.splice(at, 1)
      await this.worker.terminate().catch(() => undefined)
      this.answers.close()
      for (const source of this.sources.splice(0)) {
        writingElsewhere(source, false)
        try { removeLeftoverCopies(source) } catch (error) { log.warn('[sources] could not clear the copies beside ' + source, error) }
      }
      for (const call of this.calls.values()) { clearTimeout(call.timer); call.reject(stoppedError()) }
      this.calls.clear()
    })()
    return this.stopping
  }
}

const stoppedError = () => new SourceWriteStopped('write-failed', { key: 'sources:safeWrite.writerStopped' })
const idle: WriteThread[] = []

/** One write action's worker. Release it when the action is over, however it ended. */
export interface WriteLease {
  /** The source's connector in the worker. Nothing reaches the worker until its first step, which
   *  the runner takes inside the source's hold, so writes take their turns in the order they were
   *  asked for. `rows`: verify is given the copy's rows (rule checks need them). */
  open(source: WriteSource, options: { rows: boolean }): Record<string, unknown>
  release(): void
}

export function writeLease(): WriteLease | undefined {
  const path = scriptPath()
  if (!path) return
  let thread: WriteThread | undefined
  const sessions: Array<{ session: number; source: string }> = []
  const lease = {
    thread() {
      thread ??= idle.pop() ?? new WriteThread(path)
      clearTimeout(thread.idleTimer)
      return thread
    },
    opened(session: number, source: string) {
      sessions.push({ session, source })
      thread!.sources.push(source)
      writingElsewhere(source, true)
    },
  }
  return {
    open: (source, { rows }) => connector(lease, source, rows),
    release() {
      const done = thread
      thread = undefined
      if (!done || done.stopped) return
      for (const { session, source } of sessions.splice(0)) {
        void done.call({ close: session }).catch(() => undefined)
        const at = done.sources.indexOf(source)
        if (at !== -1) { done.sources.splice(at, 1); writingElsewhere(source, false) }
      }
      idle.push(done)
      done.idleTimer = setTimeout(() => void done.stop(), IDLE_MS)
      done.idleTimer.unref()
    },
  }
}

type Opts = { plan?: unknown; today?: string; verify?: (after: unknown, ids: unknown, extra: unknown) => unknown }
type CommitReply = { changed: unknown[]; fitted?: unknown; restores: boolean; kept: Array<{ key: string; fp: string; value: unknown; weight: number }> }
type Lease = { thread(): WriteThread; opened(session: number, source: string): void }
type Engine = Record<string, unknown> & { spec(): { target: string } }

/** What the runner sees: the engine's own methods, each a step in the worker. The engine is also
 *  opened here, as it would be without the worker, for what it says about itself (its spec), and
 *  to carry on with should the worker never start. */
function connector(lease: Lease, writing: WriteSource, rows: boolean) {
  const here = openedSource(writing) as Engine
  const { target } = here.spec()
  let started: Promise<{ thread: WriteThread; session: number } | undefined> | undefined
  const start = () => started ??= (async () => {
    const thread = lease.thread()
    try {
      // What this thread already parsed of the source goes with it, so the worker needn't parse
      // the same bytes again: it is used only if the file still has exactly those bytes.
      const key = typeof here.parsedKey === 'function' ? (here.parsedKey as () => string)() : undefined
      const seed = key ? latestParsed(key) : undefined
      const { session } = await thread.call({ open: writing, ...(seed && { seed }) }) as { session: number }
      lease.opened(session, target)
      return { thread, session }
    } catch (error) {
      // A worker that never started leaves this write, and the next, to this thread.
      if (error instanceof SourceWriteStopped && !thread.answered) {
        log.warn(`[sources] the write worker did not start, so ${basename(target)} is written on the main thread`)
        return undefined
      }
      throw error
    }
  })()
  const source: Record<string, unknown> = { spec: () => here.spec() }
  if ('contract' in here) source.contract = here.contract
  for (const method of Object.keys(here).filter(name => typeof here[name] === 'function' && !NOT_SENT.has(name))) {
    source[method] = async (...args: unknown[]) => {
      const at = await start()
      return at ? at.thread.call({ session: at.session, method, args }) : (here[method] as (...a: unknown[]) => unknown)(...args)
    }
  }
  // A swap off this thread: nothing read here meanwhile is kept, and the watcher waits for it.
  const swapping = async <T>(work: () => Promise<T>) => {
    swapStarted(target)
    try { return await work() } finally { swapEnded(target) }
  }
  if (typeof here.prepare !== 'function') return source
  source.prepare = async (steps: unknown, opts: Opts = {}) => {
    const at = await start()
    if (!at) return (here.prepare as (s: unknown, o: Opts) => unknown)(steps, opts)
    const { thread, session } = at
    const verify = opts.verify
    const made = await thread.call({ session, method: 'prepare', args: [steps, { plan: opts.plan, today: opts.today, verify: !!verify }] },
      // Only rule checks read the copy's rows: without them, the rows aren't sent at all.
      { verify: verify && ((after: unknown, ids: unknown, extra: unknown) => verify(after, ids, rows ? extra : { rows: [] })) }) as { prepared: number; changed: unknown; fitted?: unknown }
    const step = (name: 'commit' | 'discard' | 'restore', hooks?: Call['hooks']) => thread.call({ session, prepared: made.prepared, step: name,
      ...(name === 'commit' && { hooks: { beforeSwap: !!hooks?.beforeSwap, beforeChild: !!hooks?.beforeChild } }) }, hooks)
    return {
      changed: made.changed, ...(made.fitted !== undefined && { fitted: made.fitted }),
      async commit(beforeSwap?: Hook, beforeChild?: Hook) {
        const done = await swapping(() => step('commit', { beforeSwap, beforeChild })) as CommitReply
        log.debug(`[sources] the write worker swapped in ${basename(target)}`)
        // Swapped in: the copy the worker parsed is what the file now holds.
        for (const { key, fp, value, weight } of done.kept) keepParsed(key, fp, value, weight)
        return { changed: done.changed, ...(done.fitted !== undefined && { fitted: done.fitted }),
          ...(done.restores && { restore: () => swapping(() => step('restore')) }) }
      },
      discard: () => step('discard'),
    }
  }
  source.write = async (steps: unknown, opts?: Opts) => {
    const prepared = await (source.prepare as (s: unknown, o?: Opts) => Promise<{ commit(): Promise<{ changed: unknown[] }> | { changed: unknown[] } }>)(steps, opts)
    return { changed: (await prepared.commit()).changed }
  }
  return source
}
