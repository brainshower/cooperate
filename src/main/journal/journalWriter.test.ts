// Test Plans: optimization-capture §4.1, journal-improvements §3.1
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { JournalWriter } from './journalWriter'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { Runtime } from '../runtime/types'
import type { JournalEvent } from './envelope'
import { workspaceCloseEvent } from './runtimeEvents'

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const

test('T-U-24.1.11 and T-U-24.1.19 buffers info, flushes errors, and keeps the run under its starting local day', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-writer-'))
  const folder = path.join(root, 'journal')
  let time = Date.parse('2026-12-12T02:30:00.000Z')
  const options = {
    userData: root,
    clock: { wall: () => time, mono: () => time, offset: () => -180 },
    build,
    onFailure: () => {}
  } as const
  const writer = new JournalWriter(options)
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder })
    await expect(readdir(folder)).resolves.toStrictEqual([])
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    const day = path.join(folder, 'runs', '2026-12-11')
    const [name] = await readdir(day)
    const file = path.join(day, name)
    const lines = async () => (await readFile(file, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    writer.record({ kind: 'ws.close' })
    expect((await lines()).map(event => event.kind)).toStrictEqual(['run.start'])
    expect((await lines())[0]).toMatchObject({
      kind: 'run.start', data: { ...build, tzOffset: -180, capture: { enabled: true, retentionDays: 30, sizeCapBytes: 5_000_000_000 } },
    })
    time += 3_600_000
    writer.record({ kind: 'log.error', data: { message: 'fixture failure' } })
    await writer.flush()
    expect((await lines()).map(event => event.kind)).toStrictEqual(['run.start', 'ws.close', 'log.error'])

    // A missing attached drive never causes the writer to recreate the root.
    const moved = path.join(root, 'moved')
    await rename(folder, moved)
    writer.record({ kind: 'ws.close' })
    await writer.flush()
    expect(writer.status).toBe('paused')
    await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    writer.record({ kind: 'ws.close' })
    await rename(moved, folder)
    await writer.checkFolder()
    expect(writer.status).toBe('recording')
    expect((await lines()).find(event => event.kind === 'journal.gap')?.data?.missed).toBe(2)
    await writer.stop('capture-off')
    expect((await lines()).at(-1)).toMatchObject({ kind: 'run.end', data: { reason: 'capture-off' } })
    await expect(readdir(path.join(folder, 'index', 'live'))).resolves.toStrictEqual([])
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})


test('T-U-24.1.17 shows the last cleanup only for the journal folder where it happened', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-cleanup-scope-'))
  const first = path.join(root, 'first')
  const second = path.join(root, 'second')
  const now = Date.parse('2026-12-11T12:00:00Z')
  const opts = {
    userData: root, clock: { wall: () => now, mono: () => 0, offset: () => 0 },
    build,
    onFailure: () => {},
  } as const
  const writer = new JournalWriter(opts)
  const restarted = new JournalWriter(opts)
  const settings = (folder: string) => ({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
  try {
    await Promise.all([mkdir(first), mkdir(second)])
    await writer.configure(settings(first))
    await writer.stop('quit')
    const old = path.join(first, 'runs', '2026-10-01')
    await mkdir(old, { recursive: true })
    await writeFile(path.join(old, 'run_01A260F8120074458F6D035124.jsonl'), 'Synthetic expired day.\n')
    await writer.configure(settings(first))
    expect(writer.lastCleanup).toMatchObject({ days: 1 })
    await writer.stop('quit')

    await restarted.configure(settings(first))
    expect(restarted.lastCleanup).toMatchObject({ days: 1 })
    await restarted.configure(settings(second))
    expect(restarted.lastCleanup).toBeNull()
    expect(restarted.status).toBe('recording')
  } finally {
    await writer.stop('quit')
    await restarted.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})


test('T-U-24.1.01 defaults to capture off and creates no journal or state in a new profile', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'journal-off-profile-'))
  const writer = new JournalWriter({ userData: profile, build, onFailure: () => {} })
  try {
    expect(DEFAULT_OPTIMIZATION_CAPTURE).toStrictEqual({
      enabled: false, folder: null, retentionDays: 30, sizeCapBytes: 5_000_000_000,
    })
    await writer.configure(DEFAULT_OPTIMIZATION_CAPTURE)
    expect(writer.status).toBe('off')
    await expect(readdir(profile)).resolves.toStrictEqual([])
  } finally {
    await writer.stop('quit')
    await rm(profile, { recursive: true, force: true })
  }
})

test('T-I-24.1.01 disabled capture creates no data and enabled capture writes only in the journal and its profile state', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-writes-'))
  const journal = path.join(root, 'journal')
  const profile = path.join(root, 'profile')
  const writer = new JournalWriter({ userData: profile, build, env: { VITEST: 'true', CATE_E2E_JOURNAL_ROOT: root }, onFailure: () => {} })
  const original = path.join(root, 'synthetic.jsonl')
  const transcript = '{"type":"session","id":"synthetic"}\n'
  const readTranscript = vi.fn(async () => transcript)
  const request = { original, hostPath: original, reason: 'session-deleted' as const, runtime: { file: { readFile: readTranscript } } as unknown as Runtime }
  const record = () => {
    writer.record({ kind: 'agent.tool.call', data: { tool: 'read', ms: 1 } })
    writer.record({ kind: 'panel.load.fail', panel: 'synthetic-panel', data: { type: 'browser', code: 'test', firstLoad: true } })
    writer.record({ kind: 'app.crash', data: { process: 'renderer', reason: 'crashed', exitCode: 1 } })
  }
  try {
    await Promise.all([mkdir(journal), mkdir(profile)])
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal })
    record()
    await writer.archiveTranscript(request)
    await writer.flush()
    expect(readTranscript).not.toHaveBeenCalled()
    await expect(readdir(journal)).resolves.toStrictEqual([])
    await expect(readdir(profile)).resolves.toStrictEqual([])
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal, enabled: true })
    record()
    await writer.archiveTranscript(request)
    await writer.flush()
    expect(readTranscript).toHaveBeenCalledWith(original)
    expect((await readdir(root)).sort()).toStrictEqual(['journal', 'profile'])
    await expect(readdir(profile)).resolves.toStrictEqual(['optimization-capture-state.json'])
    const [day] = await readdir(path.join(journal, 'runs'))
    const [file] = await readdir(path.join(journal, 'runs', day))
    const rows = (await readFile(path.join(journal, 'runs', day, file), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line) as JournalEvent)
    expect(rows.map(row => row.kind)).toStrictEqual(['run.start', 'agent.tool.call', 'panel.load.fail', 'app.crash', 'agent.transcript.archived'])
    await expect(readFile(path.join(journal, 'archive', day, path.basename(original)), 'utf8')).resolves.toBe(transcript)
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.02 ends a run at switch off and restarts in the chosen folder', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'journal-switch-'))
  const journal = path.join(profile, 'journal')
  const writer = new JournalWriter({ userData: profile, build, onFailure: () => {} })
  const on = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal, enabled: true }
  try {
    await mkdir(journal)
    await writer.configure(on)
    writer.record(workspaceCloseEvent('synthetic'))
    await writer.configure({ ...on, enabled: false })
    expect(writer.status).toBe('off')
    const [day] = await readdir(path.join(journal, 'runs'))
    const folder = path.join(journal, 'runs', day)
    const [first] = await readdir(folder)
    const lines = (await readFile(path.join(folder, first), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line) as JournalEvent)
    expect(lines.map(row => row.kind)).toStrictEqual(['run.start', 'ws.close', 'run.end'])
    expect(lines.at(-1)?.data?.reason).toBe('capture-off')
    await writer.configure(on)
    expect(writer.status).toBe('recording')
    const runs = await readdir(folder)
    expect(runs).toHaveLength(2)
    const next = runs.find(file => file !== first)
    const event: JournalEvent = JSON.parse((await readFile(path.join(folder, next!), 'utf8')).trimEnd())
    expect(event.kind).toBe('run.start')
  } finally {
    await writer.stop('quit')
    await rm(profile, { recursive: true, force: true })
  }
})

async function runLines(folder: string): Promise<JournalEvent[]> {
  const events: JournalEvent[] = []
  for (const day of (await readdir(path.join(folder, 'runs'))).sort()) {
    for (const file of (await readdir(path.join(folder, 'runs', day))).sort()) {
      const text = await readFile(path.join(folder, 'runs', day, file), 'utf8')
      events.push(...text.split('\n').filter(Boolean).map(line => JSON.parse(line) as JournalEvent))
    }
  }
  return events
}

// Polls on real time; vi.waitFor would advance the writer's fake interval and hide a missing immediate flush.
async function eventually(check: () => Promise<void>, ms = 1_000) {
  const end = Date.now() + ms
  for (;;) {
    try { return await check() }
    catch (error) { if (Date.now() > end) throw error }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('T-U-24.1.11 flushes info about a second later, and errors, crashes, run.end and flags at once without a flush call', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const root = await mkdtemp(path.join(tmpdir(), 'journal-flush-'))
  const folder = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  const kinds = async () => (await runLines(folder)).map(event => event.kind)
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    writer.record({ kind: 'ws.close', ws: 'synthetic' })
    await new Promise(resolve => setTimeout(resolve, 150))
    await expect(kinds()).resolves.not.toContain('ws.close')
    for (const input of [
      { kind: 'cli.error', data: { method: 'read', code: 'failed', message: 'Synthetic failure', error: { code: 'failed', layer: 'host' } } },
      { kind: 'app.crash', data: { process: 'renderer', reason: 'crashed', exitCode: 1 } },
      { kind: 'agent.process.exit', data: { exitCode: null, reason: 'connection-closed', errorLevel: 'process_exit', lastToolCall: null, openToolCalls: [] } }
    ] as const) {
      writer.record(input)
      await eventually(async () => await expect(kinds()).resolves.toContain(input.kind))
    }
    // The warn-level process exit is flushed at once too; the buffered info line went with the first flush.
    expect((await runLines(folder)).find(event => event.kind === 'agent.process.exit')?.level).toBe('warn')
    await expect(writer.saveFlag('Synthetic note', 'cli')).resolves.toBe('written')
    await expect(kinds()).resolves.toContain('user.flag')
    writer.record({ kind: 'panel.focus', data: { type: 'editor' } })
    await expect(kinds()).resolves.not.toContain('panel.focus')
    await vi.advanceTimersByTimeAsync(1_000)
    await eventually(async () => await expect(kinds()).resolves.toContain('panel.focus'))
    await writer.stop('quit')
    expect((await kinds()).at(-1)).toBe('run.end')
  } finally {
    vi.useRealTimers()
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.11 a crash recorded while an error is being written is flushed at once too', async () => {
  // No tick comes to pick the crash up: only its own flush can write it.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const root = await mkdtemp(path.join(tmpdir(), 'journal-crash-'))
  const folder = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    writer.record({ kind: 'cli.error', data: { method: 'read', code: 'failed', message: 'Synthetic failure', error: { code: 'failed', layer: 'host' } } })
    // The write has begun, and needs the disk to finish.
    for (let i = 0; i < 5; i++) await Promise.resolve()
    writer.record({ kind: 'app.crash', data: { process: 'renderer', reason: 'crashed', exitCode: 1 } })
    await eventually(async () => {
      const kinds = (await runLines(folder)).map(event => event.kind)
      expect(kinds).toStrictEqual(['run.start', 'cli.error', 'app.crash'])
    })
  } finally {
    vi.useRealTimers()
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.11 a full buffer drops the oldest debug events first and records the count in a journal.gap', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const root = await mkdtemp(path.join(tmpdir(), 'journal-buffer-'))
  const folder = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    for (let i = 0; i < 10; i++) writer.record({ kind: 'ws.close', ws: 'info-' + i })
    for (let i = 0; i < 510; i++) writer.record({ kind: 'panel.focus', panel: 'debug-' + i, data: { type: 'editor' } })
    writer.record({ kind: 'ws.close', ws: 'info-last' })
    await vi.advanceTimersByTimeAsync(1_000)
    let events: JournalEvent[] = []
    await vi.waitFor(async () => {
      events = await runLines(folder)
      expect(events.map(event => event.kind)).toContain('journal.gap')
    })
    expect(events.filter(event => event.kind === 'ws.close').map(event => event.ws)).toStrictEqual([...Array.from({ length: 10 }, (_, i) => 'info-' + i), 'info-last'])
    const debug = events.filter(event => event.kind === 'panel.focus').map(event => event.panel)
    expect(debug).toHaveLength(501)
    expect(debug[0]).toBe('debug-9')
    expect(events.find(event => event.kind === 'journal.gap')?.data).toStrictEqual({ from: expect.any(String), to: expect.any(String), missed: 9 })
  } finally {
    vi.useRealTimers()
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.11 names the flags and details files by the run\'s local day, and T-U-24.1.10 redacts every path the writer writes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-local-day-'))
  const folder = path.join(root, 'journal')
  const time = Date.parse('2026-12-12T02:30:00.000Z')
  const secret = 'synthetic-secret-value'
  const writer = new JournalWriter({
    userData: root, build, home: '/home/synthetic', secrets: () => [secret],
    clock: { wall: () => time, mono: () => 0, offset: () => -180 }, onFailure: () => {}
  })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    writer.record({ kind: 'cli.error', data: { method: 'read', code: 'failed', message: `token=abc ${secret} /home/synthetic/a`, error: { code: 'failed', layer: 'host' } } },
      { request: { header: `Bearer ${secret}`, path: '/home/synthetic/b' } })
    await expect(writer.saveFlag(`Note with ${secret} and GITHUB_TOKEN=abc`, 'cli')).resolves.toBe('written')
    await writer.flush()
    await expect(readdir(path.join(folder, 'runs'))).resolves.toStrictEqual(['2026-12-11'])
    await expect(readdir(path.join(folder, 'flags'))).resolves.toStrictEqual(['2026-12-11.md'])
    await expect(readdir(path.join(folder, 'details'))).resolves.toStrictEqual(['2026-12-11'])
    const [detail] = await readdir(path.join(folder, 'details', '2026-12-11'))
    const written = [
      JSON.stringify(await runLines(folder)),
      await readFile(path.join(folder, 'flags', '2026-12-11.md'), 'utf8'),
      await readFile(path.join(folder, 'details', '2026-12-11', detail), 'utf8')
    ]
    for (const text of written) {
      expect(text).not.toContain(secret)
      expect(text).not.toContain('/home/synthetic')
      expect(text).toContain('[redacted]')
    }
    expect(written[1]).not.toContain('GITHUB_TOKEN=abc')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.3.15 recordEvent hands back the written event\'s id, so a profile can name what started it; nothing with capture off', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-record-id-'))
  const folder = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    expect(writer.recordEvent({ kind: 'ws.close', ws: 'synthetic' })).toBeUndefined()
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    const id = writer.recordEvent({ kind: 'app.slowframe', data: { process: 'main', frames: 3, totalMs: 1100, longestMs: 420, scripts: [] } })
    expect(id).toMatch(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/)
    await writer.flush()
    expect((await runLines(folder)).find(event => event.kind === 'app.slowframe')?.id).toBe(id)
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.3.20 saved evidence goes into evidence/<day>/ in the journal, the folder keeps under its cap oldest first, and a profile whose file went keeps its summary', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-evidence-'))
  const folder = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {}, evidenceCapBytes: 1000 })
  try {
    await expect(writer.saveEvidence('main-100000-1.cpuprofile', 'x')).resolves.toBeUndefined()
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    const names: string[] = []
    for (let i = 1; i <= 3; i++) {
      const saved = await writer.saveEvidence(`window-10000${i}-${i}.cpuprofile`, JSON.stringify({ synthetic: 'p'.repeat(380), i }))
      expect(saved).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}/window-10000${i}-${i}\\.cpuprofile$`))
      names.push(saved!)
      writer.recordEvent({ kind: 'app.profile', data: { process: 'window', trigger: 'repeat', ms: 10000, samples: 900, top: [], file: saved } })
    }
    const kept = await readdir(path.join(folder, 'evidence', names[0].slice(0, 10)))
    expect(kept.sort()).toStrictEqual([names[1].slice(11), names[2].slice(11)])
    await expect(writer.evidenceCount('.cpuprofile')).resolves.toBe(2)
    // A name that could leave the folder, or isn't a plain file name, is refused.
    for (const bad of ['../escape.cpuprofile', 'a/b.cpuprofile', '.hidden', '']) await expect(writer.saveEvidence(bad, 'x')).resolves.toBeUndefined()
    await writer.flush()
    const profiles = (await runLines(folder)).filter(event => event.kind === 'app.profile')
    expect(profiles.map(event => event.data?.file)).toStrictEqual(names)
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
