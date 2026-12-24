// Test Plan: map-panel §4.3.1
import fs from 'fs/promises'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendHistory, readHistory } from './history'
import { readChanges } from './cursor'
import { makeTestTemp } from '../../test/testTempFolder'

describe.each(['board', 'map'])('%s positional history cursor', (kind) => {
  let folder: string
  const event = (id: string) => ({ actor: 'human', action: `${kind}-edited`, id })
  const write = (id: string, ts = '2026-09-16T12:00:00.000Z') => appendHistory(folder, event(id), () => Date.parse(ts))
  beforeEach(async () => { folder = makeTestTemp('cursor-') })
  afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }) })

  it('T-U-5B.3.01 starts at now rather than replaying existing history', async () => {
    await write('old')
    await expect(readChanges(folder)).resolves.toStrictEqual({ cursor: '2026-09-16:1', events: [], pending: 0 })
  })
  it('T-U-5B.3.02 starts at the supplied spawn release marker', async () => {
    await write('old')
    const { cursor } = await readChanges(folder)
    await write('new')
    expect((await readChanges(folder, { releaseMarker: cursor })).events).toStrictEqual([expect.objectContaining({ id: 'new' })])
  })
  it('T-U-5B.3.03 returns a usable cursor even for an empty log', async () => {
    const first = await readChanges(folder)
    expect(first).toStrictEqual({ cursor: expect.any(String), events: [], pending: 0 })
    await write('first')
    const next = await readChanges(folder, { since: first.cursor })
    expect(next.events).toHaveLength(1)
    expect((await readChanges(folder, { since: next.cursor })).events).toStrictEqual([])
  })
  it('T-U-5B.3.04 returns only the later position when timestamps tie', async () => {
    await write('first')
    const { cursor } = await readChanges(folder)
    await write('second')
    expect((await readChanges(folder, { since: cursor })).events).toStrictEqual([expect.objectContaining({ id: 'second' })])
  })
  it.each(['2026-09-16T11:00:00.000Z', '2026-09-15T23:59:00.000Z'])('T-U-5B.3.05 loses no event after a clock rewind to %s', async (ts) => {
    await write('first')
    const { cursor } = await readChanges(folder)
    await write('second', ts)
    expect((await readChanges(folder, { since: cursor })).events).toStrictEqual([expect.objectContaining({ id: 'second', ts })])
  })
  it('T-U-5B.3.06 rejects timestamps as cursors', async () => {
    await write('first')
    await expect(readChanges(folder, { since: '2026-09-16T12:00:00.000Z' })).rejects.toMatchObject({ code: 'bad-args' })
    expect((await readChanges(folder)).cursor).toBe('2026-09-16:1')
  })
  it('T-U-5B.3.07 spans daily files in position order', async () => {
    await write('first', '2026-09-14T12:00:00.000Z')
    const { cursor } = await readChanges(folder)
    await write('second', '2026-09-15T12:00:00.000Z')
    await write('third')
    await expect(readChanges(folder, { since: cursor })).resolves.toStrictEqual({ cursor: '2026-09-16:1', events: [expect.objectContaining({ id: 'second' }), expect.objectContaining({ id: 'third' })], pending: 0 })
  })
  it('T-U-5B.3.08 bounds pages and reports remaining events', async () => {
    const { cursor } = await readChanges(folder)
    for (let i = 0; i < 5; i++) await write(String(i))
    const first = await readChanges(folder, { since: cursor, limit: 2 })
    expect(first).toStrictEqual({ cursor: '2026-09-16:2', events: [expect.objectContaining({ id: '0' }), expect.objectContaining({ id: '1' })], pending: 3 })
    const second = await readChanges(folder, { since: first.cursor, limit: 2 })
    expect(second.pending).toBe(1)
    expect((await readChanges(folder, { since: second.cursor, limit: 2 })).events).toStrictEqual([expect.objectContaining({ id: '4' })])
  })
  it('T-U-5B.3.08 uses a bounded default and refuses unbounded page sizes', async () => {
    const { cursor } = await readChanges(folder)
    await fs.mkdir(path.join(folder, '.history'))
    await fs.writeFile(path.join(folder, '.history/2026-09-16.jsonl'), Array.from({ length: 125 }, (_, id) => JSON.stringify({ ...event(String(id)), ts: '2026-09-16T12:00:00.000Z' })).join('\n') + '\n')
    const page = await readChanges(folder, { since: cursor })
    expect(page.events).toHaveLength(100)
    expect(page.pending).toBe(25)
    expect(page.cursor).toBe('2026-09-16:100')
    for (const limit of [0, -1, 1.5, 501, Infinity, NaN]) {
      await expect(readChanges(folder, { since: cursor, limit })).rejects.toMatchObject({ code: 'bad-args' })
    }
  })
  it('T-U-5B.3.09 reads legacy rows without rewriting a byte or renumbering blank lines', async () => {
    await fs.mkdir(path.join(folder, '.history'))
    const file = path.join(folder, '.history/2025-01-01.jsonl')
    const content = '{"actor":"human","action":"card-created","ts":"2025-01-01T12:00:00Z"}\n\n{"actor":"human","action":"comment","ts":"2025-01-01T11:00:00Z"}\n'
    await fs.writeFile(file, content)
    await expect(readChanges(folder, { since: '2025-01-01:1' })).resolves.toStrictEqual({ cursor: '2025-01-01:3', events: [expect.objectContaining({ action: 'comment' })], pending: 0 })
    await expect(fs.readFile(file, 'utf8')).resolves.toBe(content)
  })
  it('T-U-5B.3.10 reads do not advance markers or change history timestamp filtering', async () => {
    await write('old')
    const { cursor } = await readChanges(folder)
    await write('new', '2026-09-16T11:00:00.000Z')
    const first = await readChanges(folder, { since: cursor })
    await readHistory(folder)
    await expect(readChanges(folder, { since: cursor })).resolves.toStrictEqual(first)
    await expect(readHistory(folder, { since: '2026-09-16T12:00:00.000Z' })).resolves.toStrictEqual([expect.objectContaining({ id: 'old' })])
    await expect(fs.readdir(folder)).resolves.toStrictEqual(['.history'])
  })
})
