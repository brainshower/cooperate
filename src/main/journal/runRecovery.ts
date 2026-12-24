import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DAY_PATTERN, listDirectory, missingFile, RUN_PATTERN } from './journalFiles'
import type { JournalEvent } from './envelope'

const LIVE_MS = 120_000

export function liveMarker(root: string, run: string): string {
  return path.join(root, 'index', 'live', run)
}

export async function runIsLive(root: string, run: string, now: number): Promise<boolean> {
  try {
    return now - (await stat(liveMarker(root, run))).mtimeMs < LIVE_MS
  } catch (err) {
    if (missingFile(err)) return false
    throw err
  }
}

export async function* journalRunFiles(root: string) {
  const runs = path.join(root, 'runs')
  const days = (await listDirectory(runs)).filter(entry => entry.isDirectory() && DAY_PATTERN.test(entry.name))
  for (const day of days.sort((a, b) => a.name.localeCompare(b.name))) {
    const folder = path.join(runs, day.name)
    const files = await listDirectory(folder)
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const run = file.name.slice(0, -6)
      if (file.isFile() && file.name.endsWith('.jsonl') && RUN_PATTERN.test(run)) {
        yield { run, day: day.name, file: path.join(folder, file.name) }
      }
    }
  }
}

export async function* journalRunLines(file: string): AsyncGenerator<JournalEvent | null> {
  const input = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let event: JournalEvent | null = null
      try {
        const candidate = JSON.parse(line)
        if (candidate && typeof candidate.kind === 'string' && typeof candidate.id === 'string' &&
            typeof candidate.ts === 'string' && Number.isSafeInteger(candidate.seq)) event = candidate
      } catch { /* A corrupt line is counted by the caller. */ }
      yield event
    }
  } catch (err) {
    if (!missingFile(err)) throw err
  } finally {
    lines.close()
    input.destroy()
  }
}

export interface CrashedRun { prevRun: string; lastSeq: number; lastTs: string; cutOff: boolean; lastEvents: string[] }

/**
 * Runs that ended without `run.end` (REQ-009). Every run file is read, live
 * ones included, so a crash another instance has already reported is not
 * reported again; only runs whose marker is stale or gone are returned. A run
 * file with no complete line (a crash before the first flush) is reported with
 * `lastSeq` 0 and the file's modification time. `ignore` names runs this
 * computer ended while the folder was unavailable: not crashes.
 */
export async function findCrashedRuns(root: string, now: number, ignore: ReadonlySet<string> = new Set()) {
  const crashes: CrashedRun[] = []
  const reported = new Set<string>()
  for await (const { run, file } of journalRunFiles(root)) {
    const live = await runIsLive(root, run, now)
    let last: JournalEvent | null = null
    let cutOff = false
    const lastEvents: string[] = []
    for await (const event of journalRunLines(file)) {
      cutOff = !event
      if (!event) continue
      last = event
      if (lastEvents.length === 20) lastEvents.shift()
      lastEvents.push(event.id)
      if (event.kind === 'run.crashed' && typeof event.data?.prevRun === 'string') reported.add(event.data.prevRun)
    }
    if (live || ignore.has(run) || last?.kind === 'run.end') continue
    if (last) {
      crashes.push({ prevRun: run, lastSeq: last.seq, lastTs: last.ts, cutOff, lastEvents })
    } else {
      const info = await stat(file).catch(() => undefined)
      if (info) crashes.push({ prevRun: run, lastSeq: 0, lastTs: new Date(info.mtimeMs).toISOString(), cutOff, lastEvents })
    }
  }
  return crashes.filter(run => !reported.has(run.prevRun))
}
