// Test Plan: optimization-capture §4.4.3
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'
import { clearJournalFiles } from './clearJournal'
import { prepareJournalFolder } from './journalAssets'
import { pruneJournal } from './retention'
import { rebuildJournalIndex } from './journalIndex'
import { SCHEMA_VERSION } from './kinds'

test('T-U-24.1.39 clears journal content and starts the same run at a later sequence', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'journal-clear-'))
  const journal = path.join(folder, 'journal')
  const writer = new JournalWriter({
    userData: folder,
    build: { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' },
    onFailure: code => { throw new Error(code) }
  })
  const sibling = new JournalWriter({
    userData: path.join(folder, 'sibling'),
    build: { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' },
    env: { CATE_E2E_JOURNAL_ROOT: folder },
    onFailure: code => { throw new Error(code) }
  })
  try {
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    await expect(writer.saveFlag('Synthetic note.', 'cli')).resolves.toBe('written')
    await writeFile(path.join(journal, 'unrelated.txt'), 'leave fixture here')
    const runs = path.join(journal, 'runs')
    const [day] = await readdir(runs)
    const [run] = await readdir(path.join(runs, day))
    const notes: string[] = []
    for (const kind of ['runs', 'archive', 'details']) {
      const folder = path.join(journal, kind, day)
      await mkdir(folder, { recursive: true })
      const note = path.join(folder, 'person.txt')
      await writeFile(note, 'keep this too')
      notes.push(note)
    }
    await expect(readFile(path.join(journal, 'flags', day + '.md'), 'utf8')).resolves.toContain('Synthetic note.')
    // T-U-24.3.20: saved evidence is cleared with the rest.
    const profile = await writer.saveEvidence('main-101500-1.cpuprofile', '{}')
    expect(profile).toBe(`${day}/main-101500-1.cpuprofile`)
    await expect(writer.clear()).resolves.toStrictEqual([])
    await expect(readdir(path.join(journal, 'evidence', day))).resolves.toStrictEqual([])
    const after = (await readFile(path.join(runs, day, run), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    expect(after).toStrictEqual([expect.objectContaining({
      kind: 'run.start', run: run.slice(0, -6), seq: 4,
      data: expect.objectContaining({ afterClear: true })
    })])
    await expect(readdir(path.join(journal, 'flags'))).resolves.toStrictEqual([])
    await expect(readFile(path.join(journal, 'unrelated.txt'), 'utf8')).resolves.toBe('leave fixture here')
    for (const note of notes) await expect(readFile(note, 'utf8')).resolves.toBe('keep this too')
    expect(writer.status).toBe('recording')
    expect(writer.collected).toBeNull()

    await mkdir(path.join(folder, 'sibling'))
    await sibling.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    expect(sibling.status).toBe('recording')
    const siblingRun = (await readdir(path.join(runs, day))).find(name => name !== run && name.endsWith('.jsonl'))!
    const siblingFile = path.join(runs, day, siblingRun)
    const siblingBefore = await readFile(siblingFile, 'utf8')
    await expect(writer.clear()).resolves.toStrictEqual([])
    await expect(readFile(siblingFile, 'utf8')).resolves.toBe(siblingBefore)
    await expect(readFile(path.join(runs, day, run), 'utf8')).resolves.toContain('"afterClear":true')
    expect(writer.status).toBe('recording')
  } finally {
    await sibling.stop('quit')
    await writer.stop('quit')
    await rm(folder, { force: true, recursive: true })
  }
})


test('T-U-24.1.39 and T-U-24.1.17 never traverse a replaced journal directory', async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'journal-boundary-'))
  const root = path.join(tmp, 'journal')
  const outside = path.join(tmp, 'outside')
  const day = '2020-01-01'
  const file = path.join(outside, day, 'unrelated.txt')
  try {
    await mkdir(root)
    await prepareJournalFolder(root)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, 'outside the journal')
    await rename(path.join(root, 'archive'), path.join(root, 'archive-original'))
    await symlink(outside, path.join(root, 'archive'), 'junction')
    const now = Date.parse('2026-12-11')
    await expect(clearJournalFiles(root, now)).rejects.toThrow('journal-path-conflict')
    await expect(pruneJournal(root, '2026-12-11', now, 30, 1)).rejects.toThrow('journal-path-conflict')
    await expect(readFile(file, 'utf8')).resolves.toBe('outside the journal')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})


test('T-U-24.1.39 preserves a flag-shaped user file and does not append to a replacement link', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-flag-boundary-'))
  const writer = new JournalWriter({
    userData: root,
    build: { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' },
    onFailure: () => {}
  })
  try {
    const journal = path.join(root, 'journal')
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    const [day] = await readdir(path.join(journal, 'runs'))
    const today = path.join(journal, 'flags', day + '.md')
    const outside = path.join(root, 'outside.md')
    await writeFile(outside, 'unrelated outside file')
    await symlink(outside, today)
    await expect(writer.saveFlag('Synthetic flag.', 'key')).resolves.toBe('written')
    await expect(readFile(outside, 'utf8')).resolves.toBe('unrelated outside file')

    await rm(today)
    await writeFile(today, 'user note')
    await writer.saveFlag('Second synthetic flag.', 'key')
    await expect(readFile(today, 'utf8')).resolves.toBe('user note')
    await expect(writer.clear()).resolves.toStrictEqual([])
    await expect(readFile(today, 'utf8')).resolves.toBe('user note')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})


test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-24.1.39 reports a run file Clear cannot unlink and keeps recording into it', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'journal-clear-partial-'))
  const writer = new JournalWriter({
    userData: folder,
    build: { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' },
    onFailure: () => {},
  })
  try {
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder })
    const [day] = await readdir(path.join(folder, 'runs'))
    const [name] = await readdir(path.join(folder, 'runs', day))
    const runFile = path.join(folder, 'runs', day, name)
    await expect(writer.saveFlag('Synthetic flag before Clear.', 'cli')).resolves.toBe('written')
    await chmod(path.dirname(runFile), 0o500)
    try {
      await expect(writer.clear()).resolves.toStrictEqual([path.relative(folder, runFile)])
      expect(writer.status).toBe('recording')
      await expect(writer.saveFlag('Synthetic flag after Clear.', 'cli')).resolves.toBe('written')
      const written = (await readFile(runFile, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
      expect(written.map(event => [event.kind, event.seq])).toStrictEqual([
        ['run.start', 1], ['user.flag', 2], ['run.end', 3], ['run.start', 4], ['user.flag', 5],
      ])
      expect(written.at(-2)?.data).toMatchObject({ afterClear: true })
    } finally { await chmod(path.dirname(runFile), 0o700) }
  } finally {
    await writer.stop('quit')
    await rm(folder, { force: true, recursive: true })
  }
})


test('T-U-24.1.39 deletes the day\'s flags, transcript copies, details and old markers while another instance records, keeping only its run file and marker', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'journal-clear-sibling-'))
  const journal = path.join(folder, 'journal')
  const build = { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' } as const
  const writer = new JournalWriter({ userData: folder, build, onFailure: code => { throw new Error(code) } })
  const sibling = new JournalWriter({
    userData: path.join(folder, 'sibling'), build, env: { CATE_E2E_JOURNAL_ROOT: folder }, onFailure: code => { throw new Error(code) }
  })
  try {
    await mkdir(journal)
    await mkdir(path.join(folder, 'sibling'))
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    await sibling.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    expect(sibling.status).toBe('recording')
    await expect(writer.saveFlag('Synthetic flag from this instance.', 'cli')).resolves.toBe('written')
    await expect(sibling.saveFlag('Synthetic flag from the other instance.', 'cli')).resolves.toBe('written')
    const [day] = await readdir(path.join(journal, 'runs'))
    const live = await readdir(path.join(journal, 'index', 'live'))
    expect(live).toHaveLength(2)
    // The sibling's run is the one whose file holds its flag.
    let siblingFile = ''
    for (const name of await readdir(path.join(journal, 'runs', day))) {
      const file = path.join(journal, 'runs', day, name)
      if ((await readFile(file, 'utf8')).includes('other instance')) siblingFile = file
    }
    expect(siblingFile).not.toBe('')
    const siblingMarker = path.join(journal, 'index', 'live', path.basename(siblingFile, '.jsonl'))
    // A transcript copy named only by the live sibling's run, and a details file.
    await mkdir(path.join(journal, 'archive', day), { recursive: true })
    await writeFile(path.join(journal, 'archive', day, 'synthetic-copy.jsonl'), '{"type":"session"}\n')
    await appendFile(siblingFile, JSON.stringify({
      id: 'evt_01ARZ3NDEKTSV4RRFFQ69G5FAV', ts: new Date().toISOString(), seq: 99, kind: 'agent.transcript.archived',
      data: { copied: true, archive: `archive/${day}/synthetic-copy.jsonl` }
    }) + '\n')
    await mkdir(path.join(journal, 'details', day), { recursive: true })
    await writeFile(path.join(journal, 'details', day, 'evt_01ARZ3NDEKTSV4RRFFQ69G5FAW.json'), '{}')
    // An old liveness marker of a run that ended long ago.
    const stale = path.join(journal, 'index', 'live', 'run_01ARZ3NDEKTSV4RRFFQ69G5FAX')
    await writeFile(stale, '')
    await utimes(stale, new Date(0), new Date(0))
    const siblingBefore = await readFile(siblingFile, 'utf8')

    await expect(writer.clear()).resolves.toStrictEqual([])

    await expect(readdir(path.join(journal, 'flags'))).resolves.toStrictEqual([])
    await expect(readdir(path.join(journal, 'archive', day)).catch(() => [])).resolves.toStrictEqual([])
    await expect(readdir(path.join(journal, 'details', day)).catch(() => [])).resolves.toStrictEqual([])
    await expect(readFile(stale)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(siblingFile, 'utf8')).resolves.toBe(siblingBefore)
    await expect(readFile(siblingMarker, 'utf8')).resolves.toBe('')
    expect(writer.status).toBe('recording')
    expect(sibling.status).toBe('recording')
  } finally {
    await sibling.stop('quit')
    await writer.stop('quit')
    await rm(folder, { force: true, recursive: true })
  }
})


test('T-U-24.1.39 deletes the index, schema and tools, sets the folder up again, and resets the last cleanup', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'journal-clear-rewrite-'))
  const journal = path.join(folder, 'journal')
  const failures: string[] = []
  const tools = { schemaVersion: SCHEMA_VERSION, script: '// synthetic journal tool\n', sh: '#!/bin/sh\nembedded=x\n', cmd: '@echo off\r\nset "EMBEDDED_APP=x"\r\n', executable: '/synthetic/app' }
  const writer = new JournalWriter({
    userData: folder, tools,
    build: { build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic', pi: 'synthetic', computer: 'fixture', role: 'computer' },
    onFailure: code => { failures.push(code) },
  })
  try {
    // A day far past the 30-day window is removed at the next start, so a last cleanup exists.
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    await writer.stop('quit')
    await mkdir(path.join(journal, 'runs', '2000-01-01'), { recursive: true })
    await writeFile(path.join(journal, 'runs', '2000-01-01', 'run_01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl'), 'Synthetic expired day.\n')
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    expect(writer.lastCleanup).toMatchObject({ days: 1 })
    await expect(writer.saveFlag('Synthetic flag before Clear.', 'cli')).resolves.toBe('written')
    await writer.flush()
    await rebuildJournalIndex(journal, Date.now())
    // Leave marks on what Clear must delete and write again.
    for (const file of ['schema/kinds.md', 'tools/journal.mjs', 'tools/journal', 'tools/journal.cmd']) await writeFile(path.join(journal, file), 'stale')
    await writeFile(path.join(journal, 'index', 'fingerprints.jsonl'), '{"stale":true}\n')
    const indexBefore = await readFile(path.join(journal, 'index', 'runs.jsonl'), 'utf8')
    expect(indexBefore).toContain('"flags":1')

    await expect(writer.clear()).resolves.toStrictEqual([])

    expect(writer.lastCleanup).toBeNull()
    expect(writer.collected).toBeNull()
    await expect(readFile(path.join(journal, 'tools', 'journal.mjs'), 'utf8')).resolves.toBe(tools.script)
    await expect(readFile(path.join(journal, 'tools', 'journal'), 'utf8')).resolves.toContain("embedded='/synthetic/app'")
    await expect(readFile(path.join(journal, 'tools', 'journal.cmd'), 'utf8')).resolves.toContain('EMBEDDED_APP=/synthetic/app')
    await expect(readFile(path.join(journal, 'schema', 'kinds.md'), 'utf8')).resolves.not.toBe('stale')
    expect(JSON.parse(await readFile(path.join(journal, 'schema', 'events.schema.json'), 'utf8'))).toBeTypeOf('object')
    await expect(readFile(path.join(journal, 'index', 'fingerprints.jsonl'), 'utf8').catch(() => '')).resolves.not.toContain('stale')
    const runsIndex = (await readFile(path.join(journal, 'index', 'runs.jsonl'), 'utf8')).trim().split('\n').map(row => JSON.parse(row))
    expect(runsIndex).toHaveLength(1)
    expect(runsIndex[0]).toMatchObject({ flags: 0 })
    await expect(readFile(path.join(journal, 'README.md'), 'utf8')).resolves.toBeTruthy()
    expect(failures).toStrictEqual([])
  } finally {
    await writer.stop('quit')
    await rm(folder, { force: true, recursive: true })
  }
})
