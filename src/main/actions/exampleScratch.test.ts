import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, test } from 'vitest'
import { cleanExampleScratch, newExampleScratch } from './exampleScratch'

test('cleans the copies from an exited process and preserves active, unrelated and linked folders', () => {
  const root = mkdtempSync(join(tmpdir(), 'example-scratch-test-'))
  try {
    const active = newExampleScratch(root)
    const orphan = newExampleScratch(root)
    const exited = spawnSync(process.execPath, ['-e', ''])
    expect(exited.status).toBe(0)
    const abandoned = join(root, basename(orphan).replace(String(process.pid) + '-', exited.pid + '-'))
    renameSync(orphan, abandoned)
    writeFileSync(join(abandoned, 'copy'), 'made up')
    const other = join(root, 'other')
    mkdirSync(other)
    const link = join(root, exited.pid + '-ABC123')
    symlinkSync(other, link, 'junction')
    cleanExampleScratch(root)
    expect([active, abandoned, other, link].map(p => existsSync(p))).toStrictEqual([true, false, true, true])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
