// Test Plans: optimization-capture §4.1.13, journal-improvements §3.1
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { JournalEvent } from './envelope'
import { JournalWriter } from './journalWriter'
import { prepareJournalFolder } from './journalAssets'
import { ensureChildDirectory } from './journalFiles'
import { pruneJournal } from './retention'
import { formatJournalFlag } from './flags'
import { liveMarker } from './runRecovery'

test('T-U-24.1.17 prunes old and oversized days while protecting live runs and today', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-retention-'))
  try {
    const days = ['2025-09-01', '2025-09-02', '2026-12-09', '2026-12-11']
    const today = days[3]
    const now = Date.parse(today + 'T01:00:00.000Z')
    const live = 'run_01A260F8120074458F6D035124'
    await prepareJournalFolder(root)
    const id = 'evt_01A260F8120074458F6D035124'
    const flagBody = formatJournalFlag(id, '2026-12-11T00:00:00.000Z', 'synthetic flag')
    const event = (day: string) => JSON.stringify({ kind: 'agent.transcript.archived', id, ts: day + 'T00:00:00.000Z', seq: 1,
      data: { archive: `archive/${day}/synthetic.jsonl`, copied: true } }) + '\n'
    const dayBytes = Buffer.byteLength(event(today)) + 12 + Buffer.byteLength(flagBody)
    for (const day of days) {
      for (const kind of ['runs', 'archive', 'details']) {
        const folder = await ensureChildDirectory(path.join(root, kind), day)
        const name = kind === 'runs' ? live + '.jsonl' : kind === 'details' ? id + '.json' : 'synthetic.jsonl'
        await writeFile(path.join(folder, name), kind === 'runs' ? event(day) : '12345\n')
      }
      await writeFile(path.join(root, 'flags', day + '.md'), flagBody)
    }
    // Only the old sibling's file shares the marker id.
    for (const day of days.filter(day => day !== days[1])) {
      const runs = path.join(root, 'runs', day)
      await rm(path.join(runs, live + '.jsonl'))
      await writeFile(path.join(runs, live.slice(0, -1) + '5.jsonl'), event(day))
    }
    const unrelated = path.join(root, 'archive', days[0], 'person.txt')
    await writeFile(unrelated, 'keep this')
    const marker = liveMarker(root, live)
    await writeFile(marker, '')
    await utimes(marker, new Date(now), new Date(now))
    const result = await pruneJournal(root, today, now, 30, 1)
    expect(result).toStrictEqual({
      days: 2,
      records: [
        { reason: 'retention', from: days[0], to: days[0], bytes: dayBytes },
        { reason: 'size', from: days[2], to: days[2], bytes: dayBytes, capMet: false }
      ]
    })
    for (const kind of ['runs', 'details']) {
      expect((await readdir(path.join(root, kind))).sort()).toStrictEqual([days[1], today])
    }
    await expect(readdir(path.dirname(unrelated))).resolves.toStrictEqual(['person.txt'])
    await expect(readFile(unrelated, 'utf8')).resolves.toBe('keep this')
    expect((await readdir(path.join(root, 'flags'))).sort()).toStrictEqual([days[1] + '.md', today + '.md'])
    await expect(readdir(path.join(root, 'schema'))).resolves.toContain('events.schema.json')

    const recent = await ensureChildDirectory(path.join(root, 'runs'), '2026-12-10')
    const recentRun = path.join(recent, 'run_01A260F8120074458F6D035125.jsonl')
    await writeFile(recentRun, '12345\n')
    await expect(pruneJournal(root, today, now, 30, 2 * dayBytes + 6)).resolves.toStrictEqual({ days: 0, records: [] })
    await expect(readFile(recentRun, 'utf8')).resolves.toBe('12345\n')
  } finally { await rm(root, { recursive: true, force: true }) }
})

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const

test('T-U-24.1.17 prunes at start and again only when the local day changes, writing journal.pruned, the last cleanup and a rebuilt index', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const root = await mkdtemp(path.join(tmpdir(), 'journal-prune-schedule-'))
  const folder = path.join(root, 'journal')
  let time = Date.parse('2026-12-11T12:00:00.000Z')
  const writer = new JournalWriter({ userData: root, build, clock: { wall: () => time, mono: () => time, offset: () => 0 }, onFailure: () => {} })
  const expired = async (day: string, run: string) => {
    const runs = await ensureChildDirectory(path.join(folder, 'runs'), day)
    await writeFile(path.join(runs, run + '.jsonl'), JSON.stringify({ run, kind: 'run.start', v: 1, level: 'info', seq: 1, ts: day + 'T00:00:00.000Z', id: 'evt_' + run.slice(4), mono: 0 }) + '\n')
  }
  const indexedRuns = async () => (await readFile(path.join(folder, 'index', 'runs.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line).id as string)
  const pruned = async () => {
    const events: JournalEvent[] = []
    for (const day of await readdir(path.join(folder, 'runs'))) {
      for (const file of await readdir(path.join(folder, 'runs', day))) {
        events.push(...(await readFile(path.join(folder, 'runs', day, file), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)))
      }
    }
    return events.filter(event => event.kind === 'journal.pruned').map(event => event.data)
  }
  const tick = async (ms: number) => { time += ms; await vi.advanceTimersByTimeAsync(1_000); await writer.flush() }
  try {
    await mkdir(folder)
    await prepareJournalFolder(folder)
    const first = 'run_01A260F8120074458F6D035124'
    const second = 'run_01A260F8120074458F6D035125'
    await expired('2026-10-01', first)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    await expect(readdir(path.join(folder, 'runs'))).resolves.toStrictEqual(['2026-12-11'])
    await expect(pruned()).resolves.toStrictEqual([expect.objectContaining({ reason: 'retention', from: '2026-10-01', to: '2026-10-01' })])
    expect(writer.lastCleanup).toMatchObject({ days: 1, at: new Date(time).toISOString() })
    await expect(indexedRuns()).resolves.not.toContain(first)

    // Later the same day: the minute update refreshes the index but removes nothing.
    await expired('2026-10-02', second)
    await tick(61_000)
    await expect(readdir(path.join(folder, 'runs'))).resolves.toContain('2026-10-02')
    await expect(indexedRuns()).resolves.toContain(second)
    await tick(6 * 3_600_000)
    await expect(readdir(path.join(folder, 'runs'))).resolves.toContain('2026-10-02')
    await expect(pruned()).resolves.toHaveLength(1)

    // The first update on the next local day prunes again.
    await tick(6 * 3_600_000)
    await expect(readdir(path.join(folder, 'runs'))).resolves.not.toContain('2026-10-02')
    await expect(pruned()).resolves.toStrictEqual([expect.anything(), expect.objectContaining({ reason: 'retention', from: '2026-10-02' })])
    expect(writer.lastCleanup).toMatchObject({ days: 1, at: new Date(time).toISOString() })
    await expect(indexedRuns()).resolves.not.toContain(second)
  } finally {
    vi.useRealTimers()
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.3.20 an old day\'s saved evidence is pruned with its day; files that aren\'t evidence are left', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-evidence-retention-'))
  try {
    const [old, today] = ['2025-09-01', '2026-12-17']
    await prepareJournalFolder(root)
    for (const day of [old, today]) {
      const runs = await ensureChildDirectory(path.join(root, 'runs'), day)
      await writeFile(path.join(runs, 'run_01A260F8120074458F6D035124.jsonl'), '{}\n')
      const evidence = await ensureChildDirectory(path.join(root, 'evidence'), day)
      await writeFile(path.join(evidence, 'main-101500-1.cpuprofile'), 'p'.repeat(500))
    }
    await writeFile(path.join(root, 'evidence', old, 'person.txt'), 'keep this')
    const result = await pruneJournal(root, today, Date.parse(today + 'T12:00:00.000Z'), 30, 10_000_000)
    expect(result.records).toStrictEqual([{ reason: 'retention', from: old, to: old, bytes: 3 + 500 }])
    await expect(readdir(path.join(root, 'evidence', old))).resolves.toStrictEqual(['person.txt'])
    await expect(readdir(path.join(root, 'evidence', today))).resolves.toStrictEqual(['main-101500-1.cpuprofile'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
