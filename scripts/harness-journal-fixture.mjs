#!/usr/bin/env node
// Synthetic Harness Journal fixtures (POC-4). Deterministic and seeded: the same
// command writes the same bytes. Every name, path, id and note is made up here.
//
//   node generate-fixtures.mjs [--out <dir>]            the spike fixtures (default ./fixtures)
//   node generate-fixtures.mjs --day <events> --out <dir> [--seed n]
//                                                       one realistic day, for the timing check
//
// The generator simulates one true clock. Each computer's wall clock is derived from it
// (a fixed skew, and jumps within a run), and `truth.json` (outside the journal folders)
// records the true order of every event, so the merge can be checked against something
// other than itself.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { KINDS, SCHEMA_VERSION, buildSchema, buildKindsMd, lineCapOf } from '../src/test/fixtures/journal-reference/kinds.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// --- deterministic randomness --------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let rnd = mulberry32(424242)
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1))
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(rnd() * 16)]).join('')
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`
const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
function ulid(ms) {
  let t = ''
  let x = Math.floor(ms)
  for (let i = 0; i < 10; i++) { t = CROCK[x % 32] + t; x = Math.floor(x / 32) }
  for (let i = 0; i < 16; i++) t += CROCK[Math.floor(rnd() * 32)]
  return t
}

// --- time -------------------------------------------------------------------------

const TZ = -360 // minutes east of UTC: UTC−6 for both computers
function T(local) {
  // 'YYYY-MM-DD HH:MM:SS(.mmm)' in UTC−6 → true epoch ms
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?$/.exec(local)
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +(m[7] ?? 0)) - TZ * 60000
}
const iso = (ms) => new Date(ms).toISOString()
function localDate(ms, tz = TZ) { return new Date(ms + tz * 60000).toISOString().slice(0, 10) }
function localTime(ms, tz = TZ) { return new Date(ms + tz * 60000).toISOString().slice(11, 19) }

// --- the model -------------------------------------------------------------------

const truth = [] // { id, trueT, gen }
let genCounter = 0

class Journal {
  constructor({ name, computer, role, serverId, skew = 0, tz = TZ, home }) {
    Object.assign(this, { name, computer, role, serverId, skew, tz, home })
    this.runs = []
    this.flags = [] // { ev, crumbs, note, day }
    this.archives = [] // { rel, files: { name: content } }
    this.transcripts = [] // sessions whose Pi files are written under hosts/
    this.details = [] // error-record side files: { rel, content }
  }
  startRun(at, opts) {
    const r = new Run(this, at, opts)
    this.runs.push(r)
    return r
  }
}


class Run {
  constructor(journal, at, { build = 'release', version = '0.24.0', commit = '1a2b3c4', pi = '0.87.1', schemaV = SCHEMA_VERSION } = {}) {
    this.journal = journal
    this.startTrue = at
    this.now = at
    this.seq = 0
    this.events = []
    this.jumps = []
    this.schemaV = schemaV
    this.id = 'run_' + ulid(this.wall(at))
    this.span = 'spn_' + hex(8)
    this.dayFolder = localDate(this.wall(at), journal.tz)
    this.build = { build, version, commit, pi }
    this.emit('run.start', {
      msg: `CoOperate ${version} (${build}) started on ${journal.computer}.`, span: this.span,
      data: { build, version, commit, electron: '39.2.1', node: '22.19.0', os: 'macOS 15.6', pi, tzOffset: journal.tz, computer: journal.computer, role: journal.role, ...(journal.serverId ? { serverId: journal.serverId } : {}), capture: { keepDays: 30, capGb: 5 } },
    })
  }
  wall(trueT) {
    let w = trueT + this.journal.skew
    for (const j of this.jumps ?? []) if (trueT >= j.at) w += j.delta
    return w
  }
  at(t) { if (t < this.now) throw new Error(`time went back in ${this.id}: ${iso(t)} < ${iso(this.now)}`); this.now = t; return this }
  step(ms) { this.now += ms; return this }
  jump(delta) { this.jumps.push({ at: this.now, delta }) }
  emit(kind, o) {
    const def = KINDS[kind]
    const ev = {
      v: o.v ?? 1,
      id: 'evt_' + ulid(this.wall(this.now)),
      ts: iso(this.wall(this.now)),
      run: this.id,
      seq: ++this.seq,
      mono: Math.round((this.now - this.startTrue) * 10 + int(0, 9)) / 10,
      kind,
      level: o.level ?? def?.level ?? 'info',
      src: o.src ?? def?.src ?? 'harness',
      msg: o.msg,
    }
    if (o.srcTs != null) ev.srcTs = iso(o.srcTs)
    for (const f of ['ws', 'panel', 'actor', 'model', 'runtime', 'span', 'parent', 'fp', 'tags', 'ref', 'data']) if (o[f] !== undefined) ev[f] = o[f]
    if ((ev.level === 'warn' || ev.level === 'error') && !ev.fp && def) ev.fp = fingerprint(kind, o.data)
    fitLine(ev)
    this.events.push(ev)
    truth.push({ id: ev.id, trueT: this.now, gen: genCounter++ })
    return ev
  }
}

// REQ-011 AC1: kind plus low-cardinality parts, never free text.
function fingerprint(kind, data = {}) {
  const part = data.tool ?? data.method ?? data.process ?? data.id ?? data.type ?? data.host ?? data.channel ?? ''
  const code = data.code ?? data.errorLevel ?? data.reason ?? data.outcome ?? ''
  const tail = [part, code].filter(Boolean).join(':') || 'any'
  return `${kind}:${tail}`.replace(/[^A-Za-z0-9_.:-]/g, '-')
}

// REQ-005 AC5: a line over the cap is cut in `data` first (longest values), then `msg`,
// and carries the tag `truncated`.
function fitLine(ev) {
  const size = () => Buffer.byteLength(JSON.stringify(ev)) + 1
  const LINE_CAP = lineCapOf(ev.kind)
  if (size() <= LINE_CAP) return
  ev.tags = [...new Set([...(ev.tags ?? []), 'truncated'])]
  const strings = []
  const walk = (o) => { for (const [k, v] of Object.entries(o)) { if (typeof v === 'string') strings.push([o, k]); else if (v && typeof v === 'object') walk(v) } }
  if (ev.data) walk(ev.data)
  strings.sort((a, b) => b[0][b[1]].length - a[0][a[1]].length)
  for (const [o, k] of strings) {
    while (size() > LINE_CAP && o[k].length > 40) {
      const over = size() - LINE_CAP
      const keep = Math.max(40, o[k].length - over - 40)
      const cut = o[k].length - keep
      o[k] = o[k].slice(0, keep) + `… [cut ${cut}]`
    }
    if (size() <= LINE_CAP) return
  }
  while (size() > LINE_CAP && ev.msg.length > 40) ev.msg = ev.msg.slice(0, ev.msg.length - 80) + '…'
}

// --- transcripts (Pi's session file format) ----------------------------------------
//
// Pi (pi-coding-agent session-manager, CURRENT_SESSION_VERSION 3) writes one JSONL file per
// session: a `session` header, then entries with an 8-hex `id`, a `parentId` chain and an
// ISO `timestamp` on the host's clock. Messages are { role: user | assistant | toolResult |
// bashExecution }; an assistant message holds text, thinking and toolCall blocks.

function uuidv7(ms) {
  const t = Math.floor(ms).toString(16).padStart(12, '0')
  return `${t.slice(0, 8)}-${t.slice(8, 12)}-7${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`
}

class Transcript {
  constructor({ id, cwd, at, file }) {
    this.id = id
    this.file = file // host path; null when Pi never wrote it
    this.lines = [{ type: 'session', version: 3, id, timestamp: iso(at), cwd }]
    this.leaf = null
    this.ids = new Set()
  }
  add(entry, at) {
    let id
    do id = hex(8); while (this.ids.has(id))
    this.ids.add(id)
    const e = { type: entry.type ?? 'message', id, parentId: this.leaf, timestamp: iso(at), ...entry }
    this.lines.push(e)
    this.leaf = id
    return id
  }
  text() { return this.lines.map((l) => JSON.stringify(l)).join('\n') + '\n' }
}

// Shortened arguments for the journal (the full arguments stay in the transcript).
function shortArgs(args) {
  const out = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    let x = typeof v === 'string' ? v : v == null || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v)
    if (typeof x === 'string' && x.length > 120) x = x.slice(0, 119) + '…'
    out[k] = x
  }
  return out
}

const usage = () => { const input = int(3000, 60000), output = int(200, 4000); return { input, output, cacheRead: int(0, 20000), cacheWrite: 0, totalTokens: input + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: Math.round(rnd() * 30) / 1000 } } }

// --- an agent session ------------------------------------------------------------

class Session {
  constructor(run, { ws, panel, actor, goal, title, role = 'main', name, remote = false, transcript, cwd, hostRoot, parentSpan, model = 'synthetic/model-large', runtime, srcSkew, shellCapture = 'available', piWrites = true, remoteHost = false }) {
    Object.assign(this, { run, ws, panel, actor, goal, title: title ?? 'New chat', role, name, remote, model, runtime, srcSkew, shellCapture })
    const at = this.hostNow(run)
    const uid = uuidv7(at)
    this.id = 'ses_' + uid
    this.span = 'spn_' + hex(8)
    this.parentSpan = parentSpan ?? run.span
    this.turnN = 0
    this.toolCalls = 0
    this.errors = { tool_error: 0, process_exit: 0, model_error: 0, run_error: 0 }
    this.afterCompaction = false
    this.startTrue = run.now
    // transcript: a file path, or (attached chats) a folder holding Pi's file.
    const fileName = `${iso(at).replace(/[:.]/g, '-')}_${uid}.jsonl`
    if (transcript === 'attached') {
      this.transcriptDir = `${cwd}/.cooperate/agent/sessions/attached-chats/${hex(64)}/${uuid()}`
      this.transcript = this.transcriptDir + '/'
      this.tx = new Transcript({ id: uid, cwd, at, file: `${this.transcriptDir}/${fileName}` })
    } else if (typeof transcript === 'string') {
      this.transcript = transcript.replace('{file}', fileName)
      this.tx = new Transcript({ id: uid, cwd, at, file: piWrites ? this.transcript : null })
    } else {
      this.transcript = `${cwd}/.cooperate/agent/sessions/-${cwd.replace(/\/+$/, '').replace(/\//g, '-')}--/${fileName}`
      this.tx = new Transcript({ id: uid, cwd, at, file: piWrites ? this.transcript : null })
    }
    this.hostRoot = hostRoot
    run.journal.transcripts.push(this)
  }
  hostNow(run = this.run) { return this.srcSkew != null ? run.now + this.srcSkew : run.wall(run.now) }
  entry(entry) { return this.tx.add(entry, this.hostNow()) }
  lastEntries(n) { return this.tx.lines.slice(1).slice(-n).map((l) => l.id) }
  base(extra = {}) {
    const o = { ws: this.ws, panel: this.panel, actor: this.actor, model: this.model, ...extra }
    if (this.runtime) o.runtime = this.runtime
    if (this.srcSkew != null) o.srcTs = this.run.now - 40 + this.srcSkew // remote host time; main receives 40 ms later
    o.ref = { session: this.id, ...(extra.ref ?? {}) }
    return o
  }
  start() {
    this.entry({ type: 'model_change', provider: 'synthetic', modelId: this.model.split('/')[1] })
    return this.run.emit('agent.session.start', this.base({
      msg: this.role === 'worker' ? `Worker ${this.name} started.` : `Agent session started (${this.role}).`,
      span: this.span, parent: this.parentSpan,
      data: { session: this.id, role: this.role, title: this.title, goal: this.goal, ...(this.name ? { name: this.name } : {}), transcript: this.transcript, remote: this.remote, guidanceHash: 'sha256:' + hex(16), shellCapture: this.shellCapture, pi: '0.87.1' },
    }))
  }
  rename(title, by = 'person', { goal } = {}) {
    const from = this.title
    this.title = title
    const entry = this.entry({ type: 'session_info', name: title })
    const goalChange = goal && goal !== this.goal ? { goal, goalFrom: this.goal } : {}
    if (goal) this.goal = goal
    return this.run.emit('agent.session.rename', this.base({ msg: 'The chat was renamed.', parent: this.span, ref: { entry }, data: { title, from, by, ...goalChange } }))
  }
  // A turn: the person's message (unless userKind is null), the tool steps, the reply.
  turn(fn, { userKind = 'user.prompt', say, images = false, stopReason = 'stop', thinkMs = 2500, reply, thinking } = {}) {
    const t = new Turn(this, ++this.turnN)
    if (userKind) {
      const text = say ?? `Please continue with step ${t.n}.`
      const entry = this.entry({ message: { role: 'user', content: images ? [{ type: 'text', text }, { type: 'image', data: 'iVBORw0KGgo' + hex(40), mimeType: 'image/png' }] : text, timestamp: this.hostNow() } })
      this.run.emit(userKind, this.base({ msg: userKind === 'user.prompt' ? 'The person sent a prompt.' : userKind === 'user.steer' ? 'The person steered the agent.' : 'The person queued a follow-up.', src: 'user', span: 'spn_' + hex(8), parent: t.span, ref: { entry }, data: { length: text.length, images } }))
    }
    this.run.step(thinkMs)
    fn?.(t)
    this.run.step(int(400, 1800))
    const content = []
    if (thinking) content.push({ type: 'thinking', thinking, thinkingSignature: 'sig_' + hex(24) })
    content.push({ type: 'text', text: reply ?? `Done with step ${t.n}.` })
    const entry = this.entry({ message: { role: 'assistant', content, api: 'synthetic', provider: 'synthetic', model: this.model.split('/')[1], usage: usage(), stopReason, timestamp: this.hostNow() } })
    this.run.emit('agent.turn', this.base({ msg: `Turn ${t.n} ended (${stopReason}).`, span: t.span, parent: this.span, ref: { entry }, data: { turn: t.n, stopReason, tokens: { in: int(3000, 60000), out: int(200, 4000) }, toolCalls: t.calls } }))
    return t
  }
  end(outcome = 'done') {
    this.run.step(300)
    this.run.emit('agent.outcome', this.base({ msg: `Session outcome: ${outcome}.`, span: 'spn_' + hex(8), parent: this.span, data: { outcome, toolCalls: this.toolCalls, errors: this.errors, tokens: { in: int(20000, 300000), out: int(2000, 30000) }, cost: Math.round(rnd() * 300) / 100, ms: this.run.now - this.startTrue, workers: this.workers ?? 0 } }))
    this.run.emit('agent.session.end', this.base({ msg: 'Agent session ended.', span: this.span, parent: this.parentSpan, data: { reason: outcome === 'done' ? 'closed' : outcome } }))
  }
}

// The error record a writer that follows §5.17 would give the failures of the original
// scenario: the layer and its evidence, from what the tool knew.
function defaultRecord({ tool, code, errorLevel, message, args, sh, ms }) {
  if (code === 'aborted') return { layer: 'host', code: 'aborted', timing: { phase: 'call', elapsedMs: ms }, exception: { name: 'AbortError', message: 'The person stopped the agent.' } }
  if (code === 'timeout') return { layer: 'server', code: 'timeout', timing: { phase: 'call', elapsedMs: ms, limitMs: ms, timedOutSide: 'server' } }
  if (tool === 'bash') return sh ? { layer: 'server', code: code ?? 'exit', process: { exitCode: sh.exitCode, signal: null, stderrTail: message.split('\n').slice(-4, -2).join('\n') } } : { layer: 'server', code: code ?? 'command-failed' }
  if (code === 'no-match') return { layer: 'model-args', code, validation: { argument: 'edits[0].oldText', rule: 'must match text in the file', message: message.split('\n')[0] } }
  if (code === 'no-such-file') return { layer: 'model-args', code, validation: { argument: 'path', rule: 'the file must exist', message: `${args?.path} does not exist` } }
  if (code === 'owner-only' || code === 'not-card-holder') return { layer: 'policy', code, validation: { argument: 'card', rule: code === 'owner-only' ? 'only the board owner may move a card to Done' : 'only the agent holding the card may move it' } }
  void errorLevel
  return { layer: 'host', code: code ?? 'failed' }
}

const SAYS = ['Let me look at that.', 'Checking the next file.', 'Reading it now.', 'Next, the board.', 'Running it.']

class Turn {
  constructor(session, n) {
    this.s = session
    this.n = n
    this.span = 'spn_' + hex(8)
    this.calls = 0
    this.startTrue = session.run.now
  }
  // A tool call: the assistant message with its toolCall block is written when the call
  // starts; children run during it with `parent` = this call's span; the result is written,
  // and the journal's agent.tool.call line, when it ends.
  tool(tool, args, { ms = int(80, 900), ok = true, code, error, errorLevel = 'tool_error', shell, children, tags = [], result, say, thinking, record, details, piIsError, side, resultText } = {}) {
    const s = this.s
    const r = s.run
    const span = 'spn_' + hex(8)
    const toolCall = 'toolu_' + hex(12)
    const content = []
    if (thinking) content.push({ type: 'thinking', thinking, thinkingSignature: 'sig_' + hex(24) })
    const words = say === undefined ? (rnd() < 0.5 ? pick(SAYS) : null) : say
    if (words) content.push({ type: 'text', text: words })
    content.push({ type: 'toolCall', id: toolCall, name: tool, arguments: args })
    s.entry({ message: { role: 'assistant', content, api: 'synthetic', provider: 'synthetic', model: s.model.split('/')[1], usage: usage(), stopReason: 'toolUse', timestamp: s.hostNow() } })
    const t0 = r.now
    if (children) { r.step(Math.min(ms / 3, 1500)); children({ span, toolCall, turn: this }) }
    r.at(Math.max(r.now, t0 + ms))
    this.calls++
    s.toolCalls++
    const sh = s.shellCapture === 'available' && tool === 'bash' ? shell : undefined
    const allTags = [...tags]
    if (!ok && s.afterCompaction) { allTags.push('after-compaction'); s.afterCompaction = false }
    const text = resultText ?? (ok ? (result ?? resultFor(tool, args)) : (error ?? code ?? 'error'))
    const entry = s.entry({ message: { role: 'toolResult', toolCallId: toolCall, toolName: tool, content: [{ type: 'text', text }], ...(details ? { details } : {}), isError: piIsError ?? !ok, timestamp: s.hostNow() } })
    const ref = { entry, toolCall }
    const jargs = shortArgs(args)
    r.emit('agent.tool.call', s.base({ msg: ok ? `${tool} ok.` : `${tool} failed${code ? ` (${code})` : ''}.`, span, parent: this.span, ref, tags: allTags.length ? allTags : undefined, data: { tool, ok, ...(code ? { code } : {}), ms, args: jargs, ...(sh ? { shell: sh } : {}) } }))
    if (!ok) {
      s.errors[errorLevel] = (s.errors[errorLevel] ?? 0) + 1
      const message = error ?? code ?? 'error'
      const lines = message.split('\n').filter(Boolean)
      const rec = record === null ? undefined : record ?? defaultRecord({ tool, code, errorLevel, message, args, sh, ms })
      const ev = r.emit('agent.tool.error', s.base({ msg: `${tool} failed: ${(tool === 'bash' ? lines.at(-1) : lines[0] ?? message).slice(0, 160)}`, level: 'error', span, parent: this.span, ref, tags: allTags.length ? allTags : undefined, data: { tool, ...(code ? { code } : {}), errorLevel, message, ...(rec ? { error: rec } : {}), ms, ...(sh ? { shell: sh } : {}) } }))
      if (side && rec) { rec.side = `details/${localDate(Date.parse(ev.ts), r.journal.tz)}/${ev.id}.json`; r.journal.details.push({ rel: rec.side, content: side }) }
    }
    r.step(int(200, 1500))
    return { span, toolCall }
  }
  bash(command, { exitCode = 0, outcome, ms = int(150, 4000), children, error, output, say } = {}) {
    outcome ??= exitCode === 0 ? 'success' : exitCode == null ? 'execution-error' : 'failure'
    const ok = outcome === 'success'
    const result = output ?? resultFor('bash', { command })
    if (this.s.shellCapture !== 'available') {
      // REQ-018 AC4: no shell capture on this runtime; only Pi's text says what happened.
      return this.tool('bash', { command }, { ms, ok, children, say, result, errorLevel: 'tool_error', error: ok ? undefined : `${result}\n\nCommand exited with code ${exitCode}` })
    }
    return this.tool('bash', { command }, {
      ms, ok, children, say, result,
      errorLevel: outcome === 'failure' ? 'process_exit' : 'tool_error',
      code: ok ? undefined : outcome === 'failure' ? `exit-${exitCode}` : outcome,
      error: error ?? (outcome === 'failure' ? `${result}\n\nCommand exited with code ${exitCode}` : outcome === 'timeout' ? `Command timed out after ${Math.round(ms / 1000)} seconds` : 'Command aborted'),
      shell: { exitCode: outcome === 'success' || outcome === 'failure' ? exitCode : null, outcome, ms },
    })
  }
}

// Made-up tool output, deterministic for a tool and its arguments.
function resultFor(tool, args) {
  const a = args ?? {}
  switch (tool) {
    case 'read': return `# ${a.path}\n\n` + Array.from({ length: 3 + (a.path?.length ?? 0) % 4 }, (_, i) => `Line ${i + 1} of ${a.path}: rows counted ${10 + i * 7}.`).join('\n')
    case 'grep': return `notes/survey-north.md:4: yield 12 t\nnotes/survey-east.md:9: yield 8 t`
    case 'edit': return `Edited ${a.path}: 1 replacement.`
    case 'write': return `Wrote ${a.path} (1,204 bytes).`
    case 'bash': return `$ ${String(a.command).split('\n')[0]}\nok`
    case 'board_list': return 'Backlog: 12 cards\nDoing: 3 cards\nDone: 40 cards'
    case 'board_move': return `Moved ${a.card} to ${a.to}.`
    case 'board_add': return `Added "${a.title}".`
    case 'ask_user': return 'The person answered: yes.'
    default: return `${tool}: ok`
  }
}

// --- the scenario -------------------------------------------------------------------

function cliCall(run, { ws, panel, actor, session, parent, toolCall, method, code = 'ok', error, ms = int(20, 400), tags, src = 'agent', model, record }) {
  const base = { ws, panel, src, ...(actor ? { actor } : {}), ...(model ? { model } : {}), ...(parent ? { parent } : {}), ...(tags ? { tags } : {}) }
  const ref = session ? { session, ...(toolCall ? { toolCall } : {}) } : toolCall ? { toolCall } : undefined
  run.step(ms)
  const span = 'spn_' + hex(8)
  run.emit('cli.call', { ...base, span, ...(ref ? { ref } : {}), msg: `cooperate CLI ${method}: ${code}.`, data: { method, ms, code } })
  const rec = record ?? (code === 'missing-key' ? { layer: 'policy', code, validation: { argument: 'workspace', rule: 'a search key must be set for this workspace' } } : code === 'name-taken' ? { layer: 'policy', code, validation: { argument: 'name', rule: 'worker names are unique in a workspace' } } : { layer: 'host', code })
  if (code !== 'ok') run.emit('cli.error', { ...base, span, ...(ref ? { ref } : {}), level: 'error', msg: `cooperate CLI ${method} failed: ${code}.`, data: { method, code, message: error ?? code, error: rec } })
}

function flood(run, kind, { count, message, fp, every = 300 }) {
  // REQ-011 AC2: the first 20 copies are written, then one summary per 10 s with data.repeats.
  const written = Math.min(20, count)
  for (let i = 0; i < written; i++) { run.emit(kind, { msg: message, fp, data: { message } }); run.step(every) }
  let left = count - written
  while (left > 0) {
    const inTen = Math.min(left, Math.floor(10000 / every))
    run.step(10000 - written * 0)
    run.emit(kind, { msg: `${message} (repeated ${inTen} times)`, fp, data: { message, repeats: inTen } })
    left -= inTen
  }
}

function crumbsOf(envelope) {
  return envelope.path.map((l) => (l.kind === 'message' || l.kind === 'selection') ? `${l.kind} "${l.label}"` : l.label).join(' › ')
}

function flagEvent(run, journal, { ws, panel, actor, note, envelope, agentActor, session, entries, via = 'key', src = 'user' }) {
  const ev = run.emit('user.flag', {
    msg: 'The person flagged this moment.', src, ws, ...(panel ? { panel } : {}), ...(actor ? { actor } : {}), span: 'spn_' + hex(8),
    ...(session ? { ref: { session, entries } } : {}),
    data: { note, ...(envelope ? { envelope } : {}), ...(agentActor ? { agent: agentActor } : {}), via },
  })
  journal.flags.push({ ev, crumbs: envelope ? crumbsOf(envelope) : '(no place: flagged from the command line)', note, day: localDate(Date.parse(ev.ts), journal.tz) })
  return ev
}

function envelope(at, path, panel) {
  return { capturedAt: iso(at), path, rendering: { windowId: 1, panel, location: { type: 'dock', zone: 'center', stackId: 'stk_' + hex(6) } } }
}

// The made-up homes the journals' transcript paths start with. Nothing at these paths exists
// on a real computer; the tests map them onto fixtures/hosts/ with --root.
export const LAPTOP_HOME = '/Users/robin-poc4'
export const SERVER_HOME = '/Users/garden-poc4'

const FIRST_PROMPT = `Summarise the orchard survey notes into one page.

Rules:
- keep the table columns | block | yield | notes |
- don't touch \`notes/raw/\`
- the page starts with <h1>Orchard</h1> & ends with "-- end --"

\`\`\`js
const fence = "\`\`\` is not the end of this block"
\`\`\`

</pre> ]]> <!-- not a comment --> *not bold* _not italic_ [not a link](x)
# not a heading`

const NORTH_SURVEY = ['# North block survey', '', '| Row | Trees | Yield (t) | Notes |', '|---|---|---|---|',
  ...Array.from({ length: 140 }, (_, i) => `| ${i + 1} | ${20 + (i % 7)} | ${(1.5 + (i % 5) * 0.3).toFixed(1)} | ${i % 9 === 0 ? '<b>check</b> & "re-count"' : i % 13 === 0 ? '`frost` damage | east side' : 'ok'} |`),
  '', '<details><summary>Raw counts</summary>', '', '```', 'north 2,841', '```', '', '</details>'].join('\n')

export function buildScenario() {
  rnd = mulberry32(424242)
  truth.length = 0
  genCounter = 0

  const laptop = new Journal({ name: 'laptop', computer: 'Travel Laptop', role: 'computer', skew: 0, home: LAPTOP_HOME })
  const server = new Journal({ name: 'server', computer: 'Studio Mac', role: 'server', serverId: 'srv_7d41c2', skew: 4200, home: SERVER_HOME })

  const wsOrchard = uuid(), wsLight = uuid(), wsGarden = uuid()
  const orchardDir = `${LAPTOP_HOME}/Projects/orchard-notes`
  const gardenDir = `${SERVER_HOME}/Boards/garden-board`
  const panelSpan = {}
  const openPanel = (run, ws, id, type, extra = {}) => { panelSpan[id] = 'spn_' + hex(8); return run.emit('panel.open', { ws, panel: id, span: panelSpan[id], msg: `${type} panel opened.`, data: { type, ...extra } }) }

  // ---------------- Server S1: 9 Dec 06:00 → 10 Dec 22:00 (passes midnight) ----------------
  const S1 = server.startRun(T('2026-12-09 06:00:00'), { version: '0.24.0', commit: '1a2b3c4' })
  S1.step(800).emit('ws.open', { ws: wsGarden, msg: 'Workspace opened.', data: { name: 'Garden Board', remote: 'local' } })
  const srvBoard = uuid()
  openPanel(S1.step(1200), wsGarden, srvBoard, 'kanban', { title: 'Garden Board' })
  S1.step(400).emit('panel.load.ok', { ws: wsGarden, panel: srvBoard, msg: 'Board panel loaded.', data: { type: 'kanban', ms: 412, reload: false } })
  const srvTerm = uuid()
  openPanel(S1.step(3000), wsGarden, srvTerm, 'terminal', { title: 'zsh' })
  S1.step(200).emit('term.start', { ws: wsGarden, panel: srvTerm, msg: 'Terminal started.', data: { shell: 'zsh' } })
  S1.at(T('2026-12-09 07:15:00'))
  flood(S1, 'log.warn', { count: 57, message: 'watcher: stale runtime id for workspace, skipping', fp: 'log.warn:watch-stale-runtime', every: 250 })

  // The served workspace's agent, which the laptop person talks to through the join.
  S1.at(T('2026-12-09 13:40:00'))
  const srvChat = uuid()
  openPanel(S1, wsGarden, srvChat, 'cateAgent', { title: 'Stale cards' })
  const gA = new Session(S1, { ws: wsGarden, panel: srvChat, actor: `cate-agent:${wsGarden}:${uuid()}`, title: 'Stale cards', goal: "Triage the garden board's stale cards", cwd: gardenDir })
  S1.step(300); gA.start()
  let spawnInfo
  gA.turn((t) => {
    t.tool('board_list', { board: 'Garden Board' }, { ms: 210, say: 'First, the board as it stands.' })
    t.tool('board_move', { card: 'card-17', to: 'Done' }, { ok: false, code: 'not-card-holder', error: 'not-card-holder: card-17 is held by another agent', ms: 95 })
    t.bash('cooperate board show --board "Garden Board"', { ms: 1400, output: 'Garden Board\n  Backlog  card-17 card-21 card-30 card-31 card-32\n  Doing    card-9\n  Done     (40 cards)', children: ({ span, toolCall }) => cliCall(S1, { ws: wsGarden, panel: srvChat, actor: gA.actor, model: gA.model, session: gA.id, parent: span, toolCall, method: 'cate.board.show', ms: 320 }) })
    S1.step(1500)
    S1.emit('user.approval', { ws: wsGarden, panel: srvChat, actor: gA.actor, src: 'user', msg: 'The person allowed a tool.', parent: t.span, ref: { session: gA.id }, data: { tool: 'board_move', decision: 'allowed' } })
    t.tool('board_move', { card: 'card-21', to: 'Doing' }, { ms: 120 })
  }, { say: 'Which cards on the garden board are stale? Move what is clearly finished.', reply: 'card-17 is held by another agent, so I could not move it. card-21 is now in Doing.' })
  gA.turn((t) => {
    spawnInfo = t.tool('spawn_agent', { workers: [{ name: 'card-sorter', goal: 'Sort the backlog by season' }] }, {
      ms: 2600, say: 'I will hand the backlog to a worker.', result: 'Started 1 worker: card-sorter.', children: ({ span }) => {
        spawnInfo = { span }
        gA.workerSession = new Session(S1, { ws: wsGarden, panel: uuid(), actor: `cate-agent:${wsGarden}:${uuid()}`, title: 'card-sorter', goal: 'Sort the backlog by season', role: 'worker', name: 'card-sorter', cwd: gardenDir, parentSpan: span, model: 'synthetic/model-small' })
        S1.emit('agent.spawn', gA.base({ msg: 'Worker card-sorter spawned.', span: 'spn_' + hex(8), parent: span, data: { name: 'card-sorter', role: 'worker', goal: 'Sort the backlog by season', started: true, session: gA.workerSession.id } }))
      },
    })
    gA.workers = 1
  }, { userKind: 'user.follow_up', say: 'Also sort the backlog by season, please.', reply: 'The worker card-sorter is sorting the backlog.' })
  // The worker runs after the spawn call returned.
  const wk = gA.workerSession
  S1.step(500); wk.start()
  wk.turn((t) => {
    t.tool('board_list', { board: 'Garden Board' }, { ms: 180 })
    t.bash('cooperate worker start card-sorter-helper', { exitCode: 1, ms: 900, output: 'error: name-taken: a worker named card-sorter-helper already exists', children: ({ span, toolCall }) => cliCall(S1, { ws: wsGarden, panel: wk.panel, actor: wk.actor, model: wk.model, session: wk.id, parent: span, toolCall, method: 'cate.worker.start', code: 'name-taken', error: 'name-taken: a worker named card-sorter-helper already exists', ms: 140 }) })
    for (let i = 0; i < 3; i++) t.tool('board_move', { card: `card-${30 + i}`, to: 'Winter' }, { ms: int(90, 200) })
  }, { userKind: null, reply: 'Sorted: card-30, card-31 and card-32 are in Winter. Done.' })
  wk.end('done')
  S1.step(400).emit('agent.return', gA.base({ msg: 'Worker card-sorter returned: done.', span: 'spn_' + hex(8), parent: spawnInfo.span, data: { name: 'card-sorter', outcome: 'done', summaryLength: 612 } }))
  gA.turn((t) => { t.tool('board_list', { board: 'Garden Board' }, { ms: 160 }) }, { userKind: null, reply: 'The worker reports the backlog is sorted by season.' })
  gA.end('done')

  // ---------------- Laptop L1: 9 Dec 08:55 → 17:40 ----------------
  const L1 = laptop.startRun(T('2026-12-09 08:55:00'))
  L1.step(900).emit('ws.open', { ws: wsOrchard, msg: 'Workspace opened.', data: { name: 'Orchard Notes', remote: 'local' } })
  const lChat = uuid(), lEditor = uuid(), lBrowser = uuid(), lArtifact = uuid()
  openPanel(L1.step(1100), wsOrchard, lChat, 'cateAgent', { title: 'New chat' })
  L1.step(300).emit('panel.load.ok', { ws: wsOrchard, panel: lChat, parent: panelSpan[lChat], msg: 'Agent chat panel loaded.', data: { type: 'cateAgent', ms: 220, reload: false } })
  openPanel(L1.step(2000), wsOrchard, lEditor, 'editor', { title: 'summary.md' })
  L1.step(800).emit('panel.focus', { ws: wsOrchard, panel: lEditor, parent: panelSpan[lEditor], msg: 'Editor panel focused.', data: { type: 'editor' } })

  L1.at(T('2026-12-09 09:01:00'))
  const a1 = new Session(L1, { ws: wsOrchard, panel: lChat, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'New chat', goal: 'Summarise the orchard survey notes into one page', cwd: orchardDir })
  a1.start()
  a1.turn((t) => {
    L1.step(400)
    const skillEntry = a1.entry({ type: 'custom_message', customType: 'skill', content: 'Loaded skill cooperate-cli.', display: false })
    L1.emit('agent.skill.load', a1.base({ msg: 'Skill cooperate-cli loaded.', parent: t.span, ref: { entry: skillEntry }, data: { name: 'cooperate-cli', source: 'built-in', sha256: hex(64) } }))
    // An event whose entry is not in the transcript (the chat was later edited back past it):
    // the journal tool says so at that point. A fixed id, so no other made-up value moves.
    L1.emit('agent.skill.load', a1.base({ msg: 'Skill orchard-notes loaded.', parent: t.span, ref: { entry: 'ab12cd34' }, data: { name: 'orchard-notes', source: 'user', sha256: '0'.repeat(64) } }))
    t.tool('read', { path: 'notes/survey-north.md' }, { ms: 60, result: NORTH_SURVEY, thinking: 'The north survey is the longest; start there.' })
    t.tool('grep', { pattern: 'yield', path: 'notes/' }, { ms: 130 })
    t.bash('ls notes/', { ms: 210, output: 'frost.md\nsurvey-east.md\nsurvey-north.md\nsurvey-orchard-b.md\nsurvey-south.md\nsurvey-west.md' })
    t.tool('edit', { path: 'summary.md', edits: [{ oldText: '## Yield', newText: '## Yield by block\n\n| Block | Yield |\n|---|---|' }] }, { ok: false, code: 'no-match', error: 'no-match: the text to replace was not found in summary.md\n\nThe file has these headings:\n## Yields\n## Frost', ms: 40 })
    t.tool('edit', { path: 'summary.md', edits: [{ oldText: '## Yields', newText: '## Yield by block\n\n| Block | Yield |\n|---|---|' }] }, { ms: 55, tags: ['retried'] })
    for (let i = 0; i < 4; i++) t.tool('read', { path: `notes/survey-${['east', 'south', 'west', 'orchard-b'][i]}.md` }, { ms: int(40, 90) })
    // Near miss: the same call twice is not a repeated-call pattern (three or more).
    t.tool('read', { path: 'notes/frost.md' }, { ms: 45 })
    t.tool('read', { path: 'notes/frost.md' }, { ms: 44 })
  }, { say: FIRST_PROMPT, reply: 'I wrote summary.md: one page, five blocks.\n\n| Block | Yield (t) |\n|---|---|\n| North | 2,841 |\n| East | 1,920 |\n\nTwo files looked empty, so I skipped them.' })
  L1.step(1500); a1.rename('Orchard survey summary', 'auto')
  a1.turn((t) => {
    t.bash('npm test', { exitCode: 1, ms: 8200, output: '> orchard-notes@1.0.0 test\n> vitest run\n\n FAIL  test/summary.test.ts > keeps every block\n AssertionError: expected 3 blocks, got 5\n\nTests  1 failed | 11 passed (12)' })
    t.bash('sleep 600 && echo done', { outcome: 'timeout', ms: 120000 })
    t.bash('python3 scripts/long_report.py', {
      outcome: 'aborted', ms: 15400, children: () => { L1.step(9000).emit('user.abort', { ws: wsOrchard, panel: lChat, actor: a1.actor, msg: 'The person stopped the agent.', parent: t.span, ref: { session: a1.id }, src: 'user' }) },
    })
  }, { userKind: 'user.steer', say: 'Stop, the tests are not the point. Just check the page.', stopReason: 'aborted', reply: 'Stopped.' })
  // Flag F1, by the key, with a context envelope down to selected text. The note has
  // characters that must be escaped in HTML and kept on one Markdown line.
  L1.step(20000)
  const f1Msg = 'msg_' + hex(8)
  flagEvent(L1, laptop, {
    ws: wsOrchard, panel: lChat, agentActor: a1.actor, session: a1.id, entries: a1.lastEntries(10),
    note: 'It said <script>alert("done")</script> & "finished" | but two files were skipped.\nExpected: all five survey files.',
    envelope: envelope(L1.now - 50, [
      { kind: 'workspace', id: wsOrchard, label: 'Orchard Notes' },
      { kind: 'session', id: a1.id, label: 'Orchard survey summary' },
      { kind: 'message', id: f1Msg, label: 'the summary skipped two files…', index: 14 },
      { kind: 'selection', id: null, label: 'two files were skipped', detail: { truncated: false, text: 'I skipped `survey-west.md` and `survey-orchard-b.md` | they looked empty' } },
    ], { id: lChat, type: 'cateAgent' }),
  })
  L1.step(4000); a1.rename('Orchard <summary> & "notes"', 'person')
  a1.turn((t) => {
    t.bash('cooperate search query "frost dates"', {
      exitCode: 1, ms: 1300, output: 'error: missing-key: no search key is set for this workspace.\nAdd one in Settings → Agent → Search.',
      children: ({ span, toolCall }) => cliCall(L1, { ws: wsOrchard, panel: lChat, actor: a1.actor, model: a1.model, session: a1.id, parent: span, toolCall, method: 'cate.search.query', code: 'missing-key', error: 'missing-key: no search key is set for this workspace', ms: 210 }),
    })
    L1.step(3000)
    const compEntry = a1.entry({ type: 'compaction', summary: 'The person wants a one-page summary of five survey files. summary.md has a yield table. Two files (west, orchard-b) looked empty and were skipped; the person flagged that.', firstKeptEntryId: a1.tx.lines[1].id, tokensBefore: 182000 })
    L1.emit('agent.compaction', a1.base({ msg: 'Context compacted.', parent: t.span, ref: { entry: compEntry }, data: { before: 182000, after: 41000, trigger: 'threshold' } }))
    a1.afterCompaction = true
    // Re-reading a file read before the compaction (pattern); reading a new one is a near miss.
    t.tool('read', { path: 'notes/survey-west.md' }, { ok: false, code: 'no-such-file', error: 'no-such-file: notes/survey-west.md', ms: 30 })
    t.tool('read', { path: 'notes/survey-2027.md' }, { ms: 35 })
    L1.step(2000).emit('agent.model.error', a1.base({ msg: 'The model provider failed: rate-limit.', parent: t.span, data: { provider: 'synthetic', model: 'synthetic/model-large', code: 'rate-limit', error: 'rate-limit: too many requests, retry after 20 s', errorLevel: 'model_error' } }))
    L1.step(21000)
    const mc = a1.entry({ type: 'model_change', provider: 'synthetic', modelId: 'model-small' })
    L1.emit('agent.model.change', a1.base({ msg: 'Model changed.', parent: t.span, ref: { entry: mc }, data: { field: 'model', from: 'synthetic/model-large', to: 'synthetic/model-small' } }))
    a1.model = 'synthetic/model-small'
    t.tool('ask_user', { question: 'Should empty survey files be listed?' }, { ms: 41000, children: () => { L1.step(38000).emit('user.ask.answer', { ws: wsOrchard, panel: lChat, actor: a1.actor, src: 'user', msg: 'The person answered a question.', parent: t.span, ref: { session: a1.id }, data: { waitedMs: 38000 } }) } })
  }, { userKind: 'user.follow_up', say: 'Find the frost dates too.', reply: 'I could not search (no key), and survey-west.md is missing. I listed the empty files at the end.' })
  a1.end('done')

  // Remote workspace over SSH, an older runtime: no CLI marker, no shell capture. Its
  // transcript is on build-box, which only CoOperate's runtime can reach.
  L1.at(T('2026-12-09 11:20:00'))
  L1.emit('ws.open', { ws: wsLight, msg: 'Workspace opened.', data: { name: 'Lighthouse API', remote: 'ssh' } })
  L1.step(1800).emit('ws.runtime.connect', { ws: wsLight, msg: 'Remote runtime connected.', data: { remote: 'ssh', host: 'build-box', runtimeVersion: '0.23.2', clockOffset: 2350, cliMarked: false } })
  const lRemoteChat = uuid()
  openPanel(L1.step(900), wsLight, lRemoteChat, 'cateAgent', { title: 'Date parser' })
  const a2 = new Session(L1, { ws: wsLight, panel: lRemoteChat, actor: `cate-agent:${wsLight}:${uuid()}`, title: 'Date parser', goal: 'Fix the failing date parser test', remote: true, cwd: '/home/robin/src/lighthouse-api', transcript: 'cooperate-runtime://build-box/home/robin/src/lighthouse-api/.cooperate/agent/sessions/--home-robin-src-lighthouse-api--/{file}', runtime: '0.23.2', srcSkew: 2350, shellCapture: 'unavailable', remoteHost: true })
  L1.step(500); a2.start()
  a2.turn((t) => {
    t.tool('read', { path: 'src/date/parse.ts' }, { ms: 140 })
    t.bash('npx vitest run src/date', { exitCode: 1, ms: 5100 })
    t.bash('cooperate panel list', { ms: 700 }) // older runtime: the CLI sends no marker, so no cli.* event
    t.tool('edit', { path: 'src/date/parse.ts', edits: [{ oldText: 'const MONTHS', newText: 'export const MONTHS' }] }, { ms: 70 })
    t.bash('npx vitest run src/date', { ms: 4800 })
  }, { say: 'The date parser test fails on build-box. Fix it.' })
  a2.end('done')

  // Joined workspace on the laptop: panel events only (the server records its agents).
  L1.at(T('2026-12-09 13:39:00'))
  L1.emit('ws.open', { ws: wsGarden, msg: 'Workspace opened.', data: { name: 'Garden Board', remote: 'joined', server: 'srv_7d41c2', clockOffset: 4187 } })
  const lJoinChat = uuid()
  openPanel(L1.step(1500), wsGarden, lJoinChat, 'cateAgent', { server: 'srv_7d41c2', title: 'Stale cards' })
  // A tie across journals: this laptop event carries the same ts as the server's
  // `agent.tool.call` for board_list (server clock +4.2 s), but truly happened 4.2 s later.
  const srvBoardList = S1.events.find((e) => e.kind === 'agent.tool.call' && e.data.tool === 'board_list')
  L1.at(Date.parse(srvBoardList.ts))
  L1.emit('panel.focus', { ws: wsGarden, panel: lJoinChat, parent: panelSpan[lJoinChat], msg: 'Agent chat panel focused.', data: { type: 'cateAgent', server: 'srv_7d41c2' } })
  // Flag F2 on the laptop, about the server's agent (cross-journal ref.session).
  L1.at(T('2026-12-09 13:52:30'))
  flagEvent(L1, laptop, {
    ws: wsGarden, panel: lJoinChat, agentActor: gA.actor, session: gA.id, entries: gA.lastEntries(10),
    note: 'The worker said it sorted the backlog but card-30 is still in Autumn',
    envelope: envelope(L1.now - 40, [
      { kind: 'workspace', id: wsGarden, label: 'Garden Board' },
      { kind: 'session', id: gA.id, label: 'Stale cards' },
      { kind: 'message', id: 'msg_' + hex(8), label: 'card-sorter returned: done', index: 9 },
    ], { id: lJoinChat, type: 'cateAgent' }),
  })
  L1.step(60000).emit('panel.close', { ws: wsGarden, panel: lJoinChat, parent: panelSpan[lJoinChat], msg: 'Agent chat panel closed.', data: { type: 'cateAgent', server: 'srv_7d41c2' } })
  L1.emit('ws.close', { ws: wsGarden, msg: 'Workspace closed.' })

  // Browser, artifact crash, extension and log events.
  L1.at(T('2026-12-09 15:05:00'))
  openPanel(L1, wsOrchard, lBrowser, 'browser', { title: 'weather.example' })
  L1.step(1200).emit('browser.navigate', { ws: wsOrchard, panel: lBrowser, parent: panelSpan[lBrowser], msg: 'Browser navigated.', data: { host: 'weather.example' } })
  L1.step(3200).emit('browser.bot_check', { ws: wsOrchard, panel: lBrowser, parent: panelSpan[lBrowser], msg: 'The page showed a bot check.', data: { host: 'weather.example' } })
  L1.step(900).emit('browser.load.fail', { ws: wsOrchard, panel: lBrowser, parent: panelSpan[lBrowser], msg: 'A page failed to load.', data: { host: 'maps.example', code: 'err-name-not-resolved' } })
  L1.step(30000).emit('browser.timeout', { ws: wsOrchard, panel: lBrowser, parent: panelSpan[lBrowser], msg: 'A page timed out.', data: { host: 'maps.example', ms: 30000 } })
  L1.at(T('2026-12-09 15:11:00'))
  openPanel(L1, wsOrchard, lArtifact, 'artifact', { title: 'Harvest chart' })
  L1.step(2100).emit('panel.load.fail', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], tags: ['first-load'], msg: 'Artifact panel failed to load.', data: { type: 'artifact', code: 'load-timeout', firstLoad: true, openedBy: a1.actor } })
  L1.step(4000).emit('panel.render.error', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact render error.', data: { type: 'artifact', error: 'TypeError: cannot read properties of undefined (reading \'rows\')' } })
  L1.step(40000).emit('app.crash', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Renderer gone: crashed (exit 11).', data: { process: 'renderer', reason: 'crashed', exitCode: 11, activePanels: [lArtifact, lChat], activeAgents: [] } })
  L1.step(1100).emit('panel.load.ok', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact panel reloaded.', data: { type: 'artifact', ms: 940, reload: true } })
  L1.step(5000).emit('panel.load.slow', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact panel loaded slowly.', data: { type: 'artifact', ms: 6400 } })
  L1.step(2000).emit('panel.rename', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact panel renamed.', data: { type: 'artifact', title: 'Harvest chart (v2)', from: 'Harvest chart' } })
  L1.step(9000).emit('panel.move', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact panel moved.', data: { type: 'artifact', to: 'window-2' } })
  // The person closes the chart and opens it again 12 s later (pattern: reopened soon).
  L1.step(6000).emit('panel.close', { ws: wsOrchard, panel: lArtifact, parent: panelSpan[lArtifact], msg: 'Artifact panel closed.', data: { type: 'artifact' } })
  const lArtifact2 = uuid()
  openPanel(L1.step(12000), wsOrchard, lArtifact2, 'artifact', { title: 'Harvest chart (v2)' })
  L1.step(800).emit('panel.load.ok', { ws: wsOrchard, panel: lArtifact2, parent: panelSpan[lArtifact2], msg: 'Artifact panel loaded.', data: { type: 'artifact', ms: 760, reload: false } })
  L1.at(T('2026-12-09 15:30:00'))
  for (let i = 0; i < 3; i++) { L1.emit('log.error', { msg: 'fs readDir failed: no runtime for workspace', fp: 'log.error:fs-readDir-no-runtime', data: { message: 'fs readDir failed: no runtime for workspace', stack: 'Error: no runtime\n    at readDir (main/fs.ts:88:11)\n    at async handler (main/ipc/fs.ts:40:5)' } }); L1.step(int(2000, 9000)) }
  // Near miss: the editor closed and opened again 20 minutes later is not "reopened soon".
  L1.step(1000).emit('panel.close', { ws: wsOrchard, panel: lEditor, parent: panelSpan[lEditor], msg: 'Editor panel closed.', data: { type: 'editor' } })
  const extId = 'harvest-tracker'
  L1.step(60000).emit('ext.install', { ws: wsOrchard, msg: 'Extension installed.', data: { id: extId, version: '1.2.0', source: 'user', action: 'install' } })
  const lExt = uuid()
  openPanel(L1.step(2000), wsOrchard, lExt, 'extension', { title: 'Harvest tracker' })
  L1.step(3000).emit('panel.console.error', { ws: wsOrchard, panel: lExt, parent: panelSpan[lExt], msg: 'Extension panel console error.', data: { type: 'extension', consoleLevel: 'error', message: 'Uncaught RangeError: Invalid time value', extension: extId } })
  // Not enough to diagnose: an older writer's record-less failure (no layer, no evidence).
  L1.step(1000).emit('ext.error', { ws: wsOrchard, msg: 'Extension reported an error.', data: { id: extId, message: 'storage quota exceeded' } })
  L1.step(1000).emit('ext.server.exit', { ws: wsOrchard, msg: 'Extension server exited (1).', data: { id: extId, exitCode: 1 } })
  L1.at(T('2026-12-09 15:55:00'))
  const lEditor2 = uuid()
  openPanel(L1, wsOrchard, lEditor2, 'editor', { title: 'summary.md' })

  // An attached chat closes; its transcript folder is copied into archive/ first, then
  // deleted, so only the archived copy can be read.
  L1.at(T('2026-12-09 16:10:00'))
  const attached = new Session(L1, { ws: wsOrchard, panel: lEditor2, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'Attached chat', goal: 'Explain the frost table in this file', role: 'attached', transcript: 'attached', cwd: orchardDir })
  attached.start()
  attached.turn((t) => { t.tool('read', { path: 'notes/frost.md' }, { ms: 50, result: '# Frost\n\n| Block | Last frost |\n|---|---|\n| North | 12 Apr |\n| East | 2 Apr |' }) }, { say: 'Explain the frost table in this file.', reply: 'The table lists the average last frost date for each orchard block: North 12 Apr, East 2 Apr.' })
  attached.end('done')
  const chatDir = attached.transcriptDir.split('/').at(-1)
  const archRel = `archive/2026-12-09/${chatDir}/`
  L1.step(2000).emit('agent.transcript.archived', { ws: wsOrchard, panel: lEditor2, actor: attached.actor, ref: { session: attached.id }, msg: 'Transcript archived before deletion.', data: { original: attached.transcript, archive: archRel, reason: 'attached-chat-closed', bytes: Buffer.byteLength(attached.tx.text()), copied: true } })
  attached.deleted = true
  const txName = attached.tx.file.split('/').at(-1)
  laptop.archives.push({
    rel: archRel,
    files: {
      [txName]: attached.tx.text(),
      [txName + '.events.jsonl']: JSON.stringify({ type: 'custom', customType: 'cate.chatEvent', id: hex(8), parentId: null, timestamp: iso(attached.startTrue + 5000), data: { kind: 'image-paths', text: 'Explain the frost table in this file.', paths: [] } }) + '\n',
    },
  })
  L1.at(T('2026-12-09 17:40:00'))
  L1.emit('ws.close', { ws: wsLight, msg: 'Workspace closed.' })
  L1.emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: countLevels(L1) } })

  // ---------------- Laptop L2: 9 Dec 21:30 → crash 10 Dec 00:40 ----------------
  const L2 = laptop.startRun(T('2026-12-09 21:30:00'))
  L2.step(700).emit('ws.open', { ws: wsOrchard, msg: 'Workspace opened.', data: { name: 'Orchard Notes', remote: 'local' } })
  const l2Chat = uuid()
  openPanel(L2.step(900), wsOrchard, l2Chat, 'cateAgent', { title: 'Harvest schedule' })
  L2.at(T('2026-12-09 23:05:00'))
  const a3 = new Session(L2, { ws: wsOrchard, panel: l2Chat, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'Harvest schedule', goal: 'Draft the harvest schedule for next week', cwd: orchardDir })
  a3.start()
  // Server activity in the same minutes, so the clock jump has something to cross.
  S1.at(T('2026-12-09 23:08:30'))
  for (let i = 0; i < 12; i++) { S1.emit('panel.focus', { ws: wsGarden, panel: srvBoard, msg: 'Board panel focused.', data: { type: 'kanban' } }); S1.step(15000) }
  a3.turn((t) => {
    t.tool('read', { path: 'schedule/template.md' }, { ms: 80 })
    // Events in the 90 s before the jump, so ts really goes back inside this run (and the
    // transcript's timestamps go back with it: placing entries by time would misorder them).
    L2.at(T('2026-12-09 23:09:00'))
    for (const f of ['calendar.md', 'pickers.md', 'weather.md', 'frost.md']) { t.tool('read', { path: `schedule/${f}` }, { ms: int(40, 120), say: `Now ${f}.` }); L2.step(9000) }
    L2.at(T('2026-12-09 23:10:00'))
    L2.jump(-90000) // the laptop clock is set back 90 s within the run
    t.tool('write', { path: 'schedule/week-51.md', content: '# Week 51\n\n| Day | Block | Start |\n|---|---|---|\n| Mon | A | 06:00 |\n| Tue | B | 06:00 |' }, { ms: 300, say: 'Writing the schedule.' })
    t.bash('cooperate board add-card --board Orchard "Pick block B"', { ms: 900, output: 'Added card "Pick block B" to Orchard.', children: ({ span, toolCall }) => cliCall(L2, { ws: wsOrchard, panel: l2Chat, actor: a3.actor, model: a3.model, session: a3.id, parent: span, toolCall, method: 'cate.board.addCard', ms: 260 }) })
    for (let i = 0; i < 3; i++) t.tool('read', { path: `schedule/block-${'abc'[i]}.md` }, { ms: int(40, 120) })
  }, { say: 'Draft next week\'s harvest schedule from the template.' })
  L2.at(T('2026-12-09 23:50:00'))
  L2.emit('app.crash', { ws: wsOrchard, msg: 'GPU process gone: crashed.', data: { process: 'gpu', reason: 'crashed', exitCode: null, activePanels: [l2Chat], activeAgents: [a3.actor] } })
  L2.step(4000).emit('app.unhandled', { msg: 'Unhandled rejection in a renderer.', data: { where: 'renderer', message: "Cannot read properties of undefined (reading 'offsetHeight')", stack: 'at measure (renderer/layout.ts:12:3)' } })
  L2.at(T('2026-12-10 00:20:00')) // past midnight; the run stays in its 2026-12-09 folder
  a3.turn((t) => {
    t.tool('read', { path: 'schedule/week-51.md' }, { ms: 60 })
    t.bash('npm run lint', { ms: 3100 })
    t.tool('edit', { path: 'schedule/week-51.md', edits: [{ oldText: 'Mon', newText: 'Monday' }] }, { ms: 50 })
  }, { userKind: 'user.follow_up', say: 'Spell the days out in full.' })
  L2.at(T('2026-12-10 00:40:00'))
  L2.emit('app.hang', { msg: 'A window stopped responding for 8 s.', data: { ms: 8100 } })
  L2.step(300).emit('panel.focus', { ws: wsOrchard, panel: l2Chat, msg: 'Agent chat panel focused.', data: { type: 'cateAgent' } })
  L2.cutLast = true // the main process dies while writing this last line

  // ---------------- Laptop L3: 10 Dec 08:30 → 12:10, after the crash ----------------
  const L3 = laptop.startRun(T('2026-12-10 08:30:00'))
  const l2Complete = L2.events.slice(0, -1)
  L3.step(5).emit('run.crashed', { msg: `The previous run ${L2.id.slice(4, 12)} ended without run.end.`, data: { prevRun: L2.id, lastSeq: l2Complete.at(-1).seq, lastTs: l2Complete.at(-1).ts, cutOff: true, lastEvents: l2Complete.slice(-20).map((e) => e.id) } })
  L3.step(600).emit('ws.open', { ws: wsOrchard, msg: 'Workspace opened.', data: { name: 'Orchard Notes', remote: 'local' } })
  const l3Chat = uuid(), l3Term = uuid()
  openPanel(L3.step(800), wsOrchard, l3Chat, 'cateAgent', { title: 'Harvest schedule, part 2' })
  openPanel(L3.step(800), wsOrchard, l3Term, 'terminal', { title: 'zsh' })
  L3.step(200).emit('term.start', { ws: wsOrchard, panel: l3Term, msg: 'Terminal started.', data: { shell: 'zsh' } })
  L3.at(T('2026-12-10 09:04:10'))
  L3.emit('journal.gap', { msg: 'The journal folder was unavailable for 4 minutes; 37 events were missed.', data: { from: iso(T('2026-12-10 09:00:02')), to: iso(T('2026-12-10 09:04:09')), missed: 37 } })
  L3.step(1000).emit('journal.pruned', { msg: 'Removed 2 day folders (retention).', data: { from: '2026-11-08', to: '2026-11-09', bytes: 81234567, reason: 'retention', capMet: true } })
  // A chat the person deleted; its copy into archive/ failed, so the transcript is gone.
  L3.at(T('2026-12-10 09:10:00'))
  const gone = new Session(L3, { ws: wsOrchard, panel: l3Chat, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'Block C question', goal: 'Answer a question about block C', cwd: orchardDir })
  gone.start()
  gone.turn((t) => { t.tool('read', { path: 'notes/survey-orchard-b.md' }, { ms: 40 }) }, { say: 'Is block C in the orchard-b survey?', reply: 'Yes, block C is rows 40 to 61.' })
  gone.end('done')
  L3.step(5000).emit('agent.transcript.archived', { ws: wsOrchard, panel: l3Chat, actor: gone.actor, ref: { session: gone.id }, msg: 'The transcript could not be archived before deletion.', data: { original: gone.transcript, archive: null, reason: 'session-deleted', bytes: Buffer.byteLength(gone.tx.text()), copied: false, failReason: 'archive-folder-unwritable' } })
  gone.deleted = true
  L3.at(T('2026-12-10 09:30:00'))
  const a4 = new Session(L3, { ws: wsOrchard, panel: l3Chat, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'Harvest schedule, part 2', goal: 'Finish the harvest schedule and check it against the frost table', cwd: orchardDir })
  a4.start()
  a4.turn((t) => {
    t.tool('read', { path: 'schedule/week-51.md' }, { ms: 70 })
    t.tool('board_move', { card: 'Pick block B', to: 'Done' }, { ok: false, code: 'owner-only', error: 'owner-only: only the board owner can move cards to Done', ms: 60 })
    L3.step(4000).emit('user.approval', { ws: wsOrchard, panel: l3Chat, actor: a4.actor, src: 'user', msg: 'The person refused a tool.', parent: t.span, ref: { session: a4.id }, data: { tool: 'bash', decision: 'refused' } })
    L3.step(2000).emit('user.edit', { ws: wsOrchard, panel: l3Chat, actor: a4.actor, src: 'user', msg: 'The person edited a card the agent holds.', parent: t.span, ref: { session: a4.id }, data: { item: 'card' } })
    // The same read three more times (pattern: repeated identical calls).
    for (let i = 0; i < 3; i++) t.tool('read', { path: 'schedule/week-51.md' }, { ms: 50, tags: i === 2 ? ['repeated-call'] : [] })
    t.tool('ask_user', { question: 'Move the Tuesday pick to Wednesday?' }, { ms: 12000, children: () => { L3.step(9000).emit('user.ask.decline', { ws: wsOrchard, panel: l3Chat, actor: a4.actor, src: 'user', msg: 'The person declined a question.', parent: t.span, ref: { session: a4.id }, data: { waitedMs: 9000 } }) } })
    t.tool('ask_user', { question: 'Add a rain day?' }, { ms: 6000, children: () => { L3.step(4000).emit('user.ask.dismiss', { ws: wsOrchard, panel: l3Chat, actor: a4.actor, src: 'user', msg: 'The person dismissed a question.', parent: t.span, ref: { session: a4.id }, data: { waitedMs: 4000 } }) } })
  }, { say: 'Finish the schedule and check it against the frost table. Screenshot attached.', images: true })
  L3.step(3000).emit('panel.takeover', { ws: wsOrchard, panel: l3Term, parent: panelSpan[l3Term], msg: 'The person took over the terminal.', data: { type: 'terminal', from: a4.actor, by: 'person' } })
  L3.step(30000).emit('panel.release', { ws: wsOrchard, panel: l3Term, parent: panelSpan[l3Term], msg: 'The person released the terminal.', data: { type: 'terminal', to: a4.actor } })
  // A terminal agent, bound terminal and unbound terminal CLI calls.
  L3.at(T('2026-12-10 10:00:00.000'))
  L3.emit('term.agent.detected', { ws: wsOrchard, panel: l3Term, actor: `cate-term:${wsOrchard}:${uuid()}`, msg: 'An agent was detected in the terminal.', data: { agent: 'codex' } })
  const termActor = L3.events.at(-1).actor
  cliCall(L3, { ws: wsOrchard, panel: l3Term, actor: termActor, method: 'cate.panel.list', tags: ['session-level'], ms: 80 })
  const unboundTerm = uuid()
  openPanel(L3.step(1000), wsOrchard, unboundTerm, 'terminal', { title: 'zsh' })
  cliCall(L3, { ws: wsOrchard, panel: unboundTerm, method: 'cate.workspace.info', src: 'user', ms: 60 })
  // Flag F3 from the command line (no envelope), by a person in a terminal.
  L3.at(T('2026-12-10 10:12:00'))
  flagEvent(L3, laptop, { ws: wsOrchard, panel: unboundTerm, note: 'schedule export took a minute and showed nothing', via: 'cli', src: 'user' })
  // A second join of the served workspace, with its own measured offset.
  L3.at(T('2026-12-10 10:20:00'))
  L3.emit('ws.open', { ws: wsGarden, msg: 'Workspace opened.', data: { name: 'Garden Board', remote: 'joined', server: 'srv_7d41c2', clockOffset: 4201 } })
  L3.step(300000).emit('ws.close', { ws: wsGarden, msg: 'Workspace closed.' })
  // A CLI call whose tool-call id couldn't be verified; a slow export (pattern) and a call
  // just under the slow threshold (near miss).
  L3.at(T('2026-12-10 10:26:00'))
  a4.turn((t) => {
    t.bash('cooperate board show --board Orchard', { ms: 1200, output: 'Orchard\n  Backlog  Pick block B\n  Done     (12 cards)', children: ({ span }) => cliCall(L3, { ws: wsOrchard, panel: l3Chat, actor: a4.actor, model: a4.model, session: a4.id, parent: span, method: 'cate.board.show', tags: ['unverified-tool-call'], ms: 300 }) })
    t.bash('npm run export:schedule', { exitCode: 0, ms: 61000, output: '> export:schedule\nwrote export/week-51.csv (0 rows)' })
    t.bash('npx tsc --noEmit', { exitCode: 0, ms: 28000, output: '' })
  }, { userKind: 'user.prompt', say: 'Export the schedule.' })
  // Near miss: a steer long after the last tool step is not a correction of that step.
  L3.step(40000)
  a4.turn((t) => { t.tool('read', { path: 'export/week-51.csv' }, { ms: 30 }) }, { userKind: 'user.steer', say: 'Use the CSV from the export folder.' })
  // Flag F4: a long, multi-line note. It is kept whole (the flag's own cap).
  L3.at(T('2026-12-10 10:40:00'))
  const longNote = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}: the export wrote the Tuesday rows twice, then the Wednesday rows lost their block names.`).join('\n')
  flagEvent(L3, laptop, {
    ws: wsOrchard, panel: l3Chat, agentActor: a4.actor, session: a4.id, entries: a4.lastEntries(10), note: longNote,
    envelope: envelope(L3.now - 30, [
      { kind: 'workspace', id: wsOrchard, label: 'Orchard Notes' },
      { kind: 'file', id: 'schedule/week-51.md', label: 'week-51.md' },
      { kind: 'selection', id: null, label: 'Tuesday rows', detail: { truncated: true, text: '| Tue | Block A | 06:00 |\n'.repeat(20) } },
    ], { id: l3Chat, type: 'cateAgent' }),
  })
  // External tools (MCP) failing in each way §5.17 names. Every failed MCP call reaches Pi as
  // an ordinary result (isError false); only details.externalTool.outcome says it failed, and
  // the journal records it as a failure from that field.
  L3.at(T('2026-12-10 11:20:00'))
  const l3Mail = uuid()
  openPanel(L3, wsOrchard, l3Mail, 'cateAgent', { title: 'New chat' })
  const a5 = new Session(L3, { ws: wsOrchard, panel: l3Mail, actor: `cate-agent:${wsOrchard}:${uuid()}`, title: 'New chat', goal: 'Send the harvest schedule to the pickers', cwd: orchardDir })
  a5.start()
  const SERVICES = { mailbox: 'Mailbox', calendar: 'Team Calendar', localcal: 'Local Calendar', notesync: 'Notes Sync' }
  const mcp = (t, toolId, action, args, f) => {
    const reference = 'ref_' + hex(10)
    const diagnostic = { reference, ...f.diagnostic }
    const activity = { toolId, service: SERVICES[toolId], action, group: f.group ?? 'write', via: 'tool', outcome: f.ok ? 'ok' : 'failed', ...(f.ok ? {} : { diagnostic }) }
    if (f.ok) return t.tool(`${toolId}_${action}`, args, { ms: f.ms ?? int(300, 900), result: f.result ?? 'Done.', details: { externalTool: activity }, say: f.say })
    const record = { layer: f.layer, code: f.code, reference, diagnostic, request: { tool: toolId, action, args: shortArgs(args), ...(f.request ?? {}) }, ...f.evidence }
    const failText = `TOOL_FAILED: ${SERVICES[toolId]} · ${action} did not work.`
    return t.tool(`${toolId}_${action}`, args, {
      ok: false, code: f.code, ms: f.ms ?? int(200, 800), say: f.say, error: f.message, record, side: f.side, details: { externalTool: activity }, piIsError: false,
      // OQ-26: when the server explained itself, the agent's result carries that text, redacted.
      resultText: f.tellAgent ? `${failText}\nThe server said: ${f.tellAgent}` : failText,
      children: f.children,
    })
  }
  a5.turn((t) => {
    // 1. A JSON-RPC rejection of the arguments; the agent corrects "to" and the retry works.
    mcp(t, 'mailbox', 'send_message', { to: 'pickers', subject: 'Week 51 schedule', body: 'The schedule for week 51 is attached.' }, {
      layer: 'protocol', code: 'invalid-params', message: 'The server rejected the arguments: Invalid params: "to" must be an email address',
      diagnostic: { stage: 'call', kind: 'protocol', mcpCode: -32602 },
      evidence: { upstream: { jsonrpcCode: -32602, message: 'Invalid params: "to" must be an email address', data: { path: '/to' } }, connection: { transport: 'http', server: 'mail.example', reused: true, ageMs: 812000, healthBefore: 'ok', healthAfter: 'ok' }, timing: { phase: 'call', elapsedMs: 231 } },
      say: 'Sending the schedule to the pickers.',
    })
    mcp(t, 'mailbox', 'send_message', { to: 'pickers@orchard.example', subject: 'Week 51 schedule', body: 'The schedule for week 51 is attached.' }, { ok: true, result: 'Sent message m_2041.', say: 'The address must be a full email address; trying again.' })
    // 2. A reply that fails the action's output schema (interpretation, not the server).
    mcp(t, 'mailbox', 'list_messages', { label: 'pickers', limit: 20 }, {
      group: 'read', layer: 'interpretation', code: 'output-schema-mismatch', message: 'The reply did not match the action\'s output schema: /messages/0/date must be string',
      diagnostic: { stage: 'call', kind: 'response' },
      evidence: { upstream: { outputSchemaFailed: true, message: 'structured content does not match the output schema: /messages/0/date must be string' }, timing: { phase: 'call', elapsedMs: 402 } },
      side: { reply: { structuredContent: { messages: Array.from({ length: 20 }, (_, i) => ({ id: `m_${2000 + i}`, from: `picker${i + 1}@orchard.example`, date: 1765400000 + i * 3600, subject: i % 4 === 0 ? 'Re: <Week 50> & "rain"' : 'Availability' })) } }, schemaErrors: [{ instancePath: '/messages/0/date', message: 'must be string' }] },
    })
    // 3. The provider refuses (PERMISSION_DENIED); the agent is told what the server said.
    mcp(t, 'mailbox', 'send_message', { to: 'pickers@orchard.example', subject: 'Week 51 schedule', body: 'Attached.', attachment: 'export/week-51.csv' }, {
      layer: 'server', code: 'provider-denied', message: 'Mailbox refused the request: PERMISSION_DENIED',
      diagnostic: { stage: 'call', kind: 'tool', providerCode: 'PERMISSION_DENIED' },
      evidence: { upstream: { httpStatus: 403, serverText: 'Request had insufficient authentication scopes. Missing scope: mail.send.attachments (token [redacted])', requestId: 'req_' + hex(12) } },
      tellAgent: 'Request had insufficient authentication scopes. Missing scope: mail.send.attachments (token [redacted])',
    })
  }, { say: 'Send the week 51 schedule to the pickers, with the CSV attached.', reply: 'The message went out without the CSV: Mailbox refused the attachment (missing permission). The picker list could not be read either.' })
  L3.step(5000); a5.rename('Pickers mail', 'auto', { goal: 'Send the harvest schedule to the pickers and add the pick dates to the calendars' }) // the goal grows with the follow-up
  a5.turn((t) => {
    // 4. HTTP 401, and the sign-in refresh failed (invalid_grant).
    mcp(t, 'calendar', 'create_event', { title: 'Pick block B', start: '2026-12-15T06:00', end: '2026-12-15T11:00' }, {
      layer: 'auth', code: 'sign-in-expired', message: 'Team Calendar needs sign-in: the refresh was refused (invalid_grant)',
      diagnostic: { stage: 'refresh', kind: 'http', httpStatus: 401, providerCode: 'invalid_grant' },
      request: { url: 'https://calendar.example/mcp', query: ['key'], headers: ['authorization', 'mcp-session-id'] },
      evidence: { upstream: { httpStatus: 401, message: 'Unauthorized' }, connection: { transport: 'http', server: 'calendar.example', serverVersion: '2.3.0', signInExpires: iso(T('2026-12-10 06:00:00')), refreshTried: true, refreshFailure: 'invalid_grant', healthBefore: 'ok', healthAfter: 'needs-sign-in' }, timing: { phase: 'refresh', elapsedMs: 640 } },
    })
    // 5. A stdio server CoOperate started exits; its error output is kept.
    const stderrTail = "TypeError: Cannot read properties of undefined (reading 'tz')\n    at addEvent (/opt/localcal/index.js:88:14)\n    at Server.handle (/opt/localcal/node_modules/mcp/server.js:210:9)"
    mcp(t, 'localcal', 'add_event', { title: 'Pick block B', day: '2026-12-15' }, {
      layer: 'server', code: 'server-exited', message: 'Local Calendar stopped while running add_event (exit 1)',
      diagnostic: { stage: 'call', kind: 'unknown' },
      evidence: { process: { exitCode: 1, signal: null, stderrTail }, connection: { transport: 'stdio', server: 'localcal', serverVersion: '0.4.1', healthBefore: 'ok', healthAfter: 'program exited' } },
      children: () => { L3.step(300).emit('mcp.server.exit', { ws: wsOrchard, msg: 'MCP server localcal exited (1).', data: { tool: 'localcal', exitCode: 1, signal: null, stderrTail, error: { layer: 'server', code: 'server-exited', process: { exitCode: 1, signal: null, stderrTail } } } }) },
    })
    // 6. The connection is refused.
    mcp(t, 'notesync', 'push', { folder: 'schedule' }, {
      layer: 'connection', code: 'connection-refused', message: 'Notes Sync is not reachable (ECONNREFUSED)',
      diagnostic: { stage: 'initialize', kind: 'network', networkCode: 'ECONNREFUSED' },
      evidence: { connection: { transport: 'http', server: 'notes-sync.local', reused: false, healthBefore: 'ok', healthAfter: 'address unavailable', networkCode: 'ECONNREFUSED' }, timing: { phase: 'connect', elapsedMs: 14 } },
    })
    // 7. A time-out, with the phase and the side that stalled.
    mcp(t, 'mailbox', 'search', { query: 'from:pickers after:2026-12-01' }, {
      group: 'read', layer: 'server', code: 'timeout', message: 'Mailbox did not answer search within 60 s', ms: 60000,
      diagnostic: { stage: 'call', kind: 'timeout' },
      evidence: { timing: { phase: 'call', elapsedMs: 60000, limitMs: 60000, timedOutSide: 'server' }, connection: { transport: 'http', server: 'mail.example', reused: true, ageMs: 1100000 } },
    })
    // 8. CoOperate's own code throws; today this reads as the model's bad-args. The reverse
    //    endpoint's internal error carries the same reference as its main.log line.
    const reference = 'ref_' + hex(10)
    const exception = { name: 'TypeError', message: "Cannot read properties of undefined (reading 'columns')", stack: "TypeError: Cannot read properties of undefined (reading 'columns')\n    at archiveCard (main/boards/archive.ts:57:22)\n    at handler (main/cateApiHandlers.ts:412:11)", causes: [{ name: 'SourceError', message: 'board file read failed' }], location: 'main/boards/archive.ts:57 (build 1a2b3c4)' }
    t.tool('board_archive', { board: 'Orchard', card: 'Pick block B' }, {
      ok: false, code: 'host-exception', message: undefined, error: 'internal: CoOperate failed while archiving the card (reference ' + reference + ')',
      record: { layer: 'host', code: 'host-exception', reference, exception, request: { tool: 'board_archive', args: { board: 'Orchard', card: 'Pick block B' } } },
      children: () => { L3.step(40).emit('app.internal', { ws: wsOrchard, msg: 'The reverse endpoint failed: internal.', data: { where: 'reverse endpoint cate.board.archive', message: exception.message, error: { layer: 'host', code: 'host-exception', reference, exception } } }) },
    })
  }, { userKind: 'user.follow_up', say: 'Add the pick dates to both calendars and push the schedule folder.', reply: 'None of it worked: the calendar needs sign-in, the local calendar stopped, Notes Sync is not running, the search timed out and archiving the card failed inside CoOperate.' })
  L3.step(2000)
  a5.end('done')

  // Remote runtime failures and a watcher failure; a log error whose stack is over the cap.
  L3.at(T('2026-12-10 11:50:00'))
  // An MCP failure no tool call carries: the sign-in refresh while connecting at start-up.
  L3.emit('mcp.fail', { ws: wsOrchard, msg: 'MCP sign-in refresh failed for teamcal.', data: { tool: 'teamcal', phase: 'refresh', code: 'sign-in-expired', message: 'Team Calendar needs sign-in: the refresh was refused (invalid_grant)', error: { layer: 'auth', code: 'sign-in-expired', reference: 'ref_5c0de11a9b', diagnostic: { reference: 'ref_5c0de11a9b', stage: 'refresh', kind: 'http', httpStatus: 400, providerCode: 'invalid_grant' }, request: { url: 'https://auth.calendar.example/token', method: 'POST' }, upstream: { httpStatus: 400, message: 'invalid_grant' }, connection: { transport: 'http', server: 'calendar.example', refreshTried: true, refreshFailure: 'invalid_grant', healthBefore: 'connecting', healthAfter: 'needs-sign-in' }, timing: { phase: 'refresh', elapsedMs: 380 } } } })
  L3.emit('ws.runtime.fail', { ws: wsLight, msg: 'Remote runtime connection failed.', data: { code: 'connection-refused', message: 'connect ECONNREFUSED build-box:22', error: { layer: 'connection', code: 'connection-refused', connection: { transport: 'ssh', server: 'build-box', healthBefore: 'connected', healthAfter: 'unreachable', networkCode: 'ECONNREFUSED' }, timing: { phase: 'connect', elapsedMs: 412 } } } })
  L3.step(20000).emit('ws.watch.fail', { ws: wsOrchard, msg: 'File watcher failed.', data: { code: 'emfile', error: 'EMFILE: too many open files, watch' } })
  L3.step(1000).emit('app.ipc.fail', { msg: 'An IPC handler threw.', data: { channel: 'fs:readDir', error: 'no runtime for workspace' } })
  L3.step(1000).emit('app.update.error', { msg: 'The update check failed.', data: { error: 'net::ERR_INTERNET_DISCONNECTED' } })
  L3.step(1000).emit('log.error', { msg: 'schedule export: row writer failed', fp: 'log.error:export-row-writer', data: { message: 'schedule export: row writer failed', stack: Array.from({ length: 40 }, (_, i) => `    at writeRow${i} (main/export/rows.ts:${100 + i}:7)`).join('\n') } })
  L3.step(1000).emit('term.exit', { ws: wsOrchard, panel: l3Term, msg: 'Terminal exited (0).', data: { exitCode: 0 } })

  // ---------------- Laptop L4: a dev build sharing the folder, 10 Dec 10:00 → 10:30 ----------------
  const L4 = laptop.startRun(T('2026-12-10 10:00:00.000'), { build: 'dev', version: '0.25.0-dev', commit: '9f8e7d6' })
  // L4 started at exactly the same ms as L3's term.agent.detected: a tie within one journal.
  L4.step(2000).emit('ws.open', { ws: wsOrchard, msg: 'Workspace opened.', data: { name: 'Orchard Notes', remote: 'local' } })
  L4.step(3000).emit('ws.open', { ws: wsGarden, msg: 'Workspace opened.', data: { name: 'Garden Board', remote: 'joined', server: 'srv_7d41c2', clockOffset: 4260 } })
  L4.step(60000).emit('agent.plan.update', { v: 2, level: 'info', src: 'agent', ws: wsOrchard, msg: 'The agent updated its plan (3 steps).', data: { steps: 3 } })
  L4.at(T('2026-12-10 10:30:00')).emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: countLevels(L4) } })

  L3.at(T('2026-12-10 12:10:00'))
  a4.end('done')
  L3.emit('ws.close', { ws: wsOrchard, msg: 'Workspace closed.' })
  L3.emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: countLevels(L3) } })

  // ---------------- Server, day 2 ----------------
  S1.at(T('2026-12-10 09:15:00'))
  const gB = new Session(S1, { ws: wsGarden, panel: srvChat, actor: `cate-agent:${wsGarden}:${uuid()}`, title: 'Winter pruning', goal: 'Plan the winter pruning cards', cwd: gardenDir })
  gB.start()
  gB.turn((t) => {
    t.tool('board_list', { board: 'Garden Board' }, { ms: 190 })
    t.tool('board_add', { title: 'Prune the pear row' }, { ms: 150 })
  }, { say: 'Plan the winter pruning cards.' })
  // An unusually long turn: fourteen searches, none slow on its own.
  gB.turn((t) => {
    for (let i = 0; i < 14; i++) t.tool('board_search', { query: `pruning row ${i + 1}` }, { ms: 21000 + int(0, 2000), result: `${i % 3} cards match "pruning row ${i + 1}".` })
  }, { userKind: 'user.follow_up', say: 'Check every row has a card.', reply: 'Rows 1 to 14 checked; rows 3, 6, 9 and 12 have no card yet.' })
  // The agent's Pi process dies with a tool call open; Pi never writes that call's entries.
  S1.step(4000)
  const openCall = 'toolu_' + hex(12)
  S1.emit('agent.process.exit', gB.base({ msg: 'The agent process exited unexpectedly (137).', ref: { toolCall: openCall }, data: { exitCode: 137, reason: 'killed', errorLevel: 'run_error', lastToolCall: openCall, openToolCalls: [openCall] } }))
  S1.at(T('2026-12-10 14:00:00'))
  S1.emit('ws.runtime.fail', { ws: wsGarden, msg: 'A screen disconnected.', level: 'warn', data: { code: 'connection-closed', message: 'the joined computer closed the connection', error: { layer: 'connection', code: 'connection-closed', connection: { transport: 'ws', healthBefore: 'connected', healthAfter: 'closed', networkCode: 'ECONNRESET' } } } })
  S1.at(T('2026-12-10 22:00:00'))
  S1.emit('ws.close', { ws: wsGarden, msg: 'Workspace closed.' })
  S1.emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: countLevels(S1) } })

  return { laptop, server }
}

function countLevels(run) {
  const c = { debug: 0, info: 0, warn: 0, error: 0 }
  for (const e of run.events) c[e.level]++
  c.info++ // the run.end about to be written
  return c
}

// --- a realistic day, for the timing check -------------------------------------------

export function buildDay(eventsWanted, seed = 7) {
  // Two journals over one day, three runs writing at the same time, so the merge has
  // several sources: a laptop (morning and afternoon runs) and a server (all day).
  rnd = mulberry32(seed)
  truth.length = 0
  const laptop = new Journal({ name: 'day-laptop', computer: 'Busy Laptop', role: 'computer', skew: 0, home: LAPTOP_HOME })
  const server = new Journal({ name: 'day-server', computer: 'Busy Server', role: 'server', serverId: 'srv_busy', skew: 1500, home: SERVER_HOME })
  // Tool results for the timing day: a read returns 10 to 120 lines of about 60 characters,
  // a shell command 1 to 40 lines, anything else one line (results.json states this).
  const lines = (n, what) => Array.from({ length: n }, (_, i) => `${what} line ${i + 1}: value ${int(0, 99999)} in a made-up file`).join('\n')
  const dayResult = (tool) => (tool === 'read' ? lines(int(10, 120), 'read') : tool === 'bash' ? lines(int(1, 40), 'out') : `${tool}: ok`)
  const fill = (run, want) => {
    const ws = uuid()
    run.emit('ws.open', { ws, msg: 'Workspace opened.', data: { name: 'Busy Workspace', remote: 'local' } })
    const panels = Array.from({ length: 12 }, () => uuid())
    for (const p of panels) run.step(300).emit('panel.open', { ws, panel: p, msg: 'Panel opened.', data: { type: 'editor' } })
    const tools = ['read', 'grep', 'edit', 'write', 'board_list', 'board_move', 'browser_snapshot']
    let sessions = 0
    while (run.events.length < want - 20) {
      const s = new Session(run, { ws, panel: pick(panels), actor: `cate-agent:${ws}:${uuid()}`, title: `Task ${sessions + 1}`, goal: `Routine task ${++sessions}`, cwd: `${run.journal.home}/Projects/busy` })
      s.start()
      const turns = int(3, 12)
      for (let k = 0; k < turns && run.events.length < want - 20; k++) {
        s.turn((t) => {
          const calls = int(3, 25)
          for (let c = 0; c < calls; c++) {
            if (rnd() < 0.3) t.bash(pick(['npm test', 'git status', 'ls', 'cooperate panel list']), { exitCode: rnd() < 0.15 ? 1 : 0, ms: int(100, 3000), output: dayResult('bash') })
            else { const tool = pick(tools); t.tool(tool, { path: `src/file-${int(1, 400)}.ts` }, { ms: int(20, 600), ok: rnd() > 0.05, code: 'no-match', result: dayResult(tool) }) }
            if (rnd() < 0.05) run.emit('panel.focus', { ws, panel: pick(panels), msg: 'Panel focused.', data: { type: 'editor' } })
            if (rnd() < 0.01) run.emit('log.warn', { msg: 'slow fs read', fp: 'log.warn:slow-fs-read', data: { message: 'slow fs read' } })
          }
        }, { thinkMs: int(200, 1500), say: lines(int(1, 6), 'ask'), reply: lines(int(1, 12), 'reply') })
      }
      s.end('done')
    }
    run.emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: countLevels(run) } })
  }
  fill(server.startRun(T('2026-12-11 06:00:00')), Math.round(eventsWanted * 0.4))
  fill(laptop.startRun(T('2026-12-11 07:00:00')), Math.round(eventsWanted * 0.3))
  const pm = laptop.runs[0].now + 3600000
  fill(laptop.startRun(pm), eventsWanted - Math.round(eventsWanted * 0.4) - Math.round(eventsWanted * 0.3))
  return { laptop, server }
}

// --- writing -----------------------------------------------------------------------

function journalReadme(journal) {
  return `# CoOperate Harness Journal

Schema version: ${SCHEMA_VERSION}

This folder is the Harness Journal that CoOperate's *Optimization capture* writes on
**${journal.computer}**${journal.role === 'server' ? ' (an Always-On server)' : ''}. It records what happened in CoOperate: agent
tool calls and their errors, shell exit codes, \`cooperate\` CLI calls, sessions, workers,
panels, crashes and the flags a person saved. It is local only: nothing in it is uploaded.

## How to read it: count first, read second

1. Run the journal tool from this folder: \`tools/journal summary\` (\`tools\\journal summary\`
   on Windows). It uses Node if installed, else CoOperate's own copy. It lists days, runs,
   sessions, counts and the ranked findings; \`tools/journal findings\` lists only what needs review.
2. Read the \`index/\` files: \`runs.jsonl\`, \`sessions.jsonl\`, \`fingerprints.jsonl\`.
3. Then read only the run files behind what you are looking for, through the tool's filters
   (\`tools/journal help\`), or the files in \`runs/YYYY-MM-DD/\` directly.
4. Last, follow an event's \`ref\` into its transcript, or its copy in \`archive/\`.
   A failure's error record may point to a side file in \`details/YYYY-MM-DD/<event id>.json\`
   (a reply body, schema errors, a longer stderr): it is kept and cleared with that day's runs.

\`schema/events.schema.json\` validates every line; \`schema/kinds.md\` lists every kind with
its meaning, an example and its lane.

**Never copy real content from this journal into tests, fixtures or commits.** Reproduce the
scenario with made-up data instead.
`
}

function flagsMd(day, flags) {
  const out = [`# Flags · ${day}`, '', 'Saved with "Flag this moment". Add notes below any entry by hand; CoOperate only appends.', '']
  for (const f of flags) {
    out.push(`## ${localTime(Date.parse(f.ev.ts))} · ${f.ev.id}`, '', `- Where: ${f.crumbs}`, `- Event: \`${f.ev.id}\``, '', ...f.note.split('\n').map((l) => `> ${l}`), '')
  }
  return out.join('\n')
}

// The index builder reads the run files back from disk and shares no code with the
// journal tool (REQ-010: rebuilt from the run files).
export function buildIndexFromDisk(dir) {
  const runsDir = path.join(dir, 'runs')
  const runs = []
  const sessions = new Map()
  const fps = new Map()
  for (const day of fs.existsSync(runsDir) ? fs.readdirSync(runsDir).sort() : []) {
    for (const f of fs.readdirSync(path.join(runsDir, day)).filter((x) => x.endsWith('.jsonl')).sort()) {
      const file = path.join(runsDir, day, f)
      const text = fs.readFileSync(file, 'utf8')
      const rows = text.split('\n')
      if (rows.at(-1) === '') rows.pop()
      const r = { id: f.replace(/\.jsonl$/, ''), day, bytes: Buffer.byteLength(text), start: null, end: null, build: null, version: null, commit: null, pi: null, computer: null, events: 0, skipped: 0, byLevel: { debug: 0, info: 0, warn: 0, error: 0 }, toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, crashesWithPanel: 0, crashesWithoutPanel: 0, runCrashed: 0, flags: 0, lastFlagTs: null, unknownKinds: 0 }
      for (const row of rows) {
        let e
        try { e = JSON.parse(row) } catch { r.skipped++; continue }
        r.events++
        r.byLevel[e.level] = (r.byLevel[e.level] ?? 0) + 1
        if (!KINDS[e.kind] || e.v !== SCHEMA_VERSION) r.unknownKinds++
        if (e.kind === 'run.start') Object.assign(r, { start: e.ts, build: e.data.build, version: e.data.version, commit: e.data.commit, pi: e.data.pi, computer: e.data.computer })
        if (e.kind === 'run.end') r.end = e.ts
        if (e.kind === 'agent.tool.call') { r.toolCalls++; if (e.data.shell) { r.bashCalls++; if (['failure', 'timeout', 'execution-error'].includes(e.data.shell.outcome)) r.bashFailed++ } }
        if (e.kind === 'agent.tool.error') r.toolErrors++
        if (e.kind === 'app.crash') e.panel ? r.crashesWithPanel++ : r.crashesWithoutPanel++
        if (e.kind === 'run.crashed') r.runCrashed++
        if (e.kind === 'user.flag') { r.flags++; r.lastFlagTs = e.ts }
        if (e.kind === 'agent.session.start') sessions.set(e.data.session, { session: e.data.session, run: r.id, start: e.ts, end: null, transcript: e.data.transcript, remote: e.data.remote, archive: null, ws: e.ws, actor: e.actor, role: e.data.role, name: e.data.name ?? null, goal: e.data.goal, outcome: null })
        if (e.kind === 'agent.outcome' && sessions.has(e.ref?.session)) sessions.get(e.ref.session).outcome = e.data.outcome
        if (e.kind === 'agent.session.end' && sessions.has(e.ref?.session)) sessions.get(e.ref.session).end = e.ts
        if (e.kind === 'agent.process.exit' && sessions.has(e.ref?.session)) sessions.get(e.ref.session).outcome ??= 'process-exit'
        if (e.kind === 'agent.transcript.archived' && sessions.has(e.ref?.session) && e.data.copied) sessions.get(e.ref.session).archive = e.data.archive
        if (e.fp) {
          const x = fps.get(e.fp) ?? { fp: e.fp, kind: e.kind, count: 0, occurrences: 0, first: e.ts, last: e.ts, versions: new Set(), pi: new Set(), examples: [] }
          x.count++
          x.occurrences += 1 + (e.data?.repeats ? e.data.repeats - 1 : 0)
          if (e.ts < x.first) x.first = e.ts
          if (e.ts > x.last) x.last = e.ts
          x.versions.add(r.version); x.pi.add(r.pi)
          if (x.examples.length < 5) x.examples.push(e.id)
          fps.set(e.fp, x)
        }
      }
      if (!r.end) r.end = 'crashed'
      runs.push(r)
    }
  }
  return {
    'runs.jsonl': runs.map((r) => JSON.stringify(r)).join('\n') + (runs.length ? '\n' : ''),
    'sessions.jsonl': [...sessions.values()].map((s) => JSON.stringify(s)).join('\n') + (sessions.size ? '\n' : ''),
    'fingerprints.jsonl': [...fps.values()].sort((a, b) => b.count - a.count || (a.fp < b.fp ? -1 : 1)).map((x) => JSON.stringify({ ...x, versions: [...x.versions].sort(), pi: [...x.pi].sort() })).join('\n') + (fps.size ? '\n' : ''),
  }
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

// The Pi session files, where each computer keeps them: under hosts/<host>/, with the
// journal's made-up home replaced by that folder. Deleted chats, transcripts Pi never wrote
// and remote-runtime locators are left out (the journal tool must say it can't read them).
export function writeTranscripts(journal, hostsDir) {
  let n = 0
  for (const s of journal.transcripts) {
    const f = s.tx.file
    if (!f || s.deleted || !f.startsWith(journal.home + '/')) continue
    writeFile(path.join(hostsDir, f.slice(journal.home.length + 1)), s.tx.text())
    n++
  }
  return n
}

export function writeJournal(journal, dir, { withTool = true } = {}) {
  fs.rmSync(dir, { recursive: true, force: true })
  writeFile(path.join(dir, 'README.md'), journalReadme(journal))
  const schema = buildSchema()
  writeFile(path.join(dir, 'schema', 'events.schema.json'), JSON.stringify(schema, null, 2) + '\n')
  const examples = {}
  for (const r of journal.runs) for (const e of r.events) if (!examples[e.kind] && KINDS[e.kind]) examples[e.kind] = { kind: e.kind, level: e.level, msg: e.msg, ...(e.data ? { data: Object.fromEntries(Object.entries(e.data).filter(([k]) => k !== 'envelope' && k !== 'counts' && k !== 'capture' && k !== 'lastEvents')) } : {}) }
  writeFile(path.join(dir, 'schema', 'kinds.md'), buildKindsMd(examples))
  fs.mkdirSync(path.join(dir, 'archive'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'flags'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'index', 'live'), { recursive: true })
  for (const r of journal.runs) {
    const lines = r.events.map((e) => JSON.stringify(e))
    let text = lines.join('\n') + '\n'
    if (r.cutLast) {
      const last = lines.at(-1)
      text = lines.slice(0, -1).join('\n') + '\n' + last.slice(0, Math.floor(last.length * 0.6))
    }
    writeFile(path.join(dir, 'runs', r.dayFolder, r.id + '.jsonl'), text)
  }
  const byDay = new Map()
  for (const f of journal.flags) { if (!byDay.has(f.day)) byDay.set(f.day, []); byDay.get(f.day).push(f) }
  for (const [day, flags] of byDay) writeFile(path.join(dir, 'flags', day + '.md'), flagsMd(day, flags))
  for (const a of journal.archives) for (const [name, content] of Object.entries(a.files)) writeFile(path.join(dir, a.rel, name), content)
  for (const d of journal.details) writeFile(path.join(dir, d.rel), JSON.stringify(d.content, null, 2) + '\n')
  for (const [name, content] of Object.entries(buildIndexFromDisk(dir))) writeFile(path.join(dir, 'index', name), content)
  if (withTool) {
    // The tool and its two launchers, as CoOperate writes them (Research §6.8 item 1).
    writeFile(path.join(dir, 'tools', 'journal.mjs'), fs.readFileSync(path.join(HERE, 'harness-journal.mjs')))
    writeFile(path.join(dir, 'tools', 'journal'), fs.readFileSync(path.join(HERE, 'harness-journal-launcher.sh')))
    fs.chmodSync(path.join(dir, 'tools', 'journal'), 0o755)
    writeFile(path.join(dir, 'tools', 'journal.cmd'), fs.readFileSync(path.join(HERE, 'harness-journal-launcher.cmd')))
  }
}

export function writeFixtures(out) {
  const { laptop, server } = buildScenario()
  fs.mkdirSync(out, { recursive: true })
  writeJournal(laptop, path.join(out, 'laptop'))
  writeJournal(server, path.join(out, 'server'))
  const hosts = path.join(out, 'hosts')
  fs.rmSync(hosts, { recursive: true, force: true })
  writeTranscripts(laptop, path.join(hosts, 'travel-laptop'))
  writeTranscripts(server, path.join(hosts, 'studio-mac'))
  // The repository ignores .cooperate/ folders; the fixture transcripts sit in them on purpose.
  writeFile(path.join(hosts, '.gitignore'), '!.cooperate/\n')
  // A review ledger (Research §6.3), outside the journals, with one entry per review state:
  // still open (open, fix-proposed, wont-fix, regressed), fixed (in a later version than any
  // seen), back after a fix (fixed in an earlier version), and one entry not seen in range.
  // The last line for a fingerprint wins (bash:timeout was open, then fixed).
  writeFile(path.join(out, 'review', 'ledger.jsonl'), [
    { fingerprint: 'log.warn:watch-stale-runtime', status: 'open', date: '2026-12-01', note: 'watcher keeps a runtime id after the runtime restarts' },
    { fingerprint: 'cli.error:cate.worker.start:name-taken', status: 'fix-proposed', date: '2026-12-02', note: 'retry after a reported failure reuses the name' },
    { fingerprint: 'agent.tool.error:bash:timeout', status: 'open', date: '2026-11-20' },
    { fingerprint: 'agent.tool.error:edit:no-match', status: 'fixed@0.25.0', date: '2026-12-08', test: 'edit-tool-error-text.test.ts' },
    { fingerprint: 'agent.tool.error:bash:timeout', status: 'fixed@0.23.0', date: '2026-11-25', test: 'bash-timeout-message.test.ts' },
    { fingerprint: 'agent.model.error:rate-limit', status: 'wont-fix:model-limit', date: '2026-12-03' },
    { fingerprint: 'pattern:slow-tool:bash', status: 'regressed@0.24.0', date: '2026-12-05' },
    { fingerprint: 'agent.tool.error:spawn_agent:fetch-failed', status: 'fixed@0.23.0', date: '2026-11-18', test: 'spawn-agent-fetch.test.ts' },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n')
  // An empty journal (set up, nothing written yet), a journal from a newer schema, and a
  // folder that isn't a journal.
  const empty = path.join(out, 'empty')
  fs.rmSync(empty, { recursive: true, force: true })
  writeFile(path.join(empty, 'README.md'), journalReadme({ computer: 'Spare Laptop', role: 'computer' }))
  fs.mkdirSync(path.join(empty, 'runs'), { recursive: true })
  const newer = path.join(out, 'newer')
  fs.rmSync(newer, { recursive: true, force: true })
  writeFile(path.join(newer, 'README.md'), journalReadme({ computer: 'Future Laptop', role: 'computer' }).replace(`Schema version: ${SCHEMA_VERSION}`, 'Schema version: 2'))
  rnd = mulberry32(99)
  const fj = new Journal({ name: 'newer', computer: 'Future Laptop', role: 'computer' })
  const fr = fj.startRun(T('2026-12-10 12:00:00'), { version: '0.26.0', commit: 'abcdef0', schemaV: 2 })
  fr.step(1000).emit('agent.plan.update', { v: 2, src: 'agent', msg: 'The agent updated its plan (2 steps).', data: { steps: 2 } })
  fr.step(1000).emit('run.end', { msg: 'CoOperate quit.', data: { reason: 'quit', counts: { debug: 0, info: 3, warn: 0, error: 0 } } })
  for (const e of fr.events) e.v = 2
  writeFile(path.join(newer, 'runs', fr.dayFolder, fr.id + '.jsonl'), fr.events.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const notJ = path.join(out, 'not-a-journal')
  fs.rmSync(notJ, { recursive: true, force: true })
  writeFile(path.join(notJ, 'notes.txt'), 'Just a folder with a note in it.\n')

  // The oracle, outside the journal folders.
  const all = [...laptop.runs, ...server.runs]
  const byId = new Map()
  for (const r of all) for (const e of r.events) byId.set(e.id, { run: r, e })
  const cut = all.filter((r) => r.cutLast).map((r) => r.events.at(-1).id)
  const order = [...truth].filter((t) => byId.has(t.id) && !cut.includes(t.id)).sort((a, b) => a.trueT - b.trueT || a.gen - b.gen)
  const manifest = {
    note: 'Ground truth from the generator. Not part of any journal. trueT is the simulated true time; the journals only see wall clocks derived from it.',
    clocks: { laptop: { skewMs: 0, jumps: laptop.runs.flatMap((r) => r.jumps.map((j) => ({ run: r.id, atTs: iso(j.at), deltaMs: j.delta }))) }, server: { skewMs: server.skew } },
    order: order.map((t) => ({ id: t.id, trueT: t.trueT })),
    cutLines: all.filter((r) => r.cutLast).map((r) => ({ journal: r.journal.name, file: `runs/${r.dayFolder}/${r.id}.jsonl`, line: r.events.length, id: r.events.at(-1).id })),
    newerSchema: all.flatMap((r) => r.events.filter((e) => e.v !== SCHEMA_VERSION || !KINDS[e.kind]).map((e) => e.id)),
    ties: { crossJournal: findTies(all, (a, b) => a.journal !== b.journal), withinJournal: findTies(all, (a, b) => a.journal === b.journal && a !== b) },
    counts: { laptop: laptop.runs.reduce((n, r) => n + r.events.length, 0), server: server.runs.reduce((n, r) => n + r.events.length, 0) },
  }
  writeFile(path.join(out, 'truth.json'), JSON.stringify(manifest, null, 1) + '\n')
  return manifest
}

function findTies(runs, sameGroup) {
  const byTs = new Map()
  for (const r of runs) for (const e of r.events) { if (!byTs.has(e.ts)) byTs.set(e.ts, []); byTs.get(e.ts).push({ r, e }) }
  const out = []
  for (const [ts, list] of byTs) {
    for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) {
      if (list[i].r !== list[k].r && sameGroup(list[i].r, list[k].r)) out.push({ ts, a: list[i].e.id, b: list[k].e.id })
    }
  }
  return out
}

// --- command line --------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const requested = opt('--out')
  if (!requested || requested.startsWith('--')) {
    console.error('Usage: node scripts/harness-journal-fixture.mjs --out <empty folder> [--day <events> --seed <number>]')
    process.exit(2)
  }
  const out = path.resolve(requested)
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    console.error('The synthetic journal needs an empty output folder: ' + out)
    process.exit(2)
  }
  if (opt('--day')) {
    const { laptop, server } = buildDay(Number(opt('--day')), Number(opt('--seed') ?? 7))
    writeJournal(laptop, path.join(out, 'laptop'))
    writeJournal(server, path.join(out, 'server'))
    writeTranscripts(laptop, path.join(out, 'hosts', 'laptop'))
    writeTranscripts(server, path.join(out, 'hosts', 'server'))
    const n = [...laptop.runs, ...server.runs].reduce((a, r) => a + r.events.length, 0)
    console.log(`Wrote a day of ${n} events (2 journals, 3 runs) to ${out}`)
  } else {
    const m = writeFixtures(out)
    console.log(`Wrote fixtures to ${out}: laptop ${m.counts.laptop} events, server ${m.counts.server} events, ${m.ties.crossJournal.length} cross-journal ties, ${m.ties.withinJournal.length} within-journal ties.`)
  }
}
