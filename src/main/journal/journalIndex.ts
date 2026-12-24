import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { JournalEvent } from './envelope'
import { KINDS, SCHEMA_VERSION } from './kinds'
import { missingFile, writeAtomically } from './journalFiles'
import { journalRunFiles, journalRunLines, runIsLive } from './runRecovery'
import { journalDayBytes } from './retention'

export function emptyLevelCounts() {
  return { debug: 0, info: 0, warn: 0, error: 0 }
}

function emptyRunIndex(id: string, day: string, bytes: number) {
  return {
    id, day, bytes,
    start: null as string | null,
    end: null as string | null,
    build: null as string | null,
    version: null as string | null,
    commit: null as string | null,
    pi: null as string | null,
    computer: null as string | null,
    electron: null as string | null,
    node: null as string | null,
    os: null as string | null,
    events: 0, byLevel: emptyLevelCounts(),
    skipped: 0, unknownKinds: 0,
    toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0,
    crashesWithPanel: 0, crashesWithoutPanel: 0, runCrashed: 0, flags: 0,
    lastFlagTs: null as string | null
  }
}

function string(value: unknown) {
  return typeof value === 'string' ? value : null
}

export type JournalRunIndex = ReturnType<typeof emptyRunIndex>

type SessionEvent = Pick<JournalEvent, 'kind' | 'ts' | 'ws' | 'actor' | 'ref' | 'data'>

interface FingerprintCount {
  fp: string; kind: string; count: number; occurrences: number; first: string; last: string;
  versions: Set<string>; pi: Set<string>; examples: string[]
}

interface RunFileSummary {
  size: number
  mtimeMs: number
  row: JournalRunIndex
  sessions: SessionEvent[]
  fingerprints: Map<string, FingerprintCount>
}

const SESSION_KINDS = new Set(['agent.session.start', 'agent.session.rename', 'agent.session.end', 'agent.process.exit', 'agent.outcome', 'agent.transcript.archived'])

/**
 * Per-file summaries kept between index updates (REQ-010 AC5). A run file
 * whose size and modification time are unchanged is not read again, so the
 * periodic update reads only the files written since the last one, while the
 * index files are still regenerated whole from the summaries.
 */
export class JournalIndexCache {
  readonly files = new Map<string, RunFileSummary>()
  reads = 0
  clear() { this.files.clear() }
}

async function summariseRunFile(run: string, day: string, file: string): Promise<RunFileSummary> {
  const info = await stat(file).catch(error => { if (missingFile(error)) return undefined; throw error })
  const row = emptyRunIndex(run, day, info?.size ?? 0)
  const sessions: SessionEvent[] = []
  const fingerprints = new Map<string, FingerprintCount>()
  for await (const event of journalRunLines(file)) {
    if (!event) { row.skipped++; continue }
    row.events++
    if (Object.hasOwn(row.byLevel, event.level)) row.byLevel[event.level]++
    if (!Object.hasOwn(KINDS, event.kind) || event.v !== SCHEMA_VERSION) { row.unknownKinds++; continue }

    const data = event.data ?? {}
    if (SESSION_KINDS.has(event.kind)) sessions.push({ kind: event.kind, ts: event.ts, ws: event.ws, actor: event.actor, ref: event.ref, data })
    switch (event.kind) {
      case 'run.start':
        row.start = event.ts
        for (const field of ['build', 'version', 'commit', 'pi', 'computer', 'electron', 'node', 'os'] as const) row[field] = string(data[field])
        break
      case 'run.end': row.end = event.ts; break
      case 'agent.tool.call': {
        row.toolCalls++
        const shell = data.shell as { outcome?: unknown } | undefined
        if (data.tool === 'bash' && shell) {
          row.bashCalls++
          if (shell.outcome === 'failure' || shell.outcome === 'timeout' || shell.outcome === 'execution-error') row.bashFailed++
        }
        break
      }
      case 'agent.tool.error': row.toolErrors++; break
      case 'app.crash':
        if (event.panel) row.crashesWithPanel++
        else row.crashesWithoutPanel++
        break
      case 'run.crashed': row.runCrashed++; break
      case 'user.flag':
        row.flags++
        if (!row.lastFlagTs || event.ts > row.lastFlagTs) row.lastFlagTs = event.ts
        break
    }

    if (typeof event.fp === 'string') {
      const fp = fingerprints.get(event.fp) ?? {
        fp: event.fp, kind: event.kind, count: 0, occurrences: 0, first: event.ts, last: event.ts,
        versions: new Set<string>(), pi: new Set<string>(), examples: []
      }
      fp.count++
      fp.occurrences += typeof data.repeats === 'number' && data.repeats > 0 ? data.repeats : 1
      if (event.ts < fp.first) fp.first = event.ts
      if (event.ts > fp.last) fp.last = event.ts
      if (row.version) fp.versions.add(row.version)
      if (row.pi) fp.pi.add(row.pi)
      if (fp.examples.length < 5) fp.examples.push(event.id)
      fingerprints.set(event.fp, fp)
    }
  }
  return { size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0, row, sessions, fingerprints }
}

function replaySession(sessions: Map<string, Record<string, unknown>>, run: string, event: SessionEvent) {
  const data = event.data ?? {}
  const ref = event.ref?.session
  const session = ref ? sessions.get(ref) : undefined
  switch (event.kind) {
    case 'agent.session.start': {
      const key = ref ?? string(data.session)
      if (key) sessions.set(key, {
        session: key, run, start: event.ts, end: null, ws: event.ws, actor: event.actor,
        transcript: data.transcript, remote: data.remote === true, archive: null, role: data.role,
        name: data.name ?? null, title: data.title, goal: data.goal, outcome: null
      })
      break
    }
    case 'agent.session.rename':
      if (session) {
        session.title = data.title
        if (data.goal !== undefined) session.goal = data.goal
      }
      break
    case 'agent.session.end': if (session) session.end = event.ts; break
    case 'agent.process.exit': if (session) session.outcome ??= 'process-exit'; break
    case 'agent.outcome': if (session) session.outcome = data.outcome; break
    case 'agent.transcript.archived': if (session && data.copied) session.archive = data.archive; break
  }
}

/**
 * Regenerates the index files from the run files (REQ-010). Without a cache,
 * or with an empty one, every run file is read (the full rebuild at start,
 * after pruning and after Clear); with a cache, only changed files are read.
 */
export async function rebuildJournalIndex(root: string, now: number, cache = new JournalIndexCache()) {
  const runs: JournalRunIndex[] = []
  const sessions = new Map<string, Record<string, unknown>>()
  const fingerprints = new Map<string, FingerprintCount>()
  const present = new Set<string>()

  for await (const { run, day, file } of journalRunFiles(root)) {
    present.add(file)
    let summary = cache.files.get(file)
    const info = summary && await stat(file).catch(() => undefined)
    if (!summary || !info || info.size !== summary.size || info.mtimeMs !== summary.mtimeMs) {
      summary = await summariseRunFile(run, day, file)
      cache.reads++
      cache.files.set(file, summary)
    }
    const row = { ...summary.row, byLevel: { ...summary.row.byLevel } }
    for (const event of summary.sessions) replaySession(sessions, run, event)
    for (const [key, part] of summary.fingerprints) {
      const fp = fingerprints.get(key)
      if (!fp) {
        fingerprints.set(key, { ...part, versions: new Set(part.versions), pi: new Set(part.pi), examples: [...part.examples] })
        continue
      }
      fp.count += part.count
      fp.occurrences += part.occurrences
      if (part.first < fp.first) fp.first = part.first
      if (part.last > fp.last) fp.last = part.last
      for (const version of part.versions) fp.versions.add(version)
      for (const pi of part.pi) fp.pi.add(pi)
      fp.examples.push(...part.examples.slice(0, 5 - fp.examples.length))
    }
    if (!row.end && !await runIsLive(root, run, now)) row.end = 'crashed'
    runs.push(row)
  }
  for (const file of cache.files.keys()) if (!present.has(file)) cache.files.delete(file)

  const rows = {
    'runs.jsonl': runs,
    'sessions.jsonl': sessions.values(),
    'fingerprints.jsonl': [...fingerprints.values()]
      .sort((a, b) => b.count - a.count || a.fp.localeCompare(b.fp))
      .map(fp => ({ ...fp, versions: [...fp.versions].sort(), pi: [...fp.pi].sort() })),
    'days.jsonl': [...await journalDayBytes(root)].map(([day, bytes]) => ({ day, bytes }))
  }
  await Promise.all(Object.entries(rows).map(([name, entries]) =>
    writeAtomically(path.join(root, 'index', name), [...entries].map(row => JSON.stringify(row) + '\n').join(''))))
}
