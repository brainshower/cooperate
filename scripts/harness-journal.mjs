#!/usr/bin/env node
// journal.mjs: the Harness Journal tool (POC-4 prototype of scripts/harness-journal.mjs,
// run as tools/journal, or `cooperate dev journal` in a CoOperate terminal; Research §6.8,
// Requirements REQ-048 to REQ-050).
//
// One file, Node built-ins only. Reads one or more journal folders in place, never writes
// into them, and writes one ordered stream: Markdown (default), JSONL or HTML, or a summary.
// Run `node journal.mjs help`.

import nodeFs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { SourceMap } from 'node:module'

export const SCHEMA_VERSION = 1

// --- kept source maps (24c REQ-072 AC5a) ---------------------------------------------------------
// Every packaged build keeps its maps outside the app in a set named
// <version>-<commit>-<platform>-<arch>/ (scripts/sourceMapArchive.mjs writes them).
const SET_NAME_UNSAFE = /[^A-Za-z0-9._-]/g

/** A kept set's folder name for a build. */
export function sourceMapSetName(build) {
  return [build.version, build.commit, build.platform, build.arch].map(part => String(part ?? 'unknown').replace(SET_NAME_UNSAFE, '_')).join('-')
}

function sourceMapSetTime(fsx, dir) {
  try { return Date.parse(JSON.parse(fsx.readFileSync(path.join(dir, 'build.json'), 'utf8')).timestamp) || fsx.statSync(dir).mtimeMs }
  catch { return 0 }
}

/** The kept set for a run, from its run.start (version, commit, and os such as "darwin 15.3"), any
 *  CPU, since the bundles are the same JavaScript; the newest when several match. */
export function findSourceMapSet(outRoot, run, fsx = nodeFs) {
  if (!outRoot || !run || !fsx.existsSync(outRoot)) return undefined
  const platform = String(run.os ?? '').split(' ')[0]
  const prefix = sourceMapSetName({ version: run.version, commit: run.commit, platform, arch: '' })
  return fsx.readdirSync(outRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
    .map(entry => path.join(outRoot, entry.name))
    .sort((a, b) => sourceMapSetTime(fsx, b) - sourceMapSetTime(fsx, a))[0]
}

/** Resolves a bundle position (`dist/…`, 1-based line and column) of a run to its source file and
 *  line through the run's kept set; `onMissing` hears once per build that has none. */
function sourceMapResolver(root, fsx, onMissing) {
  const sets = new Map(), maps = new Map(), missing = new Set()
  return (start, file, line, col) => {
    if (!root || !start || typeof file !== 'string' || !file.startsWith('dist/') || !(line > 0)) return undefined
    const platform = String(start.os ?? '').split(' ')[0]
    const key = `${start.version}|${start.commit}|${platform}`
    if (!sets.has(key)) sets.set(key, findSourceMapSet(root, start, fsx))
    const set = sets.get(key)
    if (!set) {
      if (!missing.has(key)) { missing.add(key); onMissing(`no kept source maps for ${start.version} (${start.commit}, ${platform}) in ${root}`) }
      return undefined
    }
    const mapFile = path.join(set, `${file.slice('dist/'.length)}.map`)
    if (!maps.has(mapFile)) {
      let map = null
      try { map = new SourceMap(JSON.parse(fsx.readFileSync(mapFile, 'utf8'))) } catch { map = null }
      maps.set(mapFile, map)
    }
    const map = maps.get(mapFile)
    if (!map) return undefined
    const entry = map.findEntry(line - 1, Math.max(0, (col ?? 1) - 1))
    if (entry?.generatedLine !== line - 1 || typeof entry.originalSource !== 'string' || typeof entry.originalLine !== 'number') return undefined
    let source = entry.originalSource.replace(/^[a-z-]+:\/\/\/?/i, '').replace(/^(\.\.?\/)+/, '')
    const inSrc = source.lastIndexOf('src/')
    if (inSrc > 0) source = source.slice(inSrc)
    return { file: source, line: entry.originalLine + 1 }
  }
}

// The kinds of schema version 1 (the tool knows what it reads; REQ-048 AC7).
export const KNOWN_KINDS = new Set([
  'run.start', 'run.end', 'run.crashed', 'journal.gap', 'journal.pruned',
  'ws.open', 'ws.close', 'ws.runtime.connect', 'ws.runtime.fail', 'ws.watch.fail',
  'panel.open', 'panel.close', 'panel.rename', 'panel.focus', 'panel.move', 'panel.takeover', 'panel.release', 'panel.load.ok', 'panel.load.fail', 'panel.load.slow', 'panel.render.error', 'panel.console.error',
  'browser.navigate', 'browser.load.fail', 'browser.bot_check', 'browser.restore', 'browser.timeout', 'browser.unresponsive', 'browser.evidence',
  'term.start', 'term.exit', 'term.agent.detected',
  'ext.install', 'ext.server.exit', 'ext.error',
  'provenance.record', 'provenance.record.fail', 'provenance.read.unnamed', 'chat.archive', 'chat.restore', 'chat.delete', 'chat.link.missing',
  'agent.session.start', 'agent.session.rename', 'agent.session.end', 'agent.process.exit', 'agent.turn', 'agent.tool.call', 'agent.tool.error', 'agent.skill.load', 'agent.compaction', 'agent.model.error', 'agent.model.change', 'agent.spawn', 'agent.return', 'agent.outcome', 'agent.transcript.archived',
  'cli.call', 'cli.error',
  'user.prompt', 'user.steer', 'user.follow_up', 'user.abort', 'user.ask.answer', 'user.ask.decline', 'user.ask.dismiss', 'user.approval', 'user.edit', 'user.flag',
  'log.warn', 'log.error',
  'app.crash', 'app.hang', 'app.stall', 'app.slowframe', 'app.profile', 'perf.evidence', 'app.storm', 'app.perf', 'app.memory.growth', 'app.cpu.busy', 'app.unhandled', 'app.ipc.fail', 'app.update.error', 'app.internal', 'mcp.server.exit', 'mcp.fail',
])

const LEVELS = ['debug', 'info', 'warn', 'error']
const LANES = ['conduit', 'process', 'action', 'guardianship', 'verification', 'transparency', 'none']
// The error record's layers (§5.17; kinds.mjs ERROR_LAYERS).
const ERROR_LAYERS = ['model-args', 'policy', 'ipc', 'host', 'connection', 'auth', 'transport', 'protocol', 'server', 'interpretation', 'runtime-rpc', 'provider', 'tool-answer']
// Shell calls counted as failed, as the writer's index counts them (REQ-034 AC2): not aborted.
const FAILED_SHELL = new Set(['failure', 'timeout', 'execution-error'])
const PANEL_LABELS = { terminal: 'Terminal', browser: 'Browser', editor: 'Editor', outline: 'Outline', canvas: 'Canvas', cateAgent: 'Agent chat', document: 'Document', extension: 'Extension', kanban: 'Board', map: 'Map', search: 'Search', contextReadout: 'Context readout', artifact: 'Artifact' }

export class UsageError extends Error {}

// --- reading -------------------------------------------------------------------------

// Lines of a file, read in chunks so a run file is never loaded whole (REQ-048 AC13).
function* readLines(fsx, file) {
  const fd = fsx.openSync(file, 'r')
  const buf = Buffer.alloc(1 << 16)
  let rest = Buffer.alloc(0)
  let lineNo = 0
  try {
    for (;;) {
      const n = fsx.readSync(fd, buf, 0, buf.length, null)
      if (n === 0) break
      let chunk = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n))
      let start = 0
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 10) {
          yield { text: chunk.toString('utf8', start, i), lineNo: ++lineNo, last: false }
          start = i + 1
        }
      }
      rest = chunk.subarray(start)
    }
    if (rest.length) yield { text: rest.toString('utf8'), lineNo: ++lineNo, last: true, noNewline: true }
  } finally {
    fsx.closeSync(fd)
  }
}

function* readEvents(fsx, file) {
  for (const l of readLines(fsx, file)) {
    if (!l.text.trim()) continue
    let e
    try { e = JSON.parse(l.text) } catch { yield { bad: true, lineNo: l.lineNo, noNewline: !!l.noNewline }; continue }
    if (!e || typeof e !== 'object' || typeof e.ts !== 'string') { yield { bad: true, lineNo: l.lineNo, noNewline: !!l.noNewline }; continue }
    yield { e, lineNo: l.lineNo }
  }
}

function expandHome(p) {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

/**
 * Read journal folders: their README schema version, schema lane map and run files, and
 * collect what rendering needs about spans and sessions (one streaming pass).
 * @param {string[]} dirs  folders as given
 * @param {{fs?: typeof nodeFs}} [o]  file access, default node:fs (the extractor can supply its own)
 */
export function readJournals(dirs, { fs: fsx = nodeFs, now = Date.now() } = {}) {
  const journals = []
  const seen = new Set()
  for (const given of dirs) {
    const dir = path.resolve(expandHome(given))
    if (!fsx.existsSync(dir) || !fsx.statSync(dir).isDirectory()) throw new UsageError(`No such journal folder: ${given}`)
    const real = fsx.realpathSync(dir)
    if (seen.has(real)) continue
    seen.add(real)
    const hasReadme = fsx.existsSync(path.join(dir, 'README.md'))
    const hasRuns = fsx.existsSync(path.join(dir, 'runs'))
    if (!hasReadme && !hasRuns) throw new UsageError(`Not a journal folder (it has neither README.md nor runs/): ${given}`)
    const j = { given, dir: real, real, index: journals.length, schemaVersion: null, newer: false, lanes: null, laneByCode: {}, runs: [], computer: null, role: null, serverId: null, notes: [] }
    if (hasReadme) {
      const m = /Schema version:\s*(\d+)/.exec(fsx.readFileSync(path.join(dir, 'README.md'), 'utf8'))
      if (m) j.schemaVersion = Number(m[1])
    }
    const schemaFile = path.join(dir, 'schema', 'events.schema.json')
    if (fsx.existsSync(schemaFile)) {
      try {
        const x = JSON.parse(fsx.readFileSync(schemaFile, 'utf8'))['x-cooperate'] ?? {}
        j.lanes = x.lanes ?? null
        j.laneByCode = x.laneByCode ?? {}
        // The README or schema/ may name the version (REQ-048 AC7): the higher one counts.
        if (Number.isInteger(x.schemaVersion) && (j.schemaVersion == null || x.schemaVersion > j.schemaVersion)) j.schemaVersion = x.schemaVersion
      } catch { j.notes.push('schema/events.schema.json does not parse; lanes are unknown') }
    } else j.notes.push('no schema/events.schema.json; lanes are unknown')
    if (j.schemaVersion != null && j.schemaVersion > SCHEMA_VERSION) j.newer = true
    if (hasRuns) {
      for (const day of fsx.readdirSync(path.join(dir, 'runs')).sort()) {
        const dayDir = path.join(dir, 'runs', day)
        if (!fsx.statSync(dayDir).isDirectory()) continue
        for (const f of fsx.readdirSync(dayDir).filter((x) => /^run_.*\.jsonl$/.test(x)).sort()) {
          j.runs.push({ id: f.slice(0, -6), file: path.join(dayDir, f), rel: `runs/${day}/${f}`, day, start: null, startTs: null, hasEnd: false, lastSeq: null, lastTs: null, skipped: [], events: 0 })
        }
      }
    }
    journals.push(j)
  }
  const meta = collectMeta(journals, fsx, now)
  return { journals, meta, fs: fsx }
}

// Correlate only known log formats. Keep event bytes and index counts intact.
function incidentKey(e) {
  const d = e.data ?? {}
  if (!e.fp || e.level !== 'error' || d.repeats || e.v !== SCHEMA_VERSION) return
  if (e.kind === 'app.unhandled' && d.message) return 'uncaught ' + d.message
  if (e.kind === 'app.ipc.fail' && d.channel && d.error) return '[' + d.channel + '] ' + d.error
  if (e.kind !== 'log.error' || typeof d.message !== 'string') return
  const first = d.message.split('\n', 1)[0]
  if (first.startsWith('Uncaught error: ')) return 'uncaught ' + first.slice(16)
  if (/^\[[^\]]+\] /.test(first)) return first.replace(/^(\[[^\]]+\] )Error: /, '$1')
}

function reviewFingerprint(e) {
  const channel = e.data?.channel
  return e.fp === 'app.ipc.fail:unspecified' && typeof channel === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(channel)
    ? 'app.ipc.fail:' + channel : e.fp
}

function correlateRun(r) {
  const pending = []
  const stopped = new Map()
  r.related = new Map()
  r.secondary = new Set()
  return e => {
    if (e.v !== SCHEMA_VERSION) return
    const turn = (e.kind === 'user.abort' || e.kind === 'agent.model.error') &&
      e.parent && e.ref?.session && JSON.stringify([e.ref.session, e.parent])
    if (turn && e.kind === 'user.abort' && !e.data?.repeats) stopped.set(turn, e.id)
    if (turn && e.kind === 'agent.model.error' && e.data?.code === 'aborted' && !e.data.repeats && stopped.has(turn)) {
      r.secondary.add(e.id)
      r.related.set(stopped.get(turn), e.id)
      stopped.delete(turn)
    }
    const key = incidentKey(e)
    if (!key) return
    const time = Date.parse(e.ts)
    while (pending.length && time - pending[0].time > 100) pending.shift()
    const log = e.kind === 'log.error'
    const index = pending.findIndex(p => p.key === key && p.log !== log && Math.abs(time - p.time) <= 100)
    if (index < 0) { pending.push({ key, log, time, id: e.id }); return }
    const [other] = pending.splice(index, 1)
    r.related.set(log ? other.id : e.id, log ? e.id : other.id)
    r.secondary.add(log ? e.id : other.id)
  }
}

function runStatus(j, r, crashes, fsx, now) {
  if (r.hasEnd) return 'completed'
  if (crashes.has(r.id)) return 'crashed'
  try {
    const marker = fsx.statSync(path.join(j.dir, 'index', 'live', r.id))
    // Same live interval as runRecovery.ts. Never infer liveness from event activity.
    return now - marker.mtimeMs < 120000 ? 'running' : 'abnormal'
  } catch (err) {
    if (err.code === 'ENOENT') return 'abnormal'
    return 'unknown'
  }
}

function collectMeta(journals, fsx, now) {
  const meta = {
    sessions: new Map(), // id → { goal, role, name, transcript, remote, journal, run, archive }
    turns: new Map(), // turn span → { n, session, endMono, run, data }
    tools: new Map(), // tool span → { tool, arg, ms, ts, ok }
    spanParent: new Map(),
    children: new Map(), // parent span → child spans
    parentAgg: new Map(), // parent span → { toolCalls, errors, minMono, run }
    workers: new Map(), // name → { session, spawnSpan }
    wsNames: new Map(),
    panelTypes: new Map(),
    sessionSpans: new Map(), // session span → session id
    serverOffsets: new Map(), // server id → [{ ms, by }] (proposed field)
    titles: new Map(), // session id or panel id → [{ ms, journal, title }] in file order (proposed)
    entryOwner: new Map(), // `${session}|${entry}` → event id: the event that shows that transcript entry
    callOwner: new Map(), // `${session}|${toolCall}` → event id of the agent.tool.call
    lastOfSession: new Map(), // session id → id of its last event in its own run
    events: new Map(), // event id → { journal, run } (for --around <id> and links)
    retries: new Map(), // failed tool span → { tool, ok, afterMs, id }: the agent's next call of that tool
  }
  const failedCalls = new Map() // `${session}|${tool}|${target}` → { span, ms }
  const addTitle = (key, j, e, title, goal) => { if (!title) return; let l = meta.titles.get(key); if (!l) meta.titles.set(key, (l = [])); l.push({ ms: Date.parse(e.ts), journal: j.index, title, goal: goal ?? null }) }
  for (const j of journals) {
    const crashes = new Set()
    for (const r of j.runs) {
      const correlate = correlateRun(r)
      for (const x of readEvents(fsx, r.file)) {
        if (x.bad) { r.skipped.push({ line: x.lineNo, cutOff: x.noNewline }); continue }
        const e = x.e
        correlate(e)
        if (e.kind === 'run.crashed') crashes.add(e.data?.prevRun)
        r.events++
        r.lastSeq = e.seq
        r.lastTs = e.ts
        if (e.kind === 'run.start') {
          r.start = e.data ?? {}
          r.startTs = e.ts
          j.computer ??= r.start.computer
          j.role ??= r.start.role
          j.serverId ??= r.start.serverId
        }
        if (e.kind === 'run.end') r.hasEnd = true
        if (e.span && e.parent && !meta.spanParent.has(e.span)) {
          meta.spanParent.set(e.span, e.parent)
          let kids = meta.children.get(e.parent)
          if (!kids) meta.children.set(e.parent, (kids = []))
          kids.push(e.span)
        }
        if (e.parent) {
          let a = meta.parentAgg.get(e.parent)
          if (!a) meta.parentAgg.set(e.parent, (a = { toolCalls: 0, errors: 0, minMono: Infinity, run: r.id }))
          if (e.kind === 'agent.tool.call') a.toolCalls++
          if (e.level === 'error' && !r.secondary.has(e.id)) a.errors++
          if (a.run === r.id && typeof e.mono === 'number' && e.mono < a.minMono) a.minMono = e.mono
        }
        const d = e.data ?? {}
        if (e.id) meta.events.set(e.id, { journal: j.index, run: r.id })
        const sid = e.ref?.session
        if (sid) {
          if (e.ref.toolCall && e.kind === 'agent.tool.call') meta.callOwner.set(`${sid}|${e.ref.toolCall}`, e.id)
          if (e.ref.entry && !meta.entryOwner.has(`${sid}|${e.ref.entry}`)) meta.entryOwner.set(`${sid}|${e.ref.entry}`, e.id)
          const own = meta.sessions.get(sid)
          if (!own || (own.journal === j.index && own.run === r.id)) meta.lastOfSession.set(sid, e.id)
        }
        switch (e.kind) {
          case 'agent.session.start':
            meta.sessions.set(d.session, { id: d.session, goal: d.goal ?? '', title: d.title ?? null, role: d.role ?? 'main', name: d.name ?? null, transcript: d.transcript ?? null, remote: !!d.remote, journal: j.index, run: r.id, archive: null, archiveFailed: null, span: e.span, version: r.start?.version })
            addTitle(d.session, j, e, d.title)
            meta.lastOfSession.set(d.session, e.id)
            if (e.span) meta.sessionSpans.set(e.span, d.session)
            if (d.role === 'worker' && d.name) { const w = meta.workers.get(d.name) ?? {}; w.session = d.session; w.spawnSpan ??= e.parent; meta.workers.set(d.name, w) }
            break
          case 'agent.turn':
            if (e.span) meta.turns.set(e.span, { n: d.turn, session: e.ref?.session, endMono: e.mono, run: r.id, data: d })
            break
          case 'agent.tool.call': {
            // A failure joined to the agent's retry: its next call of the same tool on the
            // same target (path, or command for a shell call; an MCP tool name carries its action) within
            // 10 minutes.
            const key = `${sid}|${d.tool}|${d.args?.path ?? d.args?.command ?? ''}`
            const prev = failedCalls.get(key)
            const now = Date.parse(e.ts)
            if (prev && now - prev.ms <= 600000 && !meta.retries.has(prev.span)) { meta.retries.set(prev.span, { tool: d.tool, ok: !!d.ok, afterMs: now - prev.ms, id: e.id }); failedCalls.delete(key) }
            if (!d.ok && e.span) failedCalls.set(key, { span: e.span, ms: now })
          }
            if (e.span) meta.tools.set(e.span, { tool: d.tool, arg: firstArg(d.args), args: d.args, ms: d.ms, ts: e.ts, ok: d.ok, session: sid, journal: j.index, id: e.id, toolCall: e.ref?.toolCall })
            break
          case 'agent.spawn': {
            const w = meta.workers.get(d.name) ?? {}
            w.spawnSpan = e.parent
            if (d.session) w.session ??= d.session
            meta.workers.set(d.name, w)
            break
          }
          case 'agent.transcript.archived':
            if (e.ref?.session) meta.archives ??= new Map(), meta.archives.set(e.ref.session, { journal: j.index, path: d.copied ? d.archive : null, failReason: d.copied ? null : d.failReason ?? 'unknown', reason: d.reason })
            break
          case 'agent.session.rename':
            if (sid) addTitle(sid, j, e, d.title, d.goal)
            break
          case 'panel.open': case 'panel.rename':
            if (e.panel) addTitle(e.panel, j, e, d.title)
            break
          case 'ws.open':
            if (d.name && e.ws) meta.wsNames.set(e.ws, d.name)
            // Proposed (POC-4): a joined computer records the server's clock offset at join.
            if (d.remote === 'joined' && d.server && typeof d.clockOffset === 'number') {
              const list = meta.serverOffsets.get(d.server) ?? []
              list.push({ ms: d.clockOffset, by: j.index })
              meta.serverOffsets.set(d.server, list)
            }
            break
        }
        if (e.panel && d.type) meta.panelTypes.set(e.panel, d.type)
      }
    }
    for (const r of j.runs) r.status = runStatus(j, r, crashes, fsx, now)
  }
  if (meta.archives) for (const [sid, a] of meta.archives) { const s = meta.sessions.get(sid); if (s) { if (a.path) s.archive = a; else s.archiveFailed = a } }
  return meta
}

function firstArg(args) {
  if (!args || typeof args !== 'object') return ''
  const v = Object.values(args)[0]
  return v == null ? '' : String(v)
}

// --- merging -----------------------------------------------------------------------

class Heap {
  constructor(less) { this.a = []; this.less = less }
  get size() { return this.a.length }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!this.less(a[i], a[p])) break; [a[i], a[p]] = [a[p], a[i]]; i = p } }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop()
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && this.less(a[l], a[m])) m = l; if (r < a.length && this.less(a[r], a[m])) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m } }
    return top
  }
}

/**
 * The merged stream (REQ-048 AC4): each run file in its own order; the next event out is
 * the one with the earliest `ts` among every run's next event; ties by journal order on the
 * command line, then run id, then seq.
 */
export function* mergeEvents(ctx) {
  const { journals, fs: fsx } = ctx
  const less = (x, y) => (x.t - y.t || x.j - y.j || (x.run < y.run ? -1 : x.run > y.run ? 1 : 0) || x.e.seq - y.e.seq) < 0
  const heap = new Heap(less)
  const advance = (src) => {
    for (;;) {
      const n = src.it.next()
      if (n.done) return
      if (n.value.bad) continue
      const e = n.value.e
      const t = Date.parse(e.ts) - (ctx.clockOffsets?.[src.j.index] ?? 0)
      // A wall-clock jump inside a run: ts moved differently from mono (REQ-050 AC5 keeps
      // durations on mono; this only marks the place).
      let jump = null
      if (src.prev && typeof e.mono === 'number' && typeof src.prev.mono === 'number') {
        const drift = (t - src.prev.t) - (e.mono - src.prev.mono)
        if (Math.abs(drift) >= 1000) jump = Math.round(drift)
      }
      src.prev = { t, mono: e.mono }
      heap.push({ e, t, j: src.j.index, run: src.r.id, src, jump })
      return
    }
  }
  for (const j of journals) for (const r of j.runs) advance({ it: readEvents(fsx, r.file), j, r })
  while (heap.size) {
    const top = heap.pop()
    advance(top.src)
    yield { e: top.e, t: top.t, journal: top.src.j, run: top.src.r, jump: top.jump }
  }
}

// --- time ---------------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function makeZone(spec) {
  if (spec === 'utc') return { name: 'utc', offset: () => 0 }
  if (spec === 'local') return { name: 'local', offset: (ms) => -new Date(ms).getTimezoneOffset() }
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(spec)
  if (m) { const off = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])); return { name: 'fixed', offset: () => off } }
  throw new UsageError(`--tz takes local, utc or ±HH:MM, not "${spec}"`)
}
const shifted = (zone, ms) => new Date(ms + zone.offset(ms) * 60000)
const p2 = (n) => String(n).padStart(2, '0')
function hms(zone, ms) { const d = shifted(zone, ms); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}` }
function hm(zone, ms) { return hms(zone, ms).slice(0, 5) }
function dayOf(zone, ms) { const d = shifted(zone, ms); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}` }
function longDay(zone, ms) { const d = shifted(zone, ms); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` }
function shortDay(day) { const [y, m, d] = day.split('-').map(Number); return { d, m: MONTHS[m - 1], y } }
function offsetLabel(min) {
  if (min === 0) return 'UTC'
  const s = min < 0 ? '−' : '+'
  const a = Math.abs(min)
  return `UTC${s}${Math.floor(a / 60)}${a % 60 ? ':' + p2(a % 60) : ''}`
}

function parseWhen(text, zone, { dateOf } = {}) {
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text)
  let y, mo, d, h = 0, mi = 0, s = 0, hasTime = false, explicit = null
  if (m) { [y, mo, d] = [+m[1], +m[2], +m[3]]; if (m[4]) { hasTime = true; h = +m[4]; mi = +m[5]; s = +(m[6] ?? 0) } explicit = m[7] ?? null }
  else if ((m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text)) && dateOf) { [y, mo, d] = dateOf.split('-').map(Number); h = +m[1]; mi = +m[2]; s = +(m[3] ?? 0); hasTime = true }
  else return null
  const naive = Date.UTC(y, mo - 1, d, h, mi, s)
  let ms
  if (explicit === 'Z') ms = naive
  else if (explicit) { const z = makeZone(explicit.length === 5 ? explicit.slice(0, 3) + ':' + explicit.slice(3) : explicit); ms = naive - z.offset(naive) * 60000 }
  else { ms = naive - zone.offset(naive) * 60000; ms = naive - zone.offset(ms) * 60000 }
  return { ms, hasTime, day: `${y}-${p2(mo)}-${p2(d)}` }
}

// --- command line (Research §6.8 item 10) ------------------------------------------------
//
//   journal <command> [folders…] [filters] [output]
//
// parseCommandLine checks the words only; resolveRange turns the time range into times once
// the journals are read (an event id needs them, and "now" can be pinned by JOURNAL_NOW).
// `cooperate dev journal` calls the same two functions and main().

export const COMMANDS = ['summary', 'findings', 'show', 'around', 'help']
const VALUE_OPTS = ['--last', '--since', '--from', '--to', '--since-mark', '--run', '--computer', '--workspace', '--session', '--turn', '--worker', '--panel', '--kind', '--lane', '--layer', '--level', '--finding', '--ledger', '--format', '--by', '--max-size', '--out', '--tz', '--root', '--maps']
const FLAG_OPTS = ['--today', '--yesterday', '--flags', '--brief']
const MULTI = ['--run', '--computer', '--workspace', '--session', '--worker', '--panel', '--kind', '--lane', '--layer', '--finding', '--root']
const LEVEL_CHOICES = ['error', 'warn']
const USAGE = {
  '--last': '--last <duration>: 90m, 24h, 2d, 7d', '--since': '--since <time | event id>', '--since-mark': '--since-mark <file> (never inside a journal)',
  '--from': '--from <YYYY-MM-DD[ HH:MM[:SS]] | HH:MM>', '--to': '--to <YYYY-MM-DD[ HH:MM[:SS]] | HH:MM>', '--turn': '--turn <n> (with --session)',
  '--level': '--level error|warn', '--lane': `--lane <${LANES.join('|')}>`, '--layer': `--layer <${ERROR_LAYERS.join('|')}>`,
  '--root': '--root <path as recorded>=<folder here>', '--ledger': '--ledger <file> (the review ledger, JSONL)', '--maps': '--maps <folder> (the kept source maps, release/source-maps)',
  '--by': '--by day|run|session (with --out)', '--max-size': '--max-size <KB>', '--format': '--format md|jsonl|html', '--tz': '--tz local|utc|±HH:MM', '--kind': '--kind <kind | prefix.*>',
  around: 'around <event> [N|Nm]',
}

export const HELP = `journal: read Harness Journal folders as one ordered stream (schema version ${SCHEMA_VERSION}).

  cooperate dev journal <command> [folders…] [filters] [output]   in a CoOperate terminal
  tools/journal <command> [folders…] [filters] [output]           from a journal folder, any terminal
  node tools/journal.mjs …                                        the same, with Node directly
  node scripts/harness-journal.mjs …                              from a checkout

Commands
  summary                 what's there: days, runs, sessions, counts, ranked findings
  findings                only the "Needs review" list
  show                    the merged stream (the default command)
  around <event> [N|Nm]   N events, or N minutes, either side of one event (default 20)
  help, -h, --help        this text

Folders
  default: this journal (tools/journal) or this computer's journal folder (cooperate dev journal)
  give several to merge them, for example this computer's and the server's

Time range (one of)
  --last <duration>       back from now: 90m, 24h, 2d, 7d
  --today | --yesterday   calendar days in the chosen time zone
  --since <time|event>    from a time or an event id up to now
  --from <time> --to <time>
  --since-mark <file>     from the point recorded in <file> by the previous run, then
                          record the new end point there; the file is never in a journal.
                          Two limits: events a journal syncs late, older than the mark,
                          are missed; a pattern whose events straddle the mark is found
                          in neither run

Filters (different filters combine with AND; repeating one allows several values, any of them)
  Scope: which events are read
  --run <id>              one run of CoOperate, by its id or part of it
  --computer <name>       the events of one computer, by its name
  --workspace <name>      the events of one workspace, by its name or id
  --session <id or title> one agent session, by part of its id or of any title it had
  --turn <n>              one turn of that session (needs --session)
  --worker <name>         a worker agent's session and the step that started it
  --panel <id or title>   the events of one panel, by part of its id or of any title it had
  Match: which events are shown, each with the events around it under around
  --kind <pattern>        an event kind, or every kind under a prefix (agent.tool.*)
  --lane <lane>           one lane: conduit, process, action, guardianship, verification,
                          transparency, none
  --layer <layer>         errors from one layer: model-args, policy, ipc, host, connection,
                          auth, transport, protocol, server, interpretation, runtime-rpc,
                          provider, tool-answer
  --level error|warn      errors only, or warnings and errors
  --flags                 the flags people raised
  --finding <id>          the events of one finding, by id or fingerprint

Needs review
  warnings and errors by fingerprint, flags and the patterns below. Summary keeps raw
  counts, pairs matching log and app errors within 100 ms and excludes user stops
  from error incidents. A fresh live marker identifies a running journal.
  repeat-call (the same tool and arguments 3 or more times in a session within 10 minutes),
    not counting a terminal_read or terminal_press with a terminal_type in between,
  correction-after-tool (a steer, stop or edit during a tool step or within 15 s after it),
  panel-reopened (a panel of the same type in the same workspace within 60 s of one closing),
  reread-after-compaction (a file read again within 20 tool calls after a compaction),
  slow-tool (a successful call of 30 s or more, not ask_user or spawn_agent),
  long-turn (a turn of 5 minutes or more)

Review state
  --ledger <file>         mark each finding as new, noted, still open, fixed, or back after a
                          fix, from the review ledger (§6.3). A noted finding is marked to look
                          at again when its count here is at least double the count on its
                          ledger line and at least 10 more; a line without a count never is.
                          A line with an unknown status is reported and left out

Output
  --format md|jsonl|html          Markdown by default
  --brief                         one line per event, without the conversation
  --by day|run|session  --max-size <KB>  --out <folder>   (never inside a journal)
  --tz local|utc|±HH:MM           local by default, named at the top

Transcripts
  --root <recorded>=<here>  read transcripts recorded under one path from a folder here, for
                            example a server's home mounted on this computer (repeatable)

Source maps
  --maps <folder>  turn bundle positions in CPU profiles (dist/main/index.js:4410:17) into
                   source files and lines through the source maps each build keeps outside
                   the app, in the set matching the run's version, commit and platform.
                   Default: COOPERATE_SOURCE_MAPS, else release/source-maps beside this tool
                   in the repo. A run whose build has no set is named once

Exit codes: 0 done (including "nothing matched", which it says); 1 an unexpected failure;
2 wrong usage, a missing folder, or --out or a --since-mark file inside a journal
`

// Wrong usage ends with how to get help, under the name the tool was run as (REQ-049 AC8):
// main() and `cooperate dev journal` print usageText(err, prog).
const usage = (msg) => Object.assign(new UsageError(`${msg} Run \`journal help\` for the command line.`), { bare: msg })
/** A UsageError's text for the person, with the help hint under the name the tool was run as. */
export function usageText(err, prog) {
  return err?.bare != null && prog?.length ? `${err.bare} Run \`${prog.join(' ')} help\` for the command line.` : err?.message ?? String(err)
}

/**
 * The command line as words → options. Throws UsageError (exit 2) for wrong usage. No file is
 * read here, so `cooperate dev journal` can call it before choosing folders.
 */
export function parseCommandLine(argv) {
  const o = { command: 'show', journals: [], multi: {}, range: null }
  for (const k of MULTI) o.multi[k] = []
  let i = 0
  if (argv[0] != null && !argv[0].startsWith('-')) {
    if (COMMANDS.includes(argv[0])) { o.command = argv[0]; i = 1 }
    else if (!/[/\\.]/.test(argv[0]) && !nodeFs.existsSync(argv[0])) throw usage(`Unknown command "${argv[0]}".`)
  }
  const ranges = []
  const positional = []
  for (; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { o.command = 'help'; continue }
    if (FLAG_OPTS.includes(a)) {
      if (a === '--today' || a === '--yesterday') ranges.push(a)
      else o[a.slice(2)] = true
      continue
    }
    if (VALUE_OPTS.includes(a)) {
      const v = argv[++i]
      if (v === undefined || (v.startsWith('--') && v.length > 2)) throw usage(`${a} needs a value: ${USAGE[a] ?? a + ' <value>'}.`)
      if (MULTI.includes(a)) o.multi[a].push(v)
      else if (o[optKey(a)] != null) throw usage(`${a} is given twice.`)
      else o[optKey(a)] = v
      if (['--last', '--since', '--since-mark'].includes(a)) ranges.push(a)
      if ((a === '--from' || a === '--to') && !ranges.includes('--from/--to')) ranges.push('--from/--to')
      continue
    }
    if (a.startsWith('-')) throw usage(`Unknown option ${a}.`)
    positional.push(a)
  }
  o.format ??= 'md'
  o.tz ??= 'local'
  if (o.command === 'help') return o
  // around <event> [N|Nm]: the event, then the count or minutes; the rest are folders.
  if (o.command === 'around') {
    if (/^evt_/.test(positional[0] ?? '')) o.aroundId = positional.shift()
    const n = /^(\d+)(m?)$/.exec(positional[0] ?? '')
    if (!n && /^\d+[^\d/\\.]+$/.test(positional[0] ?? '') && !nodeFs.existsSync(positional[0])) throw usage(`Bad count "${positional[0]}": ${USAGE.around}.`)
    o.around = n ? positional.shift() : '20'
    const m = /^(\d+)(m?)$/.exec(o.around)
    if (Number(m[1]) === 0) throw usage(`around takes a count or minutes above 0: ${USAGE.around}.`)
    o.window = m[2] ? { ms: Number(m[1]) * 60000 } : { n: Number(m[1]) }
  }
  for (const p of positional) {
    if (/^evt_/.test(p)) throw usage(o.command === 'around' ? `around takes one event: ${USAGE.around}.` : `An event id goes with around: ${USAGE.around}.`)
    o.journals.push(p)
  }
  if (ranges.length > 1) throw usage(`Give one time range, not ${ranges.join(' and ')}.`)
  o.range = ranges[0] ?? null
  if (!['md', 'jsonl', 'html'].includes(o.format)) throw usage(`Bad --format "${o.format}": ${USAGE['--format']}.`)
  if (o.level && !LEVEL_CHOICES.includes(o.level)) throw usage(`Bad --level "${o.level}": ${USAGE['--level']}.`)
  for (const l of o.multi['--lane']) if (!LANES.includes(l)) throw usage(`Bad --lane "${l}": ${USAGE['--lane']}.`)
  for (const l of o.multi['--layer']) if (!ERROR_LAYERS.includes(l)) throw usage(`Bad --layer "${l}": ${USAGE['--layer']}.`)
  if (o.turn != null) { if (!/^\d+$/.test(o.turn)) throw usage(`Bad --turn "${o.turn}": ${USAGE['--turn']}.`); if (!o.multi['--session'].length) throw usage(`--turn needs --session: ${USAGE['--turn']}.`); o.turn = Number(o.turn) }
  if (o.by && !['day', 'run', 'session'].includes(o.by)) throw usage(`Bad --by "${o.by}": ${USAGE['--by']}.`)
  if (o.by && !o.out) throw usage(`--by needs --out: ${USAGE['--by']}.`)
  if (o.maxSize != null) {
    if (!/^\d+$/.test(o.maxSize) || Number(o.maxSize) === 0) throw usage(`Bad --max-size "${o.maxSize}": ${USAGE['--max-size']}.`)
    if (!o.out) throw usage('--max-size needs --out.')
    o.maxBytes = Number(o.maxSize) * 1024
  } else if (o.by) o.maxBytes = 200 * 1024
  if (o.last != null) {
    const m = /^(\d+)([mhd])$/.exec(o.last)
    if (!m || Number(m[1]) === 0) throw usage(`Bad --last "${o.last}": ${USAGE['--last']}.`)
    o.lastMs = Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]]
  }
  o.flags = !!o.flags
  o.hasMatch = !!(o.flags || o.level || o.aroundId || o.multi['--finding'].length || o.multi['--kind'].length || o.multi['--lane'].length || o.multi['--layer'].length)
  if (o.command === 'around' && !o.hasMatch) throw usage(`around needs an event id, or a filter that picks the events to centre on (--flags, --level, --kind, --lane, --layer, --finding): ${USAGE.around}.`)
  if (o.command === 'around' && o.aroundId && o.hasMatch && (o.flags || o.level || o.multi['--finding'].length || o.multi['--kind'].length || o.multi['--lane'].length || o.multi['--layer'].length)) throw usage('around <event> takes no match filter (--flags, --level, --kind, --lane, --layer, --finding).')
  o.roots = o.multi['--root'].map((r) => {
    const k = r.lastIndexOf('=')
    if (k <= 0 || k === r.length - 1) throw usage(`Bad --root "${r}": ${USAGE['--root']}.`)
    return { from: r.slice(0, k).replace(/\/+$/, ''), to: r.slice(k + 1) }
  }).sort((a, b) => b.from.length - a.from.length)
  if ((o.command === 'summary' || o.command === 'findings') && o.out) throw usage(`${o.command} writes to standard output only; leave out --out.`)
  if ((o.command === 'summary' || o.command === 'findings') && o.brief) throw usage(`${o.command} does not take --brief.`)
  o.zone = makeZone(o.tz)
  // Syntax of the times now; their values once "now" and the events are known.
  for (const k of ['from', 'to']) if (o[k] != null && !parseWhen(o[k], o.zone, { dateOf: '2000-01-01' })) throw usage(`Bad --${k} "${o[k]}": ${USAGE['--' + k]}.`)
  if (o.since != null && !/^evt_/.test(o.since) && !parseWhen(o.since, o.zone, { dateOf: '2000-01-01' })) throw usage(`Bad --since "${o.since}": ${USAGE['--since']}.`)
  return o
}
const optKey = (a) => a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())

/** "Now": JOURNAL_NOW (any time --from takes, or ISO) pins it for tests and replays. */
export function nowOf(env, zone) {
  if (!env?.JOURNAL_NOW) return Date.now()
  const w = parseWhen(env.JOURNAL_NOW, zone) ?? (Number.isFinite(Date.parse(env.JOURNAL_NOW)) ? { ms: Date.parse(env.JOURNAL_NOW) } : null)
  if (!w) throw usage(`Bad JOURNAL_NOW "${env.JOURNAL_NOW}".`)
  return w.ms
}

function dayStart(zone, day) { return parseWhen(day, zone).ms }
function nextDay(day) { const [y, m, d] = day.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + 1)); return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}` }
function prevDay(day) { const [y, m, d] = day.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d - 1)); return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}` }

/**
 * The time range as o.fromMs / o.toMs (toMs exclusive) and o.rangeText for the header.
 * --since <event> uses the event's time on the merged clock; --since-mark reads its file.
 */
export function resolveRange(ctx, o, { now, fs: fsx = nodeFs }) {
  const z = o.zone
  const today = dayOf(z, now)
  const at = (text) => parseWhen(text, z, { dateOf: today })
  o.nowMs = now
  switch (o.range) {
    case '--last': o.fromMs = now - o.lastMs; o.toMs = now + 1; o.rangeText = `last ${o.last}`; break
    case '--today': o.fromMs = dayStart(z, today); o.toMs = dayStart(z, nextDay(today)); o.rangeText = `today, ${today}`; break
    case '--yesterday': { const y = prevDay(today); o.fromMs = dayStart(z, y); o.toMs = dayStart(z, today); o.rangeText = `yesterday, ${y}`; break }
    case '--since': {
      if (/^evt_/.test(o.since)) {
        let t = null
        for (const x of mergeEvents(ctx)) if (x.e.id === o.since) { t = x.t; break }
        if (t == null) throw usage(`No event ${o.since} in these journals (--since).`)
        o.fromMs = t
      } else o.fromMs = at(o.since).ms
      o.toMs = now + 1; o.rangeText = `since ${o.since}`
      break
    }
    case '--from/--to': {
      if (o.from) { const w = at(o.from); o.fromMs = w.ms; o.fromDay = w.day }
      if (o.to) { const w = parseWhen(o.to, z, { dateOf: o.fromDay ?? today }); o.toMs = w.hasTime ? w.ms : w.ms + 86400000 }
      o.rangeText = [o.from ? `from ${o.from}` : null, o.to ? `to ${o.to}` : null].filter(Boolean).join(' ')
      break
    }
    case '--since-mark': {
      const file = path.resolve(o.sinceMark)
      const real = realOrNearest(file, fsx)
      for (const j of ctx.journals) if (isInside(real, j.real)) throw usage(`Refusing --since-mark ${o.sinceMark}: it is inside the journal folder ${j.given}, which the tool never writes into.`)
      let mark = null
      if (fsx.existsSync(file)) {
        try { mark = JSON.parse(fsx.readFileSync(file, 'utf8')) } catch { throw usage(`--since-mark ${o.sinceMark} is not a mark file (JSON with "end").`) }
        if (!mark || !Number.isFinite(Date.parse(mark.end))) throw usage(`--since-mark ${o.sinceMark} has no "end" time.`)
      }
      o.mark = { file, before: mark }
      o.fromMs = mark ? Date.parse(mark.end) + 1 : null
      o.toMs = now + 1
      o.rangeText = mark ? `since the mark in ${o.sinceMark} (${mark.end})` : `everything: ${o.sinceMark} has no mark yet`
      break
    }
    default: o.rangeText = null
  }
}

// After a successful run: the newest event in range (scope filters, not match filters) becomes
// the mark's end point. With no newer event the mark stays as it was.
function writeMark(ctx, o, fsx) {
  if (!o.mark) return null
  const scopeOnly = { ...o, hasMatch: false, window: null, aroundId: null }
  let last = null
  for (const x of selectEvents(ctx, scopeOnly)) if (!last || x.t >= last.t) last = x
  if (!last) return o.mark.before ? 'unchanged' : 'none'
  const mark = { v: 1, end: new Date(last.t).toISOString(), event: last.e.id, written: new Date(o.nowMs).toISOString(), folders: ctx.journals.map((j) => j.given) }
  fsx.mkdirSync(path.dirname(o.mark.file), { recursive: true })
  // Written whole (REQ-062 AC3): a temporary name beside the mark, then renamed over it.
  const tmp = `${o.mark.file}.${process.pid}.tmp`
  fsx.writeFileSync(tmp, JSON.stringify(mark) + '\n')
  try { fsx.renameSync(tmp, o.mark.file) } catch (err) { try { fsx.rmSync(tmp, { force: true }) } catch {} throw err }
  return mark.end
}

// --- review ledger (§6.3) ----------------------------------------------------------------
//
// One JSON object per line, appended as reviews decide: { "fingerprint", "status", "date"?,
// "note"?, "test"? }. fingerprint is a finding's fingerprint, or its key for patterns and flags
// (as `findings --format jsonl` prints them: "fp", else "key"). status is open, fix-proposed,
// fixed@<version>, regressed@<version>, wont-fix:<reason>, pruned, or noted:<attribution> for
// a finding judged not a harness fault (environment, model-limit, user-workflow), whose line
// may carry "count", the finding's count when noted. The last line for a fingerprint wins; a
// line with an unknown status is reported and left out.

const LEDGER_STATUS = /^(open|fix-proposed|pruned|(fixed|regressed)@[\w.+-]+|wont-fix:[\w-]+|noted:(environment|model-limit|user-workflow))$/
// A noted finding has grown a lot, to be looked at again, when its count here is at least
// double the count on its ledger line and at least NOTED_GROWTH more (REQ-068 AC3). A line
// without a count is never marked.
const NOTED_GROWTH = 10

export function readLedger(file, fsx = nodeFs, onSkip = () => {}) {
  if (!fsx.existsSync(file)) throw usage(`No ledger file ${file}.`)
  const by = new Map()
  let skipped = 0
  const unknown = []
  const lines = fsx.readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, n) => {
    if (!line.trim()) return
    let r
    try { r = JSON.parse(line) } catch { skipped++; return }
    if (!r?.fingerprint || typeof r.status !== 'string') throw usage(`${file} line ${n + 1} needs "fingerprint" and "status".`)
    if (!LEDGER_STATUS.test(r.status)) { unknown.push(`${file} line ${n + 1}: unknown status "${r.status}"; the line is left out`); return }
    by.set(r.fingerprint, r)
  })
  if (skipped) onSkip(`${file}: skipped ${plural(skipped, 'line')} that did not parse`)
  for (const message of unknown) onSkip(message)
  return by
}

export function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x)), pb = String(b).split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x))
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x - y
    return String(x) < String(y) ? -1 : 1
  }
  return 0
}

/**
 * Each finding's review state from the ledger: new (not in it), open (open, fix-proposed,
 * wont-fix), back (regressed@v), fixed (fixed@v and seen only in versions before v), back (fixed@v and
 * seen in v or later, or in an unknown version), noted (noted:<attribution>; grown when its count
 * grew a lot since the note). Ledger entries no finding matched are listed as not seen in this range.
 */
export function applyLedger(findings, ledger) {
  const seen = new Set()
  for (const f of findings.list) {
    const entry = ledger.get(f.fp ?? f.key) ?? ledger.get(f.key) ?? ledger.get(f.id) ?? (f.kind === 'app.ipc.fail' ? ledger.get('app.ipc.fail:unspecified') : undefined)
    if (!entry) { f.review = { state: 'new' }; continue }
    seen.add(entry.fingerprint)
    const [verb, ver] = entry.status.split('@')
    if (verb === 'fixed') {
      const later = f.versions.filter((v) => compareVersions(v, ver) >= 0)
      f.review = !f.versions.length || later.length ? { state: 'back', status: entry.status, fixedIn: ver, seenIn: f.versions.length ? later : ['an unknown version'] } : { state: 'fixed', status: entry.status, fixedIn: ver }
    } else if (verb === 'regressed') f.review = { state: 'back', status: entry.status, regressedIn: ver }
    else if (verb === 'pruned') f.review = { state: 'new', status: entry.status }
    else if (verb.startsWith('noted:')) {
      const count = Number.isInteger(entry.count) && entry.count >= 0 ? entry.count : undefined
      const grown = count !== undefined && f.occurrences >= 2 * count && f.occurrences - count >= NOTED_GROWTH
      f.review = { state: 'noted', status: entry.status, attribution: verb.slice('noted:'.length), ...(count !== undefined && { count }), ...(grown && { grown: true }) }
    }
    else f.review = { state: 'open', status: entry.status }
  }
  return { unseen: [...ledger.values()].filter((r) => !seen.has(r.fingerprint)) }
}

// --- selecting -------------------------------------------------------------------------

function laneOf(e, j) {
  const code = e.data?.code
  if (code && j.laneByCode?.[code]) return j.laneByCode[code]
  if (!j.lanes) return null
  return j.lanes[e.kind] ?? 'none'
}

function turnOf(e, meta) {
  if (e.kind === 'agent.turn' && e.span && meta.turns.has(e.span)) return e.span
  if (e.kind === 'agent.session.start' || (e.span && meta.sessionSpans.has(e.span))) return null
  let p = e.parent
  for (let i = 0; p && i < 6; i++) { if (meta.turns.has(p)) return p; if (meta.sessionSpans.has(p)) return null; p = meta.spanParent.get(p) }
  return null
}

function sessionOf(e, meta) {
  if (e.ref?.session) return e.ref.session
  if (e.kind === 'agent.session.start') return e.data?.session ?? null
  let p = e.parent
  for (let i = 0; p && i < 6; i++) { if (meta.sessionSpans.has(p)) return meta.sessionSpans.get(p); p = meta.spanParent.get(p) }
  return null
}

const matchAny = (list, value) => list.some((x) => value != null && String(value).includes(x))
// A chat or panel named by any title it had (any part, any case).
const titleMatch = (meta, key, list) => key != null && (meta.titles.get(key) ?? []).some((t) => list.some((x) => t.title.toLowerCase().includes(x.toLowerCase())))

function makeScope(o, ctx) {
  const { meta, journals } = ctx
  const workerSessions = new Set(), workerSpawns = new Set()
  for (const name of o.multi['--worker']) {
    const w = meta.workers.get(name)
    if (!w) continue
    if (w.session) workerSessions.add(w.session)
    if (w.spawnSpan) workerSpawns.add(w.spawnSpan)
  }
  const wsWanted = (ws) => o.multi['--workspace'].some((x) => ws && (ws.includes(x) || (meta.wsNames.get(ws) ?? '').toLowerCase() === x.toLowerCase()))
  const computerOf = (j) => j.computer ?? path.basename(j.dir)
  return (x) => {
    const { e, t, journal } = x
    if (o.fromMs != null && t < o.fromMs) return false
    if (o.toMs != null && t >= o.toMs) return false
    if (o.multi['--run'].length && !matchAny(o.multi['--run'], e.run)) return false
    if (o.multi['--computer'].length && !o.multi['--computer'].some((c) => c.toLowerCase() === computerOf(journal).toLowerCase())) return false
    if (o.multi['--workspace'].length && !wsWanted(e.ws)) return false
    if (o.multi['--session'].length) {
      const s = sessionOf(e, meta)
      if (!matchAny(o.multi['--session'], s) && !titleMatch(meta, s, o.multi['--session'])) return false
      if (o.turn != null) { const ts = turnOf(e, meta); if (!ts || meta.turns.get(ts).n !== o.turn) return false }
    }
    if (o.multi['--worker'].length) {
      const s = sessionOf(e, meta)
      const inSpawn = (e.span && workerSpawns.has(e.span)) || (e.parent && workerSpawns.has(e.parent))
      if (!(s && workerSessions.has(s)) && !inSpawn) return false
    }
    if (o.multi['--panel'].length && !matchAny(o.multi['--panel'], e.panel) && !titleMatch(meta, e.panel, o.multi['--panel'])) return false
    // Through the export only (REQ-049 AC3): a span (the event or any ancestor) or an actor.
    if (o.spans?.length) {
      let p = e.span, hit = false
      for (let i = 0; p && i < 10 && !hit; i++) { if (o.spans.includes(p)) hit = true; p = i === 0 && e.parent && p === e.span ? e.parent : meta.spanParent.get(p) }
      if (!hit && e.parent && o.spans.includes(e.parent)) hit = true
      if (!hit) return false
    }
    if (o.actors?.length && !o.actors.includes(e.actor)) return false
    void journals
    return true
  }
}

function makeMatch(o, ctx) {
  if (!o.hasMatch) return null
  const findingIds = o.multi['--finding']
  const layers = o.multi['--layer']
  const kinds = o.multi['--kind']
  const minLevel = o.level ? LEVELS.indexOf(o.level) : -1
  return (x) => {
    const { e, journal } = x
    if (o.aroundId && e.id !== o.aroundId) return false
    // A flag's page and lag evidence, and the profiles it started, go with it (REQ-070, REQ-075).
    if (o.flags && e.kind !== 'user.flag' && e.kind !== 'browser.evidence' && e.kind !== 'perf.evidence' && !(e.kind === 'app.profile' && e.data?.trigger === 'flag')) return false
    if (minLevel >= 0 && !(LEVELS.indexOf(e.level) >= minLevel)) return false
    if (findingIds.length && !findingIds.some((id) => e.fp === id || (ctx?.findings?.marks.get(e.id) ?? []).some(m => m.id === id || ctx.findings.byId.get(m.id)?.fp === id))) return false
    if (layers.length && !layers.includes(e.data?.error?.layer)) return false
    if (kinds.length && !kinds.some((k) => (k.endsWith('.*') ? e.kind?.startsWith(k.slice(0, -1)) : k.endsWith('.') ? e.kind?.startsWith(k) : e.kind === k))) return false
    if (o.multi['--lane'].length && !o.multi['--lane'].includes(laneOf(e, journal) ?? 'unknown')) return false
    return true
  }
}

/**
 * The selected stream: scope filters, then match filters, then windows (REQ-049 AC1-AC3).
 * Each item is { e, t, journal, run, match }.
 */
export function* selectEvents(ctx, o) {
  const scope = makeScope(o, ctx)
  const match = makeMatch(o, ctx)
  if (!o.window) {
    for (const x of mergeEvents(ctx)) if (scope(x) && (!match || match(x))) yield { ...x, match: false }
    return
  }
  // Windows over the scoped stream, joined where they overlap. Through the export the
  // window can have separate counts before and after (REQ-049 AC3).
  const nBefore = o.window.before ?? o.window.n, nAfter = o.window.after ?? o.window.n
  const before = []
  let afterLeft = 0
  let afterUntil = -Infinity
  for (const x of mergeEvents(ctx)) {
    if (!scope(x)) continue
    const isMatch = match(x)
    if (isMatch) {
      const lo = o.window.ms != null ? x.t - o.window.ms : null
      for (const b of before) if (lo == null || b.t >= lo) yield { ...b, match: false }
      before.length = 0
      yield { ...x, match: true }
      if (o.window.ms == null) afterLeft = nAfter
      else afterUntil = x.t + o.window.ms
      continue
    }
    if ((o.window.ms == null && afterLeft > 0) || (o.window.ms != null && x.t <= afterUntil)) {
      afterLeft--
      yield { ...x, match: false }
      continue
    }
    before.push(x)
    if (o.window.ms == null) { if (before.length > nBefore) before.shift() }
    else while (before.length && before[0].t < x.t - o.window.ms) before.shift()
  }
}

// Process samples, storms, growth and busy processes, for the summary's one performance line.
function tallyPerformance(p, e) {
  const d = e.data ?? {}
  if (e.kind === 'app.perf') {
    p.samples++
    for (const x of Array.isArray(d.procs) ? d.procs : []) {
      const label = `${x.type}${x.name ? ` ${x.name}` : ''}`
      if (Number.isFinite(x.cpu) && (!p.busiest || x.cpu > p.busiest.cpu)) p.busiest = { label, cpu: x.cpu }
      if (Number.isFinite(x.rssMb) && (!p.largest || x.rssMb > p.largest.mb)) p.largest = { label, mb: x.rssMb }
    }
  } else if (e.kind === 'app.storm') p.storms += d.repeats ?? 1
  else if (e.kind === 'app.memory.growth') p.growths++
  else if (e.kind === 'app.cpu.busy') p.busy++
}

function performanceText(p) {
  const parts = []
  if (p.samples) parts.push(plural(p.samples, 'process sample'))
  if (p.busiest) parts.push(`busiest ${p.busiest.label} ${p.busiest.cpu}%`)
  if (p.largest) parts.push(`largest ${p.largest.label} ${fmtInt(Math.round(p.largest.mb))} MB`)
  if (p.storms) parts.push(plural(p.storms, 'storm'))
  if (p.growths) parts.push(plural(p.growths, 'memory growth'))
  if (p.busy) parts.push(plural(p.busy, 'busy process', 'busy processes'))
  return parts.join(' · ')
}

// --- summarising ----------------------------------------------------------------------

/** Counts over a selected stream (REQ-049 AC7). */
export function summarize(ctx, items, o, { keyOf } = {}) {
  const s = {
    incidents: 0, cancellations: 0, incidentFps: new Map(), events: 0, byLevel: { debug: 0, info: 0, warn: 0, error: 0 }, flags: 0, crashes: 0, unknown: 0, unknownKinds: {},
    first: null, last: null, days: new Map(), runs: new Map(), sessions: new Set(), workers: new Set(), fps: new Map(), offsets: new Set(), chunks: new Map(),
    marked: new Map(), markedIds: new Set(), // finding id → marked events here; the marked event ids here
    performance: { samples: 0, busiest: null, largest: null, storms: 0, growths: 0, busy: 0 }, // REQ-073, REQ-074: one summary line, never every sample
  }
  for (const x of items) {
    const { e, t, journal } = x
    const incident = e.level === 'error' && !x.run.secondary.has(e.id)
    const cancellation = e.kind === 'user.abort'
    if (incident) {
      s.incidents += e.data?.repeats ?? 1
      const fp = reviewFingerprint(e)
      if (fp) {
        const f = s.incidentFps.get(fp) ?? { fp, kind: e.kind, occurrences: 0 }
        f.occurrences += e.data?.repeats ?? 1
        s.incidentFps.set(fp, f)
      }
    }
    if (cancellation) s.cancellations++
    s.events++
    tallyPerformance(s.performance, e)
    s.byLevel[e.level] = (s.byLevel[e.level] ?? 0) + 1
    if (s.first == null || t < s.first) s.first = t
    if (s.last == null || t > s.last) s.last = t
    s.offsets.add(o.zone.offset(t))
    const known = KNOWN_KINDS.has(e.kind) && e.v === SCHEMA_VERSION
    if (!known) { s.unknown++; s.unknownKinds[e.kind] = (s.unknownKinds[e.kind] ?? 0) + 1 }
    const isFlag = e.kind === 'user.flag'
    const isCrash = e.kind === 'app.crash' || e.kind === 'run.crashed'
    if (isFlag) s.flags++
    if (isCrash) s.crashes++
    const day = dayOf(o.zone, t)
    const d = s.days.get(day) ?? { events: 0, errors: 0, flags: 0, sessions: 0 }
    d.events++; if (e.level === 'error') d.errors++; if (isFlag) d.flags++; if (e.kind === 'agent.session.start') d.sessions++
    s.days.set(day, d)
    const rk = `${journal.index}|${e.run}`
    const r = s.runs.get(rk) ?? { id: e.run, status: x.run.status, journal: journal.index, computer: journal.computer, events: 0, byLevel: { debug: 0, info: 0, warn: 0, error: 0 }, toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, crashesWithPanel: 0, crashesWithoutPanel: 0, runCrashed: 0, flags: 0, lastFlagTs: null }
    r.events++; r.byLevel[e.level] = (r.byLevel[e.level] ?? 0) + 1
    if (e.kind === 'agent.tool.call') { r.toolCalls++; if (e.data?.shell) { r.bashCalls++; if (FAILED_SHELL.has(e.data.shell.outcome)) r.bashFailed++ } }
    if (e.kind === 'agent.tool.error') r.toolErrors++
    if (e.kind === 'app.crash') e.panel ? r.crashesWithPanel++ : r.crashesWithoutPanel++
    if (e.kind === 'run.crashed') r.runCrashed++
    if (isFlag) { r.flags++; if (!r.lastFlagTs || e.ts > r.lastFlagTs) r.lastFlagTs = e.ts }
    s.runs.set(rk, r)
    if (e.kind === 'agent.session.start') { s.sessions.add(e.data?.session); if (e.data?.role === 'worker') s.workers.add(e.data?.session) }
    if (e.fp) {
      const f = s.fps.get(e.fp) ?? { fp: e.fp, kind: e.kind, level: e.level, count: 0, occurrences: 0 }
      f.count++
      f.occurrences += e.data?.repeats ? e.data.repeats : 1
      s.fps.set(e.fp, f)
    }
    const marks = ctx.findings?.marks.get(e.id) ?? []
    for (const m of marks) { s.marked.set(m.id, (s.marked.get(m.id) ?? 0) + 1); s.markedIds.add(e.id) }
    if (keyOf) {
      const k = keyOf(x)
      const c = s.chunks.get(k) ?? { incidents: 0, cancellations: 0, events: 0, errors: 0, flags: 0, unknown: 0, first: t, last: t, runs: new Set(), marked: new Map(), markedIds: new Set() }
      if (incident) c.incidents += e.data?.repeats ?? 1
      if (cancellation) c.cancellations++
      c.events++; if (e.level === 'error') c.errors++; if (isFlag) c.flags++; if (!known) c.unknown++; c.runs.add(rk); if (t < c.first) c.first = t; if (t > c.last) c.last = t
      for (const m of marks) { c.marked.set(m.id, (c.marked.get(m.id) ?? 0) + 1); c.markedIds.add(e.id) }
      s.chunks.set(k, c)
    }
  }
  return s
}

function journalLabel(j) { return `${j.computer ?? path.basename(j.dir)}${j.role === 'server' ? ' (server)' : ''}` }

const aroundText = (a) => (/m$/.test(a) ? `${a.slice(0, -1)} min either side` : `${a} events either side`)

function filterText(o, ctx) {
  const parts = []
  if (o.rangeText) parts.push(o.rangeText)
  for (const [k, v] of Object.entries(o.multi)) for (const x of v) if (k !== '--root') parts.push(`${k.slice(2)} ${k === '--workspace' ? ([...ctx.meta.wsNames.values()].find((n) => n.toLowerCase() === x.toLowerCase()) ?? x) : x}`)
  if (o.turn != null) parts.push(`turn ${o.turn}`)
  if (o.level) parts.push(o.level === 'error' ? 'errors' : 'warnings and errors')
  if (o.flags) parts.push('flags')
  if (o.aroundId) parts.push(`around ${o.aroundId} (${aroundText(o.around)})`)
  else if (o.window) parts.push(`around each match (${aroundText(o.around)})`)
  return parts.length ? parts.join(' · ') : 'none'
}

const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const plural = (n, one, many = one + 's') => `${fmtInt(n)} ${n === 1 ? one : many}`

function zoneText(o, s) {
  if (o.zone.name === 'utc') return 'times are UTC'
  const offs = [...s.offsets].sort((a, b) => a - b)
  if (!offs.length) offs.push(o.zone.offset(0))
  return `times are ${o.zone.name === 'local' ? 'local' : 'at'} (${offs.map(offsetLabel).join(', ')})`
}

export function renderSummary(ctx, s, o) {
  if (o.format === 'jsonl') {
    return JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      journals: ctx.journals.map((j) => ({ path: j.given, computer: j.computer, server: j.role === 'server', schemaVersion: j.schemaVersion, newer: j.newer, runs: j.runs.length, skipped: j.runs.reduce((n, r) => n + r.skipped.length, 0) })),
      filter: filterText(o, ctx),
      days: [...s.days].map(([day, d]) => ({ day, ...d })),
      runs: [...s.runs.values()],
      sessions: s.sessions.size, workers: s.workers.size,
      incidents: s.incidents, cancellations: s.cancellations, events: s.events, byLevel: s.byLevel, flags: s.flags, crashes: s.crashes,
      fingerprints: [...s.fps.values()].sort((a, b) => b.count - a.count || (a.fp < b.fp ? -1 : 1)),
      skipped: skippedList(ctx), unknown: s.unknown, unknownKinds: s.unknownKinds,
      findings: (ctx.findings?.list ?? []).map((f) => findingRecord(ctx, o, f).finding),
      ...(performanceText(s.performance) ? { performance: s.performance } : {}),
    }) + '\n'
  }
  const L = []
  const days = [...s.days.keys()].sort()
  const pad = (x, n) => String(x).padEnd(n)
  const lpad = (x, n) => String(x).padStart(n)
  L.push(`${pad('Journals', 10)}${lpad(ctx.journals.length, 3)}   ${ctx.journals.map(journalLabel).join(' · ')}`)
  for (const j of ctx.journals) {
    const notes = [j.schemaVersion == null ? 'schema version not stated' : `schema ${j.schemaVersion}${j.newer ? ` (newer than this tool's ${SCHEMA_VERSION})` : ''}`, ...j.notes]
    L.push(`${' '.repeat(16)}${journalLabel(j)}: ${j.given} · ${plural(j.runs.length, 'run')} · ${notes.join(' · ')}`)
  }
  let range = '—'
  if (days.length) { const a = shortDay(days[0]), b = shortDay(days.at(-1)); range = days.length === 1 ? `${a.d} ${a.m} ${a.y}` : a.y === b.y ? `${a.d} ${a.m} – ${b.d} ${b.m} ${b.y}` : `${a.d} ${a.m} ${a.y} – ${b.d} ${b.m} ${b.y}` }
  const zoneShort = o.zone.name === 'utc' ? 'UTC' : [...s.offsets].sort((a, b) => a - b).map(offsetLabel).join(', ') || offsetLabel(o.zone.offset(0))
  L.push(`${pad('Days', 10)}${lpad(days.length, 3)}   ${range} (${zoneShort})`)
  L.push(`${pad('Runs', 10)}${lpad(s.runs.size, 3)}   Sessions ${fmtInt(s.sessions.size)} (${fmtInt(s.sessions.size - s.workers.size)} agent chats, ${plural(s.workers.size, 'worker')})`)
  L.push(`${pad('Events', 10)}${lpad(fmtInt(s.events), 3)}   raw errors ${fmtInt(s.byLevel.error)}   incidents ${s.incidents}   cancellations ${s.cancellations}   warnings ${fmtInt(s.byLevel.warn)}   flags ${fmtInt(s.flags)}   crashes ${fmtInt(s.crashes)}`)
  const runs = [...s.runs.values()]
  const sum = (f) => runs.reduce((n, r) => n + r[f], 0)
  L.push(`${pad('Tool calls', 10)}${lpad(fmtInt(sum('toolCalls')), 3)}   errors ${fmtInt(sum('toolErrors'))}   shell ${fmtInt(sum('bashCalls'))} (${fmtInt(sum('bashFailed'))} not successful)`)
  const perf = performanceText(s.performance)
  if (perf) L.push(`${pad('Performance', 16)}${perf}`)
  L.push('')
  L.push(`${pad('Day', 13)}${lpad('events', 6)}   ${lpad('errors', 6)}   ${lpad('flags', 5)}   ${lpad('sessions', 8)}`)
  for (const day of days) { const d = s.days.get(day); L.push(`${pad(day, 13)}${lpad(fmtInt(d.events), 6)}   ${lpad(d.errors, 6)}   ${lpad(d.flags, 5)}   ${lpad(d.sessions, 8)}`) }
  const errs = [...s.incidentFps.values()].sort((a, b) => b.occurrences - a.occurrences || (a.fp < b.fp ? -1 : 1)).slice(0, 8)
  L.push('')
  L.push('Most frequent errors')
  if (!errs.length) L.push('  none')
  const kw = Math.max(0, ...errs.map((f) => f.kind.length)) + 3
  const fw = Math.max(0, ...errs.map((f) => fpTail(f).length)) + 3
  for (const f of errs) L.push(`  ${pad(f.kind, kw)}${pad(fpTail(f), fw)}${lpad(fmtInt(f.occurrences), 4)}`)
  const fl = ctx.findings?.list ?? []
  L.push('')
  L.push(`Needs review    ${fl.length ? `${plural(fl.length, 'finding')}, ranked by severity × how often (the findings command gives details)` : 'nothing'}`)
  const bl = byLayerText(fl), rv = reviewCounts(ctx, fl)
  if (bl) L.push(`  by layer      ${bl}`)
  if (rv) L.push(`  review state  ${rv}`)
  const mw = Math.max(0, ...fl.map((f) => markText(f).length)) + 2
  const cat = (f) => f.type + (f.layer ? ' · ' + f.layer : '')
  const cw = Math.max(16, ...fl.map((f) => cat(f).length + 2))
  for (const f of fl) L.push(`  ${String(f.rank).padStart(2)}. ${pad(markText(f), mw)}${pad(cat(f), cw)}${lpad(fmtInt(f.occurrences), 4)}×  ${f.review ? `(${reviewLabel(f.review)}) ` : ''}${cut(f.title, 90)}`)
  const sk = skippedList(ctx)
  L.push('')
  L.push(`Skipped lines   ${sk.length ? sk.map((k) => `${k.journal} ${k.file}: line ${k.line}${k.cutOff ? ' (cut off at the end of the file)' : ''}`).join('; ') : 'none'}`)
  L.push(`Unknown events  ${s.unknown ? `${fmtInt(s.unknown)} (${Object.entries(s.unknownKinds).map(([k, n]) => `${k} ×${n}`).join(', ')})` : 'none'}`)
  for (const r of s.runs.values()) if (['running', 'unknown', 'crashed'].includes(r.status)) L.push(`Run ${shortRun(r.id)}    ${r.status}`)
  const abn = ctx.journals.flatMap((j) => j.runs.filter((r) => ['abnormal', 'crashed'].includes(r.status) && r.events && s.runs.has(`${j.index}|${r.id}`)).map((r) => `${shortRun(r.id)} on ${j.computer ?? path.basename(j.dir)} (last seq ${r.lastSeq})`))
  L.push(`Ended abnormally ${abn.length ? abn.join('; ') : 'none'}`)
  return L.join('\n') + '\n'
}

function fpTail(f) { return f.fp.startsWith(f.kind + ':') ? f.fp.slice(f.kind.length + 1).replace(/:/g, ' · ') : f.fp }

// Skipped lines of every run, or (given a selection's counts) of the runs in it.
function skippedList(ctx, s) {
  return ctx.journals.flatMap((j) => j.runs.filter((r) => !s || s.runs.has(`${j.index}|${r.id}`)).flatMap((r) => r.skipped.map((k) => ({ journal: j.computer ?? path.basename(j.dir), file: r.rel, line: k.line, cutOff: k.cutOff }))))
}

// --- describing one event ----------------------------------------------------------------

const shortRun = (id) => (id ?? '').replace(/^run_/, '').slice(-8)
const shortId = (id) => (id ?? '').replace(/^(ses|run|evt|spn)_/, '').slice(0, 8)
const cut = (s, n) => { s = String(s ?? '').replace(/\s*[\r\n]+\s*/g, ' ⏎ '); return s.length > n ? s.slice(0, n - 1) + '…' : s }

function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return null
  if (ms < 100) return `${Math.round(ms)} ms`
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  if (ms < 3600000) { const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000); return `${m} min${s ? ` ${s} s` : ''}` }
  const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000)
  return `${h} h${m ? ` ${m} min` : ''}`
}

// --- the error record (Research §5.17.2) ---------------------------------------------------

const MCP_PHASE = { connect: 'connecting', refresh: 'refreshing its sign-in', list: 'listing actions', resources: 'listing resources', 'data-source': 'serving a data source' }
const FAILURE_KINDS = new Set(['agent.tool.error', 'cli.error', 'ws.runtime.fail', 'ext.error', 'app.internal', 'mcp.server.exit', 'mcp.fail'])
// What each layer needs before a failure can be diagnosed (kinds.mjs LAYER_EVIDENCE; one of the
// alternatives must be present).
const LAYER_EVIDENCE = {
  'model-args': ['validation'], policy: ['validation'], ipc: ['exception', 'timing'], host: ['exception.stack'],
  connection: ['connection.networkCode', 'diagnostic.networkCode'], auth: ['upstream.httpStatus', 'connection.refreshFailure'],
  transport: ['upstream.httpStatus'], protocol: ['upstream.jsonrpcCode'], server: ['upstream.serverText', 'process.exitCode', 'process.signal', 'timing.timedOutSide'],
  interpretation: ['upstream.outputSchemaFailed', 'upstream.message'], 'runtime-rpc': ['exception', 'timing'], provider: ['upstream.httpStatus', 'upstream.message'],
  'tool-answer': ['upstream.message'],
}
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o)

/** Why a failure's record can't diagnose it, or null when it can. Cancellations by the person need no layer. */
export function diagnosisGap(e) {
  if (!FAILURE_KINDS.has(e.kind)) return null
  if (e.data?.code === 'aborted') return null
  const r = e.data?.error
  if (!r || typeof r !== 'object') return 'no error record (no layer)'
  if (!r.layer) return 'the record names no layer'
  const need = LAYER_EVIDENCE[r.layer]
  if (!need) return `unknown layer ${r.layer}`
  if (!need.some((p) => getPath(r, p) != null)) return `layer ${r.layer} without its evidence (${need.join(' or ')})`
  return null
}

// One line of the evidence that matters for the record's layer.
function evidenceText(r) {
  if (!r || typeof r !== 'object') return null
  const u = r.upstream ?? {}, c = r.connection ?? {}, tm = r.timing ?? {}, pr = r.process ?? {}, v = r.validation ?? {}, x = r.exception ?? {}, dg = r.diagnostic ?? {}
  const parts = [`layer ${r.layer ?? '?'}`]
  if (u.jsonrpcCode != null) parts.push(`JSON-RPC ${u.jsonrpcCode}${u.message ? ` "${u.message}"` : ''}`)
  else if (u.outputSchemaFailed) parts.push(`output schema check failed${u.message ? `: ${u.message}` : ''}`)
  if (u.httpStatus != null) parts.push(`HTTP ${u.httpStatus}`)
  if (dg.providerCode) parts.push(`provider ${dg.providerCode}`)
  if (u.serverText) parts.push(`server said "${u.serverText}"`)
  if (c.refreshTried) parts.push(`sign-in refresh failed${c.refreshFailure ? ` (${c.refreshFailure})` : ''}`)
  if (c.networkCode ?? dg.networkCode) parts.push(c.networkCode ?? dg.networkCode)
  if (pr.exitCode != null || pr.signal) { const line = pr.stderrTail?.split('\n').find((l) => l.trim()); parts.push(`exit ${pr.exitCode ?? pr.signal}${line ? `, stderr "${line}"` : ''}`) }
  if (v.argument) parts.push(`${v.argument}: ${v.rule ?? v.message ?? 'invalid'}`)
  if (x.name) parts.push(`${x.name}: ${x.message ?? ''}${x.location ? ` at ${x.location}` : ''}`)
  if (tm.timedOutSide) parts.push(`timed out in ${tm.phase ?? '?'} after ${fmtMs(tm.elapsedMs)}${tm.limitMs ? ` (limit ${fmtMs(tm.limitMs)})` : ''}, ${tm.timedOutSide} side`)
  else if (tm.phase && dg.stage === 'refresh') parts.push(`phase ${tm.phase}`)
  if (c.healthAfter && c.healthBefore && c.healthAfter !== c.healthBefore) parts.push(`health ${c.healthBefore} → ${c.healthAfter}`)
  if (r.retries?.attempt > 1) parts.push(`attempt ${r.retries.attempt}`)
  if (r.reference) parts.push(`ref ${r.reference}`)
  return parts.join(' · ')
}

// A structured description, rendered by both Markdown and HTML: parts are
// { t: text } | { code: text } | { strong: text } | { link: { text, href } } | { codeText }
function describe(x, ctx, links, o = {}) {
  const { e } = x
  const d = e.data ?? {}
  const P = []
  const t = (s) => P.push({ t: s })
  const c = (s) => P.push({ code: s })
  const b = (s) => P.push({ strong: s })
  const sep = () => P.push({ t: ' · ' })
  // A process by its type, and its extension id or page host when it has one.
  const procName = (d) => { if (d.process === 'main') t('main process'); else { t(d.process); if (d.name) { t(' '); c(d.name) } } }
  const dur = (ms) => { const f = fmtMs(ms); if (f) { sep(); t(f) } }
  // A function's place: its source file and line, and its bundle position after it when the
  // build's kept source maps resolved it (REQ-072 AC5a).
  const place = (f) => {
    const bundle = `${f.file}:${f.line}${f.col != null ? `:${f.col}` : ''}`
    const source = ctx.sourceMaps?.(x.run?.start, f.file, f.line, f.col)
    if (source) { c(`${source.file}:${source.line}`); t(' ('); c(bundle); t(') ') } else { c(bundle); t(' ') }
  }
  const entryLink = () => { const l = links.entry(e); if (l) { sep(); P.push(l) } }
  const known = KNOWN_KINDS.has(e.kind) && e.v === SCHEMA_VERSION
  if (!known) {
    t('unknown kind '); c(e.kind); t(` (v${e.v}) · ${e.level} · ${cut(e.msg, 160)}`)
    return { parts: P, error: e.level === 'error' }
  }
  switch (e.kind) {
    case 'agent.tool.call': {
      t('tool '); c(d.tool)
      const arg = firstArg(d.args)
      if (arg) t(' ' + cut(arg, 80))
      const sh = d.shell
      if (sh && sh.outcome !== 'success') { sep(); b(sh.outcome === 'failure' ? `failed, exit ${sh.exitCode}` : sh.outcome === 'timeout' ? 'timed out' : sh.outcome === 'aborted' ? 'aborted' : 'could not run') }
      else if (!d.ok) { sep(); b(d.code ? `failed \`${d.code}\`` : 'failed') }
      dur(d.ms)
      if (!d.ok && o.brief) entryLink()
      break
    }
    case 'agent.tool.error': {
      b('error'); t(' '); c(d.tool); t(` ${d.errorLevel}`)
      if (d.code) { t(' '); c(d.code) }
      const ev = evidenceText(d.error)
      if (ev) { sep(); t(ev) }
      t(`: ${cut(d.message ?? (typeof d.error === 'string' ? d.error : ''), 160)}`)
      const gap = diagnosisGap(e)
      if (gap) { sep(); b(`not enough to diagnose: ${gap}`) }
      const retry = ctx.meta.retries?.get(e.span)
      if (retry) { sep(); t(`the agent retried ${retry.tool} ${fmtMs(retry.afterMs)} later: ${retry.ok ? 'ok' : 'failed again'}`) }
      break
    }
    case 'cli.call': {
      // The command line the agent ran, from the transcript (or the journal's shortened
      // arguments in --brief); the journal itself records only the method.
      const tool = e.parent ? ctx.meta.tools.get(e.parent) : null
      const args = callArgs(ctx, o, e.ref?.session, e.ref?.toolCall ?? tool?.toolCall) ?? tool?.args
      const cmd = typeof args?.command === 'string' ? args.command : null
      t('cli ')
      if (cmd && !cmd.includes('\n') && cmd.length <= 160) { c(cmd); t(' → '); c(d.method) }
      else { c(d.method); if (cmd) t(' (the command is in the tool call above)'); else if (!e.parent) t(' · command not in the journal') }
      sep()
      if (d.code === 'ok') t('ok'); else b(`error \`${d.code}\``)
      dur(d.ms)
      if (e.tags?.includes('session-level')) t(' · session-level')
      if (e.tags?.includes('unverified-tool-call')) t(' · tool call unverified')
      if (!e.actor) t(' · no actor')
      break
    }
    case 'cli.error': {
      b('cli error'); t(' '); c(d.code)
      const ev = evidenceText(d.error)
      if (ev) { sep(); t(ev) }
      t(`: ${cut(d.message ?? (typeof d.error === 'string' ? d.error : ''), 160)}`)
      const gap = diagnosisGap(e)
      if (gap) { sep(); b(`not enough to diagnose: ${gap}`) }
      break
    }
    case 'app.internal': b('internal error'); t(` ${d.where}`); { const ev = evidenceText(d.error); if (ev) { sep(); t(ev) } } break
    case 'mcp.fail': { b('MCP failed'); t(' '); c(d.tool); t(` while ${MCP_PHASE[d.phase] ?? d.phase}`); if (d.code) { t(' '); c(d.code) } const ev = evidenceText(d.error); if (ev) { sep(); t(ev) } const gap = diagnosisGap(e); if (gap) { sep(); b(`not enough to diagnose: ${gap}`) } if (d.message) t(`: ${cut(d.message, 160)}`); break }
    case 'mcp.server.exit': b('MCP server exited'); t(' '); c(d.tool); t(` · exit ${d.exitCode ?? d.signal ?? 'none'}`); if (d.stderrTail?.trim()) t(` · stderr "${cut(d.stderrTail.split('\n').find((l) => l.trim()), 120)}"`); break
    case 'user.prompt': case 'user.steer': case 'user.follow_up':
      b('person'); t(` ${e.kind === 'user.prompt' ? 'message' : e.kind === 'user.steer' ? 'steer' : 'follow-up'}`)
      if (o.brief) t(` · ${plural(d.length ?? 0, 'char')}`)
      if (d.images) t(' · with images')
      entryLink()
      break
    case 'agent.session.rename': t(d.from === d.title ? `chat goal changed${d.by === 'auto' ? ' (automatically)' : d.by === 'agent' ? ' by the agent' : ' by the person'}` : `chat renamed “${d.from}” → “${d.title}”${d.by === 'auto' ? ' (automatic title)' : d.by === 'agent' ? ' by the agent' : ' by the person'}`); if (d.goal) t(` · goal “${d.goalFrom ?? ''}” → “${d.goal}”`); break
    case 'panel.rename': t(`panel renamed “${d.from ?? '?'}” → “${d.title}”`); if (d.goal) t(` · goal “${d.goalFrom ?? ''}” → “${d.goal}”`); break
    case 'user.abort': b('stopped by the person'); break
    case 'user.ask.answer': case 'user.ask.decline': case 'user.ask.dismiss':
      t(`question ${e.kind.split('.')[2] === 'answer' ? 'answered' : e.kind.endsWith('decline') ? 'declined' : 'dismissed'}`); dur(d.waitedMs); break
    case 'user.approval': t('approval '); c(d.tool); t(' ' + d.decision); break
    case 'user.edit': t(`the person edited a ${d.item} the agent holds`); break
    case 'user.flag': b('FLAG'); t(` "${cut(d.note, 300)}"`); if (d.via === 'cli') t(' · from the command line'); break
    case 'agent.turn': {
      const f = links.turnFigures(e)
      t(`turn end · ${plural(f.toolCalls, 'tool call')} · ${plural(f.errors, 'error')}`)
      if (f.ms != null) dur(f.ms)
      if (d.stopReason && d.stopReason !== 'stop') { sep(); t(`stop: ${d.stopReason}`) }
      break
    }
    case 'agent.session.start':
      t(`session start · ${d.role}`); if (d.name) { t(' '); c(d.name) } t(` · ${e.model ?? 'model unknown'}${d.shellCapture === 'unavailable' ? ' · shell capture unavailable' : ''}`)
      break
    case 'agent.session.end': t(`session end · ${d.reason}`); break
    case 'agent.outcome': t(`outcome ${d.outcome} · ${plural(d.toolCalls ?? 0, 'tool call')} · ${plural(Object.values(d.errors ?? {}).reduce((a, n) => a + n, 0), 'error')}${d.workers ? ` · ${plural(d.workers, 'worker')}` : ''}`); dur(d.ms); break
    case 'agent.process.exit': b('agent process exited'); t(` · exit ${d.exitCode ?? 'none'} · ${d.reason} · ${plural((d.openToolCalls ?? []).length, 'open tool call')}`); break
    case 'agent.skill.load': t('skill read '); c(d.name); t(` (${d.source}${d.again ? ', again' : ''})`); break
    case 'agent.compaction': t(`compaction · ${fmtInt(d.before)} → ${d.after == null ? '?' : fmtInt(d.after)} tokens`); break
    case 'agent.model.error': {
      // The provider text is data.message; an older line holds it in a string data.error. A
      // record in data.error (REQ-053 AC7) shows its code and layer.
      b('model error'); t(' '); c(d.code)
      const r = d.error && typeof d.error === 'object' ? d.error : null
      if (r) { sep(); t('record '); c(r.code ?? '?'); t(` · layer ${r.layer ?? '?'}`) }
      t(`: ${cut(d.message ?? (typeof d.error === 'string' ? d.error : ''), 160)}`)
      break
    }
    case 'agent.model.change': t(`${d.field} → ${d.to}`); break
    case 'agent.spawn': t('worker '); c(d.name); if (d.started) t(' started'); else { t(' '); b(`not started${d.code ? ` \`${d.code}\`` : ''}`) } break
    case 'agent.return': t('worker '); c(d.name); t(` returned · ${d.outcome}`); if (d.code) { sep(); b(`\`${d.code}\``) } break
    case 'agent.transcript.archived': t(`transcript archived (${d.reason})`); if (d.copied) { const l = links.journalPath(x, d.archive); if (l) { sep(); P.push(l) } } else { sep(); b(`not copied: ${d.failReason ?? 'unknown'}`) } break
    case 'app.crash': b('crash'); t(` ${d.process} gone · reason ${d.reason}${d.exitCode != null ? ` · exit ${d.exitCode}` : ''}`); break
    case 'app.hang': t('window not responding'); dur(d.ms); break
    case 'app.stall': {
      // The stall's length, its GC share, memory, and the three longest calls from the windows.
      t('main process stalled'); dur(d.ms); if (d.stalls > 1) t(` (the longest of ${d.stalls})`)
      if (d.gcMs > 0) { sep(); t(`GC ${fmtMs(d.gcMs)} (${Math.round((100 * d.gcMs) / d.ms)}%)`) }
      sep(); t(`heap ${d.heapMb} MB, ${d.rssMb} MB in use`)
      const calls = Array.isArray(d.ipc) ? d.ipc : []
      sep()
      if (!calls.length) t('no calls')
      else {
        t('calls ')
        calls.slice(0, 3).forEach((call, i) => { if (i) t(', '); c(call.channel); t(` ${fmtMs(call.ms)}${call.running ? ' running' : ''}`) })
        if (calls.length > 3) t(`, +${calls.length - 3} more`)
      }
      break
    }
    case 'app.slowframe': {
      // Slow frames (a window) or stalls (main): counts, layout, the longest scripts, what was on screen.
      const window = d.process === 'window'
      t(`${window ? 'window' : 'main process'} slow · ${plural(d.frames, window ? 'frame' : 'stall')}, ${fmtMs(d.totalMs)}, longest ${fmtMs(d.longestMs)}`)
      if (d.layoutMs > 0) { sep(); t(`layout ${fmtMs(d.layoutMs)}`) }
      const scripts = Array.isArray(d.scripts) ? d.scripts : []
      if (scripts.length) { sep(); scripts.slice(0, 3).forEach((s, i) => { if (i) t(', '); c(s.file); t(` ${s.fn} ${fmtMs(s.ms)}`) }); if (scripts.length > 3) t(`, +${scripts.length - 3} more`) }
      const panels = d.panels && typeof d.panels === 'object' ? Object.entries(d.panels) : []
      if (panels.length) { sep(); t(`on screen ${panels.map(([type, n]) => `${type} ${n}`).join(', ')}`) }
      break
    }
    case 'app.profile': {
      // A short CPU profile: what started it, then the functions with the most self time.
      t(`CPU profile of the ${d.process === 'main' ? 'main process' : d.process} (${d.trigger}) · ${(d.ms / 1000).toFixed(1)} s, ${d.samples} samples`)
      if (d.cause) { sep(); t('for '); c(d.cause) }
      const top = Array.isArray(d.top) ? d.top : []
      if (top.length) {
        sep()
        top.slice(0, 3).forEach((f, i) => { if (i) t(', '); t(`${f.fn} `); if (f.file) place(f); t(`${f.pct}%`) })
        if (top.length > 3) t(`, +${top.length - 3} more`)
      }
      if (d.file) { const l = links.journalPath(x, `evidence/${d.file}`); if (l) { sep(); P.push(l) } }
      break
    }
    case 'perf.evidence': {
      // A flag's last minute of lag: slow frames and stalls, the longest, then counters and samples.
      const frames = Array.isArray(d.frames) ? d.frames : []
      const windows = frames.filter((f) => f.process === 'window').length
      t('lag evidence for flag '); c(d.flag)
      sep(); t(`${plural(windows, 'slow frame')}, ${plural(frames.length - windows, 'stall')} in the last minute`)
      const longest = frames.reduce((a, f) => (!a || f.ms > a.ms ? f : a), null)
      if (longest) { sep(); t(`longest ${fmtMs(longest.ms)}`); if (longest.fn) t(` ${longest.fn}`); if (longest.file) { t(' '); c(longest.file) } }
      sep(); t(`${plural((d.counters ?? []).length, 'counter')}, ${plural((d.perf ?? []).length, 'process sample')}`)
      const most = (d.counters ?? []).reduce((a, k) => (!a || k.count > a.count ? k : a), null)
      if (most) { sep(); t(`most ${most.what} `); c(most.name); t(` ${fmtInt(most.count)}`) }
      const busiest = (d.perf ?? []).reduce((a, p) => (!a || p.cpu > a.cpu ? p : a), null)
      if (busiest) { sep(); t(`busiest ${busiest.type}${busiest.name ? ` ${busiest.name}` : ''} ${busiest.cpu}% ${fmtInt(Math.round(busiest.rssMb))} MB`) }
      if (d.dropped) { sep(); t(`${d.dropped} older dropped`) }
      break
    }
    case 'app.storm': {
      // Work repeated far too often in 10 s: what, how often, its bytes and time, and what came with it.
      t(`storm of ${d.what} `); c(d.name); t(` · ${fmtInt(d.count)} in ${fmtMs(d.windowMs)} in ${d.process}`)
      const cost = [d.bytes > 0 ? fmtSize(d.bytes) : null, d.ms > 0 ? fmtMs(d.ms) : null].filter(Boolean)
      if (cost.length) { sep(); t(cost.join(', ')) }
      const along = Array.isArray(d.alongside) ? d.alongside : []
      if (along.length) { sep(); t('alongside '); along.forEach((a, i) => { if (i) t(', '); t(`${a.what} `); c(a.name); t(` ${fmtInt(a.count)}`) }) }
      break
    }
    case 'app.perf': {
      // Every 5 minutes: the busiest processes with their CPU and memory, then what is open.
      const procs = Array.isArray(d.procs) ? d.procs : []
      t(`processes · ${procs.slice(0, 3).map((p) => `${p.type}${p.name ? ` ${p.name}` : ''} ${p.cpu}% ${fmtInt(Math.round(p.rssMb))} MB`).join(', ')}${procs.length > 3 ? `, +${procs.length - 3} more` : ''}`)
      const n = d.counts ?? {}
      const panels = Object.values(n.panels ?? {}).reduce((a, b) => a + b, 0)
      sep(); t([plural(n.windows ?? 0, 'window'), plural(panels, 'panel'), plural(n.terminals ?? 0, 'terminal'), plural(n.chats ?? 0, 'chat'), `${plural(n.agents ?? 0, 'agent')} running`, plural(n.workspaces ?? 0, 'workspace')].join(', '))
      break
    }
    case 'app.memory.growth': {
      // Memory that kept growing, then what was allocating and what the heap held.
      procName(d); t(` memory grew ${fmtInt(d.fromMb)} → ${fmtInt(d.toMb)} MB over ${fmtMs(d.overMin * 60000)}`)
      const top = Array.isArray(d.allocation?.top) ? d.allocation.top : [], types = Array.isArray(d.allocation?.types) ? d.allocation.types : []
      if (!d.allocation) { sep(); t('no allocation sample') }
      if (top.length) { sep(); t('allocating '); top.slice(0, 3).forEach((f, i) => { if (i) t(', '); t(`${f.fn} `); if (f.file) place(f); t(`${f.mb} MB`) }); if (top.length > 3) t(`, +${top.length - 3} more`) }
      if (types.length) { sep(); t('held '); types.slice(0, 3).forEach((y, i) => { if (i) t(', '); c(y.name); if (y.mb != null) t(` ${y.mb} MB`); if (y.count != null) t(` ×${fmtInt(y.count)}`) }); if (types.length > 3) t(`, +${types.length - 3} more`) }
      break
    }
    case 'app.cpu.busy': procName(d); t(` busy · ${d.cpu}% of a core for ${fmtMs(d.ms)}`); break
    case 'run.start': t(`run start · ${d.build} · CoOperate ${d.version} · Pi ${d.pi}`); break
    case 'run.end': t(`run end · ${d.reason}`); break
    case 'run.crashed': b('previous run ended abnormally'); t(` · run ${shortRun(d.prevRun)} · last seq ${d.lastSeq}${d.cutOff ? ' · its last line was cut off' : ''}`); break
    case 'journal.gap': b('journal gap'); t(` · ${plural(d.missed, 'event')} missed`); break
    case 'ws.open': t(`workspace open · ${d.name ?? shortId(e.ws)}${d.remote && d.remote !== 'local' ? ` (${d.remote})` : ''}`); break
    case 'ws.runtime.connect': t(`runtime connected · ${d.host} · ${d.runtimeVersion} · clock offset ${d.clockOffset == null ? 'unknown' : fmtMs(Math.abs(d.clockOffset)).replace(' s', ' s') + (d.clockOffset < 0 ? ' behind' : ' ahead')}${d.cliMarked === false ? ' · CLI calls not marked' : ''}`); break
    case 'panel.load.ok': t(`panel ${d.reload ? 'reloaded' : 'loaded'}`); dur(d.ms); break
    case 'panel.load.fail': b(`load failed \`${d.code}\``); if (d.firstLoad) t(' · first load'); break
    case 'panel.open': t(`panel open${d.title ? ` “${d.title}”` : ''}${d.server ? ' · joined' : ''}`); break
    case 'panel.close': t(`panel close${d.closedBy ? ` by ${d.closedBy}` : ''}${d.server ? ' · joined' : ''}`); break
    case 'panel.focus': t('focus'); break
    case 'panel.move': t(`moved to ${d.to}`); break
    case 'panel.takeover': t('taken over by the person'); break
    case 'panel.release': t('released to the agent'); break
    case 'panel.load.slow': t('slow load'); dur(d.ms); break
    case 'panel.render.error': b('render error'); t(`: ${cut(d.error, 160)}`); break
    case 'panel.console.error': t(`console ${d.consoleLevel} · ${d.extension}: ${cut(d.message, 140)}`); break
    case 'browser.navigate': t(`navigate ${d.host}`); break
    case 'browser.load.fail': t(`page failed ${d.host} · `); c(d.code); break
    case 'browser.bot_check': t(`bot check ${d.host}`); break
    case 'browser.restore': t(`restore ${d.host} · ${d.code} · retry ${d.attempt}`); break
    case 'browser.timeout': t(`page timed out ${d.host}`); dur(d.ms); break
    case 'browser.unresponsive': b('page not responding'); t(` ${d.host}`); break
    case 'browser.evidence': {
      // A flagged page's last 2 minutes: counts, then the most telling lines (stuck and failed
      // requests, console errors, hangs).
      const lines = (k) => (Array.isArray(d[k]) ? d[k] : [])
      const reqs = lines('requests'), stuck = reqs.filter((r) => r.pending), failed = reqs.filter((r) => !r.pending)
      const errors = lines('console').filter((m) => m.level === 'error'), warnings = lines('console').length - errors.length
      const page = lines('page')
      t(`page evidence ${d.host} for flag `); c(d.flag)
      sep(); t(`${plural(errors.length, 'console error')}, ${plural(warnings, 'warning')}`)
      sep(); t(`${plural(failed.length, 'failed request')}, ${stuck.length} stuck`)
      if (d.aborted) t(`, ${d.aborted} cancelled`)
      if (d.dropped) t(` · ${d.dropped} older lines dropped`)
      const req = (r) => `${r.host} ${r.type} ${r.pending ? `open ${fmtMs(r.ms)}` : `${r.status ?? r.error}${r.ms != null ? ` after ${fmtMs(r.ms)}` : ''}`}`
      if (stuck.length) { sep(); b('stuck'); t(` ${stuck.slice(-3).map(req).join(', ')}`) }
      if (failed.length) { sep(); b('failed'); t(` ${failed.slice(-3).map(req).join(', ')}`) }
      if (errors.length) { sep(); b('console'); t(` ${errors.slice(-2).map((m) => `"${cut(m.text, 120)}"`).join(', ')}`) }
      const hangs = page.filter((p) => p.event === 'unresponsive' || p.event === 'gone')
      if (hangs.length) { sep(); b(hangs.map((p) => (p.event === 'gone' ? `process gone (${p.reason ?? 'unknown'})` : 'not responding')).join(', ')) }
      const playing = page.filter((p) => p.event === 'play' || p.event === 'pause')
      if (playing.length) { sep(); t(`last ${playing.at(-1).event} ${fmtMs(playing.at(-1).ago)} before`) }
      // The media pipeline: its errors, then the last state it reported.
      const pipeline = lines('media')
      const broke = pipeline.filter((m) => m.kind === 'error' || (m.kind === 'message' && m.level === 'error'))
      if (broke.length) { sep(); b('media'); t(` ${broke.slice(-3).map((m) => (m.kind === 'error' ? `${m.name}${m.code != null ? ` ${m.code}` : ''}` : `"${cut(m.text, 120)}"`)).join(', ')}`) }
      const state = pipeline.filter((m) => m.kind !== 'message' && m.kind !== 'error' && /buffering|state|seek/i.test(m.name ?? '')).at(-1)
      if (state) { sep(); t(`media last ${state.name}${state.value != null ? ` ${state.value}` : ''} ${fmtMs(state.ago)} before`) }
      break
    }
    case 'term.start': t(`terminal start · ${d.shell}`); break
    case 'term.exit': t(`terminal exit ${d.exitCode ?? 'none'}`); break
    case 'term.agent.detected': t(`agent detected in terminal · ${d.agent}`); break
    case 'ext.install': t(`extension ${d.action} `); c(`${d.id}@${d.version}`); break
    case 'ext.server.exit': b('extension server exited'); t(' '); c(d.id); t(` · exit ${d.exitCode ?? 'none'}`); break
    case 'ext.error': { b('extension error'); t(' '); c(d.id); const ev = evidenceText(d.error); if (ev) { sep(); t(ev) } t(`: ${cut(d.message, 140)}`); const gap = diagnosisGap(e); if (gap) { sep(); b(`not enough to diagnose: ${gap}`) } break }
    case 'ws.close': t('workspace close'); break
    case 'ws.runtime.fail': { if (e.level === 'error') b('runtime failed'); else t('runtime disconnected'); t(' · '); c(d.code); const ev = evidenceText(d.error); if (ev) { sep(); t(ev) } const gap = diagnosisGap(e); if (gap) { sep(); b(`not enough to diagnose: ${gap}`) } break }
    case 'ws.watch.fail': t('watcher failed · '); c(d.code); break
    case 'journal.pruned': t(`journal pruned ${d.from} – ${d.to} · ${d.reason}${d.capMet === false ? ' · cap not met' : ''}`); break
    case 'app.unhandled': b('unhandled error'); t(` (${d.where}): ${cut(d.message, 140)}`); break
    case 'app.ipc.fail': b('IPC failed'); t(' '); c(d.channel); t(`: ${cut(d.error, 140)}`); break
    case 'app.update.error': b('update error'); t(`: ${cut(d.error, 140)}`); break
    case 'log.warn': case 'log.error':
      if (e.level === 'error') b(e.kind); else t(e.kind)
      t(` ${cut(d.message, 140)}`); if (d.repeats) t(` · ×${d.repeats}`); break
    default:
      if (e.level === 'error') b(e.kind); else t(e.kind)
      t(` · ${cut(e.msg, 160)}`)
  }
  if (d.repeats && !e.kind.startsWith('log.')) t(` · ×${d.repeats}`)
  return { parts: P, error: e.level === 'error' }
}

// --- transcripts ---------------------------------------------------------------------------
//
// The journal holds pointers (Research §6.8 item 4): a session's transcript path, and on each
// event `ref.entry` / `ref.toolCall`. The tool reads Pi's session file and puts the exchange
// back in place, in full. Each block of the transcript has one owner event:
//   1. by tool-call id (a call's arguments and its result → its agent.tool.call),
//   2. by entry id (a message → the event whose ref.entry names it),
//   3. by position: a block no event names is shown with the next block that has an owner
//      (or, at the end of the file, with the session's last event).
// Timestamps are never used to place a block: they are on the host's clock, which can be
// skewed (a remote runtime) or jump (the laptop's clock went back 90 s).

function mapPath(p, o) {
  for (const r of o.roots ?? []) if (p === r.from || p.startsWith(r.from + '/')) return path.resolve(r.to) + p.slice(r.from.length)
  return expandHome(p)
}

function readTranscriptFile(fsx, file) {
  const entries = []
  let header = null, bad = 0
  for (const l of readLines(fsx, file)) {
    if (!l.text.trim()) continue
    let x
    try { x = JSON.parse(l.text) } catch { bad++; continue }
    if (!header && x?.type === 'session') header = x
    else entries.push(x)
  }
  return { header, entries, bad }
}

// Where a session's transcript is, and why not when it can't be read.
function locateTranscript(ctx, sid, o) {
  const fsx = ctx.fs
  const s = ctx.meta.sessions.get(sid)
  if (!s) return { problem: 'its session started outside these journals' }
  const want = sid.replace(/^ses_/, '')
  // A file that doesn't parse (no session header read, some line not JSON).
  const unparsable = (t) => !t.header && t.bad > 0
  const inFolder = (shown, n) => `${shown.replace(/\/?$/, '/')}${n}`
  const pickFile = (dir) => {
    let names
    try { names = fsx.readdirSync(dir) } catch { return null }
    let broken = null
    for (const n of names.filter((n) => n.endsWith('.jsonl') && !n.endsWith('.events.jsonl')).sort()) {
      const t = readTranscriptFile(fsx, path.join(dir, n))
      if (t.header?.id === want) return { file: path.join(dir, n), ...t }
      // Pi names a session's file after the session, so an unparsable file of that name is this one's.
      if (!broken && n.includes(want) && unparsable(t)) broken = n
    }
    return { mismatch: true, broken }
  }
  if (s.archive) {
    const dir = path.join(ctx.journals[s.archive.journal].dir, s.archive.path)
    const got = fsx.existsSync(dir) ? pickFile(dir) : null
    if (got?.file) return { ...got, archived: true, shown: s.archive.path }
    if (got?.broken) return { problem: `the file at ${inFolder(s.archive.path, got.broken)} doesn't parse` }
    return { problem: `the archived copy ${s.archive.path} ${got?.mismatch ? 'holds no file of this session' : 'is missing'}` }
  }
  const rec = s.transcript
  if (!rec) return { problem: 'the journal recorded no transcript path' }
  const mapped = mapPath(rec, o)
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(mapped)) {
    const host = /^[^:]+:\/\/([^/]+)/.exec(mapped)?.[1] ?? 'another computer'
    return { problem: `it is on ${host}, which only CoOperate's runtime can reach (copy it here and pass --root)`, recorded: rec }
  }
  if (!fsx.existsSync(mapped)) {
    if (s.archiveFailed) return { problem: `the chat was deleted and its copy into archive/ failed (${s.archiveFailed.failReason})`, recorded: rec }
    return { problem: `nothing is at ${rec}${mapped !== rec ? ` (looked in ${mapped})` : ''}; if it is on another computer, pass --root <path>=<folder>`, recorded: rec }
  }
  if (fsx.statSync(mapped).isDirectory()) {
    const got = pickFile(mapped)
    if (got?.file) return { ...got, shown: rec }
    if (got?.broken) return { problem: `the file at ${inFolder(rec, got.broken)} doesn't parse`, recorded: rec }
    return { problem: `the folder ${rec} holds no transcript of this session`, recorded: rec }
  }
  const t = readTranscriptFile(fsx, mapped)
  if (unparsable(t)) return { problem: `the file at ${rec} doesn't parse`, recorded: rec }
  if (t.header?.id !== want) return { problem: `the file at ${rec} is another chat's transcript (session ${t.header?.id ?? 'unknown'})`, recorded: rec }
  return { file: mapped, ...t, shown: rec }
}

function textOf(content) {
  if (typeof content === 'string') return { text: content, images: [] }
  const parts = [], images = []
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b?.type === 'image') images.push({ mimeType: b.mimeType, bytes: Math.floor(String(b.data ?? '').length * 3 / 4) })
  }
  return { text: parts.join(''), images }
}

// The blocks of a transcript, in file order, each with its owner event and slot ('open': with
// a tool call's opening line; 'main': with the event's own line).
function transcriptBlocks(ctx, sid, t) {
  const meta = ctx.meta
  const blocks = []
  const push = (b) => blocks.push(b)
  for (const en of t.entries) {
    const id = en?.id
    if (en?.type === 'message') {
      const m = en.message ?? {}
      if (m.role === 'user') { const { text, images } = textOf(m.content); push({ entry: id, role: 'person', text, images }) }
      else if (m.role === 'assistant') {
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type === 'thinking' && b.thinking) push({ entry: id, role: 'thinking', text: b.thinking, redacted: !!b.redacted })
          else if (b?.type === 'text' && b.text) push({ entry: id, role: 'agent', text: b.text })
          else if (b?.type === 'toolCall') push({ entry: id, role: 'call', toolCall: b.id, name: b.name, args: b.arguments ?? {} })
        }
        if (m.stopReason === 'error' && m.errorMessage) push({ entry: id, role: 'model-error', text: m.errorMessage })
      } else if (m.role === 'toolResult') { const { text, images } = textOf(m.content); push({ entry: id, role: 'result', toolCall: m.toolCallId, name: m.toolName, text, images, isError: !!m.isError, outcome: m.details?.externalTool?.outcome ?? null }) }
      else if (m.role === 'bashExecution') push({ entry: id, role: 'person-shell', text: `$ ${m.command ?? ''}\n${m.output ?? ''}`, exitCode: m.exitCode })
    } else if (en?.type === 'compaction') push({ entry: id, role: 'compaction', text: en.summary ?? '' })
    else if (en?.type === 'branch_summary') push({ entry: id, role: 'branch-summary', text: en.summary ?? '' })
    else if (en?.type === 'custom_message') { const { text } = textOf(en.content); push({ entry: id, role: 'context', text, quiet: true }) }
    // session_info (title), model and thinking-level changes, labels, usage, custom state and
    // context edits are not the exchange; the journal's own events show title and model.
  }
  for (const b of blocks) {
    b.owner = (b.toolCall && meta.callOwner.get(`${sid}|${b.toolCall}`)) || meta.entryOwner.get(`${sid}|${b.entry}`) || null
    b.slot = b.role === 'call' ? 'open' : 'main'
  }
  let next = null
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.owner) next = b
    else if (next) { b.owner = next.owner; b.slot = next.slot; b.positional = true }
    else { b.owner = meta.lastOfSession.get(sid) ?? null; b.slot = 'main'; b.positional = true; b.trailing = true }
  }
  return blocks
}

// The conversation of one session, loaded when an event first needs it and dropped after the
// session's last event (memory stays at one transcript per open session).
function conversation(ctx, sid, o) {
  ctx.tx ??= new Map()
  let c = ctx.tx.get(sid)
  if (c) return c
  const loc = locateTranscript(ctx, sid, o)
  c = { sid, loc, byOwner: new Map(), ids: new Set(), shown: new Set() }
  if (loc.entries) {
    for (const en of loc.entries) if (en?.id) c.ids.add(en.id)
    for (const b of transcriptBlocks(ctx, sid, loc)) {
      if (!b.owner) continue
      let g = c.byOwner.get(b.owner)
      if (!g) c.byOwner.set(b.owner, (g = { open: [], main: [] }))
      g[b.slot].push(b)
    }
  }
  ctx.tx.set(sid, c)
  return c
}

// The release waits for the next event, so a chunk writer can still write this event again.
function releaseConversation(ctx, e) {
  flushRelease(ctx)
  const sid = e.ref?.session ?? (e.kind === 'agent.session.start' ? e.data?.session : null)
  if (sid && ctx.tx?.has(sid) && ctx.meta.lastOfSession.get(sid) === e.id) ctx.pendingRelease = sid
}
function flushRelease(ctx) { if (ctx.pendingRelease) { ctx.tx?.delete(ctx.pendingRelease); ctx.pendingRelease = null } }

// The blocks to show at an event: { blocks, note } where note says when the transcript can't
// be read, or the entry the event names isn't in it.
function blocksAt(ctx, o, e, slot) {
  if (o.brief) return { blocks: [] }
  const sid = e.ref?.session
  if (!sid || !ctx.meta.sessions.has(sid)) return { blocks: [] }
  const c = conversation(ctx, sid, o)
  const g = c.byOwner.get(e.id)
  const pick = (list) => list.filter((b) => !c.shown.has(b) && (c.shown.add(b), ctx.shownLog?.push([c, b]), true))
  const blocks = g ? (slot === 'all' ? [...pick(g.open), ...pick(g.main)] : pick(g[slot])) : []
  let note = null
  if (c.loc.entries && e.ref?.entry && !c.ids.has(e.ref.entry) && slot !== 'open') note = `entry ${e.ref.entry} is not in the transcript`
  return { blocks, note, conv: c }
}

// A tool call's arguments as the agent sent them, from the transcript (for a CLI call's line).
function callArgs(ctx, o, sid, toolCall) {
  if (o.brief || !sid || !toolCall || !ctx.meta.sessions.has(sid)) return null
  const c = conversation(ctx, sid, o)
  const owner = ctx.meta.callOwner.get(`${sid}|${toolCall}`)
  const g = owner && c.byOwner.get(owner)
  return g?.open.find((b) => b.role === 'call' && b.toolCall === toolCall)?.args ?? null
}

// --- findings ("Needs review") ---------------------------------------------------------------
//
// Research §6.8 item 9 and §6.5. Deterministic: the same journals give the same findings.
// Two sources:
//   by problem   every warn/error event with a fingerprint (the index's fingerprint, so
//                counts agree with index/fingerprints.jsonl), and every flag;
//   by pattern   no error needed: the detectors below, with their thresholds stated.
// Ranked by severity × frequency: weight × (1 + log2(occurrences)).

// The detectors' thresholds, in one place (the rules below state them in words).
// Terminal calls that a terminal_type between them makes part of normal use, not a repeat (REQ-067).
const TERMINAL_LOOP = new Set(['terminal_read', 'terminal_press'])
export const LIMITS = { repeatCalls: 3, repeatWindowMs: 600000, correctionMs: 15000, panelReopenMs: 60000, rereadCalls: 20, slowToolMs: 30000, longTurnMs: 300000 }

export const PATTERNS = {
  'repeat-call': { lane: 'process', type: 'process', rule: 'the same tool with the same arguments 3 or more times in one session within 10 minutes' },
  'correction-after-tool': { lane: 'verification', type: 'user-correction', rule: 'the person steered, stopped or edited during a tool step or within 15 s after one' },
  'panel-reopened': { lane: 'action', type: 'user-correction', rule: 'a panel of the same type opened in the same workspace within 60 s of one closing' },
  'reread-after-compaction': { lane: 'conduit', type: 'context', rule: 'a file read again within 20 tool calls after a compaction, when it was read before it' },
  'slow-tool': { lane: 'action', type: 'performance', rule: 'a tool call that succeeded but took 30 s or more (not ask_user or spawn_agent, which wait on others)' },
  'long-turn': { lane: 'process', type: 'performance', rule: 'a turn that took 5 minutes or more' },
}
const SEVERITY = { critical: 16, high: 4, medium: 1, low: 0.5 }
const CRITICAL = new Set(['app.crash', 'run.crashed', 'agent.process.exit', 'ext.server.exit'])
const ENV_CODES = new Set(['missing-key', 'rate-limit', 'connection-refused', 'connection-closed', 'emfile', 'timeout', 'err-name-not-resolved'])

// The kind of problem, from kind, code and level (a fixed table; README "Findings").
const LAYER_TYPE = { 'model-args': 'tool-contract', policy: 'permission', ipc: 'internal', host: 'internal', 'runtime-rpc': 'internal', connection: 'environment', transport: 'environment', auth: 'environment', provider: 'permission', protocol: 'tool-contract', server: 'tool-contract', interpretation: 'tool-contract', 'tool-answer': 'tool-contract' }
function problemType(e, lane) {
  const d = e.data ?? {}
  const code = d.code ?? ''
  if (e.kind === 'user.flag') return 'user-report'
  if (CRITICAL.has(e.kind)) return 'crash'
  if (lane === 'guardianship') return 'permission'
  if (e.kind === 'user.abort' || (d.code === 'aborted' && e.kind !== 'agent.model.error')) return 'user-correction'
  // A failure with an error record: its layer says where it broke (§5.17).
  const layer = d.error?.layer
  if (layer) return LAYER_TYPE[layer] ?? 'tool-contract'
  if (['panel.load.slow', 'app.hang', 'app.stall', 'app.slowframe', 'app.storm', 'app.memory.growth', 'app.cpu.busy', 'browser.timeout', 'browser.unresponsive'].includes(e.kind)) return 'performance'
  if (ENV_CODES.has(code) || e.kind.startsWith('ws.') || e.kind.startsWith('browser.') || e.kind === 'agent.model.error' || d.errorLevel === 'process_exit') return 'environment'
  if (lane === 'process' || e.kind.startsWith('agent.spawn') || e.kind === 'agent.return') return 'process'
  if (e.kind.startsWith('app.') || e.kind.startsWith('log.') || e.kind.startsWith('journal.')) return 'internal'
  return 'tool-contract'
}

const slug = (key) => 'f-' + key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

function codeOf(e, fp) {
  const d = e.data ?? {}
  if (d.code) return d.code
  if (d.error?.code) return d.error.code
  if (d.process) return d.process
  if (e.kind === 'agent.process.exit' && d.exitCode != null) return `exit-${d.exitCode}`
  const tail = fp.split(':').slice(1).join(':').split(':').at(-1)
  return tail && tail !== 'any' ? tail : e.kind.split('.').slice(1).join('.')
}

/**
 * Findings over the scoped stream (time, run, computer, workspace, session, worker, panel; the
 * match filters don't apply: a pattern needs its neighbours). Returns { list, marks } where
 * marks maps an event id to the findings it belongs to.
 */
export function detectFindings(ctx, o) {
  const scopeOnly = { ...o, hasMatch: false, window: null, aroundId: null, flags: false, level: null, multi: { ...o.multi, '--kind': [], '--lane': [], '--finding': [], '--layer': [] } }
  const byKey = new Map()
  const marks = new Map()
  const owners = new Map() // mark → its finding, so ids can be made unique after ranking
  const links = makeLinks(ctx, o, process.cwd())
  const add = (key, base, x, eventIds, occurrences = 1) => {
    let f = byKey.get(key)
    if (!f) byKey.set(key, (f = { key, id: slug(key), ...base, instances: [], events: [], occurrences: 0, first: x.t, last: x.t, versions: new Set() }))
    f.instances.push({ events: eventIds, t: x.t })
    for (const id of eventIds) if (!f.events.includes(id)) f.events.push(id)
    f.occurrences += occurrences
    if (x.t < f.first) f.first = x.t
    if (x.t > f.last) f.last = x.t
    const v = x.run?.start?.version
    if (v) f.versions.add(v)
    for (const id of eventIds) { let m = marks.get(id); if (!m) marks.set(id, (m = [])); if (!m.some((y) => owners.get(y) === f)) { const mark = { id: f.id, tag: f.tag, label: f.label }; owners.set(mark, f); m.push(mark) } }
  }
  // An event that belongs to a finding without being an instance of it (evidence, profiles).
  const attach = (f, id) => {
    if (!f.events.includes(id)) { f.events.push(id); f.instances.at(-1).events.push(id) }
    let m = marks.get(id); if (!m) marks.set(id, (m = []))
    if (!m.some((y) => owners.get(y) === f)) { const mark = { id: f.id, tag: f.tag, label: f.label }; owners.set(mark, f); m.push(mark) }
  }
  const sessions = new Map() // session → { reads, compaction: { x, left, before }, lastTool }
  const sess = (sid) => { let s = sessions.get(sid); if (!s) sessions.set(sid, (s = { reads: new Set(), compaction: null, lastTool: null })); return s }
  const closed = new Map() // `${ws}|${type}` → x of the last panel.close
  for (const x of selectEvents(ctx, scopeOnly)) {
    const { e } = x
    if (!(KNOWN_KINDS.has(e.kind) && e.v === SCHEMA_VERSION)) continue
    const d = e.data ?? {}
    const lane = laneOf(e, x.journal) ?? 'none'
    const fp = reviewFingerprint(e)
    const related = x.run.related.get(e.id)
    if (x.run.secondary.has(e.id)) continue
    // By problem.
    if (e.kind === 'user.flag') {
      const first = String(d.note ?? '').split('\n')[0]
      add(`flag:${e.id}`, { tag: 'FLAG', label: '', title: `Flag: "${first.length > 120 ? first.slice(0, 119) + '…' : first}"`, lane, kind: e.kind, code: null, severity: 'high', type: 'user-report', fp: null }, x, [e.id])
    } else if ((e.kind === 'browser.evidence' || e.kind === 'perf.evidence') && byKey.has(`flag:${d.flag}`)) {
      // A flag's page or lag evidence is one of its flag's events, not a finding of its own (REQ-070, REQ-075).
      attach(byKey.get(`flag:${d.flag}`), e.id)
    } else if (e.kind === 'app.profile' && d.cause && marks.has(d.cause)) {
      // A CPU profile goes with the findings of the event that started it: a flag or slow frames (REQ-072).
      for (const m of [...marks.get(d.cause)]) { const f = owners.get(m); if (f) attach(f, e.id) }
    } else if ((e.level === 'error' || e.level === 'warn') && e.fp) {
      const severity = CRITICAL.has(e.kind) ? 'critical' : e.level === 'error' ? 'high' : 'medium'
      const tag = severity === 'critical' ? 'CRASH' : e.level === 'error' ? 'ERROR' : 'WARN'
      add(fp, { tag, label: codeOf(e, fp), title: e.msg, lane, kind: e.kind, code: d.code ?? null, layer: d.error?.layer ?? null, evidence: d.error && typeof d.error === 'object' ? evidenceText(d.error) : null, severity, type: problemType(e, lane), fp }, x, related ? [related, e.id] : [e.id], d.repeats ?? 1)
    }
    // Not enough to diagnose: a failure whose record names no layer or lacks its evidence.
    const gap = diagnosisGap(e)
    if (gap) add(`pattern:not-enough-to-diagnose:${e.kind}`, { tag: 'PATTERN', label: 'not-enough-to-diagnose', title: `\`${e.kind}\` failures without enough recorded to diagnose them (first: ${gap})`, lane, kind: e.kind, code: null, layer: d.error?.layer ?? null, severity: 'medium', type: 'diagnosis-gap', fp: null, rule: 'a failure whose error record names no layer, or lacks the evidence that layer needs (§5.17)' }, x, [e.id])
    // By pattern.
    const sid = e.ref?.session
    const pattern = (name, detail, x2, ids, title) => add(`pattern:${name}${detail ? ':' + detail : ''}`, { tag: 'PATTERN', label: name, title, lane: PATTERNS[name].lane, kind: null, code: null, severity: 'low', type: PATTERNS[name].type, fp: null, rule: PATTERNS[name].rule }, x2, ids)
    if (e.kind === 'agent.tool.call' && sid) {
      const s = sess(sid)
      if (s.compaction && s.compaction.left > 0) {
        s.compaction.left--
        const p = d.args?.path
        if (d.tool === 'read' && p && s.compaction.before.has(p)) pattern('reread-after-compaction', d.tool, x, [s.compaction.x.e.id, e.id], `\`${d.tool}\` of ${p} again after a compaction (it was read before)`)
      }
      if (d.tool === 'read' && d.args?.path) s.reads.add(d.args.path)
      if (d.ok && d.ms >= LIMITS.slowToolMs && d.tool !== 'ask_user' && d.tool !== 'spawn_agent') pattern('slow-tool', d.tool, x, [e.id], `\`${d.tool}\` took ${fmtMs(d.ms)}${d.args?.command ? `: ${d.args.command}` : ''}`)
      s.lastTool = x
    }
    if (e.kind === 'agent.compaction' && sid) { const s = sess(sid); s.compaction = { x, left: LIMITS.rereadCalls, before: new Set(s.reads) } }
    if ((e.kind === 'user.steer' || e.kind === 'user.abort' || e.kind === 'user.edit') && sid) {
      const s = sess(sid)
      const during = [...ctx.meta.tools.values()].find((tl) => tl.session === sid && tl.journal === x.journal.index && Date.parse(tl.ts) - (tl.ms ?? 0) <= Date.parse(e.ts) && Date.parse(e.ts) <= Date.parse(tl.ts))
      const after = s.lastTool && x.t - s.lastTool.t <= LIMITS.correctionMs ? s.lastTool : null
      if (during || after) {
        const what = e.kind === 'user.steer' ? 'steered' : e.kind === 'user.abort' ? 'stopped the agent' : `edited a ${d.item ?? 'item'} the agent holds`
        const tool = during ? during.tool : after.e.data.tool
        pattern('correction-after-tool', e.kind.split('.')[1], x, [...(during ? [during.id] : [after.e.id]), e.id], `The person ${what} ${during ? 'during' : 'right after'} \`${tool}\``)
      }
    }
    if (e.kind === 'panel.close' && e.ws) closed.set(`${e.ws}|${d.type}`, x)
    if (e.kind === 'panel.open' && e.ws) {
      const c = closed.get(`${e.ws}|${d.type}`)
      if (c && x.t - c.t <= LIMITS.panelReopenMs) { pattern('panel-reopened', d.type, x, [c.e.id, e.id], `${/^[AEIOU]/i.test(PANEL_LABELS[d.type] ?? d.type) ? "An" : "A"} ${PANEL_LABELS[d.type] ?? d.type} panel opened again ${fmtMs(x.t - c.t)} after one closed`); closed.delete(`${e.ws}|${d.type}`) }
    }
    if (e.kind === 'agent.turn') {
      const f = links.turnFigures(e)
      if (f.ms != null && f.ms >= LIMITS.longTurnMs) pattern('long-turn', null, x, [e.id], `Turn ${d.turn} took ${fmtMs(f.ms)} (${plural(f.toolCalls, 'tool call')})`)
    }
  }
  // Repeated identical calls: a second pass groups each session's calls by tool and
  // arguments; a group is cut where 10 minutes pass since its first call. Driving a terminal
  // is type, Enter, read, over and over: a terminal_read or terminal_press group is also cut
  // where the session typed into the terminal since its last call (REQ-067).
  const grouped = new Map(), typed = new Map()
  for (const x of selectEvents(ctx, scopeOnly)) {
    const { e } = x
    if (e.kind !== 'agent.tool.call' || !e.ref?.session) continue
    const tool = e.data?.tool
    if (tool === 'terminal_type') typed.set(e.ref.session, (typed.get(e.ref.session) ?? 0) + 1)
    const typedNow = TERMINAL_LOOP.has(tool) ? typed.get(e.ref.session) ?? 0 : 0
    const sig = `${e.ref.session}\u0000${tool}\u0000${JSON.stringify(e.data?.args ?? {})}`
    let g = grouped.get(sig)
    if (!g || x.t - g.at(-1)[0].t > LIMITS.repeatWindowMs || g.at(-1).typed !== typedNow) { if (!g) grouped.set(sig, (g = [])); g.push(Object.assign([], { typed: typedNow })) }
    g.at(-1).push(x)
  }
  for (const gs of grouped.values()) for (const g of gs) {
    if (g.length < LIMITS.repeatCalls) continue
    const d = g[0].e.data
    const arg = firstArg(d.args)
    add(`pattern:repeat-call:${d.tool}`, { tag: 'PATTERN', label: 'repeat-call', title: `\`${d.tool}\` called ${g.length} times with the same arguments${arg ? ` (${arg})` : ''}`, lane: PATTERNS['repeat-call'].lane, kind: null, code: null, severity: 'low', type: 'process', fp: null, rule: PATTERNS['repeat-call'].rule }, g[0], g.map((y) => y.e.id))
    const f = byKey.get(`pattern:repeat-call:${d.tool}`)
    f.last = Math.max(f.last, g.at(-1).t)
  }
  const list = [...byKey.values()]
  for (const f of list) { f.score = SEVERITY[f.severity] * (1 + Math.log2(Math.max(1, f.occurrences))); f.versions = [...f.versions].sort() }
  list.sort((a, b) => b.score - a.score || SEVERITY[b.severity] - SEVERITY[a.severity] || a.first - b.first || (a.key < b.key ? -1 : 1))
  list.forEach((f, i) => { f.rank = i + 1 })
  // Two keys can give one id (a.b, a-b): the later finding in rank order gets -2, -3 … (§5.4).
  const taken = new Set()
  for (const f of list) {
    let id = f.id
    for (let n = 2; taken.has(id); n++) id = `${f.id}-${n}`
    taken.add(id)
    f.id = id
  }
  for (const [mark, f] of owners) mark.id = f.id
  return { list, marks, byId: new Map(list.map((f) => [f.id, f])) }
}

// The rules, listed under --findings so a reader knows what was looked for.
function findingRulesMd() {
  return ['\n## How findings are found\n\n', '- By problem: every warning or error with a fingerprint (the same fingerprints as `index/fingerprints.jsonl`), and every flag.\n',
    ...Object.entries(PATTERNS).map(([k, p]) => `- \`${k}\`: ${mdEsc(p.rule)}.\n`),
    '- `not-enough-to-diagnose`: a failure (tool, CLI, runtime, extension, internal, MCP server exit) whose error record names no layer, or lacks the evidence its layer needs.\n',
    '- Ranked by severity (critical 16, high 4, medium 1, low 0.5) × (1 + log2 of how often); a crash outranks any flood of warnings.\n']
}

// The command that opens a finding's context, as this tool was run.
function openCommand(ctx, o, id, n = 20) {
  const q = (a) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)
  const parts = [...(o.prog ?? ['node', 'journal.mjs']), 'around', id, String(n), ...(o.implicitJournal ? [] : o.journals), ...(o.roots ?? []).flatMap((r) => ['--root', `${r.from}=${r.to}`]), ...(o.tz !== 'local' ? ['--tz', o.tz] : []), ...(o.brief ? ['--brief'] : [])]
  return parts.map(q).join(' ')
}

// --- context (headings) -----------------------------------------------------------------

function contextOf(x, ctx) {
  const { e, journal } = x
  const meta = ctx.meta
  const sid = sessionOf(e, meta)
  const s = sid ? meta.sessions.get(sid) : null
  if (s) {
    const tsp = turnOf(e, meta)
    return { runKey: `${s.journal}|${s.run}`, group: `s:${sid}`, session: s, turn: tsp, foreign: s.journal !== journal.index }
  }
  const runKey = `${journal.index}|${e.run}`
  if (e.panel) return { runKey, group: `p:${e.panel}`, panel: e.panel }
  return { runKey, group: 'app' }
}

function runInfo(ctx, runKey) {
  const [ji, id] = runKey.split('|')
  const j = ctx.journals[Number(ji)]
  return { j, r: j.runs.find((r) => r.id === id) }
}

// The title of a chat or panel at a moment: the last one recorded at or before it (the journal
// records the title at open and at each rename), so a heading names what the person saw then.
// The goal at a point: the session's goal at start, replaced by any rename that changed it.
function goalAt(ctx, key, t, first) {
  let cur = first
  for (const x of ctx.meta.titles.get(key) ?? []) { if (x.ms - (ctx.clockOffsets?.[x.journal] ?? 0) <= t) { if (x.goal) cur = x.goal } else break }
  return cur
}
function titleAt(ctx, key, t) {
  const list = ctx.meta.titles.get(key)
  if (!list?.length) return null
  let cur = list[0].title
  for (const x of list) { if (x.ms - (ctx.clockOffsets?.[x.journal] ?? 0) <= t) cur = x.title; else break }
  return cur
}

function makeLinks(ctx, o, base) {
  base = realOrNearest(base, nodeFs)
  const rel = (abs) => { let r = path.relative(base, abs).split(path.sep).join('/'); if (!r.startsWith('.')) r = r || '.'; return encodeURI(r) }
  const transcriptOf = (sid) => {
    const s = ctx.meta.sessions.get(sid)
    if (!s) return null
    if (s.archive) return { href: rel(path.join(ctx.journals[s.archive.journal].dir, s.archive.path)), text: s.archive.path, archived: true }
    if (!s.transcript) return null
    const mapped = mapPath(s.transcript, o)
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(mapped)) return { locator: s.transcript }
    return { href: path.isAbsolute(mapped) ? rel(mapped) : encodeURI(mapped), text: s.transcript }
  }
  return {
    transcriptOf,
    entry(e) {
      const sid = e.ref?.session
      const id = e.ref?.entry
      if (!sid || !id) return null
      const tr = transcriptOf(sid)
      if (!tr) return { t: `entry ${id}` }
      if (tr.locator) return { codeText: `entry ${id}` }
      return { link: { text: `entry ${id}`, href: tr.href } }
    },
    journalPath(x, p) { return p ? { link: { text: p, href: rel(path.join(x.journal.dir, p)) } } : null },
    rel,
    flagFile(x) { const day = x.e.ts.slice(0, 10); const fl = flagDay(ctx, x); return { link: { text: `flags/${fl ?? day}.md`, href: rel(path.join(x.journal.dir, 'flags', `${fl ?? day}.md`)) } } },
    turnFigures(e) {
      const tsp = e.span
      let toolCalls = 0, errors = 0, minMono = Infinity
      const add = (a) => { if (!a) return; toolCalls += a.toolCalls; errors += a.errors; if (a.run === e.run && a.minMono < minMono) minMono = a.minMono }
      add(ctx.meta.parentAgg.get(tsp))
      for (const span of ctx.meta.children.get(tsp) ?? []) if (ctx.meta.tools.has(span)) { const a = ctx.meta.parentAgg.get(span); if (a) { errors += a.errors; if (a.run === e.run && a.minMono < minMono) minMono = a.minMono } }
      return { toolCalls, errors, ms: Number.isFinite(minMono) ? e.mono - minMono : null }
    },
  }
}

// The flags file a flag was appended to: the writer's day for it. The flags/ files are
// linked, not parsed (REQ-048 AC5); the day is the event's date in its run's time zone.
function flagDay(ctx, x) {
  const off = x.run.start?.tzOffset
  if (off == null) return null
  return new Date(Date.parse(x.e.ts) + off * 60000).toISOString().slice(0, 10)
}

function headingText(ctx, o, cx, kind, continued, firstT) {
  const cont = continued ? ' (continued)' : ''
  if (kind === 'run') {
    const { j, r } = runInfo(ctx, cx.runKey)
    const st = r.start ?? {}
    const started = r.startTs ? hm(o.zone, Date.parse(r.startTs) - (ctx.clockOffsets?.[j.index] ?? 0)) : '?'
    return `Run ${shortRun(r.id)} · ${j.computer ?? path.basename(j.dir)} · CoOperate ${st.version ?? '?'} (${st.commit ?? '?'}) · started ${started}${r.hasEnd ? '' : ' · ' + (r.status === 'abnormal' ? 'ended abnormally' : r.status)}${cont}`
  }
  if (kind === 'group') {
    if (cx.session) {
      const s = cx.session
      const title = titleAt(ctx, s.id, firstT) ?? s.title
      const label = s.role === 'worker' ? `Worker \`${s.name ?? '?'}\`` : `${s.role === 'attached' ? 'Attached chat' : 'Agent chat'}${title && title !== 'Attached chat' ? ` “${title}”` : ''}`
      return `${label} · ${goalAt(ctx, s.id, firstT, s.goal) || 'no goal recorded'} · session ${shortId(s.id)}${s.remote ? ' · remote' : ''}${cont}`
    }
    if (cx.panel) {
      const type = ctx.meta.panelTypes.get(cx.panel)
      const title = titleAt(ctx, cx.panel, firstT)
      return `Panel ${PANEL_LABELS[type] ?? type ?? 'unknown'}${title ? ` “${title}”` : ''} · ${shortId(cx.panel)}${cont}`
    }
    return `App${cont}`
  }
  const tm = ctx.meta.turns.get(cx.turn)
  return `Turn ${tm?.n ?? '?'} · ${hms(o.zone, firstT)}${cont}`
}

/** The heading state of one output (or chunk part). */
function makeGrouper(ctx, o) {
  const st = { runKey: null, group: null, turn: null, title: null, seen: new Set(), openCalls: new Set(), told: new Set() }
  return {
    st,
    // The headings to write before x: [{ level: 2|3|4, text, key, session }]
    enter(x, cx) {
      const H = []
      if (cx.runKey !== st.runKey) {
        const k = `r:${cx.runKey}`
        H.push({ level: 2, text: headingText(ctx, o, cx, 'run', st.seen.has(k)), key: k })
        st.seen.add(k); st.runKey = cx.runKey; st.group = null; st.turn = null
      }
      // A rename (title or goal) starts a new group heading, so every heading carries the title
      // and goal then current.
      const title = cx.session ? `${titleAt(ctx, cx.session.id, x.t)}\u0000${goalAt(ctx, cx.session.id, x.t, cx.session.goal)}` : cx.panel ? titleAt(ctx, cx.panel, x.t) : null
      if (cx.group !== st.group || (st.turn && !cx.turn) || title !== st.title) {
        const k = `g:${cx.runKey}:${cx.group}`
        H.push({ level: 3, text: headingText(ctx, o, cx, 'group', st.seen.has(k), x.t), key: k, session: cx.session })
        st.seen.add(k); st.group = cx.group; st.turn = null; st.title = title
      }
      if (cx.turn && cx.turn !== st.turn) {
        const k = `t:${cx.turn}`
        H.push({ level: 4, text: headingText(ctx, o, cx, 'turn', st.seen.has(k), x.t), key: k })
        st.seen.add(k); st.turn = cx.turn
      }
      return H
    },
    snapshot() { return { ...st, seen: new Set(st.seen), openCalls: new Set(st.openCalls), told: new Set(st.told) } },
    restore(x) { Object.assign(st, x) },
    reset() { st.runKey = null; st.group = null; st.turn = null; st.title = null; st.openCalls = new Set(); st.told = new Set() },
  }
}

// What the output says about a session's transcript under its first heading.
function transcriptLine(ctx, o, links, sid) {
  const tr = links.transcriptOf(sid)
  if (o.brief) return tr ? { tr } : null
  const c = conversation(ctx, sid, o)
  if (c.loc.problem) return { problem: c.loc.problem, tr }
  return { tr, ok: true }
}

// --- marks and findings in an output ---------------------------------------------------------

function incidentText(s) {
  return s.incidents !== s.byLevel.error || s.cancellations
    ? ` · ${plural(s.incidents, 'error incident')} · ${plural(s.cancellations, 'cancellation')}` : ''
}

function marksOf(ctx, e) { return ctx.findings?.marks.get(e.id) ?? [] }
const markText = (m) => `[${m.tag}${m.label ? ' ' + m.label : ''}]`

// The findings to list in an output: those with a marked event in it (s.marked), ranked.
function findingsIn(ctx, s) {
  if (!ctx.findings) return []
  return ctx.findings.list.filter((f) => s.marked?.has(f.id))
}

function findingFacts(ctx, o, f, here) {
  const when = f.first === f.last ? `${longDay(o.zone, f.first)} ${hms(o.zone, f.first)}` : `first ${longDay(o.zone, f.first)} ${hms(o.zone, f.first)}, last ${longDay(o.zone, f.last)} ${hms(o.zone, f.last)}`
  const times = f.instances.length === f.occurrences ? plural(f.occurrences, 'time') : `${plural(f.instances.length, 'event')}, ${fmtInt(f.occurrences)} occurrences`
  return {
    category: [f.type, `lane ${f.lane}`, ...(f.kind ? [f.kind] : []), ...(f.code ? [`code ${f.code}`] : []), ...(f.layer ? [`layer ${f.layer}`] : []), `severity ${f.severity}`],
    review: f.review ? reviewText(f.review, f.occurrences) : null,
    counts: `${times}${here != null && here !== f.events.length ? ` (${fmtInt(here)} of its ${fmtInt(f.events.length)} events here)` : ''}`,
    when,
    versions: f.versions.length ? `CoOperate ${f.versions.join(', ')}` : 'version unknown',
  }
}

const EVENTS_LISTED = 10

// "connection 3 · auth 1 · protocol 1": the failure findings by error layer (§5.17).
function byLayerText(list) {
  const n = new Map()
  for (const f of list) if (f.layer) n.set(f.layer, (n.get(f.layer) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(' · ')
}

const REVIEW_LABEL = { new: 'new', noted: 'noted', open: 'still open', fixed: 'fixed', back: 'back after a fix' }
// The short label beside a finding in the summary.
const reviewLabel = (r) => r.grown ? `${REVIEW_LABEL[r.state]}, grown: look again` : REVIEW_LABEL[r.state]
function reviewText(r, occurrences) {
  const base = REVIEW_LABEL[r.state]
  if (r.state === 'noted') return `${base} (ledger: ${r.status}${r.count !== undefined ? `, ${r.count} when noted` : ''})${r.grown ? `, grown to ${occurrences} since: look at it again` : ''}`
  if (r.state === 'back') return r.regressedIn ? `${base} (the ledger says it regressed in ${r.regressedIn})` : `${base} (fixed in ${r.fixedIn}, seen again in ${r.seenIn.join(', ')})`
  if (r.state === 'fixed') return `${base} in ${r.fixedIn} (seen only in older versions here)`
  if (r.state === 'open') return `${base} (ledger: ${r.status})`
  return base
}
function reviewCounts(ctx, list) {
  if (!ctx.ledger) return null
  const n = { new: 0, noted: 0, open: 0, fixed: 0, back: 0 }
  for (const f of list) if (f.review) n[f.review.state]++
  const grown = list.filter((f) => f.review?.grown).length
  const parts = Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${v} ${REVIEW_LABEL[k]}${k === 'noted' && grown ? ` (${grown} grown since its note)` : ''}`)
  const unseen = ctx.ledger.unseen.length
  if (unseen) parts.push(`${unseen} in the ledger not seen in this range (${ctx.ledger.unseen.map((u) => u.fingerprint).join(', ')})`)
  return parts.join(' · ') || 'nothing in the ledger'
}

function mdFindings(ctx, o, s, { all = false, title = 'Needs review' } = {}) {
  const list = all ? ctx.findings?.list ?? [] : findingsIn(ctx, s)
  const L = ['', `## ${title}`, '']
  if (!list.length) { L.push(all ? 'Nothing needs review in this range.' : 'Nothing needs review here.'); return L.join('\n') + '\n' }
  L.push(`${plural(list.length, 'finding')}${all ? ' in this range' : ' with events here'}, most important first (severity × how often). Each is marked on its events below, for example \`${markText(list[0])}\`, linked back here.`)
  const bl = byLayerText(list)
  if (bl) { L.push(''); L.push(`By layer: ${mdEsc(bl)}`) }
  const rv = reviewCounts(ctx, list)
  if (rv) { L.push(''); L.push(`Review state: ${mdEsc(rv)}`) }
  L.push('')
  for (const f of list) {
    const here = all ? null : s.marked.get(f.id)
    const ff = findingFacts(ctx, o, f, here)
    const evs = (all ? f.events : f.events.filter((id) => s.markedIds?.has(id)))
    const shown = evs.slice(0, EVENTS_LISTED)
    L.push(`${f.rank}. <a id="${f.id}"></a>**${mdEsc(markText(f))}** ${mdEsc(f.title)}  `)
    L.push(`   ${ff.category.map((c, i) => (i === 2 && f.kind ? '`' + c + '`' : mdEsc(c))).join(' · ')}  `)
    L.push(`   ${mdEsc(ff.counts)} · ${mdEsc(ff.when)} · ${mdEsc(ff.versions)}  `)
    if (f.evidence) L.push(`   evidence (first): ${mdEsc(f.evidence)}  `)
    if (ff.review) L.push(`   review: **${mdEsc(ff.review)}**  `)
    if (f.rule) L.push(`   why: ${mdEsc(f.rule)}  `)
    L.push(`   events: ${shown.map((id) => (all ? '`' + id + '`' : `[${id}](#${id})`)).join(', ')}${evs.length > shown.length ? `, and ${fmtInt(evs.length - shown.length)} more (\`--finding ${f.id}\`)` : ''}  `)
    L.push(`   open: \`${openCommand(ctx, o, f.instances[0].events.at(-1))}\``)
  }
  return L.join('\n') + '\n'
}

// --- Markdown -----------------------------------------------------------------------

const mdEsc = (s) => String(s).replace(/([\\`*_[\]<>|])/g, '\\$1')
function mdParts(parts) {
  return parts.map((p) => {
    if (p.t != null) return mdEsc(p.t)
    if (p.code != null) return '`' + String(p.code).replace(/`/g, "'") + '`'
    if (p.strong != null) return '**' + mdEsc(p.strong).replace(/\\`/g, '`') + '**'
    if (p.codeText != null) return '`' + String(p.codeText).replace(/`/g, "'") + '`'
    if (p.link) return `[${mdEsc(p.link.text)}](${p.link.href.replace(/\)/g, '%29')})`
    return ''
  }).join('')
}

// A fenced block that nothing inside can close: the fence is longer than any run of backticks
// in the text. Every line is indented to sit inside its list item.
function mdFence(text, lang, indent) {
  const runs = String(text).match(/`+/g) ?? []
  const f = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)))
  const body = String(text).split('\n').map((l) => (l ? indent + l : '')).join('\n')
  return `${indent}${f}${lang}\n${body}${text === '' ? '' : '\n'}${indent}${f}\n`
}

const ROLE_LABEL = { person: 'person', agent: 'agent', thinking: 'agent thinking', call: 'call', result: 'result', 'model-error': 'model error', 'person-shell': 'person ran a shell command', compaction: 'compaction summary', 'branch-summary': 'branch summary', context: 'context added' }

// A result's state: an error, or (an external tool's activity record) a failure the agent
// framework did not mark as an error, which the journal still counts as one.
const resultNote = (b) => (b.role !== 'result' ? '' : b.isError ? ' · error' : b.outcome && b.outcome !== 'ok' ? ` · not marked an error, but the tool's outcome is ${b.outcome}` : '')

function blockContent(b) {
  if (b.role === 'call') {
    if (b.name === 'bash' && typeof b.args?.command === 'string') {
      const { command, ...rest } = b.args
      return { text: command + (Object.keys(rest).length ? `\n# with ${JSON.stringify(rest)}` : ''), lang: 'sh' }
    }
    return { text: JSON.stringify(b.args, null, 2), lang: 'json' }
  }
  let text = b.text ?? ''
  for (const im of b.images ?? []) text += `${text ? '\n' : ''}[image ${im.mimeType}, ${fmtSize(im.bytes)}, not shown]`
  if (b.redacted) text = '[thinking redacted by the provider]'
  return { text, lang: 'text' }
}

function mdBlocks(blocks, indent, { bare } = {}) {
  const P = []
  for (const b of blocks) {
    const { text, lang } = blockContent(b)
    if (bare === b) { P.push(mdFence(text, lang, indent)); continue }
    const label = ROLE_LABEL[b.role] ?? b.role
    const extra = b.role === 'call' ? ` \`${b.name}\`` : resultNote(b)
    P.push(`${indent}- **${label}**${extra}\n`)
    P.push(mdFence(text, lang, indent + '  '))
  }
  return P
}

function headerLines(ctx, o, s, title) {
  const L = []
  const range = s.first == null ? 'no events' : `${longDay(o.zone, s.first)}, ${hm(o.zone, s.first)} – ${dayOf(o.zone, s.first) === dayOf(o.zone, s.last) ? '' : longDay(o.zone, s.last) + ', '}${hm(o.zone, s.last)}`
  L.push(`# Journal · ${title ? title + ' · ' : ''}${range}`)
  L.push('')
  L.push(`Journals: ${ctx.journals.map(journalLabel).join(' · ')}  `)
  L.push(`Filter: ${filterText(o, ctx)}  `)
  L.push(`${plural(s.events, 'event')} · ${plural(s.byLevel.error, 'error')}${incidentText(s)} · ${plural(s.flags, 'flag')}${s.unknown ? ` · ${fmtInt(s.unknown)} unknown` : ''} · ${zoneText(o, s)}${o.brief ? ' · brief: without the conversation' : ''}`)
  const notes = []
  for (const j of ctx.journals) {
    if (j.newer) notes.push(`${journalLabel(j)}'s journal is schema ${j.schemaVersion}, newer than this tool's ${SCHEMA_VERSION}: unknown events are shown as plain lines.`)
    for (const r of j.runs) if (['abnormal', 'crashed'].includes(r.status) && r.events && s.runs.has(`${j.index}|${r.id}`)) notes.push(`Run ${shortRun(r.id)} on ${j.computer ?? path.basename(j.dir)} ended abnormally (no run.end; last seq ${r.lastSeq}).`)
    if (!j.runs.length) notes.push(`${journalLabel(j)}'s journal has no run files yet.`)
  }
  for (const n of ctx.offsetNotes ?? []) notes.push(n)
  if (notes.length) { L.push(''); for (const n of notes) L.push(`> ${n}`) }
  return L
}

export function renderMarkdown(ctx, items, o, s, opts = {}) { return [...markdownPieces(ctx, items, o, s, opts)].join('') }

/** The Markdown output piece by piece (header, findings, headings, event lines), streamed. */
export function* markdownPieces(ctx, items, o, s, { base = process.cwd(), title } = {}) {
  const links = makeLinks(ctx, o, base)
  const g = makeGrouper(ctx, o)
  yield headerLines(ctx, o, s, title).join('\n') + '\n'
  if (ctx.findings) yield mdFindings(ctx, o, s)
  for (const x of items) yield* mdEventPieces(ctx, o, x, g, links)
  const tail = mdTail(ctx, s)
  if (tail) yield tail
}

function mdEventPieces(ctx, o, x, g, links) {
  const P = []
  const cx = contextOf(x, ctx)
  for (const h of g.enter(x, cx)) {
    let text = `\n${'#'.repeat(h.level)} ${mdEsc(h.text).replace(/\\`/g, '`')}\n`
    if (h.level === 3 && h.session && !g.st.told.has(h.session.id)) {
      g.st.told.add(h.session.id)
      const tl = transcriptLine(ctx, o, links, h.session.id)
      if (tl?.problem) text += `\ntranscript not readable here: ${mdEsc(tl.problem)}\n`
      else if (tl?.tr?.href) text += `\ntranscript: [${mdEsc(tl.tr.text)}](${tl.tr.href.replace(/\)/g, '%29')})${tl.tr.archived ? ' (archived copy; the chat was deleted)' : ''}\n`
      else if (tl?.tr?.locator) text += `\ntranscript: \`${tl.tr.locator}\`\n`
    }
    P.push(text)
  }
  if (P.length) P[P.length - 1] += '\n'
  const { e } = x
  // A child of a tool call arrives before the call's own line (which is written when the call
  // ends), so the call is opened with a derived line and its children indented under it.
  let indent = ''
  const tool = openingCall(x, ctx)
  if (tool) {
    indent = '  '
    if (!g.st.openCalls.has(e.parent)) {
      g.st.openCalls.add(e.parent)
      const start = Date.parse(tool.ts) - (tool.ms ?? 0) - (ctx.clockOffsets?.[x.journal.index] ?? 0)
      P.push(`- ${hms(o.zone, start)} tool \`${tool.tool}\`${tool.arg ? ' ' + mdEsc(cut(tool.arg, 80)) : ''} · running\n`)
      const owner = { id: tool.id, ref: { session: tool.session, toolCall: tool.toolCall } }
      P.push(...mdBlocks(blocksAt(ctx, o, owner, 'open').blocks, '  '))
    }
  }
  const d = describe(x, ctx, links, o)
  const marks = marksOf(ctx, e)
  let line = `${indent}- ${hms(o.zone, x.t)} ${marks.map((m) => `[${mdEsc(markText(m))}](#${m.id}) `).join('')}${mdParts(d.parts)}`
  if (x.e.v === SCHEMA_VERSION && x.journal && cx.foreign) line += ` · from ${mdEsc(x.journal.computer ?? '')}`
  if (x.jump) line += ` · _clock ${x.jump < 0 ? 'went back' : 'jumped ahead'} ${fmtMs(Math.abs(x.jump))}_`
  if (x.match) line += ' · **match**'
  const at = blocksAt(ctx, o, e, g.st.openCalls.has(e.span) ? 'main' : 'all')
  if (at.note) line += ` · ${mdEsc(at.note)}`
  if (marks.length) line += ` <a id="${e.id}"></a>`
  P.push(line + '\n')
  if (e.kind === 'user.flag' && KNOWN_KINDS.has(e.kind)) {
    const env = e.data?.envelope
    if (env?.path?.length) P.push(`${indent}  - at: ${mdEsc(crumbs(env))}\n`)
    const fl = links.flagFile(x)
    P.push(`${indent}  - ${mdParts([fl, { t: ' · ' }, { code: e.id }])}\n`)
    const el = links.entry({ ...e, ref: e.ref?.entries ? { session: e.ref.session, entry: e.ref.entries.at(-1) } : e.ref })
    if (el) P.push(`${indent}  - latest transcript ${mdParts([el])}\n`)
    if (!o.brief) { P.push(`${indent}  - **note**\n`); P.push(mdFence(e.data?.note ?? '', 'text', indent + '    ')) }
  }
  for (const r of recordBlocks(x, o)) { P.push(`${indent}  - **${r.label}**${r.link ? ' ' + mdParts([{ link: { text: r.link, href: links.rel(r.file) } }]) : ''}\n`); P.push(mdFence(r.text, 'json', indent + '    ')) }
  const bare = e.kind.startsWith('user.') && at.blocks.length === 1 && at.blocks[0].role === 'person' ? at.blocks[0] : null
  P.push(...mdBlocks(at.blocks, indent + '  ', { bare }))
  releaseConversation(ctx, e)
  return P
}

// The tool call an event runs inside, when its line comes before the call's own line.
function openingCall(x, ctx) {
  const e = x.e
  if (!e.parent || e.kind === 'agent.session.start') return null
  const tool = ctx.meta.tools.get(e.parent)
  if (!tool || x.t > Date.parse(tool.ts) - (ctx.clockOffsets?.[x.journal.index] ?? 0)) return null
  return tool
}

function crumbs(env) {
  return env.path.map((l) => (l.kind === 'message' || l.kind === 'selection' ? `${l.kind} "${cut(l.label, 60)}"` : cut(l.label, 60))).join(' › ')
}

function mdTail(ctx, s) {
  const sk = skippedList(ctx, s)
  if (!sk.length) return ''
  return `\n## Skipped lines\n\n${sk.map((k) => `- ${mdEsc(k.journal)} \`${k.file}\`: line ${k.line}${k.cutOff ? ', cut off at the end of the file' : ''}`).join('\n')}\n`
}

// --- JSONL -----------------------------------------------------------------------------

function findingRecord(ctx, o, f) {
  return { finding: { id: f.id, rank: f.rank, key: f.key, tag: f.tag, label: f.label || null, title: f.title, type: f.type, lane: f.lane, kind: f.kind, code: f.code, layer: f.layer ?? null, evidence: f.evidence ?? null, fp: f.fp, severity: f.severity, ...(f.review ? { review: f.review } : {}), score: Math.round(f.score * 1000) / 1000, events: f.events, instances: f.instances.length, occurrences: f.occurrences, first: new Date(f.first).toISOString(), last: new Date(f.last).toISOString(), versions: f.versions, ...(f.rule ? { rule: f.rule } : {}), open: openCommand(ctx, o, f.instances[0].events.at(-1)) } }
}

export function renderJsonl(ctx, items, o) { return [...jsonlPieces(ctx, items, o)].join('') }

/**
 * JSONL: first one line per finding ({"finding": …}), then one line per event in the journal's
 * own schema plus "merge" (order, journal, lane, match, clock shift) and, on marked events,
 * "marks". Event lines have "kind"; finding lines don't.
 */
export function* jsonlPieces(ctx, items, o = {}, { findings } = {}) {
  for (const f of findings ?? ctx.findings?.list ?? []) yield JSON.stringify(findingRecord(ctx, o, f)) + '\n'
  let n = 0
  for (const x of items) yield jsonlEvent(ctx, x, ++n)
}

function jsonlEvent(ctx, x, n) {
  const shift = ctx.clockOffsets?.[x.journal.index]
  const merge = { n, journal: x.journal.given, computer: x.journal.computer ?? null, lane: laneOf(x.e, x.journal), match: !!x.match, ...(shift ? { clockShiftMs: -shift } : {}) }
  const marks = marksOf(ctx, x.e)
  return JSON.stringify({ ...x.e, merge, ...(marks.length ? { marks: marks.map((m) => ({ finding: m.id, tag: m.tag, label: m.label || null })) } : {}) }) + '\n'
}

// --- HTML --------------------------------------------------------------------------------

const hEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
function hParts(parts) {
  return parts.map((p) => {
    if (p.t != null) return hEsc(p.t)
    if (p.code != null) return `<code>${hEsc(p.code)}</code>`
    if (p.strong != null) return `<strong>${hEsc(p.strong).replace(/`([^`]*)`/g, '<code>$1</code>')}</strong>`
    if (p.codeText != null) return `<code>${hEsc(p.codeText)}</code>`
    if (p.link) return `<a href="${hEsc(p.link.href)}">${hEsc(p.link.text)}</a>`
    return ''
  }).join('')
}

const CSS = `
:root{--bg:#fbfbfa;--fg:#1d1d1f;--muted:#6b6b70;--line:#e3e3e0;--err:#b3261e;--errbg:#fdecea;--flag:#8a5a00;--flagbg:#fff4d6;--pat:#3d5afe;--patbg:#eef1ff;--code:#f3f3f1;
--l-conduit:#6750a4;--l-process:#1f6feb;--l-action:#0b7a5c;--l-guardianship:#b35c00;--l-verification:#8e3a8a;--l-transparency:#5c6f00;--l-none:#a0a0a0;--l-unknown:#000}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#e8e8ea;--muted:#9a9aa0;--line:#2c2c30;--err:#ff8a80;--errbg:#3a1714;--flag:#ffd27a;--flagbg:#3a2c0c;--pat:#9fa8ff;--patbg:#1c2040;--code:#202024}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1.5rem}
h1{font-size:1.4rem;margin:0 0 .5rem}h2{font-size:1.15rem;margin:1.6rem 0 .6rem}.meta{color:var(--muted);margin:.1rem 0}.note{border-left:3px solid var(--flag);padding:.2rem .6rem;margin:.4rem 0;background:var(--flagbg)}
#needs-review ol{list-style:decimal;padding-left:1.6rem}#needs-review li{margin:.6rem 0;font-family:inherit;font-size:inherit;border-left:0}#needs-review .facts{color:var(--muted);display:block}#needs-review code.cmd{user-select:all}
details{margin:.4rem 0 .4rem .2rem;border-left:1px solid var(--line);padding-left:.8rem}summary{cursor:pointer;font-weight:600;margin:.3rem 0}
details.run>summary{font-size:1.1rem}details.turn>summary{font-weight:500;color:var(--muted)}
ol.events{list-style:none;margin:0;padding:0}ol.events>li{padding:.1rem .5rem;border-left:3px solid var(--l-none);margin:.1rem 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
li.child{margin-left:1.6rem}li.nest{border:0!important;padding:0!important;font:inherit!important}li.open{color:var(--muted);border-left-style:dotted!important}
time{color:var(--muted);margin-right:.5rem}.kind{font-size:11px;padding:0 .3rem;border-radius:3px;margin-right:.4rem;background:var(--line)}
li.lvl-error{background:var(--errbg)}li.lvl-error strong{color:var(--err)}li.flag{background:var(--flagbg)}li.flag strong{color:var(--flag)}li.match{outline:1px solid var(--muted)}li.marked.pattern{background:var(--patbg)}
a.mark{font-weight:700;text-decoration:none;margin-right:.4rem}a.mark.tag-ERROR,a.mark.tag-CRASH{color:var(--err)}a.mark.tag-FLAG{color:var(--flag)}a.mark.tag-WARN{color:var(--flag)}a.mark.tag-PATTERN{color:var(--pat)}
.k-agent{color:var(--l-process)}.k-cli{color:var(--l-action)}.k-user{color:var(--l-guardianship)}.k-panel,.k-browser,.k-term,.k-ext{color:var(--l-transparency)}.k-app,.k-log{color:var(--err)}.k-run,.k-journal,.k-ws{color:var(--muted)}
${LANES.map((l) => `ol.events>li.lane-${l}{border-left-color:var(--l-${l})}`).join('')}ol.events>li.lane-unknown{border-left-color:var(--l-unknown)}
.legend span{display:inline-block;margin-right:.8rem;padding-left:.4rem;border-left:3px solid}.crumbs,.sub,.tnote{color:var(--muted);display:block;margin-left:1.2rem}
.block{margin:.3rem 0 .3rem 1.2rem;font-family:inherit}.block>.who{font-weight:600;font-family:ui-sans-serif,system-ui,sans-serif;font-size:12px;color:var(--muted)}
.block pre{background:var(--code);margin:.15rem 0;padding:.4rem .6rem;white-space:pre-wrap;word-break:break-word;border-radius:3px}
a{color:inherit}`

// A failure's error record in full (not with --brief), and the side file it points to, which
// holds what was too large for the event (§5.17): a reply body, schema errors, a stderr tail.
function recordBlocks(x, o) {
  const e = x.e, r = e.data?.error
  if (o.brief || !FAILURE_KINDS.has(e.kind) || !r || typeof r !== 'object') return []
  const out = [{ label: 'error record', text: JSON.stringify(r, null, 2) }]
  if (r.side && x.journal) {
    const file = path.join(x.journal.dir, r.side)
    let text
    try { text = nodeFs.readFileSync(file, 'utf8'); try { text = JSON.stringify(JSON.parse(text), null, 2) } catch {} } catch { text = `(${r.side} is not in this journal)` }
    out.push({ label: 'side file', link: r.side, file, text })
  }
  return out
}

function htmlBlocks(blocks) {
  return blocks.map((b) => {
    const { text, lang } = blockContent(b)
    const who = `${ROLE_LABEL[b.role] ?? b.role}${b.role === 'call' ? ` ${b.name}` : resultNote(b)}`
    return `<div class="block role-${hEsc(b.role)}" data-entry="${hEsc(b.entry ?? '')}"${b.toolCall ? ` data-tool-call="${hEsc(b.toolCall)}"` : ''}><span class="who">${hEsc(who)}</span><pre class="lang-${lang}">${hEsc(text)}</pre></div>`
  }).join('')
}

function htmlFindings(ctx, o, s, { all = false } = {}) {
  const list = all ? ctx.findings?.list ?? [] : findingsIn(ctx, s)
  const out = [`<section id="needs-review">\n<h2>Needs review</h2>\n`]
  if (!list.length) { out.push(`<p class="meta">${all ? 'Nothing needs review in this range.' : 'Nothing needs review here.'}</p>\n</section>\n`); return out.join('') }
  out.push(`<p class="meta">${hEsc(`${plural(list.length, 'finding')}${all ? ' in this range' : ' with events here'}, most important first (severity × how often). Each is marked on its events below and linked back here.`)}</p>\n`)
  const bl = byLayerText(list), rv = reviewCounts(ctx, list)
  if (bl) out.push(`<p class="meta">By layer: ${hEsc(bl)}</p>\n`)
  if (rv) out.push(`<p class="meta">Review state: ${hEsc(rv)}</p>\n`)
  out.push('<ol>\n')
  for (const f of list) {
    const here = all ? null : s.marked.get(f.id)
    const ff = findingFacts(ctx, o, f, here)
    const evs = all ? f.events : f.events.filter((id) => s.markedIds?.has(id))
    const shown = evs.slice(0, EVENTS_LISTED)
    out.push(`<li id="${hEsc(f.id)}" value="${f.rank}" data-finding="${hEsc(f.id)}" data-tag="${hEsc(f.tag)}" data-severity="${hEsc(f.severity)}" data-type="${hEsc(f.type)}" data-lane="${hEsc(f.lane)}"${f.layer ? ` data-layer="${hEsc(f.layer)}"` : ''}${f.review ? ` data-review="${hEsc(f.review.state)}"` : ''}${f.kind ? ` data-kind="${hEsc(f.kind)}"` : ''}${f.code ? ` data-code="${hEsc(f.code)}"` : ''} data-events="${hEsc(evs.join(' '))}">`)
    out.push(`<a class="mark tag-${hEsc(f.tag)}">${hEsc(markText(f))}</a>${hEsc(f.title)}`)
    out.push(`<span class="facts">${hEsc(ff.category.join(' · '))}</span><span class="facts">${hEsc(`${ff.counts} · ${ff.when} · ${ff.versions}`)}</span>`)
    if (f.evidence) out.push(`<span class="facts evidence">evidence (first): ${hEsc(f.evidence)}</span>`)
    if (ff.review) out.push(`<span class="facts review review-${hEsc(f.review.state)}">review: ${hEsc(ff.review)}</span>`)
    if (f.rule) out.push(`<span class="facts">why: ${hEsc(f.rule)}</span>`)
    out.push(`<span class="facts">events: ${shown.map((id) => (all ? `<code>${hEsc(id)}</code>` : `<a href="#${hEsc(id)}">${hEsc(id)}</a>`)).join(', ')}${evs.length > shown.length ? hEsc(`, and ${fmtInt(evs.length - shown.length)} more`) : ''}</span>`)
    out.push(`<span class="facts">open: <code class="cmd">${hEsc(openCommand(ctx, o, f.instances[0].events.at(-1)))}</code></span></li>\n`)
  }
  out.push('</ol>\n</section>\n')
  return out.join('')
}

export function renderHtml(ctx, items, o, s, opts = {}) { return [...htmlPieces(ctx, items, o, s, opts)].join('') }

// The page's head: its title, journals, filter, counts and notes.
function htmlHead(ctx, o, s, title) {
  const range = s.first == null ? 'no events' : `${longDay(o.zone, s.first)}, ${hm(o.zone, s.first)} – ${longDay(o.zone, s.last)}, ${hm(o.zone, s.last)}`
  const head = []
  head.push('<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n')
  head.push(`<title>Journal · ${hEsc(title ? title + ' · ' : '')}${hEsc(range)}</title>\n<style>${CSS}</style>\n</head>\n<body>\n`)
  head.push(`<header>\n<h1>Journal · ${hEsc(title ? title + ' · ' : '')}${hEsc(range)}</h1>\n`)
  head.push(`<p class="meta">Journals: ${hEsc(ctx.journals.map(journalLabel).join(' · '))}</p>\n<p class="meta">Filter: ${hEsc(filterText(o, ctx))}</p>\n`)
  head.push(`<p class="meta">${hEsc(`${plural(s.events, 'event')} · ${plural(s.byLevel.error, 'error')}${incidentText(s)} · ${plural(s.flags, 'flag')}${s.unknown ? ` · ${fmtInt(s.unknown)} unknown` : ''} · ${zoneText(o, s)}${o.brief ? ' · brief: without the conversation' : ''}`)}</p>\n`)
  for (const line of headerLines(ctx, o, s, title).filter((l) => l.startsWith('> '))) head.push(`<p class="note">${hEsc(line.slice(2))}</p>\n`)
  head.push(`<p class="meta legend">Lanes: ${LANES.map((l) => `<span style="border-color:var(--l-${l})">${l}</span>`).join('')}</p>\n</header>\n`)
  return head.join('')
}

// The page's events, one at a time: event(x) gives its markup (headings it opens included),
// end(s) closes what is open. snapshot()/restore() let a part writer take an event back.
function htmlBody(ctx, o, links) {
  const g = makeGrouper(ctx, o)
  const out = []
  let open = [] // stack of open levels: 2 run, 3 group, 4 turn
  let n = 0
  const closeTo = (lvl) => { while (open.length && open.at(-1) >= lvl) { const l = open.pop(); out.push(l === 2 ? '</ol>\n</details>\n' : '</ol>\n</details></li>\n') } }
  const event = (x) => {
    const cx = contextOf(x, ctx)
    for (const h of g.enter(x, cx)) {
      closeTo(h.level)
      const cls = h.level === 2 ? 'run' : h.level === 3 ? (h.session ? 'session' : 'group') : 'turn'
      let extra = ''
      if (h.level === 3 && h.session && !g.st.told.has(h.session.id)) {
        g.st.told.add(h.session.id)
        const tl = transcriptLine(ctx, o, links, h.session.id)
        if (tl?.problem) extra = ` · <span class="tproblem">transcript not readable here: ${hEsc(tl.problem)}</span>`
        else if (tl?.tr?.href) extra = ` · <a href="${hEsc(tl.tr.href)}">transcript${tl.tr.archived ? ' (archived copy)' : ''}</a>`
        else if (tl?.tr?.locator) extra = ` · <code>${hEsc(tl.tr.locator)}</code>`
      }
      out.push(`${h.level === 2 ? '' : '<li class="nest">'}<details class="${cls}" open>\n<summary>${hEsc(h.text).replace(/`([^`]*)`/g, '<code>$1</code>')}${extra}</summary>\n<ol class="events">\n`)
      open.push(h.level)
    }
    const { e } = x
    const tool = openingCall(x, ctx)
    const child = !!tool
    if (tool && !g.st.openCalls.has(e.parent)) {
      g.st.openCalls.add(e.parent)
      const start = Date.parse(tool.ts) - (tool.ms ?? 0) - (ctx.clockOffsets?.[x.journal.index] ?? 0)
      const owner = { id: tool.id, ref: { session: tool.session, toolCall: tool.toolCall } }
      out.push(`<li class="open"><time>${hms(o.zone, start)}</time>tool <code>${hEsc(tool.tool)}</code>${tool.arg ? ' ' + hEsc(cut(tool.arg, 80)) : ''} · running${htmlBlocks(blocksAt(ctx, o, owner, 'open').blocks)}</li>\n`)
    }
    const d = describe(x, ctx, links, o)
    const lane = laneOf(e, x.journal) ?? 'unknown'
    const ns = String(e.kind ?? '').split('.')[0]
    const marks = marksOf(ctx, e)
    const cls = ['ev', `lane-${lane}`, `lvl-${e.level}`, child ? 'child' : '', e.kind === 'user.flag' ? 'flag' : '', x.match ? 'match' : '', marks.length ? 'marked' : '', marks.some((m) => m.tag === 'PATTERN') ? 'pattern' : ''].filter(Boolean).join(' ')
    let body = `<time datetime="${hEsc(e.ts)}">${hms(o.zone, x.t)}</time>${marks.map((m) => `<a class="mark tag-${hEsc(m.tag)}" href="#${hEsc(m.id)}">${hEsc(markText(m))}</a>`).join('')}<span class="kind k-${hEsc(ns)}">${hEsc(e.kind)}</span>${hParts(d.parts)}`
    if (cx.foreign) body += ` · from ${hEsc(x.journal.computer ?? '')}`
    if (x.jump) body += ` · <em>clock ${x.jump < 0 ? 'went back' : 'jumped ahead'} ${hEsc(fmtMs(Math.abs(x.jump)))}</em>`
    if (x.match) body += ' · <strong>match</strong>'
    const at = blocksAt(ctx, o, e, g.st.openCalls.has(e.span) ? 'main' : 'all')
    if (at.note) body += ` · <span class="tnote">${hEsc(at.note)}</span>`
    if (e.kind === 'user.flag' && KNOWN_KINDS.has(e.kind)) {
      if (e.data?.envelope?.path?.length) body += `<span class="crumbs">at: ${hEsc(crumbs(e.data.envelope))}</span>`
      body += `<span class="sub">${hParts([links.flagFile(x)])}</span>`
      if (!o.brief) body += `<div class="block role-note"><span class="who">note</span><pre class="lang-text">${hEsc(e.data?.note ?? '')}</pre></div>`
    }
    body += htmlBlocks(at.blocks)
    for (const r of recordBlocks(x, o)) body += `<div class="record"><span class="who">${hEsc(r.label)}${r.link ? ` <a href="${hEsc(links.rel(r.file))}">${hEsc(r.link)}</a>` : ''}</span><pre class="lang-json">${hEsc(r.text)}</pre></div>`
    releaseConversation(ctx, e)
    out.push(`<li id="${hEsc(e.id)}" class="${cls}" data-n="${++n}" data-id="${hEsc(e.id)}" data-kind="${hEsc(e.kind)}" data-ts="${hEsc(e.ts)}" data-level="${hEsc(e.level)}" data-lane="${hEsc(lane)}" data-journal="${hEsc(x.journal.computer ?? '')}"${marks.length ? ` data-marks="${hEsc(marks.map((m) => m.id).join(' '))}"` : ''}>${body}</li>\n`)
    return out.splice(0).join('')
  }
  const end = (s) => {
    closeTo(2)
    const sk = skippedList(ctx, s)
    if (sk.length) out.push(`<section><h2>Skipped lines</h2>\n<ul>\n${sk.map((k) => `<li>${hEsc(k.journal)} <code>${hEsc(k.file)}</code>: line ${k.line}${k.cutOff ? ', cut off at the end of the file' : ''}</li>`).join('\n')}\n</ul>\n</section>\n`)
    out.push('</main>\n</body>\n</html>\n')
    return out.splice(0).join('')
  }
  return { event, end, snapshot: () => ({ g: g.snapshot(), open: [...open], n }), restore: (x) => { g.restore(x.g); open = x.open; n = x.n } }
}

/** The HTML page piece by piece: never built whole, so a large day stays in bounded memory. */
export function* htmlPieces(ctx, items, o, s, { base = process.cwd(), title, findingsOnly = false } = {}) {
  const links = makeLinks(ctx, o, base)
  yield htmlHead(ctx, o, s, title)
  if (ctx.findings) yield htmlFindings(ctx, o, s, { all: findingsOnly })
  if (findingsOnly) { yield '</body>\n</html>\n'; return }
  yield '<main>\n'
  const body = htmlBody(ctx, o, links)
  for (const x of items) yield body.event(x)
  yield body.end(s)
}

// --- chunks ------------------------------------------------------------------------------

function chunkKeyFn(o, ctx) {
  if (o.by === 'day') return (x) => dayOf(o.zone, x.t)
  if (o.by === 'run') return (x) => x.e.run
  if (o.by === 'session') return (x) => sessionOf(x.e, ctx.meta) ?? 'outside-sessions'
  return () => 'journal'
}

function writeChunks(ctx, o, outDir, fsx = nodeFs) {
  const ext = o.format === 'jsonl' ? 'jsonl' : o.format === 'html' ? 'html' : 'md'
  const keyOf = chunkKeyFn(o, ctx)
  fsx.mkdirSync(outDir, { recursive: true })
  const stats = summarize(ctx, selectEvents(ctx, o), o, { keyOf })
  const written = []
  if (o.format === 'html') {
    // One page per chunk, split into parts by --max-size like Markdown (§5.4): each part is a
    // complete page with its own head and "Needs review". A part's body is held until it is
    // full, then written after its head; the parts are numbered when there is more than one.
    const max = o.maxBytes ?? Infinity
    const links = makeLinks(ctx, o, outDir)
    for (const k of stats.chunks.keys()) {
      const parts = []
      let part = { items: [], body: [], bytes: 0 }, body = htmlBody(ctx, o, links)
      const finish = (last) => {
        const s = summarize(ctx, part.items, o)
        const n = parts.length + 1
        const name = k === 'journal' ? undefined : k
        const title = n > 1 || !last ? `part ${n}${name ? ' · ' + name : ''}` : name
        const file = path.join(outDir, `${k}${n > 1 || !last ? '.' + n : ''}.${ext}`)
        fsx.writeFileSync(file, htmlHead(ctx, o, s, title) + (ctx.findings ? htmlFindings(ctx, o, s) : '') + '<main>\n')
        for (const p of part.body) fsx.appendFileSync(file, p)
        fsx.appendFileSync(file, body.end(s))
        parts.push(file)
      }
      for (const x of selectEvents(ctx, o)) {
        if (keyOf(x) !== k) continue
        const snap = body.snapshot()
        ctx.shownLog = []
        let piece = body.event(x)
        if (part.bytes + Buffer.byteLength(piece) > max && part.bytes > 0) {
          // Take the event back and write it again at the top of a new part, conversation included.
          body.restore(snap)
          for (const [cv, bl] of ctx.shownLog) cv.shown.delete(bl)
          ctx.pendingRelease = null
          finish(false)
          part = { items: [], body: [], bytes: 0 }
          body = htmlBody(ctx, o, links)
          piece = body.event(x)
        }
        ctx.shownLog = null
        part.items.push(x); part.body.push(piece); part.bytes += Buffer.byteLength(piece)
      }
      finish(true)
      written.push(...parts)
    }
    return written
  }
  // Markdown / JSONL: one writer per chunk key, parts at line boundaries. A part's body is
  // held until the part is full (at most --max-size), then written after its header, so each
  // part's "Needs review" lists the findings with events in that part.
  const writers = new Map()
  const max = o.maxBytes ?? Infinity
  const writerFor = (k) => {
    let w = writers.get(k)
    if (w) return w
    const c = stats.chunks.get(k)
    w = { k, part: 1, seen: 0, done: false, body: [], bodyBytes: 0, marked: new Map(), markedIds: new Set(), c, grouper: makeGrouper(ctx, o), parts: [], links: makeLinks(ctx, o, outDir) }
    writers.set(k, w)
    return w
  }
  const partName = (w, n) => path.join(outDir, `${w.k}${n ? '.' + n : ''}.${ext}`)
  const finishPart = (w, { last }) => {
    const c = w.c
    const partStats = { ...stats, incidents: c.incidents, cancellations: c.cancellations, events: c.events, byLevel: { ...stats.byLevel, error: c.errors }, flags: c.flags, unknown: c.unknown, first: c.first, last: c.last, runs: new Map([...c.runs].map((rk) => [rk, true])), marked: w.marked, markedIds: w.markedIds }
    let header
    if (ext === 'md') {
      header = headerLines(ctx, o, partStats, w.k === 'journal' ? undefined : w.k).join('\n') + '\n'
      if (w.part > 1 || !last) header = header.replace(/^# Journal · /, `# Journal · part ${w.part} · `)
      if (ctx.findings) header += mdFindings(ctx, o, partStats)
    } else header = (ctx.findings ? findingsIn(ctx, partStats) : []).map((f) => JSON.stringify(findingRecord(ctx, o, f)) + '\n').join('')
    let tail = ''
    if (last && ext === 'md') tail = mdTail(ctx, { runs: partStats.runs }) ?? ''
    const file = partName(w, w.part === 1 && last ? 0 : w.part)
    fsx.writeFileSync(file, header + w.body.join('') + tail)
    w.parts.push(file)
    w.body = []; w.bodyBytes = 0; w.marked = new Map(); w.markedIds = new Set()
  }
  let n = 0
  for (const x of selectEvents(ctx, o)) {
    const w = writerFor(keyOf(x))
    let pieces
    if (ext === 'jsonl') pieces = [jsonlEvent(ctx, x, ++n)]
    const snap = ext === 'md' ? w.grouper.snapshot() : null
    ctx.shownLog = []
    if (ext === 'md') pieces = mdEventPieces(ctx, o, x, w.grouper, w.links)
    const size = pieces.reduce((a, p) => a + Buffer.byteLength(p), 0)
    if (w.bodyBytes + size > max && w.bodyBytes > 0) {
      // Start a new part and write this event again there, its conversation included.
      if (snap) w.grouper.restore(snap)
      for (const [cv, bl] of ctx.shownLog) cv.shown.delete(bl)
      ctx.pendingRelease = null
      finishPart(w, { last: false })
      w.part++
      w.grouper.reset() // the headings in force are written again, as "(continued)"
      if (ext === 'md') pieces = mdEventPieces(ctx, o, x, w.grouper, w.links)
    }
    ctx.shownLog = null
    for (const m of marksOf(ctx, x.e)) { w.marked.set(m.id, (w.marked.get(m.id) ?? 0) + 1); w.markedIds.add(x.e.id) }
    for (const p of pieces) { w.body.push(p); w.bodyBytes += Buffer.byteLength(p) }
    // The chunk's last event (the counts pass knows how many): write it out now, so only the
    // chunks still open are held.
    if (++w.seen === w.c.events) { finishPart(w, { last: true }); w.done = true; written.push(...w.parts) }
  }
  for (const w of writers.values()) if (!w.done) { finishPart(w, { last: true }); written.push(...w.parts) }
  if (!writers.size) {
    // Nothing matched: one file with the header and zero counts.
    const file = path.join(outDir, `journal.${ext}`)
    fsx.writeFileSync(file, ext === 'md' ? headerLines(ctx, o, stats).join('\n') + '\n' + (ctx.findings ? mdFindings(ctx, o, stats) : '') : '')
    written.push(file)
  }
  return written
}

// --- command line ----------------------------------------------------------------------------

/**
 * The clock rule (Matt, 2026-12-11): a server journal's times are moved by the clock offset
 * the computers that joined it measured when they joined (ws.open data.clockOffset, proposed),
 * the median when there are several (the lower middle one for an even count). Only offsets in
 * the journals being read count; with none, the server's times are used as they are.
 */
export function applyClockOffsets(ctx) {
  ctx.clockOffsets = {}
  ctx.offsetNotes = []
  for (const j of ctx.journals) {
    if (j.role !== 'server' || !j.serverId) continue
    const list = (ctx.meta.serverOffsets.get(j.serverId) ?? []).filter((x) => x.by !== j.index).map((x) => x.ms).sort((a, b) => a - b)
    if (!list.length) { if (ctx.journals.length > 1) ctx.offsetNotes.push(`${journalLabel(j)}'s times are as written: no computer in these journals joined it, so no clock offset was measured.`); continue }
    const ms = list[Math.floor((list.length - 1) / 2)]
    ctx.clockOffsets[j.index] = ms
    ctx.offsetNotes.push(`${journalLabel(j)}'s times are moved ${ms < 0 ? 'forward' : 'back'} ${fmtMs(Math.abs(ms))}, the median clock offset measured by the ${plural(list.length, 'join')} in these journals.`)
  }
  return ctx
}

function isInside(child, parent) { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) }

function realOrNearest(p, fsx) {
  let cur = path.resolve(p)
  const tail = []
  while (!fsx.existsSync(cur)) { tail.unshift(path.basename(cur)); const up = path.dirname(cur); if (up === cur) break; cur = up }
  return path.join(fsx.realpathSync(cur), ...tail)
}

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, fs: fsx = nodeFs, selfPath = fileURLToPath(import.meta.url), env = process.env, argv1 = process.argv[1], prog, defaultJournal } = {}) {
  let o
  // How this tool was started, for the commands it prints: the caller's name
  // (cooperate dev journal), the launcher's (JOURNAL_LAUNCHER), or `node <this script>`.
  const progWords = prog ?? (env.JOURNAL_LAUNCHER ? [env.JOURNAL_LAUNCHER] : ['node', path.relative(process.cwd(), argv1 ?? selfPath).split(path.sep).join('/') || 'journal.mjs'])
  try {
    o = parseCommandLine(argv)
    if (o.command === 'help') { stdout.write(HELP); return 0 }
    if (!o.journals.length) {
      // The default folder: the journal this script sits in (tools/journal.mjs), or the one the
      // caller names (cooperate dev journal: this computer's journal folder).
      const parent = path.dirname(path.dirname(selfPath))
      if (defaultJournal) o.journals.push(defaultJournal)
      else if (path.basename(path.dirname(selfPath)) === 'tools' && (fsx.existsSync(path.join(parent, 'README.md')) || fsx.existsSync(path.join(parent, 'runs')))) o.journals.push(parent)
      else throw usage('Name at least one journal folder (this script is not in a journal\'s tools/ folder).')
      o.implicitJournal = true
    }
    o.prog = progWords
    const now = nowOf(env, o.zone)
    const ctx = readJournals(o.journals, { fs: fsx, now })
    applyClockOffsets(ctx)
    const keptMaps = path.join(path.dirname(path.dirname(selfPath)), 'release', 'source-maps')
    const mapsRoot = o.maps ? path.resolve(o.maps) : env.COOPERATE_SOURCE_MAPS || (fsx.existsSync(keptMaps) ? keptMaps : null)
    ctx.sourceMaps = sourceMapResolver(mapsRoot, fsx, message => stderr.write(`note: ${message}\n`))
    if (o.out) {
      const outReal = realOrNearest(o.out, fsx)
      for (const j of ctx.journals) if (isInside(outReal, j.real)) throw usage(`Refusing --out ${o.out}: it is inside the journal folder ${j.given}, which the tool never writes into.`)
    }
    resolveRange(ctx, o, { now, fs: fsx })
    const ledger = o.ledger ? readLedger(path.resolve(o.ledger), fsx, message => stderr.write(`note: ${message}\n`)) : null
    for (const j of ctx.journals) {
      const sk = j.runs.reduce((n, r) => n + r.skipped.length, 0)
      for (const r of j.runs) if (r.status === 'unknown') stderr.write(`note: cannot inspect live marker for ${r.id} on ${journalLabel(j)}\n`)
      if (sk) stderr.write(`note: ${journalLabel(j)}: skipped ${plural(sk, 'line')} that did not parse\n`)
      if (j.newer) stderr.write(`note: ${journalLabel(j)}: schema ${j.schemaVersion} is newer than this tool's ${SCHEMA_VERSION}\n`)
      if (!j.runs.length) stderr.write(`note: ${journalLabel(j)}: no run files yet\n`)
    }
    if (o.aroundId && !ctx.meta.events.has(o.aroundId)) throw usage(`No event ${o.aroundId} in these journals.`)
    ctx.findings = detectFindings(ctx, o)
    if (ledger) ctx.ledger = applyLedger(ctx.findings, ledger)
    const code = await runCommand(ctx, o, { stdout, stderr, fsx })
    if (code === 0 && o.mark) {
      const end = writeMark(ctx, o, fsx)
      stderr.write(end === 'unchanged' ? `note: no newer events; ${o.sinceMark} is unchanged\n` : end === 'none' ? `note: no events; no mark written to ${o.sinceMark}\n` : `note: marked ${end} in ${o.sinceMark}\n`)
    }
    return code
  } catch (err) {
    if (err instanceof UsageError) { stderr.write(`journal: ${usageText(err, progWords)}\n`); return 2 }
    stderr.write(`journal: unexpected failure: ${err?.stack ?? err}\n`)
    return 1
  }
}

async function runCommand(ctx, o, { stdout, stderr, fsx }) {
  if (o.command === 'findings') {
    // The findings over the range; match filters (--layer, --lane, --kind, --level, --flags,
    // --finding) keep the findings with at least one matching event.
    const all = { ...o, hasMatch: false, window: null, aroundId: null, flags: false, level: null, multi: { ...o.multi, '--kind': [], '--lane': [], '--finding': [], '--layer': [] } }
    const s = summarize(ctx, selectEvents(ctx, all), all)
    if (o.hasMatch) {
      const hit = new Set()
      for (const x of selectEvents(ctx, { ...o, window: null })) hit.add(x.e.id)
      ctx.findings.list = ctx.findings.list.filter((f) => f.events.some((id) => hit.has(id)))
    }
    let gen
    if (o.format === 'jsonl') gen = ctx.findings.list.map((f) => JSON.stringify(findingRecord(ctx, o, f)) + '\n')
    else if (o.format === 'html') gen = htmlPieces(ctx, [], o, s, { findingsOnly: true, title: 'findings' })
    else gen = [headerLines(ctx, o, s, 'findings').join('\n') + '\n', mdFindings(ctx, o, s, { all: true }), ...findingRulesMd()]
    await writeStream(gen, { file: null, stdout, fsx })
    return 0
  }
  if (o.command === 'summary') {
    const s = summarize(ctx, selectEvents(ctx, o), o)
    stdout.write(renderSummary(ctx, s, o))
    return 0
  }
  if (o.out && (o.by || o.maxBytes)) {
    const files = writeChunks(ctx, o, path.resolve(o.out), fsx)
    const bytes = files.reduce((n, f) => n + fsx.statSync(f).size, 0)
    stdout.write(`Wrote ${plural(files.length, 'chunk')} (${fmtSize(bytes)}) to ${o.out.endsWith('/') ? o.out : o.out + '/'}\n`)
    return 0
  }
  const s = o.format === 'jsonl' ? null : summarize(ctx, selectEvents(ctx, o), o)
  const base = o.out ? path.resolve(o.out) : process.cwd()
  let file = null
  if (o.out) { fsx.mkdirSync(base, { recursive: true }); file = path.join(base, `journal.${o.format}`); fsx.writeFileSync(file, '') }
  let gen
  let unknown = 0
  if (o.format === 'jsonl') gen = jsonlPieces(ctx, (function* () { for (const x of selectEvents(ctx, o)) { if (!(KNOWN_KINDS.has(x.e.kind) && x.e.v === SCHEMA_VERSION)) unknown++; yield x } })(), o)
  else if (o.format === 'html') gen = htmlPieces(ctx, selectEvents(ctx, o), o, s, { base })
  else gen = markdownPieces(ctx, selectEvents(ctx, o), o, s, { base })
  const written = await writeStream(gen, { file, stdout, fsx })
  if (o.format === 'jsonl') {
    const sk = skippedList(ctx).length
    if (sk || unknown) stderr.write(`note: ${plural(sk, 'skipped line')}, ${plural(unknown, 'unknown event')}\n`)
  }
  if (file) stdout.write(`Wrote 1 chunk (${fmtSize(written)}) to ${o.out.endsWith('/') ? o.out : o.out + '/'}\n`)
  return 0
}

// Output in 64 KB writes, never held whole (REQ-048 AC13). Standard output waits for 'drain'
// when the reader is slow, so a slow pipe holds at most one write in memory.
async function writeStream(pieces, { file, stdout, fsx }) {
  let buf = [], len = 0, bytes = 0
  const flush = async () => {
    if (!buf.length) return
    const t = buf.join(''); buf = []; len = 0
    if (file) fsx.appendFileSync(file, t)
    else if (!stdout.write(t)) await new Promise((resolve) => stdout.once('drain', resolve))
  }
  for (const p of pieces) { buf.push(p); len += p.length; bytes += Buffer.byteLength(p); if (len > 65536) await flush() }
  await flush()
  return bytes
}

function fmtSize(b) { return b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB` }

// The entry check compares real paths: a tool run through a symlinked folder (macOS /var,
// /tmp) must still run its command line.
const isEntry = () => { try { return !!process.argv[1] && nodeFs.realpathSync(process.argv[1]) === nodeFs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false } }
if (isEntry()) {
  process.stdout.on('error', (err) => { if (err.code === 'EPIPE') process.exit(0); throw err })
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
