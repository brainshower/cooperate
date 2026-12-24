// Where the lag evidence meets the journal: a window's long-frame reports, the main process's
// stalls, a flag and the profiles it starts, written by a real JournalWriter (REQ-072, REQ-075).
// Test Plan: journal-improvements §3.1
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Ajv2020 from 'ajv/dist/2020'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../shared/contextCapture'
import type { JournalEvent } from './envelope'
import { JournalWriter } from './journalWriter'
import { buildSchema } from './kinds'
import { createLagCapture, type RawFrame } from './lagCapture'
import type { ProfileTarget } from './cpuProfiles'
import type { CpuProfile } from './profileSummary'
import { FRAME_GROUP_GAP_MS } from './slowFrames'

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const
const BUNDLE = 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/assets/index-CYDDHqBo.js'
const PROFILE_LENGTH = 50
const PROFILE: CpuProfile = {
  nodes: [
    { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 } },
    { id: 2, callFrame: { functionName: 'layoutCards', url: BUNDLE, lineNumber: 1, columnNumber: 0 } },
  ],
  samples: [2, 2, 1], startTime: 0, endTime: 10_000_000,
}
const envelope = (windowId: number): ContextEnvelope => ({
  capturedAt: '2026-12-17T10:00:00.000Z', path: [{ kind: 'workspace', id: 'synthetic-workspace', label: 'Synthetic workspace' }],
  rendering: { windowId, panel: { id: 'synthetic-board', type: 'kanban' }, location: null },
} as ContextEnvelope)

async function journal() {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-lag-'))
  const folder = path.join(root, 'journal')
  await mkdir(folder)
  const started: string[] = []
  const target = (name: string): ProfileTarget => ({
    start: async () => { started.push(name) }, stop: async () => PROFILE, cancel: () => {},
  })
  const late: { lag?: ReturnType<typeof createLagCapture> } = {}
  const writer: JournalWriter = new JournalWriter({ userData: root, build, onFailure: () => {}, flagEvidence: envelope => late.lag?.flagEvidence(envelope) })
  const lag = late.lag = createLagCapture({
    active: () => writer.status !== 'off',
    record: event => writer.recordEvent(event),
    save: (name, contents) => writer.saveEvidence(name, contents),
    savedToday: () => writer.evidenceCount('.cpuprofile'),
    windowTarget: id => (id === 3 ? target('window:3') : undefined),
    mainTarget: () => target('main'),
    resolver: {
      positions: async (url, positions) => (url === BUNDLE ? positions.map(() => ({ source: 'src/renderer/synthetic/Board.tsx', line: 42, col: 1 })) : undefined),
      chars: async (url, chars) => (url === BUNDLE ? chars.map(() => ({ line: 2, col: 1, original: { source: 'src/renderer/synthetic/Board.tsx', line: 42, col: 1 } })) : undefined),
    },
    profileMs: PROFILE_LENGTH,
  })
  await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
  const lines = async (): Promise<JournalEvent[]> => {
    await writer.flush()
    const runs = path.join(folder, 'runs')
    const out: JournalEvent[] = []
    for (const day of await readdir(runs)) for (const file of await readdir(path.join(runs, day))) {
      if (file.endsWith('.jsonl')) out.push(...(await readFile(path.join(runs, day, file), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line)))
    }
    return out
  }
  return { root, folder, writer, lag, started, lines }
}

const frame = (ms: number, scripts: RawFrame['scripts'], extra: Partial<RawFrame> = {}): RawFrame => ({ at: Date.now(), ms, scripts, ...extra })
const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
const validate = ajv.compile(buildSchema())

let open: Awaited<ReturnType<typeof journal>> | undefined
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-17T10:00:00.000Z') }) })
afterEach(async () => {
  vi.useRealTimers()
  if (open) { await open.writer.stop('quit'); await rm(open.root, { recursive: true, force: true }); open = undefined }
})

describe('lag evidence in the journal', () => {
  it('T-U-24.3.14 a window\'s long frames reach the journal as one app.slowframe naming the source file and function, never a page\'s script or a full path', async () => {
    open = await journal()
    const { lag, lines } = open
    await lag.windowFrames(3, 'file://', [
      frame(420, [
        { url: BUNDLE, fn: 'layoutCards', char: 18, ms: 300 },
        { url: 'https://video.example/player.js', fn: 'pagePlayer', char: 4, ms: 380 },
        { url: 'file:///Users/synthetic-person/app/dist/renderer/assets/vendor.js', fn: '', char: 9, ms: 40 },
      ], { layoutMs: 120, panels: { kanban: 1, editor: 2 } }),
      frame(150, [{ url: BUNDLE, fn: 'tiny', char: 1, ms: 100 }]),
    ])
    await vi.advanceTimersByTimeAsync(300)
    await lag.windowFrames(3, 'file://', [frame(260, [{ url: BUNDLE, fn: 'layoutCards', char: 18, ms: 200 }])])
    await vi.advanceTimersByTimeAsync(FRAME_GROUP_GAP_MS)
    const slow = (await lines()).filter(event => event.kind === 'app.slowframe')
    expect(slow).toHaveLength(1)
    expect(validate(slow[0]), ajv.errorsText(validate.errors)).toBe(true)
    expect(slow[0]).toMatchObject({ fp: 'app.slowframe:window:src.renderer.synthetic.Board.tsx:layoutCards', data: {
      process: 'window', frames: 2, totalMs: 680, longestMs: 420, layoutMs: 120, panels: { kanban: 1, editor: 2 },
      scripts: [{ file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards', ms: 300 }, { file: 'dist/renderer/assets/vendor.js', fn: '(anonymous)', ms: 40 }],
    } })
    expect(JSON.stringify(slow)).not.toMatch(/video\.example|pagePlayer|synthetic-person|file:/)
  })

  it('T-U-24.3.15 three slow frames of a window start its profile, recorded with the slow-frame event as its cause', async () => {
    open = await journal()
    const { lag, lines, started } = open
    for (let i = 0; i < 3; i++) await lag.windowFrames(3, 'file://', [frame(300, [{ url: BUNDLE, fn: 'layoutCards', char: 18, ms: 250 }])])
    await vi.waitFor(() => expect(started).toStrictEqual(['window:3']))
    await vi.advanceTimersByTimeAsync(FRAME_GROUP_GAP_MS + PROFILE_LENGTH)
    await vi.waitFor(async () => expect((await lines()).some(event => event.kind === 'app.profile')).toBe(true))
    const events = await lines()
    const slow = events.find(event => event.kind === 'app.slowframe')!
    const profile = events.find(event => event.kind === 'app.profile')!
    expect(validate(profile), ajv.errorsText(validate.errors)).toBe(true)
    expect(profile.data).toMatchObject({ process: 'window', trigger: 'repeat', cause: slow.id, top: [{ fn: 'layoutCards', file: 'src/renderer/synthetic/Board.tsx', line: 42 }] })
    await expect(readdir(path.join(open.folder, 'evidence', String(profile.data!.file).slice(0, 10)))).resolves.toStrictEqual([String(profile.data!.file).slice(11)])
  })

  it('T-U-24.3.19 a flag writes perf.evidence right after it with the last minute, and starts profiles of its window and the main process', async () => {
    open = await journal()
    const { lag, writer, lines, started } = open
    lag.mainStall(Date.now(), 400)
    await vi.advanceTimersByTimeAsync(5000)
    await lag.windowFrames(3, 'file://', [frame(700, [{ url: BUNDLE, fn: 'layoutCards', char: 18, ms: 600 }], { layoutMs: 90 })])
    lag.provide({
      counters: now => [{ ago: 10_000, what: 'ipc', name: 'synthetic:read', count: 40, at: now }].map(({ at: _at, ...entry }) => entry),
      perf: () => Array.from({ length: 30 }, (_, i) => ({ ago: i * 1000, type: 'main' as const, cpu: 1, rssMb: 100 })),
    })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(writer.saveFlag('Synthetic: the board lags', 'key', envelope(3))).resolves.toBe('written')
    const events = await lines()
    const flag = events.findIndex(event => event.kind === 'user.flag')
    const evidence = events[flag + 1]
    expect(evidence.kind).toBe('perf.evidence')
    expect(validate(evidence), ajv.errorsText(validate.errors)).toBe(true)
    expect(evidence.data).toStrictEqual({
      flag: events[flag].id,
      frames: [{ ago: 6000, process: 'main', ms: 400 }, { ago: 1000, process: 'window', ms: 700, layoutMs: 90, file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards' }],
      counters: [{ ago: 10_000, what: 'ipc', name: 'synthetic:read', count: 40 }],
      perf: Array.from({ length: 12 }, (_, i) => ({ ago: i * 1000, type: 'main' as const, cpu: 1, rssMb: 100 })),
    })
    expect(started.sort()).toStrictEqual(['main', 'window:3'])
    await vi.advanceTimersByTimeAsync(PROFILE_LENGTH)
    await vi.waitFor(async () => expect((await lines()).filter(event => event.kind === 'app.profile')).toHaveLength(2))
    const profiles = (await lines()).filter(event => event.kind === 'app.profile')
    expect(profiles.map(event => [event.data?.process, event.data?.trigger, event.data?.cause]).sort()).toStrictEqual([
      ['main', 'flag', events[flag].id], ['window', 'flag', events[flag].id],
    ])
    // A second flag at once still carries its evidence, within the profiles' limits.
    await expect(writer.saveFlag('Synthetic: still lagging', 'key', envelope(3))).resolves.toBe('written')
    expect((await lines()).filter(event => event.kind === 'perf.evidence')).toHaveLength(2)
    expect(started).toHaveLength(2)
  })

  it('T-U-24.3.19 a flag from the command line, with no panel, carries the evidence and profiles the main process only', async () => {
    open = await journal()
    const { writer, lines, started } = open
    await expect(writer.saveFlag('Synthetic: slow from the terminal', 'cli')).resolves.toBe('written')
    const events = await lines()
    expect(events.find(event => event.kind === 'perf.evidence')?.data).toStrictEqual({ flag: events.find(event => event.kind === 'user.flag')!.id, frames: [], counters: [], perf: [] })
    expect(started).toStrictEqual(['main'])
  })

  it('T-U-24.3.19 with capture off a flag carries no lag evidence and nothing is kept', async () => {
    open = await journal()
    const { lag, writer } = open
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: false })
    lag.mainStall(Date.now(), 500)
    await lag.windowFrames(3, 'file://', [frame(900, [{ url: BUNDLE, fn: 'layoutCards', char: 18, ms: 800 }])])
    expect(lag.flagEvidence(envelope(3))).toBeUndefined()
    expect(open.started).toStrictEqual([])
  })
})
