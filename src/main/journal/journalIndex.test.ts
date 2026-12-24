// Test Plan: optimization-capture §4.1.10
import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { prepareJournalFolder } from './journalAssets'
import { ensureChildDirectory } from './journalFiles'
import { JournalIndexCache, rebuildJournalIndex } from './journalIndex'
import { JournalTimeline } from './timeline'

test('T-U-24.1.14 rebuilds indexes over partial run files and aggregates session and error data', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-index-'))
  try {
    const now = Date.parse('2026-12-11T11:00:00.000Z')
    const timeline = new JournalTimeline({ wall: () => now, mono: () => 0, offset: () => -180 })
    await prepareJournalFolder(root)
    const runFolder = await ensureChildDirectory(path.join(root, 'runs'), timeline.day)
    const detailFolder = await ensureChildDirectory(path.join(root, 'details'), timeline.day)
    const errorFp = 'log.error:sample'
    const session = { session: 'ses_fixture' }
    const lines = [
      { kind: 'run.start', level: 'info', data: { build: 'test', version: '1.0', pi: '1.1' } },
      { kind: 'agent.session.start', level: 'info', ref: session, data: { title: 'First', transcript: 'cooperate-runtime://fixture/session.jsonl', remote: true } },
      { kind: 'agent.session.rename', level: 'info', ref: session, data: { title: 'Latest' } },
      { kind: 'agent.transcript.archived', level: 'info', ref: session, data: { copied: true, archive: 'archive/day/session.jsonl' } },
      { kind: 'agent.tool.call', level: 'info', ref: session, data: { tool: 'bash', shell: { outcome: 'aborted' } } },
      { kind: 'app.crash', level: 'error', panel: 'panel-1' },
      { kind: 'app.crash', level: 'error' },
      { kind: 'run.crashed', level: 'error' },
      { kind: 'user.flag', level: 'info' },
      { kind: 'log.error', level: 'error', fp: errorFp, data: { message: 'example' } },
      { kind: 'log.error', level: 'error', fp: errorFp, data: { repeats: 15 } },
      { kind: 'future.event', level: 'info' }
    ].map(row => JSON.stringify({ ...timeline.stamp(), v: 1, ...row }))
    const contents = lines.join('\n') + '\n{"incomplete":'
    await writeFile(path.join(runFolder, timeline.run + '.jsonl'), contents)
    await writeFile(path.join(detailFolder, 'detail.json'), '{}')
    await writeFile(path.join(root, 'index', 'runs.jsonl'), 'broken index')
    await rebuildJournalIndex(root, now)
    const readIndex = async (index: string) =>
      (await readFile(path.join(root, 'index', index + '.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    const run = (await readIndex('runs'))[0]
    expect(run).toMatchObject({
      id: timeline.run, day: timeline.day, end: 'crashed', bytes: Buffer.byteLength(contents), skipped: 1, unknownKinds: 1,
      toolCalls: 1, bashCalls: 1, bashFailed: 0, crashesWithPanel: 1, crashesWithoutPanel: 1, runCrashed: 1, flags: 1
    })
    await expect(readIndex('days')).resolves.toStrictEqual([{ day: timeline.day, bytes: 2 + Buffer.byteLength(contents) }])
    expect((await readIndex('sessions'))[0]).toMatchObject({
      session: session.session, title: 'Latest', remote: true, archive: 'archive/day/session.jsonl',
      transcript: 'cooperate-runtime://fixture/session.jsonl'
    })
    expect((await readIndex('fingerprints'))[0]).toMatchObject({
      fp: errorFp, count: 2, occurrences: 16, versions: ['1.0'], pi: ['1.1'],
      examples: lines.slice(9, 11).map(line => JSON.parse(line).id)
    })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('T-U-24.1.14 the periodic update reads only run files written since the last one and matches a full rebuild', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-index-update-'))
  try {
    const now = Date.parse('2026-12-12T00:30:00.000Z')
    await prepareJournalFolder(root)
    const line = (run: string, seq: number, kind: string, ts: string, extra: object = {}) =>
      JSON.stringify({ v: 1, id: `evt_01A260F8120074458F6D0${String(seq).padStart(5, '0')}`, run, seq, mono: seq, ts, kind, level: 'info', ...extra }) + '\n'
    const day = await ensureChildDirectory(path.join(root, 'runs'), '2026-12-11')
    const closed = 'run_01A260F8120074458F6D035124'
    const open = 'run_01A260F8120074458F6D035125'
    await writeFile(path.join(day, closed + '.jsonl'), line(closed, 1, 'run.start', '2026-12-11T09:00:00.000Z', { data: { version: '1.0', pi: '1.1' } }) +
      line(closed, 2, 'log.error', '2026-12-11T09:01:00.000Z', { level: 'error', fp: 'log.error:sample', data: { message: 'x' } }) +
      line(closed, 3, 'run.end', '2026-12-11T09:02:00.000Z'))
    // A run started before midnight keeps writing after it: it counts on its start day.
    const openFile = path.join(day, open + '.jsonl')
    await writeFile(openFile, line(open, 1, 'run.start', '2026-12-11T23:59:00.000Z', { data: { version: '1.1', pi: '1.1' } }))
    const cache = new JournalIndexCache()
    await rebuildJournalIndex(root, now, cache)
    expect(cache.reads).toBe(2)
    await rebuildJournalIndex(root, now, cache)
    expect(cache.reads).toBe(2)
    const before = (await stat(path.join(root, 'index', 'runs.jsonl'))).ino
    await appendFile(openFile, line(open, 2, 'log.error', '2026-12-12T00:10:00.000Z', { level: 'error', fp: 'log.error:sample', data: { message: 'y', repeats: 4 } }))
    await rebuildJournalIndex(root, now, cache)
    expect(cache.reads).toBe(3)
    const read = async () => Object.fromEntries(await Promise.all(['runs', 'sessions', 'fingerprints', 'days'].map(async name =>
      [name, await readFile(path.join(root, 'index', name + '.jsonl'), 'utf8')])))
    const incremental = await read()
    // Each index file is replaced by rename: a new file, and no temporary file left behind.
    expect((await stat(path.join(root, 'index', 'runs.jsonl'))).ino).not.toBe(before)
    expect((await readdir(path.join(root, 'index'))).filter(name => name.endsWith('.tmp'))).toStrictEqual([])
    const runs = incremental.runs.trimEnd().split('\n').map((row: string) => JSON.parse(row))
    expect(runs.map((row: { id: string; day: string; events: number }) => [row.id, row.day, row.events])).toStrictEqual([[closed, '2026-12-11', 3], [open, '2026-12-11', 2]])
    expect(JSON.parse(incremental.fingerprints.trimEnd())).toMatchObject({ fp: 'log.error:sample', count: 2, occurrences: 5, versions: ['1.0', '1.1'] })
    await rebuildJournalIndex(root, now)
    await expect(read()).resolves.toStrictEqual(incremental)
  } finally { await rm(root, { recursive: true, force: true }) }
})
