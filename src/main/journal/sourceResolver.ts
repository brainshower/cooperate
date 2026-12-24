// Resolving bundle positions through the build's source maps (REQ-072 AC5). Only a bundle loaded
// from a file (the packaged windows' `dist/renderer/assets/*.js`) has a map beside it; the dev
// build serves its sources as they are, and the main process's bundle ships no map, so those keep
// their position and the run's commit. The map (about 20 MB for a window's bundle) is read here
// without blocking and parsed in a worker thread that exits when it's done, so neither its parse
// nor its memory lands on the main process. One job at a time, and only for triggered events.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { OriginalPosition } from './profileSummary'
import type { ResolveJob, ResolvedPosition } from './sourceMapJob'

export { runResolveJob, type ResolveJob, type ResolvedPosition } from './sourceMapJob'

const JOB_MS = 30_000
const MOST_WAITING = 8

/** Runs a job in the built worker (dist/main/journalSourceMapWorker.js); undefined when there is none. */
function workerRun(job: ResolveJob): Promise<ResolvedPosition[] | undefined> {
  let script: string | undefined
  try {
    const appPath = process.versions.electron ? (require('electron') as typeof import('electron')).app?.getAppPath?.() : undefined
    script = appPath ? join(appPath, 'dist', 'main', 'journalSourceMapWorker.js') : undefined
  } catch { script = undefined }
  if (!script) return Promise.resolve(undefined)
  return new Promise(resolve => {
    let thread: Worker
    try { thread = new Worker(script!, { resourceLimits: { maxOldGenerationSizeMb: 1024 } }) } catch { resolve(undefined); return }
    const done = (result: ResolvedPosition[] | undefined) => { clearTimeout(timer); resolve(result); void thread.terminate() }
    const timer = setTimeout(() => done(undefined), JOB_MS)
    timer.unref?.()
    thread.on('message', (result: ResolvedPosition[]) => done(Array.isArray(result) ? result : undefined))
    thread.on('error', () => done(undefined))
    thread.on('exit', () => done(undefined))
    thread.unref()
    thread.postMessage(job)
  })
}

export interface SourceResolverOptions {
  /** Reads a file as text; undefined when there is none. */
  read: (path: string) => Promise<string | undefined>
  run?: (job: ResolveJob) => Promise<ResolvedPosition[] | undefined>
}

export function createSourceResolver(options: SourceResolverOptions) {
  const run = options.run ?? workerRun
  let queue: Promise<unknown> = Promise.resolve()
  let waiting = 0

  /** The bundle's path for a script loaded from a file; anything else has no map here. */
  const bundlePath = (url: string) => {
    if (!url.startsWith('file:')) return undefined
    try { const path = fileURLToPath(url); return /\.m?js$/.test(path) ? path : undefined } catch { return undefined }
  }

  async function job(url: string, make: (map: string, path: string) => Promise<ResolveJob | undefined>): Promise<ResolvedPosition[] | undefined> {
    const path = bundlePath(url)
    if (!path || waiting >= MOST_WAITING) return undefined
    waiting++
    const result = queue.then(async () => {
      const map = await options.read(path + '.map').catch(() => undefined)
      if (!map) return undefined
      const work = await make(map, path)
      return work ? await run(work) : undefined
    }).catch(() => undefined).finally(() => { waiting-- })
    queue = result
    return result
  }

  return {
    /** Original positions for 1-based bundle positions (a profile's lines). */
    async positions(url: string, positions: Array<{ line: number; col: number }>): Promise<Array<OriginalPosition | undefined> | undefined> {
      const resolved = await job(url, async map => ({ map, positions }))
      return resolved?.map(entry => entry.original)
    },
    /** Bundle lines and original positions for character positions (a long frame's scripts). */
    async chars(url: string, chars: number[]): Promise<ResolvedPosition[] | undefined> {
      return job(url, async (map, path) => {
        const text = await options.read(path).catch(() => undefined)
        return text === undefined ? undefined : { map, text, chars }
      })
    },
  }
}
export type SourceResolver = ReturnType<typeof createSourceResolver>
