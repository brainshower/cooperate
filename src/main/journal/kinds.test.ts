// Test Plans: provenance-foundations §4.4.5, optimization-capture §4.1.5, optimization-capture §4.1.17, optimization-capture §4.2.11, journal-improvements §3.1
import Ajv2020 from 'ajv/dist/2020'
import { describe, expect, it, test } from 'vitest'
import { buildKindsMd, buildSchema, ERROR_LAYERS, FAILURE_KINDS, KINDS, LANE_BY_CODE, LINE_CAP, lineCapOf, MEMORY_GROWTH_LINE_CAP, PERF_EVIDENCE_LIMITS, SCHEMA_VERSION } from './kinds'

// The original POC catalogue is plain JavaScript: untyped under tsconfig.json, read as JavaScript under
// config/tsconfig.profile-check.json (allowJs). Ignored rather than expected, so both checks pass.
// @ts-ignore
import { KINDS as referenceKinds } from '../../test/fixtures/journal-reference/kinds.mjs'

const ajv = new Ajv2020({ strictTypes: false, addUsedSchema: false, keywords: ['x-cooperate'] })

function example(kind: string, data?: object) {
  return {
    v: SCHEMA_VERSION,
    id: 'evt_01A260F8120074458F6D035852',
    ts: '2026-12-11T12:00:00.000Z',
    run: 'run_01A260F8120074458F6D035853',
    seq: 1,
    mono: 0,
    kind,
    level: 'info',
    src: 'agent',
    msg: 'A synthetic event occurred.',
    ...(data ? { data } : {})
  }
}

import messages from '../../shared/i18n/locales/en/journal.json'
test('T-U-25.1.17 T-U-25.1.18 requires the transcript references and allows only the host in page evidence', () => {
  const validate = ajv.compile(buildSchema())
  const data = { sourceKind: 'web', tool: 'browser_read', host: 'orbit.test', ms: 1 }
  const event = { ...example('provenance.record', data), ref: { session:'ses_moon',entry:'m',toolCall:'r' },level:'debug' }
  expect(validate(event)).toBe(true)
  for (const extra of [{ host:'https://orbit.test/private' },{host:'orbit.test/private'},{url:'https://orbit.test'},{query:'bodysecret'},{title:'bodysecret'}]) {
    expect(validate({...event,data:{...data,...extra}})).toBe(false)
  }
  for (const field of ['session','entry','toolCall']) expect(validate({...event,ref:{...event.ref,[field]:undefined}})).toBe(false)
  for (const kind of ['provenance.record', 'provenance.record.fail', 'provenance.read.unnamed', 'chat.archive', 'chat.restore', 'chat.delete', 'chat.link.missing']) {
    expect(Reflect.get(messages,kind)).toStrictEqual(expect.any(String))
    expect(Reflect.get(messages,kind)).not.toMatch(/https?:|bodysecret/)
  }
})

describe('journal kind catalogue', () => {
  it('T-U-24.1.08 generates a schema and documented examples for all 87 kinds', () => {
    const schema = buildSchema()
    const validate = ajv.compile(schema)
    expect(schema.properties.kind.enum).toStrictEqual(Object.keys(KINDS))
    expect(schema.properties.kind.enum).toHaveLength(87)
    expect(schema['x-cooperate'].laneByCode).toStrictEqual(LANE_BY_CODE)

    const rows = buildKindsMd().split('\n')
    for (const [kind, definition] of Object.entries(KINDS)) {
      expect(schema['x-cooperate'].lanes[kind]).toBe(definition.lane)
      const row = rows.find(line => line.startsWith(`| \`${kind}\` |`))
      expect(row).toContain(`| ${definition.lane ?? 'none'} |`)
      const json = row?.match(/\| `({.*})` \|$/)?.[1]
      expect(json, kind).toBeDefined()
      const event = JSON.parse(json!.replaceAll('\\|', '|'))
      expect(event).toMatchObject({ kind, level: definition.level, src: definition.src })
      expect(validate(event), `${kind} ${ajv.errorsText(validate.errors)}`).toBe(true)
      if ((FAILURE_KINDS as readonly string[]).includes(kind)) {
        for (const error of [undefined, 'invalid']) {
          expect(validate({ ...event, data: { ...event.data, error } }), kind).toBe(false)
        }
      }
    }

    expect(FAILURE_KINDS).toStrictEqual([
      'agent.tool.error', 'cli.error', 'ws.runtime.fail', 'ext.error', 'app.internal', 'mcp.server.exit', 'mcp.fail', 'provenance.record.fail'
    ])
    for (const fields of [{ kind: 'unknown' }, { level: 'unknown' }, { src: 'unknown' }, { tags: ['unknown'] }]) {
      expect(validate({ ...example('ws.close'), ...fields })).toBe(false)
    }
  })

  it('T-U-24.1.49 admits only the specified error-record layers and fields', () => {
    const schema = buildSchema()
    const validate = ajv.compile({ ...schema.$defs.errorRecord, $defs: schema.$defs })
    expect(ERROR_LAYERS).toHaveLength(13)
    const record = { code: 'fixture-error', reference: 'fixture-reference' }
    for (const layer of ERROR_LAYERS) expect(validate({ ...record, layer }), layer).toBe(true)
    expect(validate(record)).toBe(true)
    for (const data of [
      { ...record, layer: 'other' },
      { ...record, reference: 'not valid' },
      { ...record, invalid: true },
      { ...record, request: { authorization: 'synthetic-secret' } },
      { ...record, request: { url: 'https://fixture.test/?token=synthetic' } },
      { ...record, process: { command: 'synthetic command' } },
      { ...record, exception: { causes: Array.from({ length: 6 }, () => ({ name: 'Error', message: 'Synthetic' })) } },
    ]) expect(validate(data), JSON.stringify(data)).toBe(false)
  })

  it('T-I-24.1.25 matches POC-4 apart from the decisions recorded in Requirements §5.4', () => {
    type Kind = { level: string; src: string; lane: string | null; data: Record<string, string> }
    const contract = (catalogue: Record<string, Kind>) => Object.fromEntries(
      Object.entries(catalogue).map(([kind, { level, src, lane, data }]) =>
        [kind, { level, src, lane, data: { ...data } }])
    )
    const expected = contract(referenceKinds as Record<string, Kind>)
    for (const kind of ['ws.runtime.fail', 'ext.error', 'agent.tool.error', 'cli.error', 'mcp.server.exit', 'mcp.fail']) {
      expected[kind].data.error = 'record'
    }
    for (const kind of ['rename', 'move', 'takeover', 'release', 'load.ok', 'load.fail', 'load.slow', 'render.error', 'console.error']) {
      expected['panel.' + kind].data.server = 'str?'
    }
    expected['run.start'].data.afterClear = 'bool?'
    expected['agent.tool.error'].data.args = 'obj?'
    expected['mcp.server.exit'].data.message = 'str'
    expected['agent.model.error'].data.error = 'record?'
    expected['agent.model.error'].data.message = 'str'
    expected['user.flag'].data.server = 'str?'
    expected['cli.call'].data.journalRun = 'journalRun?'
    expected['panel.close'].data.closedBy = 'person|agent|app|unknown?'
    // REQ-069 (2026-12-16): the first kind added after POC-4.
    expected['app.stall'] = { level: 'warn', src: 'app', lane: null, data: { ms: 'num', stalls: 'int?', ipc: 'arr:obj', gcMs: 'num', heapMb: 'num', rssMb: 'num' } }
    // REQ-070 (2026-12-16): a page that stopped answering, and a flagged browser panel's evidence.
    expected['browser.unresponsive'] = { level: 'warn', src: 'panel', lane: 'action', data: { host: 'str' } }
    expected['browser.evidence'] = { level: 'info', src: 'panel', lane: null,
      data: { flag: 'str', host: 'str', console: 'arr:obj', requests: 'arr:obj', page: 'arr:obj', media: 'arr:obj', aborted: 'int?', dropped: 'int?' } }
    expected['browser.restore'] = { level: 'info', src: 'panel', lane: null, data: { host: 'str', code: 'code', attempt: 'num' } }
    // REQ-072 and REQ-075 (2026-12-17): slow frames, CPU profiles and a flag's lag evidence.
    expected['app.slowframe'] = { level: 'warn', src: 'app', lane: null,
      data: { process: 'window|main', frames: 'int', totalMs: 'num', longestMs: 'num', layoutMs: 'num?', scripts: 'arr:obj', panels: 'obj?' } }
    expected['app.profile'] = { level: 'info', src: 'app', lane: null,
      data: { process: 'window|main|runtime', trigger: 'repeat|flag|memory|cpu', ms: 'num', samples: 'int', top: 'arr:obj', file: 'str?', cause: 'str?' } }
    expected['perf.evidence'] = { level: 'info', src: 'app', lane: null,
      data: { flag: 'str', frames: 'arr:obj', counters: 'arr:obj', perf: 'arr:obj', dropped: 'int?' } }
    // REQ-073 and REQ-074 (2026-12-17): storms of repeated work, process samples, memory growth and a busy process.
    expected['app.storm'] = { level: 'warn', src: 'app', lane: null,
      data: { what: 'render|ipc|store|file|runtime', name: 'str', count: 'int', windowMs: 'num', bytes: 'num?', ms: 'num?', process: 'main|window', repeats: 'int?', alongside: 'arr:obj?' } }
    expected['app.perf'] = { level: 'info', src: 'app', lane: null, data: { procs: 'arr:obj', counts: 'obj' } }
    expected['app.memory.growth'] = { level: 'warn', src: 'app', lane: null,
      data: { process: 'main|window|extension|page|gpu|utility|runtime|other', name: 'str?', fromMb: 'num', toMb: 'num', overMin: 'num', samples: 'arr:obj', allocation: 'obj?' } }
    expected['app.cpu.busy'] = { level: 'warn', src: 'app', lane: null,
      data: { process: 'main|window|extension|page|gpu|utility|runtime|other', name: 'str?', cpu: 'num', ms: 'num' } }
    expected['provenance.record'] = {'level': 'debug', 'src': 'agent', 'lane': 'transparency', 'data': {'sourceKind': 'web|file|search|tool|workspace', 'tool': 'str', 'host': 'str?', 'ms': 'num', 'missed': 'int?'}}
    expected['provenance.record.fail'] = {'level': 'warn', 'src': 'agent', 'lane': 'transparency', 'data': {'tool': 'str', 'error': 'record'}}
    expected['provenance.read.unnamed'] = {'level': 'info', 'src': 'agent', 'lane': 'transparency', 'data': {'tool': 'str', 'reason': 'no-address|no-path'}}
    expected['chat.archive'] = {'level': 'info', 'src': 'app', 'lane': 'transparency', 'data': {'reason': 'person|quick-chat-closed|quick-chat-recovered', 'workers': 'int'}}
    expected['chat.restore'] = {'level': 'info', 'src': 'app', 'lane': 'transparency', 'data': {'workers': 'int'}}
    expected['chat.delete'] = {'level': 'info', 'src': 'app', 'lane': 'transparency', 'data': {'workers': 'int', 'records': 'int'}}
    expected['chat.link.missing'] = {'level': 'info', 'src': 'app', 'lane': 'transparency', 'data': {'reason': 'chat-deleted|entry-missing'}}
    expect(contract(KINDS)).toStrictEqual(expected)
  })

  it('T-U-24.3.14 an app.slowframe names at most 5 scripts by file, function and time, and panel types by count only', () => {
    const validate = ajv.compile(buildSchema())
    const script = { file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards', ms: 180 }
    const frame = (data: object) => ({ ...example('app.slowframe', { process: 'window', frames: 3, totalMs: 900, longestMs: 420, scripts: [script], ...data }), level: 'warn', src: 'app' })
    expect(validate(frame({ layoutMs: 60, panels: { editor: 2, browser: 1 } })), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(frame({ process: 'main', scripts: [] }))).toBe(true)
    expect(validate(frame({ scripts: Array(6).fill(script) }))).toBe(false)
    expect(validate(frame({ scripts: [{ ...script, source: 'let synthetic = 1' }] }))).toBe(false)
    expect(validate(frame({ panels: { 'Synthetic title': 1 } }))).toBe(false)
    expect(validate(frame({ process: 'runtime' }))).toBe(false)
    expect(lineCapOf('app.slowframe')).toBe(2048)
  })

  it('T-U-24.3.15 an app.profile keeps at most 15 functions, each with its file, line and share, and names its saved file in the evidence folder', () => {
    const validate = ajv.compile(buildSchema())
    const top = { fn: 'measureCards', file: 'src/renderer/synthetic/Board.tsx', line: 120, pct: 31.5 }
    const profile = (data: object) => ({ ...example('app.profile', { process: 'window', trigger: 'repeat', ms: 10000, samples: 998, top: [top], ...data }), level: 'info', src: 'app' })
    expect(validate(profile({ file: '2026-12-17/window-120000-1.cpuprofile', cause: 'evt_01A260F8120074458F6D035852' })), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(profile({ process: 'main', trigger: 'flag', top: [{ fn: 'readIndex', file: 'dist/main/index.js', line: 4410, col: 17, pct: 4 }] }))).toBe(true)
    expect(validate(profile({ trigger: 'memory' }))).toBe(true)
    expect(validate(profile({ trigger: 'cpu', process: 'runtime' }))).toBe(true)
    expect(validate(profile({ top: Array(16).fill(top) }))).toBe(false)
    expect(validate(profile({ top: [{ ...top, url: 'file:///synthetic/home/index.js' }] }))).toBe(false)
    expect(validate(profile({ file: '../outside.cpuprofile' }))).toBe(false)
    expect(validate(profile({ trigger: 'timer' }))).toBe(false)
    // Fifteen functions with long names don't fit the 2 KiB line: the profile has a cap of its own.
    expect(lineCapOf('app.profile')).toBe(8192)
  })

  it('T-U-24.3.19 a perf.evidence is linked to its flag, every entry carries ago, and each list is bounded', () => {
    const validate = ajv.compile(buildSchema())
    const frame = { ago: 1200, process: 'window', ms: 340, layoutMs: 40, file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards' }
    const evidence = (data: object) => ({ ...example('perf.evidence', { flag: 'evt_01A260F8120074458F6D035852', frames: [frame], counters: [], perf: [], ...data }), level: 'info', src: 'app' })
    expect(validate(evidence({ frames: [frame, { ago: 300, process: 'main', ms: 420 }], dropped: 4 })), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(evidence({ counters: [{ ago: 10000, what: 'ipc', name: 'synthetic:read', count: 40, bytes: 2048, ms: 12, process: 'main' }], perf: [{ ago: 6000, type: 'main', cpu: 12.5, rssMb: 310, heapMb: 120 }] })), ajv.errorsText(validate.errors)).toBe(true)
    // REQ-073 and REQ-074 (2026-12-17): counters and process samples are closed, and never carry a path.
    expect(validate(evidence({ counters: [{ ago: 10000, what: 'file', name: 'board card', op: 'write', count: 70, process: 'main' }], perf: [{ ago: 6000, type: 'page', name: 'fixture.test', cpu: 3, rssMb: 90 }] }))).toBe(true)
    expect(validate(evidence({ counters: [{ ago: 10000, what: 'file', name: '/synthetic/home/notes.md', count: 70 }] }))).toBe(false)
    expect(validate(evidence({ counters: [{ ago: 10000, what: 'ipc', name: 'synthetic:read', count: 40, args: ['synthetic'] }] }))).toBe(false)
    expect(validate(evidence({ perf: [{ ago: 60000, procs: [] }] }))).toBe(false)
    expect(validate(evidence({ frames: [{ ...frame, ago: undefined }] }))).toBe(false)
    expect(validate(evidence({ frames: [{ ...frame, text: 'synthetic' }] }))).toBe(false)
    expect(validate(evidence({ frames: Array(PERF_EVIDENCE_LIMITS.frames + 1).fill(frame) }))).toBe(false)
    expect(validate(evidence({ counters: [{ what: 'ipc' }] }))).toBe(false)
    expect(validate(evidence({ flag: 'not-an-event' }))).toBe(false)
    expect(lineCapOf('perf.evidence')).toBe(32768)
  })

  it('T-U-24.3.07 an app.stall holds channel names and times only: no other field on a call, at most 10 calls', () => {
    const validate = ajv.compile(buildSchema())
    const call = { channel: 'synthetic:read', ms: 1900, running: false }
    const stall = (ipc: object[]) => ({ ...example('app.stall', { ms: 2300, ipc, gcMs: 120, heapMb: 412, rssMb: 1180 }), level: 'warn', src: 'app' })
    expect(validate(stall([call])), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate({ ...stall([call]), data: { ...stall([call]).data, stalls: 3 } })).toBe(true)
    expect(validate(stall([{ ...call, args: ['synthetic-argument'] }]))).toBe(false)
    expect(validate(stall([{ ...call, result: 'synthetic-result' }]))).toBe(false)
    expect(validate(stall(Array(11).fill(call)))).toBe(false)
  })

  it('T-U-24.1.58 reserves journal-run context for CLI calls and validates the approval choices', () => {
    const validate = ajv.compile(buildSchema())
    const base = { method: 'journal.run', ms: 1, code: 'ok' }
    const journalRun = {
      command: 'summary',
      folders: ['/synthetic/journal'],
      filters: { kind: ['app.crash'], since: 'today', brief: true }
    }
    expect(validate(example('cli.call', base))).toBe(true)
    for (const approval of ['not-asked', 'allow-once', 'allow-turn', 'turn-allowed', 'declined', 'skipped', 'withdrawn']) {
      expect(validate(example('cli.call', { ...base, journalRun: { ...journalRun, approval } }))).toBe(true)
    }
    const approved = { ...journalRun, approval: 'allow-once' }
    expect(validate(example('cli.call', { ...base, journalRun: { ...approved, approval: 'always' } }))).toBe(false)
    expect(validate(example('cli.call', { ...base, journalRun: { ...approved, extra: true } }))).toBe(false)
    expect(validate(example('cli.call', { ...base, journalRun: { ...approved, filters: { limit: 3 } } }))).toBe(false)
    expect(validate(example('ws.close', { journalRun: approved }))).toBe(false)
  })

  it('T-U-24.3.16 an app.storm names its source and up to 5 counters alongside, never a path', () => {
    const validate = ajv.compile(buildSchema())
    const storm = (data: object) => ({ ...example('app.storm', { what: 'ipc', name: 'synthetic:sync', count: 640, windowMs: 10000, bytes: 52000, ms: 90, process: 'main', ...data }), level: 'warn', src: 'app' })
    const along = { what: 'render', name: 'CanvasNode', count: 310 }
    expect(validate(storm({ repeats: 5, alongside: [along] })), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(storm({ what: 'file', name: 'session.json', count: 61 }))).toBe(true)
    expect(validate(storm({ what: 'render', name: 'CanvasNode', process: 'window' }))).toBe(true)
    expect(validate(storm({ alongside: Array(6).fill(along) }))).toBe(false)
    expect(validate(storm({ alongside: [{ ...along, bytes: 1 }] }))).toBe(false)
    expect(validate(storm({ what: 'file', name: '/synthetic/home/project/.cooperate/session.json' }))).toBe(false)
    expect(validate(storm({ what: 'disk' }))).toBe(false)
    expect(validate(storm({ args: ['synthetic'] }))).toBe(false)
    expect(lineCapOf('app.storm')).toBe(LINE_CAP)
  })

  it('T-U-24.3.17 an app.perf lists processes and counts in closed shapes', () => {
    const validate = ajv.compile(buildSchema())
    const counts = { windows: 2, panels: { editor: 3, terminal: 1 }, terminals: 1, chats: 2, agents: 1, workspaces: 1 }
    const perf = (data: object) => ({ ...example('app.perf', { procs: [{ type: 'main', cpu: 4.2, rssMb: 310, heapMb: 120 }, { type: 'page', name: 'fixture.test', cpu: 1, rssMb: 80 }], counts, ...data }), level: 'info', src: 'app' })
    expect(validate(perf({})), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(perf({ procs: [{ type: 'other', cpu: 0.4, rssMb: 70 }] }))).toBe(true)
    expect(validate(perf({ procs: [{ type: 'main', cpu: 1, rssMb: 1, pid: 4242 }] }))).toBe(false)
    expect(validate(perf({ procs: [{ type: 'tab', cpu: 1, rssMb: 1 }] }))).toBe(false)
    expect(validate(perf({ counts: { ...counts, panels: { 'Synthetic title': 1 } } }))).toBe(false)
    expect(validate(perf({ counts: { ...counts, titles: ['Synthetic'] } }))).toBe(false)
  })

  it('accepts Node internal filenames in allocation evidence and rejects other schemes', () => {
    const validate = ajv.compile(buildSchema())
    const growth = (file: string) => ({
      ...example('app.memory.growth', {
        process: 'main', fromMb: 400, toMb: 630, overMin: 120, samples: [{ ago: 0, mb: 630 }],
        allocation: { top: [{ fn: 'readFile', file, line: 42, mb: 2 }], types: [] },
      }),
      level: 'warn', src: 'app',
    })

    expect(validate(growth('node:internal/fs/promises')), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(growth('file:///synthetic/private/index.js'))).toBe(false)
    expect(validate(growth('node:/synthetic/private/index.js'))).toBe(false)
    expect(validate(growth('node:internal/../../synthetic/private/index.js'))).toBe(false)
  })

  it('T-U-24.3.18 an app.memory.growth carries at most 24 samples and an allocation summary of names and sizes; app.cpu.busy its process and CPU', () => {
    const validate = ajv.compile(buildSchema())
    const samples = Array.from({ length: 24 }, (_, i) => ({ ago: (23 - i) * 300_000, mb: 400 + 10 * i }))
    const allocation = { top: [{ fn: 'cacheRows', file: 'src/main/synthetic/rowCache.ts', line: 42, mb: 120.5 }], types: [{ name: 'old_space', mb: 610 }, { name: 'DOM nodes', count: 41000 }] }
    const growth = (data: object) => ({ ...example('app.memory.growth', { process: 'main', fromMb: 400, toMb: 630, overMin: 120, samples, ...data }), level: 'warn', src: 'app' })
    expect(validate(growth({ allocation })), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(growth({ process: 'runtime' }))).toBe(true)
    expect(validate(growth({ samples: [...samples, samples[0]] }))).toBe(false)
    expect(validate(growth({ allocation: { ...allocation, top: Array(16).fill(allocation.top[0]) } }))).toBe(false)
    expect(validate(growth({ allocation: { ...allocation, types: Array(21).fill(allocation.types[0]) } }))).toBe(false)
    expect(validate(growth({ allocation: { ...allocation, top: [{ ...allocation.top[0], file: 'file:///synthetic/home/index.js' }] } }))).toBe(false)
    expect(validate(growth({ allocation: { ...allocation, strings: ['synthetic secret'] } }))).toBe(false)
    expect(lineCapOf('app.memory.growth')).toBe(MEMORY_GROWTH_LINE_CAP)
    const busy = (data: object) => ({ ...example('app.cpu.busy', { process: 'window', cpu: 97.5, ms: 30000, ...data }), level: 'warn', src: 'app' })
    expect(validate(busy({})), ajv.errorsText(validate.errors)).toBe(true)
    expect(validate(busy({ process: 'extension', name: 'synthetic-extension' }))).toBe(true)
    expect(validate(busy({ process: 'browser' }))).toBe(false)
  })
})
