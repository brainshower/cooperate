// Test Plan: extension-sources §4.4.3
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { SourceError } from './fileSafety'
import { withSourceHolds } from './hold'

let dir: string
let file: string
let alias: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-hold-'))
  file = join(dir, 'contacts.csv')
  alias = join(dir, 'other-workspace.csv')
  writeFileSync(file, 'start')
  symlinkSync(file, alias)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('T-U-071 serializes callers from different workspaces on the same file', async () => {
  const update = (path: string, suffix: string) => withSourceHolds([path], async () => {
    const before = readFileSync(path, 'utf8')
    await Promise.resolve()
    writeFileSync(path, before + suffix)
  })
  await Promise.all([update(file, ' A'), update(alias, ' B')])
  expect(readFileSync(file, 'utf8')).toBe('start A B')
})

test('T-U-072 removes timed-out waiters and releases even when an action throws', async () => {
  let finish!: () => void
  const started = new Promise<void>(resolve => { finish = resolve })
  const active = withSourceHolds([file], async () => {
    await started
    throw new Error('failed action')
  })
  const cancelled = vi.fn()
  try {
    await expect(withSourceHolds([alias], cancelled, { waitMs: 5 })).rejects.toMatchObject({ code: 'busy' })
  } finally {
    finish()
    await expect(active).rejects.toThrow('failed action')
  }
  await expect(withSourceHolds([file, alias], async () => 'next')).resolves.toBe('next')
  expect(cancelled).not.toHaveBeenCalled()
})

test('T-U-072 retries a changed fingerprint at most three times', async () => {
  const changed = new SourceError('changed-since', 'Changed before swap')
  const run = vi.fn().mockRejectedValue(changed)
  await expect(withSourceHolds([file], run)).rejects.toBe(changed)
  expect(run).toHaveBeenCalledTimes(4)
  run.mockClear().mockRejectedValueOnce(changed).mockResolvedValueOnce('saved')
  await expect(withSourceHolds([file], run)).resolves.toBe('saved')
  expect(run).toHaveBeenCalledTimes(2)
})
