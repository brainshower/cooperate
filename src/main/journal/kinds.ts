// The kind catalogue: one source of truth for every journal event kind
// (Requirements §7.2, REQ-004 AC3-AC4). `schema/events.schema.json` and
// `schema/kinds.md` are generated from it. In the build this becomes
// `src/main/journal/kinds.ts`.
//
// Field specs are a small DSL:
//   'str' 'int' 'num' 'bool' 'ts' 'code' 'obj' 'any'
//   'note'           a long text kept whole (a flag's note; its line has its own cap)
//   'a|b|c'          an enumeration of string values
//   'str|null'       a nullable type (any spec + '|null')
//   'arr:<spec>'     an array of that spec
//   a trailing '?'   the field is optional


import schemaText from './journalAssets/schemaText.json'
import meanings from './journalAssets/kindMeanings.json'
import examples from './journalAssets/examples.json'

export const SCHEMA_VERSION = 1

// The line cap (REQ-005 AC5), and the flag's own cap: a flag keeps the person's note whole
// (Matt, 2026-12-11), so a long dictated note fits.
export const LINE_CAP = 2048
export const FLAG_LINE_CAP = 65536
// A flagged browser panel's page evidence (REQ-070) holds up to 20 console lines and 30 media
// pipeline lines of 300 characters, so its line has a cap of its own.
export const EVIDENCE_LINE_CAP = 32768
// A CPU profile's summary names up to 15 functions, each with its file (REQ-072 AC4).
export const PROFILE_LINE_CAP = 8192
// Memory growth carries up to 24 samples and an allocation summary of 15 sites and 20 types (REQ-074).
export const MEMORY_GROWTH_LINE_CAP = 8192
export const lineCapOf = (kind: string) => (kind === 'user.flag' ? FLAG_LINE_CAP
  : kind === 'browser.evidence' || kind === 'perf.evidence' ? EVIDENCE_LINE_CAP
    : kind === 'app.profile' ? PROFILE_LINE_CAP : kind === 'app.memory.growth' ? MEMORY_GROWTH_LINE_CAP : LINE_CAP)

export const LANES = ['conduit', 'process', 'action', 'guardianship', 'verification', 'transparency']

export const LEVELS = ['debug', 'info', 'warn', 'error']
export const SRCS = ['user', 'agent', 'harness', 'panel', 'app']

// REQ-011 AC3: the fixed tag list.
export const TAGS = ['retried', 'repeated-call', 'slow', 'first-load', 'after-compaction', 'session-level', 'truncated', 'unverified-tool-call']

export const ERROR_LEVELS = 'tool_error|process_exit|model_error|run_error|app_error'
export const SHELL_OUTCOMES = 'success|failure|timeout|aborted|execution-error'
export const PANEL_TYPES = 'terminal|browser|editor|outline|canvas|cateAgent|document|extension|kanban|map|search|contextReadout|artifact'
// The processes a sample names (REQ-074): CoOperate's main process and windows, extension and
// browser pages, the GPU and utility processes, a workspace's runtime, and any other.
export const PROCESS_TYPES = 'main|window|extension|page|gpu|utility|runtime|other'

// Codes whose lane differs from their kind's lane (finding: a per-kind map can't place
// `owner-only` under guardianship and `name-taken` under process when both are
// `agent.tool.error` / `cli.error`).
export const LANE_BY_CODE = {
  'owner-only': 'guardianship',
  'not-card-holder': 'guardianship',
  'approval-refused': 'guardianship',
  'name-taken': 'process',
  'worker-failed': 'process',
}

// The error record (Research §5.17.2): which layer a failure came from, and the evidence that
// layer needs. `diagnostic` is the MCP diagnostic as the working tree defines it
// (src/shared/externalTools/types.ts ToolFailureDiagnostic); its `reference` matches the
// main.log line and the chat's tool card. Large parts go to a side file (`side`).
export const ERROR_LAYERS = ['model-args', 'policy', 'ipc', 'host', 'connection', 'auth', 'transport', 'protocol', 'server', 'interpretation', 'runtime-rpc', 'provider', 'tool-answer']
// What each layer needs before a failure can be diagnosed (the "not enough to diagnose"
// finding checks this). Each entry lists alternatives: one of them must be present.
export const LAYER_EVIDENCE = {
  'model-args': ['validation'], policy: ['validation'], ipc: ['exception', 'timing'], host: ['exception.stack'],
  connection: ['connection.networkCode', 'diagnostic.networkCode'], auth: ['upstream.httpStatus', 'connection.refreshFailure'],
  transport: ['upstream.httpStatus'], protocol: ['upstream.jsonrpcCode'], server: ['upstream.serverText', 'process.exitCode', 'process.signal', 'timing.timedOutSide'],
  interpretation: ['upstream.outputSchemaFailed', 'upstream.message'], 'runtime-rpc': ['exception', 'timing'], provider: ['upstream.httpStatus', 'upstream.message'],
  'tool-answer': ['upstream.message'],
}
export const FAILURE_KINDS = ['agent.tool.error', 'cli.error', 'ws.runtime.fail', 'ext.error', 'app.internal', 'mcp.server.exit', 'mcp.fail', 'provenance.record.fail']

export const KINDS = {
  // run.
  'run.start': { level: 'info', src: 'harness', lane: null,
    data: { build: 'release|dev|test', version: 'str', commit: 'str', electron: 'str', node: 'str', os: 'str', pi: 'str', tzOffset: 'int', computer: 'str', role: 'computer|server', serverId: 'str?', capture: 'obj', afterClear: 'bool?' }, },
  'run.end': { level: 'info', src: 'harness', lane: null,
    data: { reason: 'quit|capture-off|folder-changed|cleared', counts: 'obj' } },
  'run.crashed': { level: 'error', src: 'harness', lane: null,
    data: { prevRun: 'str', lastSeq: 'int', lastTs: 'ts', cutOff: 'bool', lastEvents: 'arr:str' } },
  // journal.
  'journal.gap': { level: 'warn', src: 'harness', lane: null,
    data: { from: 'ts', to: 'ts', missed: 'int' } },
  'journal.pruned': { level: 'info', src: 'harness', lane: null,
    data: { from: 'str', to: 'str', bytes: 'int', reason: 'retention|size', capMet: 'bool?' } },
  // ws.
  'ws.open': { level: 'info', src: 'harness', lane: null,
    data: { name: 'str?', remote: 'local|ssh|wsl|joined', server: 'str?', clockOffset: 'num|null?' } },
  'ws.close': { level: 'info', src: 'harness', lane: null, data: {} },
  'ws.runtime.connect': { level: 'info', src: 'harness', lane: null,
    data: { remote: 'ssh|wsl', host: 'str', runtimeVersion: 'str', clockOffset: 'num|null', cliMarked: 'bool' } },
  'ws.runtime.fail': { level: 'error', src: 'harness', lane: null,
    data: { code: 'code', message: 'str', error: 'record', repeats: 'int?' } },
  'ws.watch.fail': { level: 'warn', src: 'harness', lane: null, data: { code: 'code', error: 'str', repeats: 'int?' } },
  // panel.
  'panel.open': { level: 'info', src: 'panel', lane: null, data: { type: PANEL_TYPES, title: 'str?', server: 'str?' } },
  'panel.rename': { level: 'info', src: 'panel', lane: null, data: { type: PANEL_TYPES, title: 'str', from: 'str?', goal: 'str?', goalFrom: 'str?', server: 'str?' } },
  'panel.close': { level: 'info', src: 'panel', lane: null, data: { type: PANEL_TYPES, closedBy: 'person|agent|app|unknown?', server: 'str?' } },
  'panel.focus': { level: 'debug', src: 'panel', lane: null, data: { type: PANEL_TYPES, server: 'str?' } },
  'panel.move': { level: 'info', src: 'panel', lane: null, data: { type: PANEL_TYPES, to: 'str', server: 'str?' } },
  'panel.takeover': { level: 'info', src: 'user', lane: 'guardianship', data: { type: PANEL_TYPES, from: 'str', by: 'str', server: 'str?' } },
  'panel.release': { level: 'info', src: 'user', lane: 'guardianship', data: { type: PANEL_TYPES, to: 'str', server: 'str?' } },
  'panel.load.ok': { level: 'info', src: 'panel', lane: null, data: { type: PANEL_TYPES, ms: 'num', reload: 'bool', server: 'str?' } },
  'panel.load.fail': { level: 'error', src: 'panel', lane: 'action', data: { type: PANEL_TYPES, code: 'code', firstLoad: 'bool', openedBy: 'str?', server: 'str?' } },
  'panel.load.slow': { level: 'warn', src: 'panel', lane: 'action', data: { type: PANEL_TYPES, ms: 'num', server: 'str?' } },
  'panel.render.error': { level: 'error', src: 'panel', lane: 'action', data: { type: PANEL_TYPES, error: 'str', server: 'str?' } },
  'panel.console.error': { level: 'warn', src: 'panel', lane: 'action', data: { type: PANEL_TYPES, consoleLevel: 'str', message: 'str', extension: 'str', repeats: 'int?', server: 'str?' } },
  // browser.
  'browser.navigate': { level: 'info', src: 'panel', lane: null, data: { host: 'str' } },
  'browser.load.fail': { level: 'warn', src: 'panel', lane: 'action', data: { host: 'str', code: 'code' } },
  'browser.bot_check': { level: 'warn', src: 'panel', lane: 'action', data: { host: 'str' } },
  'browser.restore': { level: 'info', src: 'panel', lane: null, data: { host: 'str', code: 'code', attempt: 'num' } },
  'browser.timeout': { level: 'warn', src: 'panel', lane: 'action', data: { host: 'str', ms: 'num' } },
  // REQ-070: a page that stopped answering, recorded as it stops (its process ending is app.crash).
  'browser.unresponsive': { level: 'warn', src: 'panel', lane: 'action', data: { host: 'str' } },
  // REQ-070: a flagged browser panel's last 2 minutes, linked to the flag by its event id.
  'browser.evidence': { level: 'info', src: 'panel', lane: null,
    data: { flag: 'str', host: 'str', console: 'arr:obj', requests: 'arr:obj', page: 'arr:obj', media: 'arr:obj', aborted: 'int?', dropped: 'int?' } },
  // term.
  'term.start': { level: 'info', src: 'panel', lane: null, data: { shell: 'str' } },
  'term.exit': { level: 'info', src: 'panel', lane: null, data: { exitCode: 'int|null' } },
  'term.agent.detected': { level: 'info', src: 'harness', lane: 'process', data: { agent: 'str' } },
  // ext.
  'ext.install': { level: 'info', src: 'harness', lane: null, data: { id: 'str', version: 'str', source: 'str', action: 'install|remove' } },
  'ext.server.exit': { level: 'error', src: 'harness', lane: 'action', data: { id: 'str', exitCode: 'int|null' } },
  'ext.error': { level: 'error', src: 'harness', lane: 'action', data: { id: 'str', message: 'str', error: 'record', repeats: 'int?' } },
  // agent.
  'agent.session.start': { level: 'info', src: 'agent', lane: 'process',
    data: { session: 'str', role: 'main|worker|attached|composer', title: 'str', goal: 'str', name: 'str?', transcript: 'str', remote: 'bool', guidanceHash: 'str', shellCapture: 'available|unavailable', pi: 'str' }, },
  'agent.session.rename': { level: 'info', src: 'agent', lane: null,
    data: { title: 'str', from: 'str', by: 'person|agent|auto', goal: 'str?', goalFrom: 'str?' } },
  'agent.session.end': { level: 'info', src: 'agent', lane: 'process', data: { reason: 'str' } },
  'agent.process.exit': { level: 'error', src: 'agent', lane: 'process',
    data: { exitCode: 'int|null', reason: 'str', errorLevel: ERROR_LEVELS, lastToolCall: 'str|null', openToolCalls: 'arr:str' } },
  'agent.turn': { level: 'info', src: 'agent', lane: 'process',
    data: { turn: 'int', stopReason: 'str', tokens: 'obj', toolCalls: 'int', guidanceHash: 'str?' } },
  'provenance.record': { level: 'debug', src: 'agent', lane: 'transparency',
    data: { sourceKind: 'web|file|search|tool|workspace', tool: 'str', host: 'str?', ms: 'num', missed: 'int?' } },
  'provenance.record.fail': { level: 'warn', src: 'agent', lane: 'transparency',
    data: { tool: 'str', error: 'record' } },
  'provenance.read.unnamed': { level: 'info', src: 'agent', lane: 'transparency',
    data: { tool: 'str', reason: 'no-address|no-path' } },
  'chat.archive': { level: 'info', src: 'app', lane: 'transparency',
    data: { reason: 'person|quick-chat-closed|quick-chat-recovered', workers: 'int' } },
  'chat.restore': { level: 'info', src: 'app', lane: 'transparency',
    data: { workers: 'int' } },
  'chat.delete': { level: 'info', src: 'app', lane: 'transparency',
    data: { workers: 'int', records: 'int' } },
  'chat.link.missing': { level: 'info', src: 'app', lane: 'transparency',
    data: { reason: 'chat-deleted|entry-missing' } },
  'agent.tool.call': { level: 'info', src: 'agent', lane: 'action',
    data: { tool: 'str', ok: 'bool', code: 'code?', ms: 'num', args: 'obj?', shell: 'obj?' } },
  'agent.tool.error': { level: 'error', src: 'agent', lane: 'action',
    data: { tool: 'str', code: 'code?', errorLevel: ERROR_LEVELS, message: 'str', error: 'record', ms: 'num', args: 'obj?', shell: 'obj?' } },
  'agent.skill.load': { level: 'info', src: 'agent', lane: 'conduit',
    data: { name: 'str', source: 'built-in|extension|user', sha256: 'str', again: 'bool?' } },
  'agent.compaction': { level: 'info', src: 'agent', lane: 'conduit',
    data: { before: 'int', after: 'int|null', trigger: 'str?' } },
  'agent.model.error': { level: 'error', src: 'agent', lane: 'conduit',
    data: { provider: 'str', model: 'str', code: 'code', message: 'str', errorLevel: ERROR_LEVELS, error: 'record?' } },
  'agent.model.change': { level: 'info', src: 'agent', lane: 'conduit', data: { field: 'model|thinking', from: 'str', to: 'str' } },
  'agent.spawn': { level: 'info', src: 'agent', lane: 'process',
    data: { name: 'str', role: 'str', goal: 'str', started: 'bool', session: 'str?', reason: 'str?', code: 'code?' } },
  'agent.return': { level: 'info', src: 'agent', lane: 'process',
    data: { name: 'str', outcome: 'str', summaryLength: 'int', code: 'code?' } },
  'agent.outcome': { level: 'info', src: 'agent', lane: 'process',
    data: { outcome: 'str', toolCalls: 'int', errors: 'obj', tokens: 'obj', cost: 'num', ms: 'num', workers: 'int' } },
  'agent.transcript.archived': { level: 'info', src: 'harness', lane: 'transparency',
    data: { original: 'str', archive: 'str|null', reason: 'attached-chat-closed|stale-attached-chat|session-deleted', bytes: 'int', copied: 'bool', failReason: 'str?' } },
  // cli.
  'cli.call': { level: 'info', src: 'agent', lane: 'action',
    data: { method: 'str', ms: 'num', code: 'code', journalRun: 'journalRun?' } },
  'cli.error': { level: 'error', src: 'agent', lane: 'action',
    data: { method: 'str', code: 'code', message: 'str', error: 'record' } },
  // mcp.
  'mcp.server.exit': { level: 'error', src: 'harness', lane: 'action',
    data: { tool: 'str', exitCode: 'int|null', signal: 'str|null', stderrTail: 'str?', message: 'str', error: 'record' } },
  'mcp.fail': { level: 'error', src: 'harness', lane: 'action',
    data: { tool: 'str', phase: 'str', code: 'code', message: 'str', error: 'record' } },
  // user.
  'user.prompt': { level: 'info', src: 'user', lane: 'process', data: { length: 'int', images: 'bool' } },
  'user.steer': { level: 'info', src: 'user', lane: 'verification', data: { length: 'int', images: 'bool' } },
  'user.follow_up': { level: 'info', src: 'user', lane: 'verification', data: { length: 'int', images: 'bool' } },
  'user.abort': { level: 'warn', src: 'user', lane: 'verification', data: {} },
  'user.ask.answer': { level: 'info', src: 'user', lane: 'guardianship', data: { waitedMs: 'num' } },
  'user.ask.decline': { level: 'info', src: 'user', lane: 'guardianship', data: { waitedMs: 'num' } },
  'user.ask.dismiss': { level: 'info', src: 'user', lane: 'guardianship', data: { waitedMs: 'num' } },
  'user.approval': { level: 'info', src: 'user', lane: 'guardianship', data: { tool: 'str', decision: 'allowed|refused' } },
  'user.edit': { level: 'info', src: 'user', lane: 'verification', data: { item: 'card|file' } },
  'user.flag': { level: 'info', src: 'user', lane: 'transparency',
    data: { note: 'note', envelope: 'obj?', agent: 'str?', server: 'str?', via: 'key|cli' } },
  // log.
  'log.warn': { level: 'warn', src: 'app', lane: null, data: { message: 'str', stack: 'str?', repeats: 'int?' } },
  'log.error': { level: 'error', src: 'app', lane: null, data: { message: 'str', stack: 'str?', repeats: 'int?' } },
  // app.
  'app.crash': { level: 'error', src: 'app', lane: null,
    data: { process: 'str', reason: 'str', exitCode: 'int|null', activePanels: 'arr:str', activeAgents: 'arr:str' } },
  'app.hang': { level: 'warn', src: 'app', lane: null, data: { ms: 'num' } },
  // REQ-069: a stall of the main process of a second or more (the longest, when several came
  // within a second of each other), the calls from the windows running in it, GC pause and memory.
  'app.stall': { level: 'warn', src: 'app', lane: null,
    data: { ms: 'num', stalls: 'int?', ipc: 'arr:obj', gcMs: 'num', heapMb: 'num', rssMb: 'num' } },
  // REQ-072: slow frames of a window (long-animation-frame reports of 200 ms or more) or a burst
  // of main-process stalls from 250 ms to 1 s, grouped while they come within 2 s of each other.
  'app.slowframe': { level: 'warn', src: 'app', lane: null,
    data: { process: 'window|main', frames: 'int', totalMs: 'num', longestMs: 'num', layoutMs: 'num?', scripts: 'arr:obj', panels: 'obj?' } },
  // REQ-072 AC4: a short CPU profile's summary; the profile itself is in the evidence folder.
  'app.profile': { level: 'info', src: 'app', lane: null,
    data: { process: 'window|main|runtime', trigger: 'repeat|flag|memory|cpu', ms: 'num', samples: 'int', top: 'arr:obj', file: 'str?', cause: 'str?' } },
  // REQ-075: a flag's last minute of lag evidence, linked to the flag by its event id.
  'perf.evidence': { level: 'info', src: 'app', lane: null,
    data: { flag: 'str', frames: 'arr:obj', counters: 'arr:obj', perf: 'arr:obj', dropped: 'int?' } },
  // REQ-073: a counter of repeated work passed its limit within 10 s; its source and the other
  // counters high in the same window. Names of components, channels, stores, file kinds and methods only.
  'app.storm': { level: 'warn', src: 'app', lane: null,
    data: { what: 'render|ipc|store|file|runtime', name: 'str', count: 'int', windowMs: 'num', bytes: 'num?', ms: 'num?', process: 'main|window', repeats: 'int?', alongside: 'arr:obj?' } },
  // REQ-074: every 5 minutes, each process's CPU and memory, and counts of what is open.
  'app.perf': { level: 'info', src: 'app', lane: null, data: { procs: 'arr:obj', counts: 'obj' } },
  // REQ-074: a process's memory grew by half and 200 MB over 2 hours while what was open stayed level.
  'app.memory.growth': { level: 'warn', src: 'app', lane: null,
    data: { process: PROCESS_TYPES, name: 'str?', fromMb: 'num', toMb: 'num', overMin: 'num', samples: 'arr:obj', allocation: 'obj?' } },
  // REQ-074: a process used more than 90% of a core for 30 s or more.
  'app.cpu.busy': { level: 'warn', src: 'app', lane: null, data: { process: PROCESS_TYPES, name: 'str?', cpu: 'num', ms: 'num' } },
  'app.unhandled': { level: 'error', src: 'app', lane: null, data: { where: 'main|renderer', message: 'str', stack: 'str?' } },
  'app.ipc.fail': { level: 'error', src: 'app', lane: null, data: { channel: 'str', error: 'str' } },
  'app.update.error': { level: 'error', src: 'app', lane: null, data: { error: 'str' } },
  'app.internal': { level: 'error', src: 'app', lane: null,
    data: { where: 'str', message: 'str', error: 'record' } },
}

// --- JSON Schema generation -------------------------------------------------

export type JournalKind = keyof typeof KINDS
const kindNames = Object.keys(KINDS) as JournalKind[]

type FieldSchema = Record<string, unknown> & { enum?: (string | null)[] }

function specToSchema(spec: string): FieldSchema {
  let s = spec
  if (s.endsWith('?')) s = s.slice(0, -1)
  if (s.endsWith('|null') && !s.startsWith('arr:')) {
    const base = specToSchema(s.slice(0, -5))
    if (base.enum) return { enum: [...base.enum, null] }
    return { anyOf: [base, { type: 'null' }] }
  }
  if (s.startsWith('arr:')) return { type: 'array', items: specToSchema(s.slice(4)) }
  switch (s) {
    case 'str': return { type: 'string', maxLength: 2048 }
    case 'note': return { type: 'string', maxLength: 60000 }
    case 'record': return { $ref: '#/$defs/errorRecord' }
    case 'journalRun': return { $ref: '#/$defs/journalRun' }
    case 'int': return { type: 'integer' }
    case 'num': return { type: 'number' }
    case 'bool': return { type: 'boolean' }
    case 'ts': return { $ref: '#/$defs/ts' }
    case 'code': return { $ref: '#/$defs/code' }
    case 'obj': return { type: 'object' }
    case 'any': return {}
  }
  if (s.includes('|')) return { enum: s.split('|') }
  throw new TypeError(spec)
}

function dataSchema(kind: JournalKind, def: { data: Record<string, string> }) {
  const properties: Record<string, FieldSchema> = {}
  const required: string[] = []
  for (const [name, spec] of Object.entries(def.data)) {
    properties[name] = specToSchema(spec)
    if (!spec.endsWith('?')) required.push(name)
  }
  if (kind === 'provenance.record') properties.host = { type: 'string', pattern: '^[A-Za-z0-9._:\\[\\]-]+$' }
  if (kind.startsWith('agent.tool.')) properties.shell = { $ref: '#/$defs/shell' }
  if (kind === 'user.flag') properties.envelope = { $ref: '#/$defs/contextEnvelope' }
  // A stall's calls: channel names and times only, never arguments or results.
  if (kind === 'app.stall') properties.ipc = { type: 'array', maxItems: 10, items: { type: 'object', required: ['channel', 'ms', 'running'], additionalProperties: false,
    properties: { channel: { type: 'string', maxLength: 120 }, ms: { type: 'number' }, running: { type: 'boolean' } } } }
  // A page's evidence: hosts, codes and times, and console text cut to 300 characters (REQ-070).
  if (kind === 'browser.evidence') Object.assign(properties, browserEvidenceSchema())
  // Lag evidence: names of files and functions, and times; never a script's text (REQ-072, REQ-075).
  if (kind === 'app.slowframe' || kind === 'app.profile' || kind === 'perf.evidence') Object.assign(properties, lagEvidenceSchema(kind))
  // Repeated work and process samples: names, counts, sizes and times; never a path (REQ-073, REQ-074).
  if (kind === 'app.storm' || kind === 'app.perf' || kind === 'app.memory.growth' || kind === 'app.cpu.busy') Object.assign(properties, workEvidenceSchema(kind))
  // Shortened arguments only: the full arguments stay in the transcript.
  if (kind === 'agent.tool.call' || kind === 'agent.tool.error') properties.args = { type: 'object', additionalProperties: { anyOf: [{ type: 'string', maxLength: 120 }, { type: ['number', 'boolean', 'null'] }] } }
  return { type: 'object', properties, required, additionalProperties: false }
}

/** The most entries each list of a `perf.evidence` holds (REQ-075 AC1). */
export const PERF_EVIDENCE_LIMITS = { frames: 60, counters: 60, perf: 12 }

/** The most entries each list of a `browser.evidence` holds (REQ-070 AC1). */
export const BROWSER_EVIDENCE_LIMITS = { console: 20, requests: 30, page: 20, media: 30 }

/** A source file as the journal names it (relative, never a full path or address), and a function. */
const SOURCE_FILE = { type: 'string', maxLength: 160 }
const FUNCTION_NAME = { type: 'string', maxLength: 80 }
const closed = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', required, additionalProperties: false, properties })

function lagEvidenceSchema(kind: 'app.slowframe' | 'app.profile' | 'perf.evidence'): Record<string, FieldSchema> {
  if (kind === 'app.slowframe') return {
    scripts: { type: 'array', maxItems: 5, items: closed(['file', 'fn', 'ms'], { file: SOURCE_FILE, fn: FUNCTION_NAME, ms: { type: 'number' } }) },
    panels: { type: 'object', propertyNames: { enum: PANEL_TYPES.split('|') }, additionalProperties: { type: 'integer', minimum: 1 } },
  }
  if (kind === 'app.profile') return {
    top: { type: 'array', maxItems: 15, items: closed(['fn', 'file', 'line', 'pct'], {
      fn: FUNCTION_NAME, file: SOURCE_FILE, line: { type: 'integer', minimum: 0 }, col: { type: 'integer', minimum: 0 }, pct: { type: 'number', minimum: 0, maximum: 100 },
    }) },
    file: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}/[A-Za-z0-9_.-]+\\.cpuprofile$' },
    cause: { type: 'string', pattern: '^evt_[0-9A-HJKMNP-TV-Z]{26}$' },
  }
  // The counters (REQ-073) and process samples (REQ-074), each with its age.
  const ago = { type: 'number', minimum: 0 }
  return {
    flag: { type: 'string', pattern: '^evt_[0-9A-HJKMNP-TV-Z]{26}$' },
    frames: { type: 'array', maxItems: PERF_EVIDENCE_LIMITS.frames, items: closed(['ago', 'process', 'ms'], {
      ago: { type: 'number', minimum: 0 }, process: { enum: ['window', 'main'] }, ms: { type: 'number' }, layoutMs: { type: 'number' }, file: SOURCE_FILE, fn: FUNCTION_NAME,
    }) },
    counters: { type: 'array', maxItems: PERF_EVIDENCE_LIMITS.counters, items: closed(['ago', 'what', 'name', 'count'], {
      ago, ...WORK_COUNTER, process: { enum: ['main', 'window'] }, op: { enum: ['read', 'write'] },
    }) },
    perf: { type: 'array', maxItems: PERF_EVIDENCE_LIMITS.perf, items: closed(['ago', 'type', 'cpu', 'rssMb'], { ago, ...PROCESS_SAMPLE }) },
  }
}

/** A counter of repeated work (REQ-073): a component, channel, store, file kind or runtime
 *  method by name, never a path. */
const WORK_NAME = { type: 'string', pattern: '^[^/\\\\]{1,120}$' }
const WORK_COUNTER = {
  what: { enum: ['render', 'ipc', 'store', 'file', 'runtime'] }, name: WORK_NAME, count: { type: 'integer', minimum: 0 },
  bytes: { type: 'number', minimum: 0 }, ms: { type: 'number', minimum: 0 },
}
/** A process's sample (REQ-074): its type, an extension id or a page's host, CPU and memory. */
const PROCESS_SAMPLE = {
  type: { enum: PROCESS_TYPES.split('|') }, name: { type: 'string', maxLength: 253 },
  cpu: { type: 'number', minimum: 0 }, rssMb: { type: 'number', minimum: 0 }, heapMb: { type: 'number', minimum: 0 },
}
/** The most of each list the work evidence holds. */
export const WORK_EVIDENCE_LIMITS = { alongside: 5, samples: 24, sites: 15, types: 20 }

function workEvidenceSchema(kind: 'app.storm' | 'app.perf' | 'app.memory.growth' | 'app.cpu.busy'): Record<string, FieldSchema> {
  if (kind === 'app.storm') return {
    name: WORK_NAME,
    alongside: { type: 'array', maxItems: WORK_EVIDENCE_LIMITS.alongside, items: closed(['what', 'name', 'count'], {
      what: WORK_COUNTER.what, name: WORK_NAME, count: WORK_COUNTER.count,
    }) },
  }
  if (kind === 'app.perf') {
    const count = { type: 'integer', minimum: 0 }
    return {
      procs: { type: 'array', items: closed(['type', 'cpu', 'rssMb'], PROCESS_SAMPLE) },
      counts: closed(['windows', 'panels', 'terminals', 'chats', 'agents', 'workspaces'], {
        windows: count, panels: { type: 'object', propertyNames: { enum: PANEL_TYPES.split('|') }, additionalProperties: count },
        terminals: count, chats: count, agents: count, workspaces: count,
      }),
    }
  }
  if (kind === 'app.memory.growth') {
    const mb = { type: 'number', minimum: 0 }
    return {
      name: PROCESS_SAMPLE.name,
      samples: { type: 'array', maxItems: WORK_EVIDENCE_LIMITS.samples, items: closed(['ago', 'mb'], { ago: { type: 'number', minimum: 0 }, mb }) },
      allocation: closed(['top', 'types'], {
        top: { type: 'array', maxItems: WORK_EVIDENCE_LIMITS.sites, items: closed(['fn', 'file', 'line', 'mb'], {
          fn: FUNCTION_NAME, file: { ...SOURCE_FILE, pattern: '^(?:node:[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$|(?![a-z][a-z0-9+.-]*:))' }, line: { type: 'integer', minimum: 0 }, col: { type: 'integer', minimum: 0 }, mb,
        }) },
        // Names and sizes only (V8's heap spaces, a window's DOM counters): never a string's contents.
        types: { type: 'array', maxItems: WORK_EVIDENCE_LIMITS.types, items: closed(['name'], { name: { type: 'string', maxLength: 80 }, count: { type: 'integer', minimum: 0 }, mb }) },
      }),
    }
  }
  return { name: PROCESS_SAMPLE.name }
}

function browserEvidenceSchema(): Record<string, FieldSchema> {
  const entry = (required: string[], properties: Record<string, unknown>, maxItems: number) => ({
    type: 'array', maxItems,
    items: { type: 'object', required: ['ago', ...required], additionalProperties: false, properties: { ago: { type: 'number', minimum: 0 }, ...properties } },
  })
  const host = { type: 'string', maxLength: 253 }
  return {
    flag: { type: 'string', pattern: '^evt_[0-9A-HJKMNP-TV-Z]{26}$' },
    host,
    console: entry(['level', 'text'], { level: { enum: ['warning', 'error'] }, text: { type: 'string', maxLength: 300 } }, BROWSER_EVIDENCE_LIMITS.console),
    requests: entry(['host', 'type'], {
      host, type: { type: 'string', maxLength: 40 }, status: { type: 'integer' }, error: { type: 'string', maxLength: 80 },
      ms: { type: 'number' }, pending: { const: true },
    }, BROWSER_EVIDENCE_LIMITS.requests),
    page: entry(['event'], { event: { enum: ['play', 'pause', 'unresponsive', 'responsive', 'gone'] }, reason: { type: 'string', maxLength: 40 } }, BROWSER_EVIDENCE_LIMITS.page),
    // The media pipeline (the DevTools protocol's Media domain): events, a few properties,
    // warning and error messages, and raised errors.
    media: entry(['player', 'kind'], {
      player: { type: 'integer', minimum: 1 }, kind: { enum: ['event', 'property', 'message', 'error'] },
      name: { type: 'string', maxLength: 60 }, value: { anyOf: [{ type: 'string', maxLength: 80 }, { type: ['number', 'boolean'] }] },
      level: { enum: ['warning', 'error'] }, text: { type: 'string', maxLength: 300 }, code: { type: 'integer' },
    }, BROWSER_EVIDENCE_LIMITS.media),
  }
}

export function buildSchema() {
  const kinds = kindNames
  const lanes = Object.fromEntries(kinds.map((k) => [k, KINDS[k].lane]))
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://cooperate.invalid/journal/events.schema.json',
    title: schemaText.title,
    description: schemaText.description,
    'x-cooperate': { schemaVersion: SCHEMA_VERSION, lanes, laneByCode: LANE_BY_CODE },
    type: 'object',
    required: ['v', 'id', 'ts', 'run', 'seq', 'mono', 'kind', 'level', 'src', 'msg'],
    additionalProperties: false,
    properties: {
      v: { const: SCHEMA_VERSION },
      id: { type: 'string', pattern: '^evt_[0-9A-HJKMNP-TV-Z]{26}$' },
      ts: { $ref: '#/$defs/ts' },
      srcTs: { $ref: '#/$defs/ts' },
      run: { type: 'string', pattern: '^run_[0-9A-HJKMNP-TV-Z]{26}$' },
      seq: { type: 'integer', minimum: 1 },
      mono: { type: 'number', minimum: 0 },
      kind: { enum: kinds },
      level: { enum: LEVELS },
      src: { enum: SRCS },
      msg: { type: 'string', minLength: 1, maxLength: 400, pattern: '^[^\\n\\r]*$' },
      ws: { type: 'string' },
      panel: { type: 'string' },
      actor: { type: 'string' },
      model: { type: 'string' },
      runtime: { type: 'string' },
      span: { type: 'string', pattern: '^spn_' },
      parent: { type: 'string', pattern: '^spn_' },
      fp: { type: 'string', pattern: '^[a-z0-9_.]+:[A-Za-z0-9_.:-]+$' },
      tags: { type: 'array', items: { enum: TAGS }, uniqueItems: true },
      ref: {
        type: 'object', additionalProperties: false,
        properties: {
          session: { type: 'string', pattern: '^ses_' },
          entry: { type: 'string' },
          entries: { type: 'array', items: { type: 'string' }, maxItems: 10 },
          toolCall: { type: 'string' },
        },
      },
      data: { type: 'object' },
    },
    allOf: kinds.map((k) => ({
      if: { properties: { kind: { const: k } }, required: ['kind'] },
      then: {
        properties: {
          data: { $ref: `#/$defs/data/${k}` },
          ...(k === 'provenance.record' && { ref: { type: 'object', required: ['session', 'entry', 'toolCall'] } }),
        },
        ...(Object.values(KINDS[k].data).some(spec => !spec.endsWith('?')) && { required: k === 'provenance.record' ? ['data','ref'] : ['data'] }),
      },
    })),
    $defs: {
      ts: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' },
      code: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' },
      shell: {
        type: 'object', additionalProperties: false, required: ['exitCode', 'outcome', 'ms'],
        properties: { exitCode: { type: ['integer', 'null'] }, outcome: { enum: SHELL_OUTCOMES.split('|') }, ms: { type: 'number' } },
      },
      journalRun: {
        type: 'object', additionalProperties: false, required: ['command', 'folders', 'filters', 'approval'],
        properties: {
          command: { type: 'string' },
          folders: { type: 'array', items: { type: 'string' } },
          filters: { type: 'object', additionalProperties: { anyOf: [
            { type: ['string', 'boolean'] },
            { type: 'array', items: { type: 'string' } },
          ] } },
          approval: { enum: ['not-asked', 'allow-once', 'allow-turn', 'turn-allowed', 'declined', 'skipped', 'withdrawn'] },
        },
      },
      errorRecord: {
        type: 'object', required: ['code'], additionalProperties: false,
        properties: {
          layer: { enum: ERROR_LAYERS },
          code: { $ref: '#/$defs/code' },
          reference: { type: 'string', pattern: '^[A-Za-z0-9_-]{4,64}$' },
          diagnostic: {
            type: 'object', additionalProperties: false, required: ['reference', 'stage', 'kind'],
            properties: {
              reference: { type: 'string' }, stage: { enum: ['initialize', 'refresh', 'discover', 'resources', 'call'] },
              kind: { enum: ['http', 'protocol', 'network', 'response', 'tool', 'timeout', 'unknown'] },
              httpStatus: { type: 'integer' }, mcpCode: { type: 'integer' }, networkCode: { type: 'string' }, providerCode: { type: 'string' },
            },
          },
          request: { type: 'object', additionalProperties: false, properties: { tool: { type: 'string' }, action: { type: 'string' }, method: { type: 'string' }, host: { type: 'string', pattern: '^[^/?#\\s]+$' }, panelId: { type: 'string' }, args: { type: 'object' }, url: { type: 'string', pattern: '^[^?#]*$' }, query: { type: 'array', items: { type: 'string' } }, headers: { type: 'array', items: { type: 'string' } }, environment: { type: 'array', items: { type: 'string' } }, changedBy: { type: 'array', items: { type: 'string' } } } },
          validation: { type: 'object', additionalProperties: false, properties: { argument: { type: 'string' }, rule: { type: 'string' }, message: { type: 'string', maxLength: 400 } } },
          upstream: { type: 'object', additionalProperties: false, properties: { providerCode: { type: 'string' }, jsonrpcCode: { type: 'integer' }, message: { type: 'string', maxLength: 400 }, data: {}, httpStatus: { type: 'integer' }, serverText: { type: 'string', maxLength: 400 }, outputSchemaFailed: { type: 'boolean' }, requestId: { type: 'string' } } },
          process: { type: 'object', additionalProperties: false, properties: { exitCode: { type: ['integer', 'null'] }, signal: { type: ['string', 'null'] }, stderrTail: { type: 'string', maxLength: 600 } } },
          connection: { type: 'object', additionalProperties: false, properties: { healthBefore: { type: 'string' }, healthAfter: { type: 'string' }, reused: { type: 'boolean' }, ageMs: { type: 'number' }, transport: { enum: ['stdio', 'http', 'sse', 'ws', 'ssh', 'local'] }, server: { type: 'string' }, serverVersion: { type: 'string' }, signInExpires: { $ref: '#/$defs/ts' }, refreshTried: { type: 'boolean' }, refreshFailure: { type: 'string' }, networkCode: { type: 'string' } } },
          timing: { type: 'object', additionalProperties: false, properties: { phase: { enum: ['connect', 'list', 'resources', 'call', 'refresh', 'rpc'] }, elapsedMs: { type: 'number' }, limitMs: { type: 'number' }, timedOutSide: { enum: ['server', 'connection', 'client', 'runtime'] } } },
          exception: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, message: { type: 'string', maxLength: 400 }, code: { type: 'string' }, stack: { type: 'string', maxLength: 1200 }, causes: {
            type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, required: ['name', 'message'],
              properties: { name: { type: 'string' }, message: { type: 'string' }, code: { type: 'string' } } },
          }, location: { type: 'string' } } },
          retries: { type: 'object', additionalProperties: false, properties: { attempt: { type: 'integer', minimum: 1 }, earlier: { type: 'array', items: { type: 'string' } }, reconnects: { type: 'integer' } } },
          side: { type: 'string', pattern: '^details/\\d{4}-\\d{2}-\\d{2}/evt_[0-9A-Z]{26}\\.json$' },
        },
      },
      // The Context Service's envelope (src/shared/contextCapture.ts ContextEnvelope), as saved by a flag.
      contextEnvelope: {
        type: 'object', required: ['capturedAt', 'path', 'rendering'],
        properties: {
          capturedAt: { $ref: '#/$defs/ts' },
          path: {
            type: 'array', minItems: 1,
            items: {
              type: 'object', required: ['kind', 'id', 'label'],
              properties: {
                kind: { type: 'string' }, id: { type: ['string', 'null'] }, label: { type: 'string' },
                detail: { type: 'object', required: ['truncated'], properties: { truncated: { type: 'boolean' }, text: { type: 'string' } } },
              },
            },
          },
          rendering: {
            type: 'object', required: ['windowId', 'panel', 'location'],
            properties: {
              windowId: { type: 'integer' },
              panel: { anyOf: [{ type: 'null' }, { type: 'object', required: ['id', 'type'], properties: { id: { type: 'string' }, type: { enum: PANEL_TYPES.split('|') } } }] },
              location: { anyOf: [{ type: 'null' }, { type: 'object', required: ['type'], properties: { type: { enum: ['canvas', 'dock', 'detached'] } } }] },
            },
          },
        },
      },
      data: Object.fromEntries(kinds.map((k) => [k, dataSchema(k, KINDS[k])])),
    },
  }
}

export function buildKindsMd() {
  const lines = [
    '# Kind catalogue',
    '',
    `Schema version ${SCHEMA_VERSION}. Generated from the catalogue the writer uses; do not edit by hand.`,
    '',
    'Lanes (Research §9.7): ' + LANES.map((l) => '`' + l + '`').join(', ') + '. A kind with no lane is infrastructure (`none`).',
    'Some codes move an event to another lane: ' + Object.entries(LANE_BY_CODE).map(([c, l]) => '`' + c + '` → `' + l + '`').join(', ') + '.',
    '',
    '| Kind | Lane | Level | Meaning | Example |',
    '|---|---|---|---|---|',
  ]
  for (const k of kindNames) {
    const def = KINDS[k]
    const example = { ...examples[k], v: SCHEMA_VERSION, kind: k, level: def.level, src: def.src }
    const ex = '`' + JSON.stringify(example).replace(/\|/g, '\\|') + '`'
    lines.push(`| \`${k}\` | ${def.lane ?? 'none'} | ${def.level} | ${meanings[k]} | ${ex} |`)
  }
  return lines.join('\n') + '\n'
}
