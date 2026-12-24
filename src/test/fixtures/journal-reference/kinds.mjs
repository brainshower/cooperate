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
// `proposed` lists fields this spike adds that the Requirements don't name yet.

export const SCHEMA_VERSION = 1

// The line cap (REQ-005 AC5), and the flag's own cap: a flag keeps the person's note whole
// (2026-12-11), so a long dictated note fits.
export const LINE_CAP = 2048
export const FLAG_LINE_CAP = 65536
export const lineCapOf = (kind) => (kind === 'user.flag' ? FLAG_LINE_CAP : LINE_CAP)

export const LANES = ['conduit', 'process', 'action', 'guardianship', 'verification', 'transparency']

export const LEVELS = ['debug', 'info', 'warn', 'error']
export const SRCS = ['user', 'agent', 'harness', 'panel', 'app']

// REQ-011 AC3: the fixed tag list.
export const TAGS = ['retried', 'repeated-call', 'slow', 'first-load', 'after-compaction', 'session-level', 'truncated', 'unverified-tool-call']

export const ERROR_LEVELS = 'tool_error|process_exit|model_error|run_error|app_error'
export const SHELL_OUTCOMES = 'success|failure|timeout|aborted|execution-error'
export const PANEL_TYPES = 'terminal|browser|editor|outline|canvas|cateAgent|document|extension|kanban|map|search|contextReadout|artifact'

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

const shell = { exitCode: 'int|null', outcome: SHELL_OUTCOMES, ms: 'num' }

// The error record (Research §5.17.2): which layer a failure came from, and the evidence that
// layer needs. `diagnostic` is the MCP diagnostic as the working tree defines it
// (src/shared/externalTools/types.ts ToolFailureDiagnostic); its `reference` matches the
// main.log line and the chat's tool card. Large parts go to a side file (`side`).
export const ERROR_LAYERS = ['model-args', 'policy', 'ipc', 'host', 'connection', 'auth', 'transport', 'protocol', 'server', 'interpretation', 'runtime-rpc', 'provider']
// What each layer needs before a failure can be diagnosed (the "not enough to diagnose"
// finding checks this). Each entry lists alternatives: one of them must be present.
export const LAYER_EVIDENCE = {
  'model-args': ['validation'], policy: ['validation'], ipc: ['exception', 'timing'], host: ['exception.stack'],
  connection: ['connection.networkCode', 'diagnostic.networkCode'], auth: ['upstream.httpStatus', 'connection.refreshFailure'],
  transport: ['upstream.httpStatus'], protocol: ['upstream.jsonrpcCode'], server: ['upstream.serverText', 'process.exitCode', 'process.signal', 'timing.timedOutSide'],
  interpretation: ['upstream.outputSchemaFailed', 'upstream.message'], 'runtime-rpc': ['exception', 'timing'], provider: ['upstream.httpStatus', 'upstream.message'],
}
export const FAILURE_KINDS = ['agent.tool.error', 'cli.error', 'ws.runtime.fail', 'ext.error', 'app.internal', 'mcp.server.exit', 'mcp.fail']

export const KINDS = {
  // run.
  'run.start': { level: 'info', src: 'harness', lane: null, meaning: 'An app run began: build, versions, time zone, capture settings, computer.',
    data: { build: 'release|dev|test', version: 'str', commit: 'str', electron: 'str', node: 'str', os: 'str', pi: 'str', tzOffset: 'int', computer: 'str', role: 'computer|server', serverId: 'str?', capture: 'obj' },
    proposed: ['role', 'serverId'] },
  'run.end': { level: 'info', src: 'harness', lane: null, meaning: 'The run ended normally, with its reason and counts by level.',
    data: { reason: 'quit|capture-off|folder-changed|cleared', counts: 'obj' } },
  'run.crashed': { level: 'error', src: 'harness', lane: null, meaning: 'Written at the next start: a previous run has no run.end.',
    data: { prevRun: 'str', lastSeq: 'int', lastTs: 'ts', cutOff: 'bool', lastEvents: 'arr:str' } },
  // journal.
  'journal.gap': { level: 'warn', src: 'harness', lane: null, meaning: 'The folder was unavailable; events in this range were missed.',
    data: { from: 'ts', to: 'ts', missed: 'int' } },
  'journal.pruned': { level: 'info', src: 'harness', lane: null, meaning: 'Day folders were removed for retention or the size cap.',
    data: { from: 'str', to: 'str', bytes: 'int', reason: 'retention|size', capMet: 'bool?' } },
  // ws.
  'ws.open': { level: 'info', src: 'harness', lane: null, meaning: 'A workspace was opened.',
    data: { name: 'str?', remote: 'local|ssh|wsl|joined', server: 'str?', clockOffset: 'num|null?' }, proposed: ['name', 'clockOffset'] },
  'ws.close': { level: 'info', src: 'harness', lane: null, meaning: 'A workspace was closed.', data: {} },
  'ws.runtime.connect': { level: 'info', src: 'harness', lane: null, meaning: 'A remote runtime connected: kind, version, clock offset, CLI marker.',
    data: { remote: 'ssh|wsl', host: 'str', runtimeVersion: 'str', clockOffset: 'num|null', cliMarked: 'bool' }, proposed: ['host'] },
  'ws.runtime.fail': { level: 'error', src: 'harness', lane: null, meaning: 'A remote runtime failed or dropped.',
    data: { code: 'code', message: 'str', error: 'record?', repeats: 'int?' }, proposed: ['message', 'error'] },
  'ws.watch.fail': { level: 'warn', src: 'harness', lane: null, meaning: 'A file watcher failed.', data: { code: 'code', error: 'str', repeats: 'int?' } },
  // panel.
  'panel.open': { level: 'info', src: 'panel', lane: null, meaning: 'A panel opened, with its title.', data: { type: PANEL_TYPES, title: 'str?', server: 'str?' }, proposed: ['title'] },
  'panel.rename': { level: 'info', src: 'panel', lane: null, meaning: "A panel's title or goal changed.", data: { type: PANEL_TYPES, title: 'str', from: 'str?', goal: 'str?', goalFrom: 'str?' }, proposed: ['*'] },
  'panel.close': { level: 'info', src: 'panel', lane: null, meaning: 'A panel closed.', data: { type: PANEL_TYPES, server: 'str?' } },
  'panel.focus': { level: 'debug', src: 'panel', lane: null, meaning: 'A panel held focus for 500 ms or more.', data: { type: PANEL_TYPES, server: 'str?' } },
  'panel.move': { level: 'info', src: 'panel', lane: null, meaning: 'A panel moved to another window or dock zone.', data: { type: PANEL_TYPES, to: 'str' } },
  'panel.takeover': { level: 'info', src: 'user', lane: 'guardianship', meaning: 'A person took over a panel an agent held.', data: { type: PANEL_TYPES, from: 'str', by: 'str' } },
  'panel.release': { level: 'info', src: 'user', lane: 'guardianship', meaning: 'A taken-over panel was released.', data: { type: PANEL_TYPES, to: 'str' } },
  'panel.load.ok': { level: 'info', src: 'panel', lane: null, meaning: 'A panel loaded, with its duration.', data: { type: PANEL_TYPES, ms: 'num', reload: 'bool' } },
  'panel.load.fail': { level: 'error', src: 'panel', lane: 'action', meaning: 'A panel failed to load.', data: { type: PANEL_TYPES, code: 'code', firstLoad: 'bool', openedBy: 'str?' } },
  'panel.load.slow': { level: 'warn', src: 'panel', lane: 'action', meaning: 'A panel loaded over its threshold.', data: { type: PANEL_TYPES, ms: 'num' } },
  'panel.render.error': { level: 'error', src: 'panel', lane: 'action', meaning: 'An artifact failed to render.', data: { type: PANEL_TYPES, error: 'str' } },
  'panel.console.error': { level: 'warn', src: 'panel', lane: 'action', meaning: 'An extension panel logged a console error.', data: { type: PANEL_TYPES, consoleLevel: 'str', message: 'str', extension: 'str', repeats: 'int?' } },
  // browser.
  'browser.navigate': { level: 'info', src: 'panel', lane: null, meaning: 'A browser panel navigated (host name only).', data: { host: 'str' } },
  'browser.load.fail': { level: 'warn', src: 'panel', lane: 'action', meaning: 'A page failed to load (host name only).', data: { host: 'str', code: 'code' } },
  'browser.bot_check': { level: 'warn', src: 'panel', lane: 'action', meaning: 'A page showed a bot check.', data: { host: 'str' } },
  'browser.timeout': { level: 'warn', src: 'panel', lane: 'action', meaning: 'A page timed out.', data: { host: 'str', ms: 'num' } },
  // term.
  'term.start': { level: 'info', src: 'panel', lane: null, meaning: 'A terminal started.', data: { shell: 'str' } },
  'term.exit': { level: 'info', src: 'panel', lane: null, meaning: "A terminal's shell exited, with its exit code.", data: { exitCode: 'int|null' } },
  'term.agent.detected': { level: 'info', src: 'harness', lane: 'process', meaning: "An agent was found in a terminal by its hook; the actor it's bound to.", data: { agent: 'str' } },
  // ext.
  'ext.install': { level: 'info', src: 'harness', lane: null, meaning: 'An extension was installed or removed.', data: { id: 'str', version: 'str', source: 'str', action: 'install|remove' } },
  'ext.server.exit': { level: 'error', src: 'harness', lane: 'action', meaning: "An extension's server exited.", data: { id: 'str', exitCode: 'int|null' } },
  'ext.error': { level: 'error', src: 'harness', lane: 'action', meaning: 'An extension reported an error.', data: { id: 'str', message: 'str', error: 'record?', repeats: 'int?' }, proposed: ['error'] },
  // agent.
  'agent.session.start': { level: 'info', src: 'agent', lane: 'process', meaning: 'An agent session started: role, goal, model, transcript, guidance hash.',
    data: { session: 'str', role: 'main|worker|attached|composer', title: 'str', goal: 'str', name: 'str?', transcript: 'str', remote: 'bool', guidanceHash: 'str', shellCapture: 'available|unavailable', pi: 'str' },
    proposed: ['name', 'title'] },
  'agent.session.rename': { level: 'info', src: 'agent', lane: null, meaning: "A chat's title or goal changed (by the person, the agent or CoOperate's automatic title). goal and goalFrom only when the goal changed.",
    data: { title: 'str', from: 'str', by: 'person|agent|auto', goal: 'str?', goalFrom: 'str?' }, proposed: ['*'] },
  'agent.session.end': { level: 'info', src: 'agent', lane: 'process', meaning: 'An agent session ended.', data: { reason: 'str' } },
  'agent.process.exit': { level: 'error', src: 'agent', lane: 'process', meaning: "An agent's Pi process exited unexpectedly; closes its open tool calls.",
    data: { exitCode: 'int|null', reason: 'str', errorLevel: ERROR_LEVELS, lastToolCall: 'str|null', openToolCalls: 'arr:str' } },
  'agent.turn': { level: 'info', src: 'agent', lane: 'process', meaning: 'A turn ended: number, stop reason, tokens, tool calls.',
    data: { turn: 'int', stopReason: 'str', tokens: 'obj', toolCalls: 'int', guidanceHash: 'str?' } },
  'agent.tool.call': { level: 'info', src: 'agent', lane: 'action', meaning: 'A tool call ended (every call): tool, ok, code, duration, shortened arguments.',
    data: { tool: 'str', ok: 'bool', code: 'code?', ms: 'num', args: 'obj?', shell: 'obj?' } },
  'agent.tool.error': { level: 'error', src: 'agent', lane: 'action', meaning: 'A tool call failed: typed level, code, full redacted error text, and the error record (layer and evidence).',
    data: { tool: 'str', code: 'code?', errorLevel: ERROR_LEVELS, message: 'str', error: 'record?', ms: 'num', shell: 'obj?' }, proposed: ['message', 'error'] },
  'agent.skill.load': { level: 'info', src: 'agent', lane: 'conduit', meaning: 'An agent read a skill: name, source, content hash.',
    data: { name: 'str', source: 'built-in|extension|user', sha256: 'str', again: 'bool?' } },
  'agent.compaction': { level: 'info', src: 'agent', lane: 'conduit', meaning: 'The context was compacted: tokens before and after.',
    data: { before: 'int', after: 'int|null', trigger: 'str?' } },
  'agent.model.error': { level: 'error', src: 'agent', lane: 'conduit', meaning: 'The model provider failed.',
    data: { provider: 'str', model: 'str', code: 'code', error: 'str', errorLevel: ERROR_LEVELS } },
  'agent.model.change': { level: 'info', src: 'agent', lane: 'conduit', meaning: 'The model or thinking level changed.', data: { field: 'model|thinking', from: 'str', to: 'str' } },
  'agent.spawn': { level: 'info', src: 'agent', lane: 'process', meaning: 'A worker was spawned (or not): name, role, goal, started.',
    data: { name: 'str', role: 'str', goal: 'str', started: 'bool', session: 'str?', reason: 'str?', code: 'code?' }, proposed: ['session'] },
  'agent.return': { level: 'info', src: 'agent', lane: 'process', meaning: 'A worker returned: outcome, summary length, failure code.',
    data: { name: 'str', outcome: 'str', summaryLength: 'int', code: 'code?' } },
  'agent.outcome': { level: 'info', src: 'agent', lane: 'process', meaning: 'The run-outcome record of a session.',
    data: { outcome: 'str', toolCalls: 'int', errors: 'obj', tokens: 'obj', cost: 'num', ms: 'num', workers: 'int' } },
  'agent.transcript.archived': { level: 'info', src: 'harness', lane: 'transparency', meaning: 'A transcript was copied into archive/ before deletion.',
    data: { original: 'str', archive: 'str|null', reason: 'attached-chat-closed|stale-attached-chat|session-deleted', bytes: 'int', copied: 'bool', failReason: 'str?' } },
  // cli.
  'cli.call': { level: 'info', src: 'agent', lane: 'action', meaning: 'One request the cooperate CLI made: method, duration, normalised code.',
    data: { method: 'str', ms: 'num', code: 'code' } },
  'cli.error': { level: 'error', src: 'agent', lane: 'action', meaning: 'A CLI request failed, with its code, error text and error record.',
    data: { method: 'str', code: 'code', message: 'str', error: 'record?' }, proposed: ['message', 'error'] },
  // mcp.
  'mcp.server.exit': { level: 'error', src: 'harness', lane: 'action', meaning: 'An MCP server CoOperate started (stdio) exited: exit code, signal, the end of its error output.',
    data: { tool: 'str', exitCode: 'int|null', signal: 'str|null', stderrTail: 'str?', error: 'record?' }, proposed: ['*'] },
  'mcp.fail': { level: 'error', src: 'harness', lane: 'action', meaning: 'An MCP step no agent tool call carries failed: connecting, sign-in refresh, listing actions or resources, or a data-source call.',
    data: { tool: 'str', phase: 'str', code: 'code', message: 'str', error: 'record?' }, proposed: ['*'] },
  // user.
  'user.prompt': { level: 'info', src: 'user', lane: 'process', meaning: 'A person sent a prompt (length and images only, never the text).', data: { length: 'int', images: 'bool' } },
  'user.steer': { level: 'info', src: 'user', lane: 'verification', meaning: 'A person steered a running agent.', data: { length: 'int', images: 'bool' } },
  'user.follow_up': { level: 'info', src: 'user', lane: 'verification', meaning: 'A person queued a follow-up.', data: { length: 'int', images: 'bool' } },
  'user.abort': { level: 'warn', src: 'user', lane: 'verification', meaning: 'A person stopped an agent.', data: {} },
  'user.ask.answer': { level: 'info', src: 'user', lane: 'guardianship', meaning: "A person answered an agent's question.", data: { waitedMs: 'num' } },
  'user.ask.decline': { level: 'info', src: 'user', lane: 'guardianship', meaning: "A person declined an agent's question.", data: { waitedMs: 'num' } },
  'user.ask.dismiss': { level: 'info', src: 'user', lane: 'guardianship', meaning: "A person dismissed an agent's question.", data: { waitedMs: 'num' } },
  'user.approval': { level: 'info', src: 'user', lane: 'guardianship', meaning: 'A person allowed or refused a tool.', data: { tool: 'str', decision: 'allowed|refused' } },
  'user.edit': { level: 'info', src: 'user', lane: 'verification', meaning: 'A person changed an item an agent holds.', data: { item: 'card|file' } },
  'user.flag': { level: 'info', src: 'user', lane: 'transparency', meaning: '"Flag this moment": the note, where the person was, the active agent.',
    data: { note: 'note', envelope: 'obj?', agent: 'str?', via: 'key|cli' }, proposed: ['via'] },
  // log.
  'log.warn': { level: 'warn', src: 'app', lane: null, meaning: 'A main.log warning, counted.', data: { message: 'str', stack: 'str?', repeats: 'int?' } },
  'log.error': { level: 'error', src: 'app', lane: null, meaning: 'A main.log error, counted.', data: { message: 'str', stack: 'str?', repeats: 'int?' } },
  // app.
  'app.crash': { level: 'error', src: 'app', lane: null, meaning: 'A renderer or helper process crashed.',
    data: { process: 'str', reason: 'str', exitCode: 'int|null', activePanels: 'arr:str', activeAgents: 'arr:str' } },
  'app.hang': { level: 'warn', src: 'app', lane: null, meaning: 'A window stopped responding, and for how long.', data: { ms: 'num' } },
  'app.unhandled': { level: 'error', src: 'app', lane: null, meaning: 'An unhandled error or rejection.', data: { where: 'main|renderer', message: 'str', stack: 'str?' } },
  'app.ipc.fail': { level: 'error', src: 'app', lane: null, meaning: 'An IPC handler threw.', data: { channel: 'str', error: 'str' } },
  'app.update.error': { level: 'error', src: 'app', lane: null, meaning: 'An update failed.', data: { error: 'str' } },
  'app.internal': { level: 'error', src: 'app', lane: null, meaning: "CoOperate's own code failed while serving a request (for example the reverse endpoint's internal error), with the reference its main.log line carries.",
    data: { where: 'str', message: 'str', error: 'record' }, proposed: ['*'] },
}

// --- JSON Schema generation -------------------------------------------------

function specToSchema(spec) {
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
    case 'int': return { type: 'integer' }
    case 'num': return { type: 'number' }
    case 'bool': return { type: 'boolean' }
    case 'ts': return { $ref: '#/$defs/ts' }
    case 'code': return { $ref: '#/$defs/code' }
    case 'obj': return { type: 'object' }
    case 'any': return {}
  }
  if (s.includes('|')) return { enum: s.split('|') }
  throw new Error(`unknown spec ${spec}`)
}

function dataSchema(kind, def) {
  const properties = {}
  const required = []
  for (const [name, spec] of Object.entries(def.data)) {
    properties[name] = specToSchema(spec)
    if (!spec.endsWith('?')) required.push(name)
  }
  if (kind.startsWith('agent.tool.')) properties.shell = { $ref: '#/$defs/shell' }
  if (kind === 'user.flag') properties.envelope = { $ref: '#/$defs/contextEnvelope' }
  // Shortened arguments only: the full arguments stay in the transcript.
  if (kind === 'agent.tool.call') properties.args = { type: 'object', additionalProperties: { anyOf: [{ type: 'string', maxLength: 120 }, { type: ['number', 'boolean', 'null'] }] } }
  return { type: 'object', properties, required, additionalProperties: false }
}

export function buildSchema() {
  const kinds = Object.keys(KINDS)
  const lanes = Object.fromEntries(kinds.map((k) => [k, KINDS[k].lane]))
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://cooperate.invalid/journal/events.schema.json',
    title: 'Harness Journal event',
    description: 'One line of a run file. Generated from the kind catalogue; do not edit by hand.',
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
      then: { properties: { data: { $ref: `#/$defs/data/${k}` } }, required: Object.keys(KINDS[k].data).length ? ['data'] : [] },
    })),
    $defs: {
      ts: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' },
      code: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' },
      shell: {
        type: 'object', additionalProperties: false, required: ['exitCode', 'outcome', 'ms'],
        properties: { exitCode: { type: ['integer', 'null'] }, outcome: { enum: SHELL_OUTCOMES.split('|') }, ms: { type: 'number' } },
      },
      errorRecord: {
        type: 'object', required: ['layer', 'code'], additionalProperties: false,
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
          request: { type: 'object', properties: { tool: { type: 'string' }, action: { type: 'string' }, args: { type: 'object' }, url: { type: 'string', pattern: '^[^?#]*$' }, query: { type: 'array', items: { type: 'string' } }, headers: { type: 'array', items: { type: 'string' } }, changedBy: { type: 'array', items: { type: 'string' } } } },
          validation: { type: 'object', properties: { argument: { type: 'string' }, rule: { type: 'string' }, message: { type: 'string', maxLength: 400 } } },
          upstream: { type: 'object', properties: { jsonrpcCode: { type: 'integer' }, message: { type: 'string', maxLength: 400 }, data: {}, httpStatus: { type: 'integer' }, serverText: { type: 'string', maxLength: 400 }, outputSchemaFailed: { type: 'boolean' }, requestId: { type: 'string' } } },
          process: { type: 'object', properties: { exitCode: { type: ['integer', 'null'] }, signal: { type: ['string', 'null'] }, stderrTail: { type: 'string', maxLength: 600 } } },
          connection: { type: 'object', properties: { healthBefore: { type: 'string' }, healthAfter: { type: 'string' }, reused: { type: 'boolean' }, ageMs: { type: 'number' }, transport: { enum: ['stdio', 'http', 'sse', 'ws', 'ssh', 'local'] }, server: { type: 'string' }, serverVersion: { type: 'string' }, signInExpires: { $ref: '#/$defs/ts' }, refreshTried: { type: 'boolean' }, refreshFailure: { type: 'string' }, networkCode: { type: 'string' } } },
          timing: { type: 'object', properties: { phase: { enum: ['connect', 'list', 'call', 'refresh', 'rpc'] }, elapsedMs: { type: 'number' }, limitMs: { type: 'number' }, timedOutSide: { enum: ['server', 'connection', 'client', 'runtime'] } } },
          exception: { type: 'object', properties: { name: { type: 'string' }, message: { type: 'string', maxLength: 400 }, code: { type: 'string' }, stack: { type: 'string', maxLength: 1200 }, causes: { type: 'array', items: { type: 'object' } }, location: { type: 'string' } } },
          retries: { type: 'object', properties: { attempt: { type: 'integer', minimum: 1 }, earlier: { type: 'array', items: { type: 'string' } }, reconnects: { type: 'integer' } } },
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

export function buildKindsMd(examples) {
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
  for (const [k, def] of Object.entries(KINDS)) {
    const ex = examples?.[k] ? '`' + JSON.stringify(examples[k]).replace(/\|/g, '\\|') + '`' : '—'
    lines.push(`| \`${k}\` | ${def.lane ?? 'none'} | ${def.level} | ${def.meaning} | ${ex} |`)
  }
  return lines.join('\n') + '\n'
}
