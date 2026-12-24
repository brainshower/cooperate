// Test Plans: optimization-capture §4.1.17, provenance-foundations §4.4.5
import messages from '../../shared/i18n/locales/en/journal.json'
import { EventEmitter } from 'node:events'
import type { App, WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { promisify } from 'node:util'
import Ajv2020 from 'ajv/dist/2020'
import { expect, it, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'
import { workspaceOpenEvent, workspaceCloseEvent, runtimeConnectEvent, runtimeFailureEvent, workspaceWatchFailure } from './runtimeEvents'
import { browserJournalEvents } from './browserEvents'
import { createBrowserEvidence, type EvidenceContents } from './browserEvidence'
import { terminalJournalEvent, TerminalAgentJournal } from './terminalEvents'
import { journalRunFiles, journalRunLines } from './runRecovery'
import { AgentJournal } from '../../agent/main/agentJournal'
import { armRestore } from '../browser/restoreRecovery'

import type { Interrupt, PanelWriteHistoryRecord, WindowPanelInfo } from '../../shared/types'
import { createExtensionLogs } from '../extensions/extensionLogs'
import { cliJournalEvents } from './cliJournal'
import { captureExtensionLogs, extensionChangeEvent } from './extensionEvents'
import { PanelJournal } from './panelEvents'
import { associateJournalContents, registerCrashCapture } from './crashCapture'
import { journalIpcHandler, recordUnhandledError, registerJournalLogIngest, reverseEndpointFailureEvent, updateFailureEvent } from './logIngest'
import { mcpFailureEvent, mcpServerExitEvent } from './mcpJournal'
import { KINDS } from './kinds'
import { panelLoadEvents } from './panelLoadEvents'
import { createBusyWatch } from '../loadTimes'
import { journalStallCapture } from './stallCapture'
import { interruptJournalEvent, panelOwnershipEvent, personEditEvent } from './interventions'
import type { JournalInput } from './envelope'
import type { Runtime } from '../runtime/types'

const boundary = vi.hoisted(() => ({
  write: vi.fn(),
  hooks: [] as Array<(message: { level: string; data: unknown[]; date: Date }, transport: unknown, name: string) => unknown>,
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../logger', () => ({ default: { hooks: boundary.hooks } }))
vi.mock('./captureRuntime', () => ({
  optimizationCaptureActive: () => true, recordJournalEvent: boundary.write,
  recordJournalEventId: (input: JournalInput) => { boundary.write(input); return undefined },
  lagEvidence: { mainStall: () => {}, stallRecorded: () => {} },
}))

const exec = promisify(execFile)

test('T-I-24.1.25 reads the real writer and agent mapper output with the POC-4 reference reader', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-conformance-'))
  const folder = path.join(root, 'journal')
  const now = Date.parse('2026-12-11T12:00:00.000Z')
  const writer = new JournalWriter({
    userData: root,
    clock: { wall: () => now, mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'fixture', role: 'computer' },
    home: '/home/fixture',
    secrets: () => ['synthetic-secret'],
    onFailure: code => { throw new Error(code) }
  })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder })
    const transcript = path.join(root, 'synthetic-transcript.jsonl')
    const args = { path: 'synthetic-input.md' }
    const transcriptContent = [{ type: 'text', text: 'Synthetic transcript result that is absent from the event data.' }]
    await writeFile(transcript, [
      { type: 'session', id: 'synthetic-session', cwd: root },
      { type: 'message', id: 'call-entry',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'synthetic-call', name: 'read', arguments: args }] } },
      { type: 'message', id: 'result-entry',
        message: { role: 'toolResult', toolCallId: 'synthetic-call', toolName: 'read', content: transcriptContent } }
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const agent = new AgentJournal({
      ws: 'synthetic-workspace', actor: 'synthetic-actor', panel: () => 'synthetic-panel',
      write: event => writer.record(event), recording: () => writer.status === 'recording', now: () => 0
    })
    agent.start({ sessionId: 'synthetic-session', transcript, model: 'faux', role: 'main',
      title: 'Synthetic reading session', goal: 'Open the synthetic input', guidanceHash: 'synthetic-guidance' })
    agent.observe({ type: 'agent_start' })
    agent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'synthetic-call', args })
    agent.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'synthetic-call', entryId: 'result-entry',
      result: { content: transcriptContent } })
    agent.end('quit')
    const cli = cliJournalEvents({ ws: 'synthetic-workspace', method: 'workspace.read', requestStart: 0, terminal: false },
      200, { result: { ok: false, code: 'failed', message: 'Synthetic request failed' } }, 2)
    for (const event of cli) writer.record(event, event.kind === 'cli.error' ? { serverText: 'Server echoed synthetic-secret' } : undefined)
    writer.record({ kind: 'user.flag', data: { note: 'Synthetic review note.', via: 'cli' } })
    await writer.stop('quit')

    const day = path.join(folder, 'runs', '2026-12-11')
    const [runFile] = await readdir(day)
    const events = (await readFile(path.join(day, runFile), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
    const validate = ajv.compile(JSON.parse(await readFile(path.join(folder, 'schema', 'events.schema.json'), 'utf8')))
    expect(events.map(event => event.kind)).toStrictEqual([
      'run.start', 'agent.session.start', 'agent.tool.call', 'agent.outcome', 'agent.session.end', 'cli.call', 'cli.error', 'user.flag', 'run.end'
    ])
    for (const event of events) expect(validate(event), ajv.errorsText(validate.errors)).toBe(true)
    const side = events.find(event => event.kind === 'cli.error').data.error.side
    expect(events.find(event => event.kind === 'agent.tool.call').ref).toStrictEqual({
      session: 'ses_synthetic-session', entry: 'result-entry', toolCall: 'synthetic-call'
    })
    expect(side).toMatch(/^details\/2026-12-11\/evt_.*\.json$/)
    expect(JSON.parse(await readFile(path.join(folder, side), 'utf8'))).toStrictEqual({ serverText: 'Server echoed [redacted]' })
    const script = path.resolve('scripts/harness-journal.mjs')
    const invoke = (...args: string[]) => exec(process.execPath, [script, ...args, folder])
    const shown = await invoke('show', '--format', 'jsonl')
    expect(shown.stderr).toBe('')
    const merged = shown.stdout.trimEnd().split('\n').map(line => JSON.parse(line)).filter(line => line.merge)
    expect(merged.map(event => event.merge.n)).toStrictEqual(events.map((_event, index) => index + 1))
    expect(merged.map(event => event.id)).toStrictEqual(events.map(event => event.id))
    const markdown = (await invoke('show')).stdout
    expect(markdown).toContain('Synthetic review note.')
    expect(markdown).toContain('Synthetic reading session')
    expect(markdown).toContain('Open the synthetic input')
    expect(markdown).toContain(transcriptContent[0].text)
    expect((await invoke('show', '--brief')).stdout).toContain('Needs review')
    expect((await invoke('findings')).stdout).toContain('Synthetic review note.')
    const summary = JSON.parse((await invoke('summary', '--format', 'jsonl')).stdout)
    const runIndex = JSON.parse(await readFile(path.join(folder, 'index', 'runs.jsonl'), 'utf8'))
    const fingerprintIndex = JSON.parse(await readFile(path.join(folder, 'index', 'fingerprints.jsonl'), 'utf8'))
    expect(summary).toMatchObject({ events: events.length, skipped: [], unknown: 0 })
    expect(summary.runs).toStrictEqual([expect.objectContaining({ id: runIndex.id, events: runIndex.events, byLevel: runIndex.byLevel })])
    expect(summary.fingerprints).toStrictEqual([expect.objectContaining({
      fp: fingerprintIndex.fp, count: fingerprintIndex.count, occurrences: fingerprintIndex.occurrences
    })])
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})


test('T-U-25.1.18 T-I-25.1.41 T-I-25.1.42 T-I-24.1.25 merges real paired writer output, a recovered run and a capture gap', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-pair-conformance-'))
  const serverFolder = path.join(root, 'server')
  const joinFolder = path.join(root, 'joining')
  const absent = path.join(root, 'absent')
  let localTime = Date.parse('2026-12-11T12:00:00.000Z')
  const clockOffset = 120_000
  const serverId = 'srv_synthetic_fixture'
  const build = {
    version: '1.0', commit: 'synthetic', build: 'test' as const, electron: '1.0',
    node: '22', pi: '1.0', os: 'synthetic',
  }
  // The joining computer's browser panel: its page evidence, and a hang recorded unflagged (REQ-070).
  const pages = createBrowserEvidence({ active: () => true, record: event => joining.record(event), now: () => localTime })
  const makeWriter = (role: 'server' | 'computer') => new JournalWriter({
    userData: root, ...(role === 'computer' && { flagEvidence: pages.flagEvidence }),
    clock: { wall: () => localTime + (role === 'server' ? clockOffset : 0), mono: () => localTime, offset: () => 0 },
    build: { ...build, computer: role === 'server' ? 'Synthetic server' : 'Synthetic joining computer',
      role, ...(role === 'server' && { serverId }) },
    onFailure: () => {}
  })
  const beforeCrash = makeWriter('server')
  const server = makeWriter('server')
  const joining = makeWriter('computer')
  try {
    await mkdir(serverFolder)
    await mkdir(joinFolder)
    const settings = (folder: string) => ({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder })
    await beforeCrash.configure(settings(serverFolder))
    beforeCrash.record(terminalJournalEvent({ ws: 'synthetic-workspace', panel: 'synthetic-terminal' }, { kind: 'start', shell: '/synthetic/bin/bash' }))
    await beforeCrash.stop('quit')
    const previous = []
    for await (const file of journalRunFiles(serverFolder)) previous.push(file)
    expect(previous).toHaveLength(1)
    // The stand-in abnormal exit leaves the exact writer output before its clean end.
    const crashedRun = previous[0]
    const original = (await readFile(crashedRun.file, 'utf8')).trimEnd().split('\n')
    await writeFile(crashedRun.file, original.slice(0, -1).join('\n') + '\n')

    localTime += 1000
    await server.configure(settings(serverFolder))
    await joining.configure({ ...settings(joinFolder), sizeCapBytes: 1 })
    joining.record(workspaceOpenEvent('synthetic-workspace', 'Synthetic joined workspace', { kind: 'joined', server: serverId, clockOffset }))
    for (const event of browserJournalEvents({ ws: 'synthetic-workspace', panel: 'synthetic-browser' }, {
      kind: 'commit', url: 'https://fixture.test/discard-this-path', challenge: true
    })) joining.record(event)
    captureWorkspaceScenario(joining, localTime, serverId, clockOffset)
    joining.record({ kind: 'provenance.record', ref: {session:'ses_orbit',entry:'e',toolCall:'call'}, data: {'sourceKind': 'web', 'tool': 'browser_read', 'host': 'orbit.test', 'ms': 2, 'missed': 1} })
    joining.record({ kind: 'provenance.record.fail', data: {'tool': 'read', 'error': {'code': 'write-failed'}} })
    joining.record({ kind: 'provenance.read.unnamed', data: {'tool': 'read', 'reason': 'no-path'} })
    joining.record({ kind: 'chat.archive', data: {'reason': 'person', 'workers': 1} })
    joining.record({ kind: 'chat.restore', data: {'workers': 1} })
    joining.record({ kind: 'chat.delete', data: {'workers': 1, 'records': 3} })
    joining.record({ kind: 'chat.link.missing', data: {'reason': 'entry-missing'} })
    await captureAgentScenario(server, localTime, root)
    await captureAppScenario(joining, localTime)
    const cli = cliJournalEvents({ ws: 'synthetic-workspace', method: 'workspace.read', requestStart: 0, terminal: false },
      200, { result: { ok: false, code: 'failed', message: 'Synthetic request failed' } }, 2)
    for (const event of cli) joining.record(event)
    await expect(joining.saveFlag('Synthetic joined review note', 'cli')).resolves.toBe('written')
    // Lag evidence (REQ-072, REQ-075).
    joining.record({ kind: 'app.slowframe', data: { process: 'window', frames: 3, totalMs: 900, longestMs: 400, scripts: [{ file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards', ms: 300 }] } })
    joining.record({ kind: 'app.profile', data: { process: 'main', trigger: 'repeat', ms: 10000, samples: 990, top: [{ fn: 'readIndex', file: 'dist/main/index.js', line: 40, col: 3, pct: 12 }] } })
    joining.record({ kind: 'perf.evidence', data: { flag: 'evt_01A260F8120074458F6D035852', frames: [{ ago: 300, process: 'main', ms: 420 }], counters: [], perf: [] } })
    // Repeated work and process samples (REQ-073, REQ-074).
    joining.record({ kind: 'app.storm', data: { what: 'ipc', name: 'synthetic:sync', count: 640, windowMs: 10000, bytes: 52000, ms: 90, process: 'main', alongside: [{ what: 'render', name: 'SyntheticList', count: 300 }] } })
    joining.record({ kind: 'app.perf', data: { procs: [{ type: 'main', cpu: 4, rssMb: 300, heapMb: 120 }], counts: { windows: 1, panels: { editor: 1 }, terminals: 0, chats: 0, agents: 0, workspaces: 1 } } })
    joining.record({ kind: 'app.memory.growth', data: { process: 'main', fromMb: 400, toMb: 640, overMin: 120, samples: [{ ago: 7200000, mb: 400 }, { ago: 0, mb: 640 }] } })
    joining.record({ kind: 'app.cpu.busy', data: { process: 'window', cpu: 97, ms: 30000 } })
    const pageUrl = 'https://fixture.test/discard-this-path'
    const guestEvents = new EventEmitter()
    const guest = Object.assign(guestEvents, {
      id: 41, getURL: () => pageUrl, isDestroyed: () => false,
      reload: () => guestEvents.emit('did-start-navigation', {}, pageUrl, false, true),
      session: { webRequest: { onSendHeaders: () => {}, onCompleted: () => {}, onErrorOccurred: () => {} } },
    }) as unknown as EvidenceContents & EventEmitter
    const browserScope = { ws: 'synthetic-workspace', panel: 'synthetic-browser' }
    vi.useFakeTimers()
    try {
      armRestore(guest as unknown as WebContents, pageUrl, data => joining.record({ ...browserScope, kind: 'browser.restore', data }))
      guest.emit('did-start-navigation', {}, pageUrl, false, true)
      guest.emit('did-fail-load', {}, -7, 'timeout', pageUrl, true)
      vi.runOnlyPendingTimers()
      guest.emit('did-navigate', {}, pageUrl)
    } finally { vi.useRealTimers() }
    pages.track(guest, () => browserScope)
    guest.emit('console-message', { level: 'error', message: 'Synthetic page failure at https://fixture.test/discard-this-path' })
    guest.emit('unresponsive')
    await expect(joining.saveFlag('Synthetic stuck page', 'key', {
      capturedAt: new Date(localTime).toISOString(), path: [{ kind: 'workspace', id: 'synthetic-workspace', label: 'Synthetic workspace' }],
      rendering: { windowId: 2, panel: { id: 'synthetic-browser', type: 'browser' }, location: null },
    }, { ws: 'synthetic-workspace' })).resolves.toBe('written')
    await joining.flush()
    await rename(joinFolder, absent)
    await joining.checkFolder()
    expect(joining.status).toBe('paused')
    joining.record(workspaceOpenEvent('dropped', 'Should not appear', { kind: 'local' }))
    localTime += 1000
    await rename(absent, joinFolder)
    await joining.checkFolder()
    await server.stop('quit')
    await joining.stop('quit')

    const ids = new Set<string>()
    const found: string[] = []
    const provenanceKinds = ['provenance.record', 'provenance.record.fail', 'provenance.read.unnamed', 'chat.archive', 'chat.restore', 'chat.delete', 'chat.link.missing']
    for (const folder of [serverFolder, joinFolder]) {
      const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
      const validate = ajv.compile(JSON.parse(await readFile(path.join(folder, 'schema', 'events.schema.json'), 'utf8')))
      for await (const run of journalRunFiles(folder)) {
        for await (const event of journalRunLines(run.file)) {
          expect(validate(event), ajv.errorsText(validate.errors)).toBe(true)
          if (event && provenanceKinds.includes(event.kind)) {
            expect(event.msg).toBe(Reflect.get(messages, event.kind))
            expect(event.msg).not.toMatch(/https?:|orbit[.]test\//)
          }
          if (event) { ids.add(event.id); found.push(event.kind) }
        }
      }
    }
    expect([...new Set(found)].sort()).toStrictEqual(Object.keys(KINDS).sort())
    expect(found).toStrictEqual(expect.arrayContaining(provenanceKinds))
    const script = path.resolve('scripts/harness-journal.mjs')
    const { stdout, stderr } = await exec(process.execPath, [script, 'show', '--format', 'jsonl', joinFolder, serverFolder])
    expect(stderr).toBe('')
    const merged = stdout.trimEnd().split('\n').map(line => JSON.parse(line)).filter(record => record.merge)
    expect(merged).toHaveLength(found.length)
    expect(new Set(merged.map(event => event.id))).toStrictEqual(ids)
    expect(merged.map(event => event.merge.n)).toStrictEqual(Array.from({ length: found.length }, (_, i) => i + 1))
    expect(merged.find(event => event.kind === 'run.crashed')).toMatchObject({
      data: { prevRun: crashedRun.run, cutOff: false },
      merge: { computer: 'Synthetic server', clockShiftMs: -clockOffset }
    })
    expect(merged.find(event => event.kind === 'journal.gap')).toMatchObject({ data: { missed: 1 } })
    expect(merged.filter(event => event.kind === 'browser.restore').map(event => event.data)).toStrictEqual([
      { host: 'fixture.test', code: 'attempt', attempt: 1 },
      { host: 'fixture.test', code: 'recovered', attempt: 1 },
    ])
    expect(merged.find(event => event.kind === 'agent.model.error')).toMatchObject({
      data: { error: { layer: 'provider', code: 'throttled', upstream: { httpStatus: 429, requestId: 'synthetic-provider-request' }, retries: { attempt: 2 } } },
    })
    expect(stdout).not.toContain('discard-this-path')
    const invoke = (...args: string[]) => exec(process.execPath, [script, ...args, joinFolder, serverFolder])
    const { stdout: summaryText, stderr: summaryErrors } = await invoke('summary', '--format', 'jsonl')
    expect(summaryErrors).toBe('')
    const summary = JSON.parse(summaryText)
    expect(summary).toMatchObject({ events: found.length, skipped: [], unknown: 0 })
    type IndexedRun = { id: string; events: number; byLevel: Record<string, number> }
    type IndexedFingerprint = { fp: string; count: number; occurrences: number }
    const indexes = await Promise.all([joinFolder, serverFolder].map(async folder => ({
      runs: (await readFile(path.join(folder, 'index', 'runs.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as IndexedRun),
      fingerprints: (await readFile(path.join(folder, 'index', 'fingerprints.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as IndexedFingerprint),
    })))
    const runs = indexes.flatMap(index => index.runs)
    expect(summary.runs).toHaveLength(runs.length)
    expect(summary.runs).toStrictEqual(expect.arrayContaining(runs.map(({ id, events, byLevel }) => expect.objectContaining({ id, events, byLevel }))))
    const fingerprints = new Map<string, IndexedFingerprint>()
    for (const { fp, count, occurrences } of indexes.flatMap(index => index.fingerprints)) {
      const previous = fingerprints.get(fp)
      fingerprints.set(fp, { fp, count: count + (previous?.count ?? 0), occurrences: occurrences + (previous?.occurrences ?? 0) })
    }
    expect(summary.fingerprints).toHaveLength(fingerprints.size)
    expect(summary.fingerprints).toStrictEqual(expect.arrayContaining([...fingerprints.values()].map(value => expect.objectContaining(value))))
    expect((await invoke('findings')).stdout).toContain('Synthetic joined review note')
    const brief = (await invoke('show', '--brief')).stdout
    expect(brief).toContain('Needs review')
    expect(brief).toContain('Synthetic joined review note')

    // Markdown show over the whole journal, every kind in it (REQ-056 AC5).
    const { stdout: markdown, stderr: markdownErrors } = await invoke('show')
    expect(markdownErrors).toBe('')
    expect(markdown).toContain('restore fixture.test · recovered · retry 1')
    // One run heading per run; a run interleaved with another's events goes on "(continued)".
    const runHeadings = markdown.split('\n').filter(line => line.startsWith('## Run '))
    expect(new Set(runHeadings.filter(line => !line.endsWith('(continued)')).map(line => line.split(' · ')[0])))
      .toStrictEqual(new Set(runs.map(run => `## Run ${run.id.slice(-8)}`)))
    expect(runHeadings.filter(line => !line.endsWith('(continued)'))).toHaveLength(runs.length)
    const headings = markdown.split('\n').filter(line => line.startsWith('### '))
    // Each session is headed by its title (the one it had then) and goal; a worker by its name.
    expect(merged.filter(event => event.kind === 'agent.session.start')).toHaveLength(2)
    expect(headings).toContain('### Agent chat “Inspect the synthetic fixtures” · Read the synthetic input · session fixture-')
    expect(headings).toContain('### Worker `Crashed worker` · no goal recorded · session fixture-')
    const review = markdown.slice(markdown.indexOf('## Needs review'), markdown.indexOf('\n## ', markdown.indexOf('## Needs review') + 3))
    for (const named of ['Synthetic joined review note', 'throttled', 'CRASH exit-7', 'Synthetic application failure', 'Synthetic remote file failure', 'ECONNREFUSED']) expect(review, named).toContain(named)
    expect(markdown).toMatch(/\*\*model error\*\* `[\w-]+` · record `throttled` · layer provider: /)
    expect(markdown).not.toContain('[object Object]')

  } finally {
    await beforeCrash.stop('quit')
    await server.stop('quit')
    await joining.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})


// What the reader must show of a journal for the conformance check to pass: each tool call's
// arguments and result at its own event (by ref.toolCall), and the model error's record.
async function readerProblems(folder: string, root: string): Promise<string[]> {
  const script = path.resolve('scripts/harness-journal.mjs')
  const problems: string[] = []
  const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
  const validate = ajv.compile(JSON.parse(await readFile(path.join(folder, 'schema', 'events.schema.json'), 'utf8')))
  const events: Array<{ id: string; kind: string; ref?: { toolCall?: string }; data?: Record<string, unknown> }> = []
  for await (const run of journalRunFiles(folder)) {
    for await (const event of journalRunLines(run.file)) {
      if (!event) continue
      const line = event as (typeof events)[number]
      const valid: boolean = validate(line)
      if (!valid) problems.push(`${line.kind} fails the schema: ${ajv.errorsText(validate.errors)}`)
      events.push(line)
    }
  }
  const html = (await exec(process.execPath, [script, 'show', '--format', 'html', '--root', `${root}=${root}`, folder])).stdout
  const items = new Map<string, string>()
  for (const match of html.matchAll(/<li id="(evt_[^"]+)"[^>]*>([\s\S]*?)<\/li>\n/g)) items.set(match[1], match[2])
  for (const call of ['call-a', 'call-b']) {
    const event = events.find(e => e.kind === 'agent.tool.call' && (e.data?.args as { path?: string } | undefined)?.path === `${call}.md`)
    if (!event) { problems.push(`no tool call event for ${call}`); continue }
    const body = items.get(event.id) ?? ''
    if (!body.includes(`class="block role-call" data-entry="calls" data-tool-call="${call}"`)) problems.push(`${call}: its arguments are not at its event`)
    if (!body.includes(`class="block role-result" data-entry="result-${call.slice(-1)}" data-tool-call="${call}"`)) problems.push(`${call}: its result is not at its event`)
  }
  const markdown = (await exec(process.execPath, [script, 'show', folder])).stdout
  if (!/\*\*model error\*\* `[\w-]+` · record `throttled` · layer provider: Synthetic provider failure/.test(markdown)) problems.push('the model error is shown without its record')
  if (markdown.includes('[object Object]')) problems.push('the model error prints [object Object]')
  return problems
}

// A copy of the journal with every run line changed by `edit` (a writer stand-in).
async function standIn(folder: string, edit: (event: Record<string, any>) => Record<string, any>): Promise<string> {
  const copy = `${folder}-stand-in-${Math.random().toString(36).slice(2)}`
  await cp(folder, copy, { recursive: true })
  for await (const run of journalRunFiles(copy)) {
    const lines = (await readFile(run.file, 'utf8')).trimEnd().split('\n').map(line => JSON.stringify(edit(JSON.parse(line))))
    await writeFile(run.file, lines.join('\n') + '\n')
  }
  return copy
}

test('T-I-24.1.25 prove-fail: a writer stand-in that drops ref.toolCall, and one that writes data.error as a string, each fail the check', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-conformance-stand-ins-'))
  const folder = path.join(root, 'journal')
  const now = Date.parse('2026-12-11T12:00:00.000Z')
  const writer = new JournalWriter({
    userData: root, clock: { wall: () => now, mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'fixture', role: 'computer' },
    onFailure: code => { throw new Error(code) }
  })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder })
    // Two calls made in one assistant message; their results written in the other order.
    const transcript = path.join(root, 'parallel.jsonl')
    await writeFile(transcript, [
      { type: 'session', id: 'parallel-session', cwd: root },
      { type: 'message', id: 'calls', message: { role: 'assistant', content: [
        { type: 'toolCall', id: 'call-a', name: 'read', arguments: { path: 'call-a.md' } },
        { type: 'toolCall', id: 'call-b', name: 'read', arguments: { path: 'call-b.md' } }] } },
      { type: 'message', id: 'result-b', message: { role: 'toolResult', toolCallId: 'call-b', toolName: 'read', content: [{ type: 'text', text: 'Result of call-b' }] } },
      { type: 'message', id: 'result-a', message: { role: 'toolResult', toolCallId: 'call-a', toolName: 'read', content: [{ type: 'text', text: 'Result of call-a' }] } }
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const agent = new AgentJournal({
      ws: 'synthetic-workspace', actor: 'synthetic-actor', panel: () => 'synthetic-panel',
      write: event => writer.record(event), recording: () => writer.status === 'recording', now: () => 0
    })
    agent.start({ sessionId: 'parallel-session', transcript, model: 'faux', role: 'main', title: 'Parallel reads', goal: 'Read two files at once', guidanceHash: 'synthetic-guidance' })
    agent.observe({ type: 'agent_start' })
    for (const call of ['call-a', 'call-b']) agent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: call, args: { path: `${call}.md` } })
    for (const call of ['call-b', 'call-a']) agent.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: call, entryId: `result-${call.slice(-1)}`, result: { content: [{ type: 'text', text: `Result of ${call}` }] } })
    const assistant = { role: 'assistant', stopReason: 'error', provider: 'faux', errorMessage: 'Synthetic provider failure', error: { code: 'THROTTLED', status: 429, requestId: 'synthetic-request', attempt: 1 } }
    agent.observe({ type: 'message_end', message: assistant })
    agent.observe({ type: 'agent_end', messages: [assistant] })
    agent.end('quit')
    await writer.stop('quit')

    await expect(readerProblems(folder, root)).resolves.toStrictEqual([])
    const noToolCall = await standIn(folder, event => {
      if (!event.ref?.toolCall) return event
      const { toolCall: _dropped, ...ref } = event.ref
      return { ...event, ref }
    })
    await expect(readerProblems(noToolCall, root)).resolves.toStrictEqual(expect.arrayContaining([expect.stringMatching(/^call-[ab]: its (arguments|result) are not at its event$/)]))
    const stringError = await standIn(folder, event => event.kind === 'agent.model.error' ? { ...event, data: { ...event.data, error: 'THROTTLED: Synthetic provider failure' } } : event)
    await expect(readerProblems(stringError, root)).resolves.toStrictEqual(expect.arrayContaining([
      expect.stringMatching(/^agent\.model\.error fails the schema/),
      'the model error is shown without its record'
    ]))
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

function captureWorkspaceScenario(writer: JournalWriter, now: number, server: string, offset: number): void {
  const at = new Date(now).toISOString()
  const record = (event: JournalInput | undefined) => {
    if (!event) throw new Error('Fixture source emitted no journal input')
    return writer.record(event)
  }
  const ws = 'synthetic-workspace'
  const panel = {
    workspaceId: ws, panelId: 'synthetic-artifact', type: 'artifact',
    title: 'Synthetic artifact', ownerWindowId: 2, ownerWindowType: 'main',
  } satisfies WindowPanelInfo
  const panels = new PanelJournal(() => server)
  panels.update([panel], record)
  vi.useFakeTimers()
  try {
    panels.update([{ ...panel, title: 'Renamed artifact', focused: true, ownerWindowId: 3, ownerWindowType: 'dock' }], record)
    vi.advanceTimersByTime(500)
  } finally { vi.useRealTimers() }
  const parent = panels.spanFor(ws, panel.panelId)
  for (const signal of [
    { kind: 'load-fail', code: 'chromium-6', firstLoad: true },
    { kind: 'load-ok', ms: 2500, reload: true },
    { kind: 'render-error', message: 'Synthetic render failure' },
  ]) panelLoadEvents(panel, signal, at, parent, server).forEach(record)
  const ownership: PanelWriteHistoryRecord = {
    kind: 'ownership-change', action: 'take-over', actorId: 'synthetic-human', previousOwner: 'synthetic-agent',
    nextOwner: 'synthetic-human', delegatedFrom: null, targetId: panel.panelId, targetKind: 'panel', timestamp: at,
  }
  record(panelOwnershipEvent(panel, ownership, parent, server))
  record(panelOwnershipEvent(panel, { ...ownership, action: 'returned', previousOwner: 'synthetic-human', nextOwner: 'synthetic-agent' }, parent, server))
  panels.update([], record)

  const log = createExtensionLogs(() => new Date(now))
  const extension = { ...panel, panelId: 'synthetic-extension-panel', type: 'extension' as const, extensionId: 'synthetic-extension' }
  const unsubscribe = captureExtensionLogs(log, () => [extension], record, () => server)
  log.record('synthetic-extension', { source: { kind: 'panel', panelId: extension.panelId }, level: 'error', message: 'Synthetic console failure' })
  log.recordServerExit('synthetic-extension', 7, null)
  unsubscribe()
  record(extensionChangeEvent('installed', { id: extension.extensionId, version: 1, origin: 'agent', buildWorkspace: ws, installedAt: at, removedAt: null, replacedAt: null }))

  browserJournalEvents({ ws, panel: 'synthetic-browser' }, {
    kind: 'failure', url: 'https://fixture.test/discard-this-path', code: -7, mainFrame: true, ms: 2200,
  }).forEach(record)
  record(terminalJournalEvent({ ws, panel: 'synthetic-terminal' }, { kind: 'exit', exitCode: 7 }))
  record(new TerminalAgentJournal().observe({ ws, panel: 'synthetic-terminal' }, {
    terminalId: 'synthetic-terminal', kind: 'session-start', agentId: 'claude-code', sessionId: 'synthetic-terminal-agent', raw: {},
  }, 'synthetic-agent'))
  record(runtimeConnectEvent(ws, 'fixture.test', 'ssh', {
    t: 'hello', runtimeVersion: 'synthetic', protocolVersion: 1, features: ['cli.marker'],
    node: { version: '22', modules: 127 }, os: { platform: 'linux', arch: 'x64', libc: 'glibc' },
  }, offset))
  record(runtimeFailureEvent(ws, 'file.read', Object.assign(new Error('Synthetic remote file failure'), { code: 'missing' })))
  record(workspaceWatchFailure(ws, Object.assign(new Error('Synthetic watcher exhausted descriptors'), { code: 'EMFILE' })))

  const prompt: Interrupt = {
    id: 'synthetic-question', actor: { kind: 'agent', id: 'synthetic-agent', displayName: 'Synthetic agent', color: '#777' },
    workspaceId: ws, askerPanelId: panel.panelId, source: 'ask_user', reason: 'question',
    blocking: true, reversibility: 'reversible', tier: 'active', affordances: {}, payload: { questions: [{ text: 'Synthetic question' }] },
    createdAt: now - 250, resolvedAt: now, state: 'answered', resolution: 'accept', answeredBy: 'synthetic-human',
  }
  record(interruptJournalEvent(prompt))
  record(interruptJournalEvent({ ...prompt, state: 'declined', resolution: 'decline' }))
  record(interruptJournalEvent({ ...prompt, state: 'cancelled', resolution: 'cancel', cancelledBy: 'human' }))
  record(interruptJournalEvent({ ...prompt, source: 'external-tool', reason: 'authorize', payload: {
    toolApproval: { toolId: 'synthetic-connector', service: 'Fixture', action: 'act', group: 'changes', catchAll: false, callerKind: 'agent', items: [] },
  } }))
  record(personEditEvent(ws, 'card', { kind: 'human' }, prompt.actor))
  record(workspaceCloseEvent(ws))
}


async function captureAgentScenario(writer: JournalWriter, now: number, root: string): Promise<void> {
  const at = new Date(now).toISOString()
  const skill = path.join(root, 'fixture-skill', 'SKILL.md')
  await mkdir(path.dirname(skill))
  await writeFile(skill, '---\nname: fixture-skill\n---\nSynthetic skill text.\n')
  const transcript = path.join(root, 'fixture-agent.jsonl')
  await writeFile(transcript, JSON.stringify({ type: 'session', id: 'fixture-agent-session', cwd: root }) + '\n')
  const skillRecorded = Promise.withResolvers<void>()
  const agent = new AgentJournal({
    ws: 'synthetic-workspace', actor: 'fixture-agent', panel: () => 'synthetic-artifact',
    write: event => {
      if (event.kind === 'agent.skill.load') skillRecorded.resolve()
      return writer.record(event)
    },
    recording: () => writer.status === 'recording',
    skills: { cwd: root, home: root, builtIn: [skill], extension: [], user: [], read: file => readFile(file) },
  })
  agent.start({
    sessionId: 'fixture-agent-session', transcript, model: 'faux', title: 'Inspect fixtures',
    goal: 'Read the synthetic input', role: 'main', guidanceHash: 'f'.repeat(64),
  })
  agent.describe({ by: 'person', title: 'Inspect the synthetic fixtures', at })
  agent.personMessage('prompt', 'Synthetic prompt')
  agent.observe({ type: 'agent_start' })
  agent.personMessage('steer', 'Synthetic steer')
  agent.personMessage('follow_up', 'Synthetic follow-up')
  agent.personAbort()
  agent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'read-skill', args: { path: skill } })
  agent.observe({ type: 'tool_execution_end', toolName: 'read', toolCallId: 'read-skill', entryId: 'read-skill-result' })
  await skillRecorded.promise
  agent.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'shell-failure', args: { command: 'exit 7' } })
  agent.observe({ type: 'tool_execution_end', toolName: 'bash', toolCallId: 'shell-failure', result: {
    content: [{ type: 'text', text: 'Synthetic shell failure' }], details: { shell: { exitCode: 7, ms: 2, outcome: 'failure' } },
  } })
  agent.observe({ type: 'tool_execution_start', toolName: 'spawn_agent', toolCallId: 'spawn-fixture' })
  agent.chatEvent({ kind: 'spawn', at, toolCallId: 'spawn-fixture', workers: [
    { actorId: 'synthetic-worker', name: 'Fixture worker', role: 'reader', goal: 'Read fixture', started: true },
  ] })
  agent.observe({ type: 'tool_execution_end', toolName: 'spawn_agent', toolCallId: 'spawn-fixture' })
  agent.chatEvent({ kind: 'return', at, actorId: 'synthetic-worker', name: 'Fixture worker', outcome: 'done', summary: 'Synthetic worker summary' })
  agent.modelChanged('faux-backup')
  agent.compacted(1000, 250, 'manual')
  const assistant = {
    role: 'assistant', stopReason: 'error', provider: 'faux', errorMessage: 'Synthetic provider failure',
    error: { code: 'THROTTLED', status: 429, requestId: 'synthetic-provider-request', attempt: 2 },
  }
  agent.observe({ type: 'message_end', message: assistant })
  agent.observe({ type: 'agent_end', messages: [assistant] })
  agent.end('closed')
  await writer.archiveTranscript({
    original: transcript, reason: 'session-deleted', hostPath: transcript,
    runtime: { file: { readFile: (file: string) => readFile(file, 'utf8') } } as Runtime,
  })

  agent.start({
    sessionId: 'fixture-crashed-agent', transcript: path.join(root, 'fixture-crashed-agent.jsonl'),
    model: 'faux-backup', title: 'Crashed agent', goal: '', role: 'worker', name: 'Crashed worker', guidanceHash: 'e'.repeat(64),
  })
  agent.observe({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'in-flight' })
  agent.exited(7, 'synthetic-process-failure')
}


async function captureAppScenario(writer: JournalWriter, now: number): Promise<void> {
  boundary.write.mockImplementation((record: JournalInput) => writer.record(record))
  try {
    const app = new EventEmitter()
    const pane = new EventEmitter()
    const contents = {} as WebContents
    registerCrashCapture(app as unknown as App)
    associateJournalContents(contents, () => ({ ws: 'synthetic-workspace', panel: 'synthetic-artifact', windowId: 2 }))
    app.emit('render-process-gone', {}, contents, { reason: 'crashed', exitCode: 7 })
    app.emit('browser-window-created', {}, pane)
    pane.emit('unresponsive')
    pane.emit('responsive')

    const error = new Error('Synthetic application failure')
    recordUnhandledError('main', error)
    const handler = journalIpcHandler('synthetic:ipc', () => { throw error })
    await expect(handler()).rejects.toBe(error)
    // A 2.4 s stall just after that call, through the app's own stall capture.
    const stalls = createBusyWatch(() => {}, journalStallCapture())
    const at = performance.now()
    stalls.tick(at - 2500, 0)
    for (let tick = 0; tick <= 11; tick++) stalls.tick(at + tick * 100, 0)
    registerJournalLogIngest()
    const [log] = boundary.hooks
    log({ level: 'warn', data: ['Synthetic warning'], date: new Date(now) }, undefined, 'file')
    log({ level: 'error', data: ['Synthetic logged failure', error], date: new Date(now) }, undefined, 'file')
    writer.record(updateFailureEvent('Synthetic update failure'))
    writer.record(reverseEndpointFailureEvent({ ws: 'synthetic-workspace', panel: 'synthetic-artifact' }, 'synthetic-reference', error))
    const failure = mcpFailureEvent(
      { id: 'synthetic-tool', name: 'Synthetic MCP tool', kind: 'web', signIn: 'none', enabled: true, actions: {} },
      { reference: 'synthetic-mcp-reference', kind: 'network', stage: 'initialize', networkCode: 'ECONNREFUSED' },
      error, [], '/home/fixture',
    )
    writer.record(failure.event, failure.details)
    writer.record(mcpServerExitEvent('synthetic-stdio-tool', 7, null, 'Synthetic stdio server failure'))
  } finally {
    boundary.write.mockReset()
    boundary.hooks.length = 0
  }
}
