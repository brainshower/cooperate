import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const userData = makeTestTemp('skill-store-')

vi.mock('electron', () => ({ app: { getPath: () => userData } }))

import { cache, has, read, remove } from './skillStore'
import { makeTestTemp } from '../../test/testTempFolder'
import { idDigest } from '../../main/idDigest'

beforeEach(() => {
  fs.rmSync(path.join(userData, 'skills-store'), { recursive: true, force: true })
  fs.rmSync(path.join(userData, 'outside.md'), { force: true })
})

afterAll(() => {
  fs.rmSync(userData, { recursive: true, force: true })
})

describe('skillStore', () => {
  it('round-trips nested text and binary files in a folder named by the skill ID\'s digest, which holds the ID', async () => {
    const binary = Buffer.from([0xff, 0x00, 0xfe])
    await cache('owner/repo:demo', [
      { relPath: 'SKILL.md', text: 'skill body' },
      { relPath: 'references/guide.md', text: 'guide' },
      { relPath: 'assets/icon.bin', base64: binary.toString('base64') },
    ])

    await expect(has('owner/repo:demo')).resolves.toBe(true)
    await expect(read('owner/repo:demo')).resolves.toStrictEqual(expect.arrayContaining([
      { relPath: 'SKILL.md', text: 'skill body' },
      { relPath: 'references/guide.md', text: 'guide' },
      { relPath: 'assets/icon.bin', base64: binary.toString('base64') },
    ]))
    const folder = path.join(userData, 'skills-store', idDigest('owner/repo:demo'))
    expect(fs.existsSync(path.join(folder, 'SKILL.md'))).toBe(true)
    expect(fs.readFileSync(path.join(folder, '.skill-id'), 'utf8')).toBe('owner/repo:demo')
    expect((await read('owner/repo:demo'))?.map(file => file.relPath)).not.toContain('.skill-id')
  })

  it('keeps two skills whose IDs differ only in case or punctuation apart', async () => {
    await cache('owner/Demo', [{ relPath: 'SKILL.md', text: 'upper' }])
    await cache('owner/demo', [{ relPath: 'SKILL.md', text: 'lower' }])
    await cache('owner:demo', [{ relPath: 'SKILL.md', text: 'colon' }])
    await expect(read('owner/Demo')).resolves.toStrictEqual([{ relPath: 'SKILL.md', text: 'upper' }])
    await expect(read('owner/demo')).resolves.toStrictEqual([{ relPath: 'SKILL.md', text: 'lower' }])
    await expect(read('owner:demo')).resolves.toStrictEqual([{ relPath: 'SKILL.md', text: 'colon' }])
  })

  it('re-caching replaces stale files and remove drops the entry', async () => {
    await cache('demo', [
      { relPath: 'SKILL.md', text: 'old' },
      { relPath: 'stale.md', text: 'stale' },
    ])
    await cache('demo', [{ relPath: 'SKILL.md', text: 'new' }])

    await expect(read('demo')).resolves.toStrictEqual([{ relPath: 'SKILL.md', text: 'new' }])
    expect(fs.existsSync(path.join(userData, 'skills-store', 'demo', 'stale.md'))).toBe(false)

    await remove('demo')
    await expect(has('demo')).resolves.toBe(false)
    await expect(read('demo')).resolves.toBeNull()
  })

  it('rejects traversal before deleting an existing good cache entry', async () => {
    await cache('demo', [{ relPath: 'SKILL.md', text: 'known-good' }])

    await expect(cache('demo', [
      { relPath: 'SKILL.md', text: 'replacement' },
      { relPath: '../../outside.md', text: 'escaped' },
    ])).rejects.toThrow('Unsafe skill file path')

    await expect(read('demo')).resolves.toStrictEqual([{ relPath: 'SKILL.md', text: 'known-good' }])
    expect(fs.existsSync(path.join(userData, 'outside.md'))).toBe(false)
  })
})
