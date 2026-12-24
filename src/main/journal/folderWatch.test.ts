// Test Plan: optimization-capture §4.1.8, optimization-capture §4.1.12
import { constants } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'

const writeFailure = vi.hoisted(() => ({ code: '' }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const [file, flags] = args
      if (writeFailure.code && typeof file === 'string' && file.endsWith('.jsonl') &&
          typeof flags === 'number' && flags & constants.O_APPEND) {
        throw Object.assign(new Error('Synthetic journal write failed'), { code: writeFailure.code })
      }
      return fs.open(...args)
    },
  }
})

const build = { build: 'test', version: '1', commit: 'fixture', electron: '1', node: '22', os: 'test', pi: '1', computer: 'fixture', role: 'computer' } as const

test.each(['ENOSPC', 'EACCES'])('T-U-24.1.12 handles %s during the journal append without interrupting the caller', async code => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-write-failure-'))
  const folder = path.join(root, 'journal')
  const onFailure = vi.fn()
  const writer = new JournalWriter({ build, userData: root, onFailure })
  try {
    await mkdir(folder)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    writeFailure.code = code
    expect(writer.record({ kind: 'ws.close', ws: 'fixture' })).toBe(true)
    await expect(writer.flush()).resolves.toBeUndefined()
    expect(writer.status).toBe('paused')
    expect(onFailure).toHaveBeenCalledWith('write')
    const state = JSON.parse(await readFile(path.join(root, 'optimization-capture-state.json'), 'utf8'))
    expect(state.pause).toStrictEqual({ from: expect.any(String), missed: 1 })
  } finally {
    writeFailure.code = ''
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test.each(['Volumes/X', 'media/u/X', 'mnt/X', 'deleted'])('T-U-24.1.16 remembers a missing folder across a restart under the synthetic %s root', async mount => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-detached-'))
  const folder = path.join(root, mount, 'journal')
  const moved = path.join(root, 'offline')
  const options = { build, userData: root, onFailure: vi.fn() }
  const writer = new JournalWriter(options)
  const restarted = new JournalWriter(options)
  const settings = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true }
  try {
    await mkdir(folder, { recursive: true })
    await writer.configure(settings)
    await rename(folder, moved)
    await writer.checkFolder()
    expect(writer.status).toBe('paused')
    writer.record({ kind: 'ws.close' })
    await writer.stop('quit')
    await restarted.configure(settings)
    expect(restarted.status).toBe('paused')
    restarted.record({ kind: 'ws.close' })
    await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    await rename(moved, folder)
    await restarted.checkFolder()
    expect(restarted.status).toBe('recording')
    const [day] = await readdir(path.join(folder, 'runs'))
    const runs = await readdir(path.join(folder, 'runs', day))
    const all = await Promise.all(runs.map(run => readFile(path.join(folder, 'runs', day, run), 'utf8')))
    const events = all.flatMap(contents => contents.trimEnd().split('\n').map(line => JSON.parse(line)))
    const gaps = events.filter(event => event.kind === 'journal.gap')
    expect(gaps).toStrictEqual([expect.objectContaining({ data: { from: expect.any(String), to: expect.any(String), missed: 2 } })])
  } finally {
    await writer.stop('quit')
    await restarted.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.16 turning capture off while paused ends the pause, so the next start records no gap for the time off', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-pause-off-'))
  const folder = path.join(root, 'journal')
  const moved = path.join(root, 'offline')
  const writer = new JournalWriter({ build, userData: root, onFailure: vi.fn() })
  const settings = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true }
  try {
    await mkdir(folder)
    await writer.configure(settings)
    await rename(folder, moved)
    await writer.checkFolder()
    writer.record({ kind: 'ws.close' })
    expect(writer.status).toBe('paused')
    await writer.configure({ ...settings, enabled: false })
    expect(JSON.parse(await readFile(path.join(root, 'optimization-capture-state.json'), 'utf8')).pause).toBeUndefined()
    await rename(moved, folder)
    await writer.configure(settings)
    expect(writer.status).toBe('recording')
    const [day] = await readdir(path.join(folder, 'runs'))
    const lines = (await Promise.all((await readdir(path.join(folder, 'runs', day))).map(run => readFile(path.join(folder, 'runs', day, run), 'utf8'))))
      .flatMap(text => text.split('\n').filter(Boolean).map(line => JSON.parse(line)))
    expect(lines.filter(event => event.kind === 'journal.gap')).toStrictEqual([])
    // The run that could not write run.end while away is not taken for a crash either.
    expect(lines.filter(event => event.kind === 'run.crashed')).toStrictEqual([])
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.16 changing to another folder while paused does not carry the old folder\'s pause into the new one', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-pause-change-'))
  const folder = path.join(root, 'journal')
  const other = path.join(root, 'other')
  const writer = new JournalWriter({ build, userData: root, onFailure: vi.fn() })
  try {
    await Promise.all([mkdir(folder), mkdir(other)])
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    await rm(folder, { recursive: true })
    await writer.checkFolder()
    writer.record({ kind: 'ws.close' })
    expect(writer.status).toBe('paused')
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: other, enabled: true })
    expect(writer.status).toBe('recording')
    const [day] = await readdir(path.join(other, 'runs'))
    const [run] = await readdir(path.join(other, 'runs', day))
    const kinds = (await readFile(path.join(other, 'runs', day, run), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line).kind)
    expect(kinds).not.toContain('journal.gap')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
