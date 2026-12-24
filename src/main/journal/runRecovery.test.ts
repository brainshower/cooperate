// Test Plan: optimization-capture §4.1.9
import { mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { JournalEvent } from './envelope'
import { JournalWriter } from './journalWriter'
import { prepareJournalFolder } from './journalAssets'
import { ensureChildDirectory } from './journalFiles'
import { findCrashedRuns, liveMarker } from './runRecovery'

test('T-U-24.1.13 reports incomplete runs without changing them and skips fresh markers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-recovery-'))
  try {
    const day = '2026-12-11'
    const now = Date.parse(day + 'T12:00:00.000Z')
    const ids = ['124', '125', '126'].map(n => 'run_01A260F8120074458F6D035' + n)
    const data = ids.map((run, i) => ({ run, kind: 'run.start', seq: 1, ts: new Date(now - 180_000).toISOString(), id: 'evt_' + run.slice(4), mono: i }))
    await prepareJournalFolder(root)
    const folder = await ensureChildDirectory(path.join(root, 'runs'), day)
    const file = (run: string) => path.join(folder, run + '.jsonl')
    for (const row of data) await writeFile(file(row.run), JSON.stringify(row) + '\n{"cut":')
    for (const run of ids.slice(1)) await writeFile(liveMarker(root, run), '')
    const current = new Date(now)
    const stale = new Date(now - 120_001)
    await utimes(liveMarker(root, ids[1]), stale, stale)
    await utimes(liveMarker(root, ids[2]), current, current)
    const original = await readFile(file(ids[0]))
    const found = await findCrashedRuns(root, now)
    expect(found).toStrictEqual(data.slice(0, 2).map(row => ({
      prevRun: row.run, lastSeq: 1, lastTs: row.ts, cutOff: true, lastEvents: [row.id]
    })))
    await expect(readFile(file(ids[0]))).resolves.toStrictEqual(original)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('T-U-24.1.13 reports a run that crashed before its first line, and never one another live instance already reported', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-recovery-edges-'))
  try {
    const day = '2026-12-11'
    const now = Date.parse(day + 'T12:00:00.000Z')
    const [empty, reported, sibling, ended] = ['124', '125', '126', '127'].map(n => 'run_01A260F8120074458F6D035' + n)
    await prepareJournalFolder(root)
    const folder = await ensureChildDirectory(path.join(root, 'runs'), day)
    const file = (run: string) => path.join(folder, run + '.jsonl')
    const line = (run: string, kind: string, data?: object) => JSON.stringify({ run, kind, seq: 1, ts: day + 'T11:00:00.000Z', id: 'evt_01A260F8120074458F6D035' + run.slice(-3), mono: 0, data }) + '\n'
    await writeFile(file(empty), '')
    const stale = new Date(now - 600_000)
    await utimes(file(empty), stale, stale)
    await writeFile(file(reported), line(reported, 'run.start'))
    // A sibling instance, still live, already reported the crashed run.
    await writeFile(file(sibling), line(sibling, 'run.start') + line(sibling, 'run.crashed', { prevRun: reported }))
    await writeFile(liveMarker(root, sibling), '')
    await utimes(liveMarker(root, sibling), new Date(now), new Date(now))
    await writeFile(file(ended), line(ended, 'run.start'))
    await expect(findCrashedRuns(root, now, new Set([ended]))).resolves.toStrictEqual([
      { prevRun: empty, lastSeq: 0, lastTs: stale.toISOString(), cutOff: false, lastEvents: [] }
    ])
    expect((await findCrashedRuns(root, now)).map(crash => crash.prevRun)).toStrictEqual([empty, ended])
  } finally { await rm(root, { recursive: true, force: true }) }
})

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const

async function allEvents(folder: string) {
  const events: Array<JournalEvent & { file: string }> = []
  for (const day of (await readdir(path.join(folder, 'runs'))).sort()) {
    for (const file of (await readdir(path.join(folder, 'runs', day))).sort()) {
      const text = await readFile(path.join(folder, 'runs', day, file), 'utf8')
      events.push(...text.split('\n').filter(Boolean).map(line => ({ ...JSON.parse(line), file })))
    }
  }
  return events
}

test('T-U-24.1.13 writes run.start then one run.crashed per crashed run at once, and removes the crashed runs\' stale markers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-recovery-writer-'))
  const folder = path.join(root, 'journal')
  const time = Date.parse('2026-12-11T12:00:00.000Z')
  const writer = new JournalWriter({ userData: root, build, clock: { wall: () => time, mono: () => 0, offset: () => 0 }, onFailure: () => {} })
  try {
    await mkdir(folder)
    await prepareJournalFolder(folder)
    // Two earlier runs stopped without run.end (a force quit); their markers are stale.
    const crashed = ['124', '125'].map(n => 'run_01A260F8120074458F6D035' + n)
    const runs = await ensureChildDirectory(path.join(folder, 'runs'), '2026-12-11')
    const stale = new Date(time - 600_000)
    for (const run of crashed) {
      await writeFile(path.join(runs, run + '.jsonl'), JSON.stringify({ run, kind: 'run.start', seq: 1, ts: stale.toISOString(), id: 'evt_' + run.slice(4), mono: 0 }) + '\n')
      await writeFile(liveMarker(folder, run), '')
      await utimes(liveMarker(folder, run), stale, stale)
    }
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    // No flush call: the crash reports are on disk when capture has started.
    const own = (await allEvents(folder)).filter(event => !crashed.includes(event.run))
    expect(own.map(event => event.kind).slice(0, 3)).toStrictEqual(['run.start', 'run.crashed', 'run.crashed'])
    expect(own.slice(1, 3).map(event => event.data?.prevRun)).toStrictEqual(crashed)
    expect(own[1]).toMatchObject({ level: 'error', parent: own[0].span })
    await expect(readdir(path.join(folder, 'index', 'live'))).resolves.toStrictEqual([own[0].run])
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.13 a quit while the folder was away is not reported as a crash when it returns', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-recovery-paused-'))
  const folder = path.join(root, 'journal')
  const moved = path.join(root, 'offline')
  let time = Date.parse('2026-12-11T12:00:00.000Z')
  const options = { userData: root, build, clock: { wall: () => time, mono: () => time, offset: () => 0 }, onFailure: () => {} }
  const writer = new JournalWriter(options)
  const restarted = new JournalWriter(options)
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    await rename(folder, moved)
    await writer.checkFolder()
    expect(writer.status).toBe('paused')
    await writer.stop('quit')
    time += 600_000
    await rename(moved, folder)
    await restarted.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    const events = await allEvents(folder)
    expect(events.filter(event => event.kind === 'run.crashed')).toStrictEqual([])
    await expect(readdir(path.join(folder, 'index', 'live'))).resolves.toHaveLength(1)
    expect(JSON.parse(await readFile(path.join(root, 'optimization-capture-state.json'), 'utf8')).unendedRuns).toBeUndefined()
  } finally {
    await writer.stop('quit')
    await restarted.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
